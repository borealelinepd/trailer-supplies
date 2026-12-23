/* Number on the Trailer Lists icon (taskbar or home screen) for the tech team: how many lists reached the tech team
   since this computer last had the Lists page open. Works where the app is installed from Chrome or Edge (Windows, Mac,
   some Android launchers). Updates while the app is open (every 2 minutes and when it comes back on screen); the number
   stays on the icon when the app is closed, and clears when the Lists page is on screen.
   Reads api.borealpd.com/hub/notices (read-only, tech team only; others get nothing).
   Live on trailers.borealpd.com and the test copy (Ira, Dec 23 2026). */
(function () {
  if (!/^trailers(-test)?\.borealpd\.com$/i.test(location.hostname)) return; // not on the old GitHub Pages address
  if (!("setAppBadge" in navigator)) return;
  const URL = "https://api.borealpd.com/hub/notices", KEY = "tsr-lists-seen";
  const onLists = /\/lists\.html$/.test(location.pathname);
  const clear = () => navigator.clearAppBadge().catch(() => {});
  async function check() {
    let j = null;
    try { const r = await fetch(URL, { credentials: "include", cache: "no-store" }); j = await r.json(); } catch (e) { return; } // no signal: keep the number
    const lists = j && j.ok && j.trailer && Array.isArray(j.trailer.lists) ? j.trailer.lists : null;
    if (!lists) return clear(); // signed out or not on the tech team
    if (onLists && document.visibilityState === "visible") {
      try { if (lists[0]) localStorage.setItem(KEY, lists[0].at); } catch (e) {}
      return clear();
    }
    let since = 0; try { since = Date.parse(localStorage.getItem(KEY) || "") || 0; } catch (e) {}
    const n = lists.filter((l) => (Date.parse(l.at) || 0) > since).length;
    if (n) navigator.setAppBadge(n).catch(() => {}); else clear();
  }
  check();
  setInterval(check, 120000);
  document.addEventListener("visibilitychange", check);
})();
