/**
 * Trailer supplies request: Google Apps Script web app.
 *
 * What it does
 *  - GET  ?action=catalog      item list + public settings for the form (cached)
 *  - GET  ?action=review&t=... loads a saved request for the supervisor review page
 *  - POST action=submit        validates, saves to Airtable, emails the PDF to the unit
 *  - POST action=forward       supervisor sends an (edited) request on to the tech team
 *
 * Secrets live in Script Properties (Project Settings), never in this file:
 *  AIRTABLE_TOKEN, BASE_ID, TECH_TABLE, TECH_EMAIL_FIELD (default Email),
 *  TECH_ACTIVE_FIELD (optional checkbox), ITEMS_VIEW (optional: name of the Items view that sets the category order), APP_URL (your GitHub Pages link), SENDER_NAME (optional)
 */

// Bump this whenever you change and redeploy the script. The form shows it as "Script v…".
var VERSION = '1.0';

var T_ITEMS = 'Items';
var T_SET = 'Settings';
var T_REQ = 'Requests';

function cfg_() {
  var p = PropertiesService.getScriptProperties();
  return {
    token: p.getProperty('AIRTABLE_TOKEN'),
    base: p.getProperty('BASE_ID'),
    techTable: p.getProperty('TECH_TABLE'),
    techEmail: p.getProperty('TECH_EMAIL_FIELD') || 'Email',
    techActive: p.getProperty('TECH_ACTIVE_FIELD') || '',
    appUrl: (p.getProperty('APP_URL') || '').replace(/#.*$/, ''),
    sender: p.getProperty('SENDER_NAME') || 'Trailer Supplies'
  };
}

function tz_() { return Session.getScriptTimeZone() || 'America/Edmonton'; }
function today_() { return Utilities.formatDate(new Date(), tz_(), 'yyyy-MM-dd'); }

/* ---------- Airtable ---------- */

function esc_(s) { return String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'"); }

function at_(method, table, o) {
  o = o || {};
  var c = cfg_();
  var url = 'https://api.airtable.com/v0/' + c.base + '/' + encodeURIComponent(table);
  if (o.path) url += '/' + o.path;
  if (o.params) {
    url += '?' + Object.keys(o.params).map(function (k) {
      return encodeURIComponent(k) + '=' + encodeURIComponent(o.params[k]);
    }).join('&');
  }
  var req = { method: method, headers: { Authorization: 'Bearer ' + c.token }, muteHttpExceptions: true };
  if (o.body) { req.contentType = 'application/json'; req.payload = JSON.stringify(o.body); }
  for (var i = 0; i < 4; i++) {
    var r = UrlFetchApp.fetch(url, req);
    var code = r.getResponseCode();
    if (code === 429 || code >= 500) { Utilities.sleep(1000 * (i + 1)); continue; }
    var txt = r.getContentText(), j = {};
    try { j = JSON.parse(txt); } catch (e) { j = {}; }
    if (code >= 200 && code < 300) return j;
    throw new Error('Airtable ' + code + ': ' + String((j.error && (j.error.message || j.error)) || txt).slice(0, 200));
  }
  throw new Error('Airtable is busy. Try again shortly.');
}

function atAll_(table, params) {
  var out = [], offset;
  do {
    var p = {};
    Object.keys(params || {}).forEach(function (k) { p[k] = params[k]; });
    p.pageSize = 100;
    if (offset) p.offset = offset;
    var j = at_('get', table, { params: p });
    out = out.concat(j.records || []);
    offset = j.offset;
  } while (offset);
  return out;
}

/* ---------- cache helpers ---------- */

function cget_(k) {
  try { var v = CacheService.getScriptCache().get(k); return v ? JSON.parse(v) : null; } catch (e) { return null; }
}
function cput_(k, v, sec) {
  try {
    var s = JSON.stringify(v);
    if (s.length < 90000) CacheService.getScriptCache().put(k, s, sec);
  } catch (e) { /* cache is optional */ }
}
function clearCache() {
  CacheService.getScriptCache().removeAll(['cat', 'set', 'tech']);
}

/* ---------- item photos (Airtable attachments copied to a Google Drive folder) ---------- */

var THUMB = 'https://drive.google.com/thumbnail?sz=w200&id=';

// Drive file ids keyed by Airtable attachment id (file names are <attachment id>.<ext>).
function driveImageMap_() {
  var m = {};
  try {
    var id = PropertiesService.getScriptProperties().getProperty('IMAGE_FOLDER_ID');
    if (!id) return m;
    var it = DriveApp.getFolderById(id).getFiles();
    while (it.hasNext()) { var f = it.next(); m[f.getName().replace(/\.[^.]+$/, '')] = f.getId(); }
  } catch (e) { console.error('Drive photos: ' + e); }
  return m;
}

// Attachment field -> Drive thumbnail link (once synced). A plain text value is a file name in the site's images folder.
function imgOf_(v, map) {
  if (Array.isArray(v)) return v[0] && map[v[0].id] ? THUMB + map[v[0].id] : '';
  return String(v || '').trim();
}

// Copies new Airtable photos into the Drive folder. Run by hand, or on an hourly trigger.
function syncImages() {
  var start = Date.now(), p = PropertiesService.getScriptProperties(), id = p.getProperty('IMAGE_FOLDER_ID'), folder = null;
  if (id) { try { folder = DriveApp.getFolderById(id); } catch (e) { folder = null; } }
  if (!folder) { folder = DriveApp.createFolder('Trailer supplies photos'); p.setProperty('IMAGE_FOLDER_ID', folder.getId()); }
  folder.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  var have = {}, files = folder.getFiles();
  while (files.hasNext()) { var f = files.next(); have[f.getName().replace(/\.[^.]+$/, '')] = f; }
  var rows = atAll_(T_ITEMS), wanted = {}, added = 0, failed = 0, stopped = false;
  for (var i = 0; i < rows.length; i++) {
    var a = rows[i].fields && rows[i].fields['Image File'];
    if (!Array.isArray(a) || !a[0] || !a[0].id) continue;
    a = a[0]; wanted[a.id] = true;
    if (have[a.id]) continue;
    if (Date.now() - start > 240000) { stopped = true; continue; }
    try {
      var src = (a.thumbnails && a.thumbnails.large && a.thumbnails.large.url) || a.url;
      var resp = UrlFetchApp.fetch(src, { muteHttpExceptions: true });
      if (resp.getResponseCode() !== 200) throw new Error('HTTP ' + resp.getResponseCode());
      var blob = resp.getBlob(), ct = String(blob.getContentType() || '');
      var ext = /png/.test(ct) ? 'png' : /webp/.test(ct) ? 'webp' : 'jpg';
      folder.createFile(blob.setName(a.id + '.' + ext));
      added++;
    } catch (e) { failed++; console.error('Photo for ' + (rows[i].fields['Item Name'] || a.id) + ': ' + e); }
  }
  var removed = 0;
  if (!stopped) Object.keys(have).forEach(function (k) { if (!wanted[k]) { have[k].setTrashed(true); removed++; } });
  clearCache();
  var msg = 'Photos copied: ' + added + ', failed: ' + failed + ', removed old: ' + removed + (stopped ? '. Time ran out: run it again to finish the rest.' : '.');
  console.log(msg);
  return msg;
}

/* ---------- settings, catalog, tech list ---------- */

function settings_(fresh) {
  var hit = fresh ? null : cget_('set');
  if (hit) return hit;
  var m = {};
  atAll_(T_SET).forEach(function (r) {
    var f = r.fields || {};
    if (f.Setting) m[String(f.Setting).trim().toLowerCase()] = f.Value == null ? '' : String(f.Value).trim();
  });
  var num = function (k, d) { var n = parseInt(m[k], 10); return n > 0 ? n : d; };
  var s = {
    requireCode: /^(yes|true|on|1)$/i.test(m['require access code'] || ''),
    code: m['access code'] || '',
    prevCode: m['previous access code'] || '',
    limit: num('daily limit per trailer', 5),
    linkDays: num('review link valid days', 14),
    emailPattern: m['unit email pattern'] || 'borealpd{unit}@bonnettsenergy.com',
    refreshHours: num('catalog refresh hours', 24),
    // Testing: a request with this unit # goes only to the test email (unit email AND tech email),
    // so the whole flow can be tried without a unit or bothering the tech team. Off while Test email is blank.
    testUnit: String(m['test unit'] || 'test').toLowerCase(),
    testEmail: m['test email'] || ''
  };
  cput_('set', s, 300);
  return s;
}

function catalog_(fresh) {
  var hit = fresh ? null : cget_('cat');
  if (hit) return hit;
  var view = PropertiesService.getScriptProperties().getProperty('ITEMS_VIEW');
  var rows = atAll_(T_ITEMS, view ? { view: view } : null);
  var imgMap = driveImageMap_();
  var anyActive = rows.some(function (r) { return r.fields && r.fields.Active === true; });
  var items = [];
  rows.forEach(function (r) {
    var f = r.fields || {};
    var n = String(f['Item Name'] || '').trim(), c = String(f.Category || '').trim();
    var m = parseInt(f['Max Qty'], 10), s = parseInt(f['Qty Step'], 10) || 1;
    if (!n || !c || !(m >= 1) || f.Hidden === true) return;
    if (anyActive && f.Active !== true) return;
    items.push({
      k: c + '|' + n, n: n, c: c, m: m, s: s,
      p: String(f['Part Number'] || '').trim(), t: String(f.Notes || '').trim(),
      img: imgOf_(f['Image File'], imgMap)
    });
  });
  cput_('cat', items, 3600);
  return items;
}

function catMap_() {
  var m = {};
  catalog_().forEach(function (i) { m[i.k] = i; });
  return m;
}

function techList_(fresh) {
  var hit = fresh ? null : cget_('tech');
  if (hit) return hit;
  var c = cfg_(), seen = {}, out = [];
  atAll_(c.techTable).forEach(function (r) {
    var f = r.fields || {};
    if (c.techActive && f[c.techActive] !== true) return;
    var e = String(f[c.techEmail] || '').trim().toLowerCase();
    if (/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(e) && !seen[e]) { seen[e] = 1; out.push(e); }
  });
  cput_('tech', out, 600);
  return out;
}

/* ---------- web app entry points ---------- */

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
function bad_(code, message) { return { ok: false, code: code, message: message }; }
function fail_(err) {
  console.error(err && err.stack ? err.stack : err);
  return bad_('server', 'Something went wrong on our side. It will try again shortly.');
}

function doGet(e) {
  try {
    var p = (e && e.parameter) || {}, a = p.action || 'catalog';
    if (a === 'catalog') {
      var s = settings_();
      return json_({
        ok: true, v: VERSION, items: catalog_(), at: Date.now(),
        settings: { requireCode: !!(s.requireCode && s.code), limit: s.limit, refreshHours: s.refreshHours }
      });
    }
    if (a === 'review') return json_(review_(p.t));
    if (a === 'ping') return json_({ ok: true, v: VERSION });
    return json_(bad_('invalid', 'Unknown request.'));
  } catch (err) { return json_(fail_(err)); }
}

function doPost(e) {
  try {
    var raw = (e && e.postData && e.postData.contents) || '';
    if (!raw || raw.length > 200000) return json_(bad_('invalid', 'That request was too large to send.'));
    var p = JSON.parse(raw);
    if (p.action === 'submit') return json_(submit_(p));
    if (p.action === 'forward') return json_(forward_(p));
    return json_(bad_('invalid', 'Unknown request.'));
  } catch (err) { return json_(fail_(err)); }
}

/* ---------- validation ---------- */

function str_(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
function multi_(v, max) {
  return String(v == null ? '' : v).replace(/\r/g, '').replace(/[\u0000-\u0009\u000b-\u001f\u007f<>]/g, ' ').trim().slice(0, max);
}
function nameOf_(k) { return String(k).split('|').slice(1).join('|').slice(0, 80) || 'An item'; }

// Lines in form order: categories as they first appear in the catalog, then item name.
function sortLines_(lines) {
  try {
    var cat = catalog_(), ci = {}, n = 0, byK = {};
    cat.forEach(function (i) { if (!(i.c in ci)) ci[i.c] = n++; byK[i.k] = i; });
    return lines.slice().sort(function (a, b) {
      var x = byK[a.k], y = byK[b.k];
      var d = (x ? ci[x.c] : 1e9) - (y ? ci[y.c] : 1e9);
      return d || String(a.item).localeCompare(String(b.item), undefined, { numeric: true });
    });
  } catch (e) { return lines; }
}

function clean_(p, map, forceTech) {
  var h = p.h || {};
  var tech = !!(h.tech || forceTech);
  var o = {
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(h.date || '')) ? String(h.date) : today_(),
    trailer: str_(h.trailer, 20),
    unit: tech ? '' : str_(h.unit, 6).replace(/[^A-Za-z0-9]/g, ''),
    client: str_(h.client, 60),
    pad: str_(h.pad, 80),
    by: str_(h.by, 60),
    sup: str_(h.sup, 60),
    tech: tech
  };
  if (!o.trailer || !o.pad || !o.by) return bad_('invalid', 'Fill in the trailer, location, and your name, then send again.');
  if (!tech && !o.unit) return bad_('invalid', 'Enter the unit number, or tick “Tech team only”, then send again.');
  var raw = Array.isArray(p.lines) ? p.lines : [];
  if (raw.length > 300) return bad_('invalid', 'That request has too many lines.');
  var seen = {}, lines = [];
  for (var i = 0; i < raw.length; i++) {
    var l = raw[i] || {}, k = String(l.k || ''), it = map[k];
    if (!it) return bad_('bad_item', '“' + nameOf_(k) + '” is no longer on the list. Fix the request, then send again.');
    var q = Number(l.qty);
    if (!isFinite(q) || Math.floor(q) !== q || q < 1 || q > it.m || q % it.s !== 0) {
      return bad_('bad_qty', '“' + it.n + '”: the most you can order is ' + it.m + (it.s > 1 ? ' (in steps of ' + it.s + ')' : '') + '. Fix the quantity, then send again.');
    }
    if (seen[k]) return bad_('invalid', 'An item appears twice. Fix the request, then send again.');
    seen[k] = 1;
    lines.push({ k: k, item: it.n, part: it.p, qty: q });
  }
  var extra = multi_(p.extra, 1000);
  if (!lines.length && !extra) return bad_('invalid', 'Add at least one item, or describe what you need, then send again.');
  return { ok: true, h: o, lines: sortLines_(lines), extra: extra };
}

/* ---------- submit ---------- */

function isTest_(unit, s) {
  return !!(s.testEmail && unit && String(unit).toLowerCase() === s.testUnit);
}
function unitEmail_(unit, pattern) {
  return String(pattern || 'borealpd{unit}@bonnettsenergy.com').replace('{unit}', String(unit).toLowerCase());
}
function linesText_(lines) {
  return lines.map(function (l) { return l.qty + ' x ' + l.item + (l.part ? ' (' + l.part + ')' : ''); }).join('\n');
}
function newToken_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').toLowerCase();
}

function submit_(p) {
  var s = settings_();
  if (s.requireCode && s.code) {
    var given = String(p.code || '').trim().toLowerCase();
    var okCode = given === s.code.toLowerCase() || (s.prevCode && given === s.prevCode.toLowerCase());
    if (!okCode) return bad_('code', 'An access code is needed to send this request.');
  }
  var id = String(p.id || '');
  if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) return bad_('invalid', 'That request could not be read.');
  var v = clean_(p, catMap_(), false);
  if (!v.ok) return v;

  var dest;
  if (v.h.tech) {
    var tl = techList_();
    if (!tl.length) return bad_('setup', 'No tech team email addresses are set up yet. Let the person who runs this form know.');
    dest = tl.join('; ');
  } else {
    dest = isTest_(v.h.unit, s) ? s.testEmail : unitEmail_(v.h.unit, s.emailPattern);
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) return bad_('busy', 'Busy. It will try again shortly.');
  var rec, token = newToken_(), now = new Date();
  try {
    var dup = at_('get', T_REQ, { params: { filterByFormula: "{Request ID}='" + esc_(id) + "'", maxRecords: 1 } });
    if (dup.records && dup.records.length) return { ok: true, duplicate: true };
    var day = today_();
    var used = atAll_(T_REQ, {
      filterByFormula: "AND(LOWER({Trailer})='" + esc_(v.h.trailer.toLowerCase()) + "',{Day}='" + day + "')"
    }).length;
    if (used >= s.limit) {
      return bad_('limit', 'Daily limit reached for trailer ' + v.h.trailer + ' (' + s.limit + ' requests today). It can be sent tomorrow, or contact the tech team.');
    }
    rec = at_('post', T_REQ, {
      body: {
        typecast: true,
        fields: {
          'Request ID': id, 'Day': day, 'Date': v.h.date, 'Trailer': v.h.trailer, 'Unit': v.h.unit,
          'Client': v.h.client, 'Location': v.h.pad, 'Submitted by': v.h.by, 'Supervisor': v.h.sup,
          'Tech only': v.h.tech, 'Sent to': dest,
          'Status': v.h.tech ? 'Sent to tech' : 'Sent to unit',
          'Items': linesText_(v.lines),
          'Items JSON': JSON.stringify(v.lines),
          'Additional items': v.extra,
          'Review token': token,
          'Submitted at': now.toISOString()
        }
      }
    });
  } finally {
    lock.releaseLock();
  }

  var status = mailRecord_(rec.fields || {}, v.h.tech ? 'tech' : 'unit', token, s);
  try { at_('patch', T_REQ, { path: rec.id, body: { typecast: true, fields: { 'Email status': status } } }); } catch (e) { console.error(e); }
  return { ok: true, emailed: status === 'sent' };
}

/* ---------- supervisor review ---------- */

function findByToken_(t) {
  if (!/^[0-9a-f]{64}$/.test(String(t || ''))) return null;
  var j = at_('get', T_REQ, { params: { filterByFormula: "{Review token}='" + esc_(t) + "'", maxRecords: 1 } });
  return (j.records && j.records[0]) || null;
}
function expired_(f, s) {
  var t = Date.parse(f['Submitted at'] || '');
  return !t || Date.now() - t > s.linkDays * 86400000;
}

// Short local time for emails and the review page, e.g. "Dec 15, 1:14 PM".
function when_(iso) {
  var t = Date.parse(iso || '');
  return t ? Utilities.formatDate(new Date(t), tz_(), 'MMM d, h:mm a') : '';
}

// Other requests for the same trailer and unit that are still waiting for a supervisor.
// Lets the review page warn when a newer (or older) copy exists, since crews often resubmit.
function siblings_(rec, s) {
  var f = rec.fields || {}, out = { newer: null, older: 0 };
  if (!f.Trailer || !f.Unit) return out;
  var mine = String(f['Submitted at'] || '');
  var rows = atAll_(T_REQ, {
    filterByFormula: "AND(LOWER({Trailer})='" + esc_(String(f.Trailer).toLowerCase()) + "',{Unit}='" + esc_(f.Unit) + "',{Status}='Sent to unit')",
    'fields[]': 'Submitted at'
  });
  rows.forEach(function (r) {
    if (r.id === rec.id) return;
    var g = r.fields || {}, at = String(g['Submitted at'] || '');
    if (!at || expired_(g, s)) return;
    if (at > mine) { if (!out.newer || at > out.newer.at) out.newer = { id: r.id, at: at }; }
    else out.older++;
  });
  if (out.newer) {
    try {
      var n = at_('get', T_REQ, { path: out.newer.id });
      out.newer = { t: (n.fields || {})['Review token'] || '', at: when_(out.newer.at) };
      if (!out.newer.t) out.newer = null;
    } catch (e) { out.newer = null; }
  }
  return out;
}

function review_(t) {
  var rec = findByToken_(t);
  if (!rec) return bad_('not_found', 'This review link isn’t valid.');
  var f = rec.fields || {}, s = settings_();
  if (f.Status === 'Sent to tech') {
    var by = f.Supervisor ? ' by ' + f.Supervisor : '', at = when_(f['Forwarded at']);
    return bad_('sent', 'This request has already been sent to the tech team' + by + (at ? ' on ' + at : '') + '.');
  }
  if (expired_(f, s)) return bad_('expired', 'This review link has expired. Ask for the request to be sent again.');
  var sib = { newer: null, older: 0 };
  try { sib = siblings_(rec, s); } catch (e) { console.error(e); }
  var lines = [];
  try { lines = JSON.parse(f['Items JSON'] || '[]'); } catch (e) { lines = []; }
  return {
    ok: true,
    request: {
      h: { date: f.Date || '', trailer: f.Trailer || '', unit: f.Unit || '', client: f.Client || '', pad: f.Location || '', by: f['Submitted by'] || '', sup: f.Supervisor || '' },
      lines: lines.map(function (l) { return { k: l.k, qty: l.qty }; }),
      extra: f['Additional items'] || '',
      at: when_(f['Submitted at'])
    },
    newer: sib.newer,
    older: sib.older
  };
}

// True when the supervisor's version differs from what the technician submitted.
function changed_(f, v) {
  var old = [];
  try { old = JSON.parse(f['Items JSON'] || '[]'); } catch (e) { old = []; }
  var a = old.map(function (l) { return l.k + '=' + l.qty; }).sort().join('|');
  var b = v.lines.map(function (l) { return l.k + '=' + l.qty; }).sort().join('|');
  if (a !== b) return true;
  var t = function (x) { return String(x || '').replace(/\s+/g, ' ').trim(); };
  if (t(f['Additional items']) !== t(v.extra)) return true;
  return t(f.Trailer) !== t(v.h.trailer) || t(f.Client) !== t(v.h.client) || t(f.Location) !== t(v.h.pad) ||
    t(f['Submitted by']) !== t(v.h.by) || t(f.Supervisor) !== t(v.h.sup);
}

function forward_(p) {
  var s = settings_();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) return bad_('busy', 'Busy. Try again in a moment.');
  var rec, v, unitTo = '', changed = false;
  try {
    rec = findByToken_(p.token);
    if (!rec) return bad_('not_found', 'This review link isn’t valid.');
    var f = rec.fields || {};
    if (f.Status === 'Sent to tech') return { ok: true, duplicate: true };
    if (expired_(f, s)) return bad_('expired', 'This review link has expired. Ask for the request to be sent again.');
    v = clean_(p, catMap_(), true);
    if (!v.ok) return v;
    if (!v.h.sup) return bad_('invalid', 'Enter the supervisor’s name before sending to the tech team.');
    unitTo = String(f['Sent to'] || '');
    changed = changed_(f, v);
    var tl = isTest_(f.Unit, s) ? [s.testEmail] : techList_();
    if (!tl.length) return bad_('setup', 'No tech team email addresses are set up yet. Let the person who runs this form know.');
    rec = at_('patch', T_REQ, {
      path: rec.id,
      body: {
        typecast: true,
        fields: {
          'Trailer': v.h.trailer, 'Client': v.h.client, 'Location': v.h.pad, 'Submitted by': v.h.by, 'Supervisor': v.h.sup,
          'Sent to': tl.join('; '), 'Status': 'Sent to tech',
          'Items': linesText_(v.lines), 'Items JSON': JSON.stringify(v.lines), 'Additional items': v.extra,
          'Forwarded at': new Date().toISOString()
        }
      }
    });
  } finally {
    lock.releaseLock();
  }
  var status = mailRecord_(rec.fields || {}, 'tech', '', s);
  try { at_('patch', T_REQ, { path: rec.id, body: { typecast: true, fields: { 'Email status': status } } }); } catch (e) { console.error(e); }
  // If the supervisor changed anything, the unit also gets the final PDF to print and check against.
  var unitCopy = '';
  if (changed && unitTo) {
    unitCopy = mailRecord_(rec.fields || {}, 'update', '', s, unitTo.split(/[;,]\s*/).filter(String).join(','));
    if (unitCopy !== 'sent') console.error('Updated copy to unit: ' + unitCopy);
  }
  return { ok: true, emailed: status === 'sent', changed: changed, unitCopy: unitCopy === 'sent' };
}

/* ---------- email ---------- */

function html_(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// kind: 'unit' (to the unit, with review link) or 'tech' (to the tech team).
function mailRecord_(f, kind, token, s, toOverride) {
  try {
    if (MailApp.getRemainingDailyQuota() < 1) return 'failed: daily email limit reached';
    var c = cfg_();
    var lines = [];
    try { lines = JSON.parse(f['Items JSON'] || '[]'); } catch (e) { lines = []; }
    var reviewed = kind === 'tech' && !!f['Forwarded at'] && !!f.Supervisor;
    var to = toOverride || String(f['Sent to'] || '').split(/[;,]\s*/).filter(String).join(',');
    if (!to) return 'failed: no recipient';
    var r = {
      h: {
        date: f.Date, trailer: f.Trailer, unit: f.Unit, client: f.Client, pad: f.Location,
        by: f['Submitted by'], sup: f.Supervisor, tech: kind === 'tech', reviewed: reviewed, email: toOverride || String(f['Sent to'] || '')
      },
      lines: lines, extra: f['Additional items'] || ''
    };
    var name = 'supplies-request-' + String(f.Trailer || 'trailer').replace(/[^\w-]/g, '') + '-' + (f.Date || '') + '.pdf';
    var pdf = pdfBlob_(r, name);
    var who = f['Submitted by'] || 'a technician';
    var where = f.Trailer + (f.Unit ? ', unit ' + f.Unit : '');
    // The time makes every subject unique, so phones don't stack resubmits into one conversation
    // (that hid the newest request and led to an old copy being sent to the tech team).
    var at = when_(kind === 'unit' ? f['Submitted at'] : (f['Forwarded at'] || f['Submitted at']));
    var subject = (kind === 'tech' ? 'Trailer supplies order: ' : kind === 'update' ? 'UPDATED trailer supplies request: ' : 'Trailer supplies request: ') + where + ' (' + (at || f.Date || '') + ')';
    var text, htm;
    if (kind === 'unit') {
      var link = token && c.appUrl ? c.appUrl + '#r=' + token : '';
      text = 'A trailer supplies request was submitted for ' + where + ' by ' + who + (at ? ' on ' + at : '') + '.\nThe PDF is attached.\n' +
        (link ? '\nTo make changes and send it on to the tech team, open this link (valid ' + s.linkDays + ' days):\n' + link + '\n' : '');
      htm = '<p>A trailer supplies request was submitted for <b>' + html_(where) + '</b> by ' + html_(who) + (at ? ' on ' + html_(at) : '') + '.<br>The PDF is attached.</p>' +
        (link ? '<p><a href="' + html_(link) + '">Review and send to the tech team</a><br><small>Valid for ' + s.linkDays + ' days. If the crew sent more than one request, use the newest email.</small></p>' : '');
    } else if (kind === 'update') {
      text = 'The trailer supplies request for ' + where + ' was reviewed and changed before it was sent to the tech team.\nThe final PDF is attached. Use it to check the order when it arrives.\n';
      htm = '<p>The trailer supplies request for <b>' + html_(where) + '</b> was reviewed and <b>changed</b> before it was sent to the tech team.<br>The final PDF is attached. Use it to check the order when it arrives.</p>';
    } else {
      text = 'Trailer supplies order for ' + where + '.\nSubmitted by: ' + who + (reviewed ? '\nReviewed by: ' + f.Supervisor : '') + '\nThe PDF is attached.\n';
      htm = '<p>Trailer supplies order for <b>' + html_(where) + '</b>.<br>Submitted by: ' + html_(who) + (reviewed ? '<br><b>Reviewed by: ' + html_(f.Supervisor) + '</b>' : '') + '<br>The PDF is attached.</p>';
    }
    sendMail_(f, s, { to: to, subject: subject, body: text, htmlBody: htm, name: c.sender, attachments: [pdf] }); // WorkerEmail.gs
    return 'sent';
  } catch (e) {
    console.error(e);
    return 'failed: ' + String(e.message || e).slice(0, 120);
  }
}

// Run by hand (or on a daily trigger) to resend any email that failed.
function retryEmails() {
  var s = settings_();
  var rows = atAll_(T_REQ, { filterByFormula: "NOT({Email status}='sent')" });
  rows.forEach(function (rec) {
    var f = rec.fields || {};
    if (!f['Items JSON']) return;
    var kind = f.Status === 'Sent to tech' ? 'tech' : 'unit';
    var st = mailRecord_(f, kind, f['Review token'] || '', s);
    at_('patch', T_REQ, { path: rec.id, body: { typecast: true, fields: { 'Email status': st } } });
  });
}

/* ---------- setup check: run once from the editor ---------- */

function testSetup() {
  var out = ['Script version: ' + VERSION], p = PropertiesService.getScriptProperties();
  ['AIRTABLE_TOKEN', 'BASE_ID', 'TECH_TABLE'].forEach(function (k) { if (!p.getProperty(k)) out.push('MISSING script property: ' + k); });
  if (!p.getProperty('APP_URL')) out.push('Note: APP_URL is not set, so emails will not include the review link yet.');
  try { out.push('Items shown on the form: ' + catalog_(true).length); } catch (e) { out.push('Items table problem: ' + e.message); }
  try { var s = settings_(true); out.push('Settings OK. Require access code: ' + s.requireCode + ', daily limit: ' + s.limit + ', review link days: ' + s.linkDays); } catch (e) { out.push('Settings table problem: ' + e.message); }
  try { var ts = settings_(); out.push(ts.testEmail ? 'Test mode: unit "' + ts.testUnit + '" goes only to ' + ts.testEmail : 'Test mode off (no Test email in Settings)'); } catch (e) { /* shown above */ }
  try { out.push('Tech emails found: ' + techList_(true).join(', ')); } catch (e) { out.push('Tech table problem: ' + e.message); }
  try { at_('get', T_REQ, { params: { maxRecords: 1 } }); out.push('Requests table OK'); } catch (e) { out.push('Requests table problem: ' + e.message); }
  out.push('Emails you can still send today: ' + MailApp.getRemainingDailyQuota());
  console.log(out.join('\n'));
  return out.join('\n');
}
