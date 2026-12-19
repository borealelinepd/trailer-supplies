/**
 * Trailer supplies emails from pdforms@bonnettsenergy.com, through the Boreal API Worker (api.borealpd.com).
 * Add this as its own file in the Apps Script editor (+ > Script, name it WorkerEmail).
 * Code.gs calls sendMail_ where it used to call MailApp.sendEmail.
 *
 * Script Properties (Project Settings > Script Properties):
 *  EMAIL_VIA         "mailapp" or not set = this Google account sends, as before
 *                    "worker-test" = only requests for the Test unit go through the Worker, as [TEST] to its test address;
 *                                    everything else sends as before
 *                    "worker" = every email goes from pdforms through the Worker; if the Worker refuses or is down,
 *                               this Google account sends it instead, so nothing is lost
 *  WORKER_EMAIL_KEY  the same long random text as the Worker's secret TRAILER_EMAIL_KEY
 *  WORKER_URL        optional, defaults to https://api.borealpd.com/trailer/email
 *
 * To check the setup: pick testWorkerEmail in the editor's function list and press Run.
 * It sends one [TEST] email with a small PDF to the Worker's test address (TRAILER_TEST_TO).
 */
var WORKER_EMAIL_VERSION = '1.0';

// opts = the same object MailApp.sendEmail takes. Throws if the email couldn't go.
function sendMail_(f, s, opts) {
  var via = String(PropertiesService.getScriptProperties().getProperty('EMAIL_VIA') || 'mailapp').trim().toLowerCase();
  var testUnit = isTest_(f && f.Unit, s || {});
  if (via === 'worker' || (via === 'worker-test' && testUnit)) {
    var pdf = (opts.attachments || [])[0];
    var err = viaWorker_(opts.to, opts.subject, opts.body, opts.htmlBody, pdf, via === 'worker-test');
    if (!err) return;
    if (via === 'worker-test') throw new Error('worker test: ' + err);
    console.error('Worker email failed, sending from this Google account instead: ' + err);
  }
  if (MailApp.getRemainingDailyQuota() < 1) throw new Error('daily email limit reached');
  MailApp.sendEmail(opts);
}

// Returns '' when the Worker sent it, otherwise why not.
function viaWorker_(to, subject, text, htm, pdf, test) {
  var p = PropertiesService.getScriptProperties();
  var key = p.getProperty('WORKER_EMAIL_KEY');
  if (!key) return 'WORKER_EMAIL_KEY is not set';
  if (!pdf) return 'no PDF';
  var url = p.getProperty('WORKER_URL') || 'https://api.borealpd.com/trailer/email';
  try {
    var res = UrlFetchApp.fetch(url, {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      payload: JSON.stringify({
        key: key, to: String(to).split(/[;,]\s*/).filter(String), subject: subject, text: text, html: htm || '', test: !!test,
        pdf: { name: pdf.getName() || 'supplies-request.pdf', base64: Utilities.base64Encode(pdf.getBytes()) }
      })
    });
    var j = {};
    try { j = JSON.parse(res.getContentText()); } catch (e) { j = {}; }
    if (res.getResponseCode() === 200 && j.ok) {
      console.log('Sent from pdforms (via ' + j.via + ') to ' + (j.sentTo || []).join(', '));
      return '';
    }
    return 'HTTP ' + res.getResponseCode() + ': ' + String(j.error || res.getContentText()).slice(0, 200);
  } catch (e) {
    return String(e.message || e).slice(0, 200);
  }
}

// Run from the editor: sends one [TEST] email with a small PDF through the Worker. Shows the result in the log.
function testWorkerEmail() {
  var p = PropertiesService.getScriptProperties();
  var pdf = Utilities.newBlob('<p>Trailer supplies test PDF</p>', 'text/html', 'test.html').getAs('application/pdf').setName('trailer-supplies-test.pdf');
  var err = viaWorker_('borealpdtest@bonnettsenergy.com', 'Trailer supplies email test', 'Test email from the Trailer Supplies script.',
    '<p>Test email from the Trailer Supplies script.</p>', pdf, true);
  var out = 'WorkerEmail v' + WORKER_EMAIL_VERSION + '. EMAIL_VIA: ' + (p.getProperty('EMAIL_VIA') || 'mailapp (not set)') + '. '
    + (err ? 'Worker test FAILED: ' + err : 'Worker test sent. Check the test inbox for "[TEST] Trailer supplies email test" from pdforms.');
  console.log(out);
  return out;
}
