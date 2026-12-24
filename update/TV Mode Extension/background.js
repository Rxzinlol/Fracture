// Relays small messages between pages and TV Hub (running on this PC), and keeps TV Hub's app windows in full screen.
// TV Hub normally listens on 47321; if that port is ever stuck it moves to 47322 - try both, remember the one that answers
const PORTS = [47321, 47322];
let portIdx = 0;
async function hubFetch(path, wait) {
  for (let k = 0; k < PORTS.length; k++) {
    const i = (portIdx + k) % PORTS.length;
    const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), wait || 1200);
    try {
      const r = await fetch("http://127.0.0.1:" + PORTS[i] + "/" + path, { cache: "no-store", signal: ctl.signal });
      clearTimeout(tm); portIdx = i; return r;
    } catch (e) { clearTimeout(tm); }
  }
  throw new Error("TV Hub not reachable");
}

async function ask(path) {
  try {
    const r = await hubFetch(path);
    return r.status === 200 ? (await r.text()).trim() : "";
  } catch (e) { return ""; }
}

async function setFull(winId, want, focus) {
  try {
    const w = await chrome.windows.get(winId, { windowTypes: ["normal", "popup", "app"] });
    if (w.type !== "app" && w.type !== "popup") return false;       // never touches normal browser windows
    if (want && w.state !== "fullscreen") await chrome.windows.update(winId, focus ? { state: "fullscreen", focused: true } : { state: "fullscreen" });
    if (!want && w.state === "fullscreen") await chrome.windows.update(winId, { state: "maximized" });
    return true;
  } catch (e) { return false; }
}

// TV Hub updates itself without a reinstall: when a newer TV Mode is on disk, reload to pick it up
let verCheckedAt = 0;
async function checkVersion() {
  verCheckedAt = Date.now();
  try { const me = await ask("me"); if (me) await chrome.storage.local.set({ ownerName: me }); } catch (e) {}
  const v = await ask("extver");
  if (!v || !newer(v, chrome.runtime.getManifest().version)) return;
  try {
    const st = await chrome.storage.local.get("triedVer");
    if (st.triedVer === v) return;                 // already tried this one (e.g. TV Mode was loaded from another folder)
    await chrome.storage.local.set({ triedVer: v });
  } catch (e) { return; }
  chrome.runtime.reload();
}
function newer(a, b) {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d > 0; }
  return false;
}
checkVersion();
chrome.runtime.onStartup.addListener(checkVersion);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;
  if (Date.now() - verCheckedAt > 60000) checkVersion();
  if (msg.full) {
    // a page asks: am I one of TV Hub's apps, and should I be full screen?
    const winId = sender.tab ? sender.tab.windowId : -1;
    ask("wantfull?host=" + encodeURIComponent(msg.host || "")).then(async (a) => {
      if (a !== "1" && a !== "0" || winId < 0) { sendResponse({ tv: false }); return; }
      const ok = await setFull(winId, a === "1", false);
      if (ok && sender.tab) rememberTv(sender.tab.id);
      sendResponse({ tv: ok });
    });
    return true;
  }
  if (msg.moveTo && sender.tab) {
    // Fracture: put this app on the other monitor, full screen there
    const [x, y, w, h] = msg.moveTo, id = sender.tab.windowId;
    (async () => {
      try {
        await chrome.windows.update(id, { state: "normal" });
        await new Promise(r => setTimeout(r, 250));
        await chrome.windows.update(id, { left: x + 40, top: y + 40, width: Math.max(400, w - 80), height: Math.max(300, h - 80) });
        await new Promise(r => setTimeout(r, 300));
        await chrome.windows.update(id, { state: "fullscreen" });
      } catch (e) { }
    })();
    return;
  }
  if (msg.jarvisMsg) { ask("jarvismsg?n=" + encodeURIComponent(msg.jarvisMsg)).then((t) => sendResponse({ t })); return true; }
  if (typeof msg.p !== "string") return;
  // the pop-up's Close app on a window that isn't one of Fracture's tiles: close that window itself (Fracture closes its own apps)
  if (msg.p === "appclose" && sender.tab) { const tid = sender.tab.id; setTimeout(() => { try { chrome.tabs.remove(tid); } catch (e) { } }, 400); }
  const req = hubFetch(msg.p, msg.long ? 25000 : 0);
  if (msg.want) {
    req.then(r => (r.status === 200 ? r.text() : "")).then(t => sendResponse(t || "")).catch(() => sendResponse(""));
    return true;            // answer comes later
  }
  req.catch(() => {});
});

// a window that opens while TV Hub is launching an app goes full screen right away (before the page even loads)
chrome.windows.onCreated.addListener(async (w) => {
  if (w.type !== "app" && w.type !== "popup") return;
  if (await ask("wantfull?new=1") === "1") setFull(w.id, true, true);
}, { windowTypes: ["app", "popup"] });

// ---------------------------------------------------------------- pop-up blocker for Fracture's apps
// Ads that open new tabs / windows from an app (pop-ups, pop-unders) are closed straight away. Pages on the same
// site and sign-in windows (Google, Apple, Microsoft, PayPal...) are still allowed.
const tvTabs = new Set();
let tvLoaded = false;
async function loadTv() {
  if (tvLoaded) return; tvLoaded = true;
  try { const st = await chrome.storage.session.get("tvTabs"); for (const id of (st.tvTabs || [])) tvTabs.add(id); } catch (e) { }
}
function rememberTv(id) { loadTv().then(() => { if (!tvTabs.has(id)) { tvTabs.add(id); try { chrome.storage.session.set({ tvTabs: [...tvTabs] }); } catch (e) { } } }); }
chrome.tabs.onRemoved.addListener((id) => { if (tvTabs.delete(id)) { try { chrome.storage.session.set({ tvTabs: [...tvTabs] }); } catch (e) { } } });

const SIGNIN = /(^|\.)(accounts\.google\.com|appleid\.apple\.com|login\.microsoftonline\.com|login\.live\.com|facebook\.com|paypal\.com|amazon\.com|apple\.com)$/i;
function siteOf(u) {
  try { const h = new URL(u).hostname.toLowerCase().split("."); return h.length > 2 && /^(co|com|net|org|gov|ac)$/.test(h[h.length - 2]) ? h.slice(-3).join(".") : h.slice(-2).join("."); }
  catch (e) { return ""; }
}
chrome.tabs.onCreated.addListener(async (tab) => {
  await loadTv();
  if (tab.openerTabId == null || !tvTabs.has(tab.openerTabId)) return;
  let opener; try { opener = await chrome.tabs.get(tab.openerTabId); } catch (e) { return; }
  const home = siteOf(opener.url || "");
  let done = false;
  const check = async (last) => {
    if (done) return; let t;
    try { t = await chrome.tabs.get(tab.id); } catch (e) { done = true; return; }
    const u = t.pendingUrl || t.url || "";
    if (!/^https?:/i.test(u)) { if (!last) return; }
    else {
      let host = ""; try { host = new URL(u).hostname; } catch (e) { }
      if (siteOf(u) === home || SIGNIN.test(host)) { done = true; return; }     // allowed
    }
    done = true;
    try { await chrome.tabs.remove(tab.id); } catch (e) { }
    try { await chrome.windows.update(opener.windowId, { focused: true }); } catch (e) { }
    try { chrome.tabs.sendMessage(opener.id, { blocked: true }); } catch (e) { }
  };
  check(false); setTimeout(() => check(false), 250); setTimeout(() => check(false), 700); setTimeout(() => check(true), 1600);
});

// after an update, pages that are already open get the new TV Mode straight away (no reopening Spotify etc.)
chrome.runtime.onInstalled.addListener(async () => {
  try {
    const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
    for (const t of tabs) chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: ["content.js"] }).catch(() => {});
  } catch (e) { }
});

// ===== Email widget for Klyne: the signed-in Gmail's unread feed (read-only - it never opens, sends, marks or deletes anything)
const unx = (s) => (s || "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const tag = (x, t) => { const m = x.match(new RegExp("<" + t + "[^>]*>([\\s\\S]*?)</" + t + ">")); return m ? unx(m[1]).trim() : ""; };
async function gmailFeed(acct) {
  const tries = ["https://mail.google.com/mail/u/" + encodeURIComponent(acct) + "/feed/atom", "https://mail.google.com/mail/feed/atom?authuser=" + encodeURIComponent(acct)];
  for (let i = 0; i < 5; i++) tries.push("https://mail.google.com/mail/u/" + i + "/feed/atom");
  let sawLogin = false;
  for (const u of tries) {
    try {
      const r = await fetch(u, { credentials: "include", cache: "no-store" });
      if (r.status === 401 || r.status === 403) { sawLogin = true; continue; }
      const x = await r.text();
      if (!/<feed/.test(x)) { if (/accounts\.google\.com/.test(r.url)) sawLogin = true; continue; }
      if (tag(x, "title").toLowerCase().indexOf(acct.toLowerCase()) < 0) continue;      // a different signed-in account
      return x;
    } catch (e) { }
  }
  return sawLogin ? "LOGIN" : "";
}
async function gmailTick() {
  const acct = await ask("mailacct");
  if (!acct) return;
  const x = await gmailFeed(acct);
  if (!x) { try { await hubFetch("extlog?m=" + encodeURIComponent("email: Gmail feed not reachable for that account")); } catch (e) { } return; }
  if (x === "LOGIN") { try { await hubFetch("gmail?d=" + encodeURIComponent('"LOGIN"')); } catch (e) { } return; }
  const out = [];
  const now = new Date();
  for (const e of (x.match(/<entry>[\s\S]*?<\/entry>/g) || []).slice(0, 8)) {
    const iss = new Date(tag(e, "issued") || tag(e, "modified"));
    const today = iss.toDateString() === now.toDateString();
    const d = isNaN(iss) ? "" : (today ? iss.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : iss.toLocaleDateString("en-US", { month: "short", day: "numeric" }));
    out.push({ i: tag(e, "id").slice(-40), f: tag((e.match(/<author>[\s\S]*?<\/author>/) || [""])[0], "name").slice(0, 60), s: tag(e, "title").slice(0, 90), p: tag(e, "summary").slice(0, 110), d: d, u: 1 });
  }
  if (!out.length) out.push({ i: "none", f: "No new email", s: "You're all caught up", p: "", d: "", u: 0 });
  try { await hubFetch("gmail?d=" + encodeURIComponent(JSON.stringify(out)), 3000); await hubFetch("extlog?m=" + encodeURIComponent("email: " + out.length + " unread read from Gmail")); } catch (e) { }
}
try { chrome.alarms.create("klyne-gmail", { periodInMinutes: 3 }); chrome.alarms.onAlarm.addListener((a) => { if (a.name === "klyne-gmail") gmailTick(); }); } catch (e) { }
setTimeout(gmailTick, 5000);
