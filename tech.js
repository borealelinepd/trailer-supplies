/* Shared bits for the Trailer Lists tech pages (lists.html, items.html).
   Only people on the "Trailer Lists: tech team" (or "Trailer Lists: tech pages") row of the Email Lists table get in;
   the Boreal API checks that on every call, this page only shows the right message. */
const API = "https://api.borealpd.com/trailer";
const $ = (s, el = document) => el.querySelector(s);
const esc = (t) => String(t == null ? "" : t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const signedOut = (j) => j && (j.code === "signed_out" || j.code === "no_access");
const resign = () => { try { window.BorealSignin && BorealSignin.check(true); } catch (e) {} };

async function apiGet(path) {
  const r = await fetch(API + path, { credentials: "include", cache: "no-store" });
  const j = await r.json();
  if (signedOut(j)) resign();
  return j;
}
async function apiPost(path, body) {
  const r = await fetch(API + path, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json();
  if (signedOut(j)) resign();
  return j;
}

let toastT = 0;
function toast(msg) {
  let t = $("#toast");
  if (!t) { t = document.createElement("div"); t.id = "toast"; t.setAttribute("role", "status"); document.body.appendChild(t); }
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 3500);
}

function save(key, v) { try { localStorage.setItem(key, JSON.stringify({ at: Date.now(), v })); } catch (e) {} }
function load(key) { try { return JSON.parse(localStorage.getItem(key) || "null"); } catch (e) { return null; } }
const ago = (t) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(t));

/** Shows the page only for the tech team. Resolves with true when the page may load. */
async function techGate() {
  const box = $("#gate");
  let me;
  try { me = await apiGet("/tech/me"); } catch (e) { me = null; }
  if (!me) { // No signal: last answer on this phone.
    const last = load("tsr-tech-me");
    if (last && last.v && last.v.tech) return true;
    box.textContent = "No signal. Open this page again once you have a connection.";
    box.hidden = false; return false;
  }
  if (!me.ok) { if (!signedOut(me)) { box.textContent = me.message || "Couldn't check your access."; box.hidden = false; } return false; }
  save("tsr-tech-me", me);
  window.TECH = me;
  if (!me.tech) {
    box.innerHTML = "<strong>These pages are for the tech team.</strong><br>Ask the office to add your email to the tech team list if you need them. "
      + '<a href="./">Back to the form</a>';
    box.hidden = false; return false;
  }
  return true;
}
