// TV Hub - TV Mode
// PS5-style navigation for websites: the D-pad / remote arrows move a highlight from movie to movie,
// the item under the highlight gets "hovered" (previews, cards light up), and OK / Cross opens it.
// Selecting a search box asks TV Hub to pop up its on-screen keyboard.
// Only active when the page fills the whole screen (TV Hub apps run fullscreen), so normal browsing is untouched.

// Fracture's app windows (Netflix, YouTube, Disney+...) look like TV apps: no scrollbars (scrolling still works)
(function () {
  try {
    const appWin = window.matchMedia && (matchMedia("(display-mode: standalone)").matches || matchMedia("(display-mode: minimal-ui)").matches);
    const stream = /(^|\.)(netflix|disneyplus|max|hbomax|peacocktv|paramountplus|hulu|primevideo|amazon|crunchyroll|tubitv|pluto|youtube|twitch|spotify|appletv|espn|starz)\./i.test(location.hostname + ".");
    if (!appWin && !stream) return;
    const css = "html::-webkit-scrollbar,body::-webkit-scrollbar,*::-webkit-scrollbar{width:0!important;height:0!important;display:none!important;background:transparent!important}" +
                "html,body{scrollbar-width:none!important;-ms-overflow-style:none!important}";
    const put = () => { if (document.getElementById("tvhub-noscroll")) return; const st = document.createElement("style"); st.id = "tvhub-noscroll"; st.textContent = css; (document.head || document.documentElement).appendChild(st); };
    put(); document.addEventListener("DOMContentLoaded", put);
  } catch (e) {}
})();

(() => {
  // one copy per version: after an update the new copy takes over and the old one goes quiet
  const VERKEY = '__tvHubTvMode_' + chrome.runtime.getManifest().version;
  if (window[VERKEY]) return;
  window[VERKEY] = true;
  const alive = () => { try { return !!(chrome.runtime && chrome.runtime.id); } catch (e) { return false; } };
  // an older copy left behind by an update can still draw its (now dead) Home / Close bar: only this version's bar may show
  try {
    const hideOld = () => { if (document.getElementById('tvhub-oldbar' + chrome.runtime.getManifest().version.replace(/\./g, ''))) return; const st = document.createElement('style'); st.id = 'tvhub-oldbar' + chrome.runtime.getManifest().version.replace(/\./g, '');
      st.textContent = '[data-tvhub="mousebar"]:not([data-tvhub-v="' + chrome.runtime.getManifest().version + '"]){display:none!important}'; (document.head || document.documentElement).appendChild(st); };
    hideOld(); document.addEventListener('DOMContentLoaded', hideOld);
  } catch (e) { }

  const SEL = [
    'a[href]', 'button', 'input:not([type="hidden"])', 'select', 'textarea', 'summary',
    '[tabindex]:not([tabindex="-1"])', '[role="button"]', '[role="link"]', '[role="tab"]',
    '[role="menuitem"]', '[role="option"]', '[role="checkbox"]', '[role="switch"]', '[role="gridcell"]',
    '[onclick]', '[contenteditable="true"]', 'iframe'
  ].join(',');
  // play buttons drawn as plain <div>s (common in video players): found by name, kept only if they're clickable
  const PLAY_SEL = '[class*="play" i],[id*="play" i],[aria-label*="play" i],[title*="play" i]';
  const PLAY_RX = /(^|[^a-z])play([^a-z]|$)|play[-_ ]?(btn|button|icon|pause)|big[-_]?play|vjs-big-play|plyr__control--overlaid|jw-icon-display/i;
  function labelOf(el) {
    const cls = typeof el.className === 'string' ? el.className : (el.className && el.className.baseVal) || '';
    return (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '') + ' ' + (el.id || '') + ' ' + cls;
  }
  function isPlayish(el) { return !!el && el.tagName !== 'A' && el.tagName !== 'IFRAME' && PLAY_RX.test(labelOf(el)) && !/playlist|player[-_ ]?\d|autoplay|display[-_]?mode|playback[-_]?rate|speed/i.test(labelOf(el)); }
  // menus at the top of a site (header / nav): no fake hover there, so dropdowns don't pop open as you pass by
  function inChrome(el) {
    for (let n = el, i = 0; n && n.nodeType === 1 && i < 14; n = n.parentElement || (n.getRootNode && n.getRootNode().host), i++) {
      const t = n.tagName, role = n.getAttribute('role');
      if (t === 'HEADER' || t === 'NAV' || role === 'navigation' || role === 'banner' || role === 'menubar') return true;
    }
    return false;
  }
  // embedded players (Crunchyroll and others put the player in an iframe): the D-pad moves into them and back out
  const IS_TOP = window === window.top;
  let entered = false, frameOff = { x: 0, y: 0, tw: 0, th: 0 }, lastDir = null;
  function bigFrame(q) { return q.width >= window.innerWidth * 0.3 && q.height >= window.innerHeight * 0.25; }
  const DIRS = { ArrowLeft: 'L', ArrowRight: 'R', ArrowUp: 'U', ArrowDown: 'D' };
  const ARROW_R = /next|right|forward|chevron.?right|arrow.?right|more titles|see more|show more|scroll.?right/i;     // Netflix: "See more titles"
  const ARROW_L = /prev|left|backward|chevron.?left|arrow.?left|previous titles|scroll.?left/i;

  let cur = null;                 // { els: [...], rep: element }
  let tvHubWin = false;           // TV Hub says this window is one of its apps
  let ring = null, ringOn = false, raf = 0;
  let lastKey = 0, lastInput = 0, mv = 0;
  let hosts = [], hostsAt = 0;

  const send = (p) => { try { chrome.runtime.sendMessage({ p }); } catch (e) { } };
  let ownerName = "";      // whose profile to pick ("Who's watching?") - the Fracture owner's name, set by Fracture
  try { chrome.storage.local.get("ownerName", (r) => { ownerName = (r && r.ownerName) || ""; }); } catch (e) { }
  if (IS_TOP) send('hello');

  // ===== Discord friends for Klyne: read HIS friends list off discord.com (only reads the page, never sends anything to Discord) =====
  if (IS_TOP && location.host === 'discord.com') {
    let triedAll = false;
    const readFriends = () => {
      try {
        if (/^\/login/.test(location.pathname)) { send('dfriends?d=' + encodeURIComponent('"LOGIN"')); return; }
        if (!/^\/channels\/@me\/?$/.test(location.pathname)) return;
        // the "All" tab, so offline friends are included too
        if (!triedAll) {
          const tabs = Array.from(document.querySelectorAll('[role="tab"], [class*="tabBar"] [class*="item"]'));
          const all = tabs.find(t => (t.textContent || '').trim() === 'All');
          if (all && all.getAttribute('aria-selected') !== 'true') { all.click(); triedAll = true; setTimeout(readFriends, 2500); return; }
          triedAll = true;
        }
        // direct-message channel ids by name (the left sidebar), so a click opens the right chat
        const dms = {};
        document.querySelectorAll('a[href^="/channels/@me/"]').forEach(l => {
          const m = l.getAttribute('href').match(/\/channels\/@me\/(\d+)/);
          const nm = ((l.getAttribute('aria-label') || l.textContent || '').split(/[,(]/)[0] || '').trim().toLowerCase();
          if (m && nm) dms[nm] = m[1];
        });
        // the list only draws the rows on screen, so scroll through it and collect every friend
        const list = document.querySelector('[class*="peopleList"]');
        if (!list) return;
        const seen = {}, out = [];
        const grab = () => {
          list.querySelectorAll('[class*="peopleListItem"]').forEach(row => {
            const idEl = row.querySelector('[data-list-item-id^="people___"]');
            const id = idEl ? idEl.getAttribute('data-list-item-id').split('___')[1] : '';
            const nameEl = row.querySelector('[data-username-with-effects]');
            const name = nameEl ? nameEl.getAttribute('data-username-with-effects') : ((row.innerText || '').split('\n')[0] || '').trim();
            if (!name || seen[id || name]) return;
            seen[id || name] = 1;
            let status = 'Offline';
            const lab = Array.from(row.querySelectorAll('[aria-label]')).map(e => e.getAttribute('aria-label')).find(x => /,\s*(Online|Idle|Do Not Disturb|Offline|Streaming|Invisible)\s*$/i.test(x || ''));
            if (lab) status = lab.split(',').pop().trim();
            const lines = (row.innerText || '').split('\n').map(x => x.trim()).filter(x => x && x.length < 80);
            const activity = lines.slice(1).find(x => !/^(online|idle|offline|do not disturb)$/i.test(x) && x !== name) || '';
            const img = row.querySelector('img[src*="cdn.discordapp.com/avatars"], img[src*="cdn.discordapp.com/embed/avatars"]');
            out.push({ i: id, n: name, s: status, a: activity.slice(0, 60), c: dms[name.toLowerCase()] || '', v: img ? img.src.split('?')[0] : '' });
          });
        };
        list.scrollTop = 0;
        let steps = 0;
        const step = () => {
          grab();
          if (steps++ < 60 && list.scrollTop + list.clientHeight < list.scrollHeight - 4) { list.scrollTop += Math.max(200, list.clientHeight - 80); setTimeout(step, 350); return; }
          list.scrollTop = 0;
          if (out.length) send('dfriends?d=' + encodeURIComponent(JSON.stringify(out.slice(0, 300))));
        };
        setTimeout(step, 300);
      } catch (e) { }
    };
    setTimeout(readFriends, 8000);
    setInterval(() => {
      // after a TV Mode update this old copy is cut off: reload the page so the new one takes over
      let alive = false; try { alive = !!(chrome.runtime && chrome.runtime.id); } catch (e) { }
      if (!alive) { location.reload(); return; }
      triedAll = false; readFriends();
    }, 60000);     // live: a friend you remove is gone on the next read     // live: a friend you remove is gone on the next read
  }


  // ===== Email widget for Klyne: reads the top of HIS Gmail inbox (sender, subject, date, unread). Read-only: never clicks, sends, marks or deletes anything =====
  if (IS_TOP && location.host === 'accounts.google.com' && /mail\.google\.com/.test(location.href)) {
    setTimeout(() => send('gmail?d=' + encodeURIComponent('"LOGIN"')), 4000);     // Gmail wants a sign-in: tell Klyne (nothing on this page is read)
  }
  if (IS_TOP && location.host === 'mail.google.com') {
    const readMail = () => {
      try {
        const rows = Array.from(document.querySelectorAll('tr.zA')).slice(0, 15);
        if (!rows.length) return;
        const out = rows.map(r => {
          const who = r.querySelector('.yW [email], .yW [name], .yP, .zF');
          const from = who ? (who.getAttribute('name') || who.textContent || who.getAttribute('email') || '') : '';
          const subj = r.querySelector('.bog'); const snip = r.querySelector('.y2'); const dt = r.querySelector('td.xW span, .xW span');
          const tid = r.querySelector('[data-thread-id]') || r.querySelector('[data-legacy-thread-id]');
          return {
            i: tid ? (tid.getAttribute('data-thread-id') || tid.getAttribute('data-legacy-thread-id')) : ((subj ? subj.textContent : '') + from).slice(0, 80),
            f: from.trim().slice(0, 60), s: (subj ? subj.textContent : '').trim().slice(0, 140),
            p: (snip ? snip.textContent : '').replace(/^\s*[-\u2013]\s*/, '').trim().slice(0, 220),
            d: (dt ? (dt.textContent || '') : '').trim().slice(0, 24), u: r.classList.contains('zE') ? 1 : 0
          };
        });
        send('gmail?d=' + encodeURIComponent(JSON.stringify(out)));
      } catch (e) { }
    };
    setTimeout(readMail, 7000);
    setInterval(() => {
      let alive = false; try { alive = !!(chrome.runtime && chrome.runtime.id); } catch (e) { }
      if (!alive) { location.reload(); return; }
      readMail();
    }, 60000);
  }

  // no mouse pointer while you use the D-pad (comes back the moment a real mouse moves)
  const noCursor = document.createElement('style');
  noCursor.textContent = '*,*::before,*::after{cursor:none!important}';
  function cursorOff(on) {
    if (on) { if (!noCursor.isConnected && tvWindow()) (document.head || document.documentElement).appendChild(noCursor); }
    else if (noCursor.isConnected) noCursor.remove();
  }

  const noOutline = document.createElement('style');
  noOutline.textContent = ':focus:not(input):not(textarea):not([contenteditable]),:focus-visible:not(input):not(textarea):not([contenteditable]){outline:none!important}';
  function syncOutlineStyle() {
    const want = tvHubWin || (Math.abs(window.outerWidth - screen.width) <= 4 && Math.abs(window.outerHeight - screen.height) <= 4);
    if (want && !noOutline.isConnected) (document.head || document.documentElement).appendChild(noOutline);
    else if (!want && noOutline.isConnected) noOutline.remove();
  }
  syncOutlineStyle();
  window.addEventListener('resize', syncOutlineStyle);

  const W = () => window.innerWidth, H = () => window.innerHeight;
  // YouTube is a page full of things to browse around a playing video: the D-pad always moves the highlight there
  // (no skipping through the video by accident). Seeking still works in YouTube's own fullscreen player.
  const NAV_ONLY = /(^|\.)youtube\.com$/i.test(location.hostname);

  function tvWindow() {
    if (!IS_TOP) return entered;
    if (tvHubWin || document.fullscreenElement) return true;
    return Math.abs(window.outerWidth - screen.width) <= 4 && Math.abs(window.outerHeight - screen.height) <= 4;
  }

  function deepActive() {
    let a = document.activeElement;
    while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
    return a;
  }

  function isTextInput(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.isContentEditable || el.tagName === 'TEXTAREA') return true;
    if (el.tagName !== 'INPUT') return false;
    const t = (el.getAttribute('type') || 'text').toLowerCase();
    return ['text', 'search', 'email', 'url', 'tel', 'password', 'number'].includes(t);
  }

  // is a an ancestor of b (crossing shadow DOM boundaries)?
  function composedContains(a, b) {
    let n = b;
    while (n) { if (n === a) return true; n = n.parentNode || n.host; }
    return false;
  }

  function shown(el) {
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
    // cards past the edge of a row are often marked hidden (Disney+, Max...): still reachable - the row slides to them
    if (el.getAttribute('aria-hidden') === 'true' && !realScrollerX(el)) return false;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || parseFloat(cs.opacity) < 0.05) return false;
    return true;
  }

  // every candidate element, including ones inside shadow DOM (Disney+ etc.)
  function allCandidates() {
    const out = Array.from(document.querySelectorAll(SEL));
    const now = Date.now();
    if (now - hostsAt > 3000) {
      hostsAt = now; hosts = [];
      const scan = (root) => { for (const el of root.querySelectorAll('*')) if (el.shadowRoot) { hosts.push(el.shadowRoot); scan(el.shadowRoot); } };
      try { scan(document); } catch (e) { }
    }
    for (const r of hosts) { try { for (const el of r.querySelectorAll(SEL)) out.push(el); } catch (e) { } }
    try {
      const have = new Set(out); let n = 0;
      for (const el of document.querySelectorAll(PLAY_SEL)) {
        if (have.has(el) || n > 60 || !isPlayish(el)) continue;
        if (el.closest(SEL)) continue;          // inside something clickable already
        if (getComputedStyle(el).cursor !== 'pointer' && !el.getAttribute('aria-label')) continue;
        out.push(el); n++;
      }
    } catch (e) { }
    return out;
  }

  function rectOfEls(els) {
    let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
    for (const e of els) {
      if (!e.isConnected) continue;
      const q = e.getBoundingClientRect();
      if (q.width < 2 || q.height < 2) continue;
      l = Math.min(l, q.left); t = Math.min(t, q.top); r = Math.max(r, q.right); b = Math.max(b, q.bottom);
    }
    if (l === Infinity) return null;
    return { left: l, top: t, right: r, bottom: b, width: r - l, height: b - t };
  }

  // YouTube: no ads on the home screen and beside videos (sponsored cards, banners, ad panels), and a video ad's
  // Skip button is pressed as soon as YouTube shows it.
  if (NAV_ONLY && IS_TOP) {
    try {
      const st = document.createElement('style');
      st.textContent = 'ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer, ytd-rich-item-renderer:has(ytd-ad-slot-renderer), ytd-rich-item-renderer:has(ytd-in-feed-ad-layout-renderer), ytd-promoted-sparkles-web-renderer, ytd-promoted-video-renderer, ytd-display-ad-renderer, ytd-banner-promo-renderer, #masthead-ad, ytd-statement-banner-renderer, ytd-rich-section-renderer:has(ytd-statement-banner-renderer), ytd-rich-section-renderer:has(ytd-ad-slot-renderer), #player-ads, ytd-companion-slot-renderer, ytd-action-companion-ad-renderer, ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-ads"], ytd-search-pyv-renderer, .ytd-merch-shelf-renderer, ytd-merch-shelf-renderer { display: none !important; }';
      (document.head || document.documentElement).appendChild(st);
    } catch (e) { }
    setInterval(() => {
      try {
        const b = document.querySelector('.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern, button[id^="skip-button"]');
        if (b && b.offsetParent !== null) b.click();
      } catch (e) { }
    }, 700);
  }
  // YouTube: a video card is ONE stop (thumbnail + title). The channel name, profile picture, the ⋮ menu and the
  // hover buttons inside a card are skipped - landing on them made the highlight jump around inside the card.
  const YT_CARD = 'ytd-rich-item-renderer, ytd-video-renderer, ytd-compact-video-renderer, ytd-grid-video-renderer, yt-lockup-view-model, ytd-rich-grid-media, ytd-playlist-video-renderer, ytd-reel-item-renderer, ytm-shorts-lockup-view-model, ytd-playlist-panel-video-renderer';
  const YT_SKIP = '#avatar-link, #avatar, yt-avatar-shape, yt-decorated-avatar-view-model, .yt-lockup-metadata-view-model__avatar, ytd-channel-name, #channel-name, #channel-info, yt-content-metadata-view-model, ytd-menu-renderer, #menu, .yt-lockup-metadata-view-model__menu-button, ytd-thumbnail-overlay-toggle-button-renderer, #hover-overlays, ytd-badge-supported-renderer';
  function ytSkip(el) {
    if (!NAV_ONLY) return false;
    if (!el.closest || !el.closest(YT_CARD)) return false;
    if (el.closest(YT_SKIP)) return true;
    const href = (el.getAttribute && el.getAttribute('href')) || '';
    return /^\/(@|channel\/|c\/|user\/)/.test(href) || /youtube\.com\/(@|channel\/)/.test(href);
  }
  // Candidates grouped so a video's thumbnail + title (same link) count as ONE item, like on a console.
  function collect() {
    const w = W(), h = H(), area = w * h;
    const groups = [], byHref = new Map();
    for (const el of allCandidates()) {
      if (el === ring) continue;
      if (ytSkip(el)) continue;
      const q = el.getBoundingClientRect();
      if (q.width < 8 || q.height < 8) continue;
      if (q.bottom < -h * 1.5 || q.top > h * 2.5 || q.right < -w || q.left > w * 2) continue;
      if (el.tagName === 'IFRAME') { if (!bigFrame(q) || Math.max(0, Math.min(q.right, w) - Math.max(q.left, 0)) * Math.max(0, Math.min(q.bottom, h) - Math.max(q.top, 0)) > area * 0.95) continue; }
      else if (q.width * q.height > area * 0.6) continue;
      if (!shown(el)) continue;
      const href = el.tagName === 'A' ? el.href : null;
      if (href) {
        const list = byHref.get(href);
        let merged = false;
        if (list) for (const g of list) {
          const r = g.r;
          if (q.left < r.right + 40 && q.right > r.left - 40 && q.top < r.bottom + 40 && q.bottom > r.top - 40 && closeKin(g.rep, el)) {
            g.els.push(el);
            g.r = { left: Math.min(r.left, q.left), top: Math.min(r.top, q.top), right: Math.max(r.right, q.right), bottom: Math.max(r.bottom, q.bottom) };
            if (q.width * q.height > g.area) { g.rep = el; g.area = q.width * q.height; }
            merged = true; break;
          }
        }
        if (merged) continue;
        const g = { els: [el], rep: el, area: q.width * q.height, r: { left: q.left, top: q.top, right: q.right, bottom: q.bottom } };
        groups.push(g);
        if (list) list.push(g); else byHref.set(href, [g]);
      } else {
        groups.push({ els: [el], rep: el, area: q.width * q.height, r: { left: q.left, top: q.top, right: q.right, bottom: q.bottom } });
      }
    }
    for (const g of groups) { g.r.width = g.r.right - g.r.left; g.r.height = g.r.bottom - g.r.top; }
    // a clickable wrapper around a link of the same size is the same item: keep just one
    const owner = new Map();
    for (const g of groups) for (const e of g.els) owner.set(e, g);
    for (const g of groups) {
      let p = g.rep.parentElement, depth = 0;
      while (p && depth < 6) {
        const og = owner.get(p);
        if (og && og !== g && g.r.width * g.r.height > og.r.width * og.r.height * 0.6) og.drop = true;
        p = p.parentElement; depth++;
      }
    }
    return groups.filter(g => !g.drop);
  }

  function hasPic(el) {
    try { if (el.querySelector('img,picture,video,svg image,canvas')) return true; for (const n of [el, ...el.querySelectorAll('*')].slice(0, 25)) { const bg = getComputedStyle(n).backgroundImage; if (bg && bg !== 'none' && /url\(/.test(bg)) return true; } } catch (e) { }
    return false;
  }
  // a thumbnail + its title (one picture, one text) are one item; two pictures (Netflix profiles) are two
  function closeKin(a, b) {
    let p = a, kin = false; for (let i = 0; i < 6 && p; i++, p = p.parentElement) if (p.contains(b)) { kin = true; break; }
    if (!kin) return false;
    if (a.contains(b) || b.contains(a)) return true;
    return !(hasPic(a) && hasPic(b));
  }

  function overlap(a1, a2, b1, b2) { return Math.min(a2, b2) - Math.max(a1, b1); }

  function insideFrac(c, r) {
    const w = overlap(c.left, c.right, r.left, r.right), h = overlap(c.top, c.bottom, r.top, r.bottom);
    if (w <= 0 || h <= 0) return 0;
    return (w * h) / Math.max(1, c.width * c.height);
  }

  function score(c, r, dir) {
    const ccx = (c.left + c.right) / 2, ccy = (c.top + c.bottom) / 2, rcx = (r.left + r.right) / 2, rcy = (r.top + r.bottom) / 2;
    let major, minor, orth;
    if (dir === 'R' || dir === 'L') {
      if (dir === 'R' && !(ccx > rcx + 2 && c.left > r.left + 2)) return Infinity;
      if (dir === 'L' && !(ccx < rcx - 2 && c.right < r.right - 2)) return Infinity;
      major = dir === 'R' ? Math.max(0, c.left - r.right) : Math.max(0, r.left - c.right);
      const vov = overlap(r.top, r.bottom, c.top, c.bottom);
      if (vov < Math.min(r.bottom - r.top, c.bottom - c.top) * 0.25) return Infinity;   // left / right never leaves this row (like a PS5)
      minor = 0;
      orth = Math.abs(ccy - rcy);
    } else {
      if (dir === 'D' && !(ccy > rcy + 2 && c.top > r.top + 2)) return Infinity;
      if (dir === 'U' && !(ccy < rcy - 2 && c.bottom < r.bottom - 2)) return Infinity;
      major = dir === 'D' ? Math.max(0, c.top - r.bottom) : Math.max(0, r.top - c.bottom);
      minor = overlap(r.left, r.right, c.left, c.right) > 0 ? 0 : Math.min(Math.abs(c.left - r.right), Math.abs(r.left - c.right));
      orth = Math.abs(ccx - rcx);
    }
    return major + minor * 3 + orth * 0.3;
  }

  // is the item actually visible (not covered by a menu, popup or overlay)?
  function occludeOk(g) {
    const r = g.r, w = W(), h = H();
    const x = Math.min(w - 2, Math.max(1, (Math.max(r.left, 0) + Math.min(r.right, w)) / 2));
    const y = Math.min(h - 2, Math.max(1, (Math.max(r.top, 0) + Math.min(r.bottom, h)) / 2));
    let hit = document.elementFromPoint(x, y);
    while (hit && hit.shadowRoot) { const d = hit.shadowRoot.elementFromPoint(x, y); if (!d || d === hit) break; hit = d; }
    if (!hit) return true;
    for (const e of g.els) if (e === hit || composedContains(e, hit) || composedContains(hit, e)) return true;
    if (cur && cur.rep && cur.rep.isConnected) {          // covered by the highlighted card's own hover preview: that's fine
      let a = cur.rep; for (let i = 0; i < 5 && a; i++) a = a.parentElement;
      if (a && composedContains(a, hit)) return true;
    }
    return false;
  }

  function onScreen(r) { return r && r.right > 0 && r.left < W() && r.bottom > 0 && r.top < H(); }

  function mouseOpts(el) {
    const q = el.getBoundingClientRect();
    return { bubbles: true, cancelable: true, composed: true, view: window, clientX: q.left + q.width / 2, clientY: q.top + q.height / 2, button: 0 };
  }

  // fake the mouse resting on the item, so cards expand / previews play like on a console
  function hover(el, on) {
    try {
      const o = mouseOpts(el), po = Object.assign({ pointerType: 'mouse', isPrimary: true, pointerId: 1 }, o);
      const nb = (x) => Object.assign({}, x, { bubbles: false });
      const chain = [];
      for (let n = el, i = 0; n && n.nodeType === 1 && i < 5; n = n.parentElement, i++) chain.push(n);
      if (on) {
        el.dispatchEvent(new PointerEvent('pointerover', po));
        el.dispatchEvent(new MouseEvent('mouseover', o));
        for (const n of chain) { n.dispatchEvent(new PointerEvent('pointerenter', nb(po))); n.dispatchEvent(new MouseEvent('mouseenter', nb(o))); }
        el.dispatchEvent(new PointerEvent('pointermove', po));
        el.dispatchEvent(new MouseEvent('mousemove', o));
      } else {
        el.dispatchEvent(new PointerEvent('pointerout', po));
        el.dispatchEvent(new MouseEvent('mouseout', o));
        for (const n of chain) { n.dispatchEvent(new PointerEvent('pointerleave', nb(po))); n.dispatchEvent(new MouseEvent('mouseleave', nb(o))); }
      }
    } catch (e) { }
  }

  function activate(el) {
    if (!el) return;
    if (el.tagName === 'IFRAME') { enterFrame(el, null); return; }
    if (isTextInput(el)) { try { el.focus(); el.click(); } catch (e) { } return; }    // opens TV Hub's keyboard
    const native = /^(A|BUTTON|INPUT|SUMMARY|SELECT|LABEL)$/.test(el.tagName);
    if (!native) {
      try {
        const o = mouseOpts(el), po = Object.assign({ pointerType: 'mouse', isPrimary: true, pointerId: 1 }, o);
        el.dispatchEvent(new PointerEvent('pointerdown', po)); el.dispatchEvent(new MouseEvent('mousedown', o));
        el.dispatchEvent(new PointerEvent('pointerup', po)); el.dispatchEvent(new MouseEvent('mouseup', o));
      } catch (e) { }
    }
    try { el.click(); } catch (e) { }
  }

  // carousels that don't scroll on their own (Netflix etc.): press their arrow button
  function clickArrow(dir, r) {
    const rx = dir === 'R' ? ARROW_R : ARROW_L;
    let best = null, bd = Infinity;
    const list = document.querySelectorAll('button, [role="button"], [aria-label], [class*="arrow" i], [class*="next" i], [class*="prev" i], [class*="chevron" i], [class*="handle" i], [data-t*="arrow" i], [data-t*="next" i], [data-t*="prev" i], [data-testid*="arrow" i]');
    for (const el of list) {
      const cls = typeof el.className === 'string' ? el.className : (el.className && el.className.baseVal) || '';
      const label = (el.getAttribute('aria-label') || '') + ' ' + cls + ' ' + (el.getAttribute('title') || '') + ' ' + (el.getAttribute('data-t') || '') + ' ' + (el.getAttribute('data-testid') || '') + ' ' + (el.getAttribute('data-qa') || '');
      if (!rx.test(label)) continue;
      const q = el.getBoundingClientRect();
      if (q.width < 8 || q.height < 8 || q.width > 400) continue;
      if (overlap(q.top, q.bottom, r.top, r.bottom) <= 0) continue;
      if (dir === 'R' ? q.left < r.left : q.right > r.right) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const d = Math.abs((q.top + q.bottom) / 2 - (r.top + r.bottom) / 2) + Math.abs(dir === 'R' ? q.left - r.right : r.left - q.right) * 0.2;
      if (d < bd) { bd = d; best = el; }
    }
    if (!best) return false;
    activate(best);
    return true;
  }

  // ------------------------------------------------------------------ smooth motion (console feel)
  // One animation loop glides the page and the rows toward where they need to be. New presses just move the
  // target, so holding the D-pad gives one continuous smooth motion instead of stop-start jerks.
  const anims = new Map();
  let animRaf = 0, animLast = 0;
  function getPos(sc) { return sc === window ? { x: window.scrollX, y: window.scrollY } : { x: sc.scrollLeft, y: sc.scrollTop }; }
  function setPos(sc, x, y) { try { (sc === window ? window : sc).scrollTo({ left: x, top: y, behavior: 'instant' }); } catch (e) { } }
  function maxPos(sc) {
    if (sc === window) { const d = document.scrollingElement || document.documentElement; return { x: d.scrollWidth - window.innerWidth, y: d.scrollHeight - window.innerHeight }; }
    return { x: sc.scrollWidth - sc.clientWidth, y: sc.scrollHeight - sc.clientHeight };
  }
  function pendingShift(sc) {           // how far a scroller still has to travel
    const a = anims.get(sc); if (!a) return { x: 0, y: 0 };
    const p = getPos(sc); return { x: a.tx - p.x, y: a.ty - p.y };
  }
  function glide(sc, dx, dy) {
    let a = anims.get(sc);
    if (!a) {
      const p = getPos(sc);
      a = { x: p.x, y: p.y, tx: p.x, ty: p.y, snap: null };
      if (sc !== window) { a.snap = sc.style.scrollSnapType; sc.style.scrollSnapType = 'none'; }   // snapping would fight the glide
      anims.set(sc, a);
    }
    const m = maxPos(sc);
    a.tx = Math.max(0, Math.min(Math.max(0, m.x), a.tx + dx));
    a.ty = Math.max(0, Math.min(Math.max(0, m.y), a.ty + dy));
    if (!animRaf) { animLast = performance.now(); animRaf = requestAnimationFrame(animStep); }
  }
  function animStep(t) {
    animRaf = 0;
    const dt = Math.min(50, Math.max(1, t - animLast)); animLast = t;
    const k = 1 - Math.exp(-dt / 70);
    for (const [sc, a] of Array.from(anims)) {
      a.x += (a.tx - a.x) * k; a.y += (a.ty - a.y) * k;
      const done = Math.abs(a.tx - a.x) < 0.5 && Math.abs(a.ty - a.y) < 0.5;
      if (done) { a.x = a.tx; a.y = a.ty; }
      setPos(sc, a.x, a.y);
      if (done) { if (sc !== window && a.snap !== null) sc.style.scrollSnapType = a.snap; anims.delete(sc); }
    }
    if (anims.size) animRaf = requestAnimationFrame(animStep);
  }
  function parentOf(n) { return n.parentElement || (n.getRootNode && n.getRootNode().host) || null; }
  // a row that really scrolls sideways (overflow auto / scroll) - Disney+ style; not rows that page with arrows (Netflix)
  // Only on Disney+: everywhere else the original behaviour stays (cards get real focus, no extra style checks per press = no lag)
  const SLIDE_SITE = /(^|\.)disneyplus\.com$/.test(location.hostname);
  function realScrollerX(el) {
    if (!SLIDE_SITE) return null;
    for (let n = parentOf(el), i = 0; n && n !== document.body && n !== document.documentElement && i < 40; n = parentOf(n), i++) {
      const cs = getComputedStyle(n);
      if (/(auto|scroll)/.test(cs.overflowX) && n.scrollWidth > n.clientWidth + 4) return n;
    }
    return null;
  }
  function findScroller(el, axis) {
    for (let n = parentOf(el), i = 0; n && n !== document.body && n !== document.documentElement && i < 40; n = parentOf(n), i++) {
      const cs = getComputedStyle(n);
      if (axis === 'x' && /(auto|scroll)/.test(cs.overflowX) && n.scrollWidth > n.clientWidth + 4) return n;
      if (axis === 'x' && cs.overflowX === 'hidden' && n.scrollWidth > n.clientWidth + 40 && n.clientWidth > W() * 0.4 && n.clientHeight < H() * 0.8) return n;
      if (axis === 'y' && /(auto|scroll)/.test(cs.overflowY) && n.scrollHeight > n.clientHeight + 4) return n;
    }
    return null;
  }
  // bring an item into view smoothly: rows slide sideways, the page glides up / down to center it
  function reveal(g) {
    const r0 = rectOfEls(g.els) || g.r, w = W(), h = H();
    const sx = findScroller(g.rep, 'x');
    if (sx) {
      const ps = pendingShift(sx), sr = sx.getBoundingClientRect();
      const L = Math.max(sr.left, 0) + w * 0.04, R = Math.min(sr.right, w) - w * 0.04;
      const left = r0.left - ps.x, right = r0.right - ps.x;
      const dx = left < L ? left - L : right > R ? right - R : 0;
      if (dx) glide(sx, dx, 0);
    }
    const sy = findScroller(g.rep, 'y') || window;
    const py = pendingShift(sy).y, my = Math.max(60, h * 0.12);
    const top = r0.top - py, bottom = r0.bottom - py, ht = bottom - top;
    if (top < my || bottom > h - my) glide(sy, 0, ht > h * 0.7 ? top - my : top + ht / 2 - h / 2);
  }

  function scrollPage(dir) {
    const amt = H() * 0.6;
    glide(window, 0, dir === 'D' ? amt : dir === 'U' ? -amt : 0);
  }

  function select(g, noEnter) {
    const prev = cur;
    cur = { els: g.els, rep: g.rep };
    if (prev && prev.rep !== g.rep) hover(prev.rep, false);
    if (g.rep.tagName === 'IFRAME') {
      reveal(g);
      if (noEnter) { showRing(); return; }
      setTimeout(() => { if (cur && cur.rep === g.rep) enterFrame(g.rep, lastDir); }, 120);   // after the page has glided to it
      showRing();
      return;
    }
    const ae = deepActive();
    if (isTextInput(ae) && ae !== g.rep) { try { ae.blur(); } catch (e) { } }   // leaving a search box closes the keyboard
    // cards a site doesn't make focusable (tabindex -1 in a sliding row) aren't focused: the site's own "jump the row" code stays out of it
    // cards in a sliding row (Disney+) aren't focused: the site's own focus code would jump the row a page and lose the highlight
    const slider = isTextInput(g.rep) ? null : realScrollerX(g.rep);
    if (slider) { const fa = deepActive(); if (fa && fa !== document.body && slider.contains(fa)) { try { fa.blur(); } catch (e) { } } }
    else { try { g.rep.focus({ preventScroll: true }); } catch (e) { } }
    reveal(g);
    // previews start when you stop on an item (not on every item you fly past while holding the D-pad)
    clearTimeout(hoverOnTimer);
    const target = g.rep;
    if (!inChrome(target)) hoverOnTimer = setTimeout(() => { if (cur && cur.rep === target) hover(target, true); }, NAV_ONLY ? 900 : 260);
    showRing();
    reportHover();
  }

  // tell TV Hub where the highlighted item is, so it rests the (hidden) mouse pointer on it: real hover, like a console
  let hoverTimer = 0, hoverOnTimer = 0;
  function reportHover() {
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      if (!cur || !cur.rep.isConnected || !tvWindow()) return;
      if (inChrome(cur.rep)) { send('hover?fx=0.9990&fy=0.9990'); return; }     // pointer out of the way: menus stay shut
      const r = rectOfEls(cur.els);
      if (!r || !onScreen(r)) return;
      let cx = Math.min(W() - 2, Math.max(1, (Math.max(r.left, 0) + Math.min(r.right, W())) / 2));
      let cy = Math.min(H() - 2, Math.max(1, (Math.max(r.top, 0) + Math.min(r.bottom, H())) / 2));
      let tw = W(), th = H();
      if (!IS_TOP) { if (!frameOff.tw) return; cx += frameOff.x; cy += frameOff.y; tw = frameOff.tw; th = frameOff.th; }
      send('hover?fx=' + (cx / tw).toFixed(4) + '&fy=' + (cy / th).toFixed(4));
    }, 380);
  }

  let navTimer = 0;
  let paging = null;          // { dir, band, seen, tries, until } while a row is sliding to its next page

  // the row's place on the PAGE (the page may glide up / down while the row slides)
  function inBand(r, band) {
    const dy = window.scrollY - band.sy;
    const ov = overlap(r.top, r.bottom, band.top - dy, band.bottom - dy);
    return ov > Math.min(r.bottom - r.top, band.bottom - band.top) * 0.5;
  }
  function fullyOn(r) { const w = W(), h = H(); return r.left >= -2 && r.right <= w + 2 && r.top >= -2 && r.bottom <= h + 2; }

  function pageRow(dir, r, groups) {
    const band = { top: r.top, bottom: r.bottom, sy: window.scrollY };
    const seen = new Set();
    for (const g of groups) if (inBand(g.r, band) && fullyOn(g.r)) { seen.add(g.rep); if (g.rep.tagName === 'A') seen.add(g.rep.href); }
    if (!clickArrow(dir, r)) return false;
    paging = { dir, band, seen, tries: 0, until: Date.now() + 2200, lastEl: null, lastPos: 0 };
    navTimer = setTimeout(afterPage, 250);
    return true;
  }

  function afterPage() {
    navTimer = 0;
    const pg = paging; if (!pg) return;
    const groups = collect();
    let best = null;
    for (const g of groups) {
      if (!inBand(g.r, pg.band) || !fullyOn(g.r)) continue;
      if (pg.seen.has(g.rep) || (g.rep.tagName === 'A' && pg.seen.has(g.rep.href))) continue;     // already on screen before the row moved
      if (!occludeOk(g)) continue;
      if (!best || (pg.dir === 'R' ? g.r.left < best.r.left : g.r.right > best.r.right)) best = g;
    }
    // still sliding (or nothing new yet): look again shortly - only land once the row has stopped moving
    const pos = best ? Math.round(best.r.left) : null;
    const settled = best && pg.lastEl === best.rep && Math.abs(pg.lastPos - pos) <= 1 && !anims.size;
    if (best) { pg.lastEl = best.rep; pg.lastPos = pos; }
    if (!settled && ++pg.tries < 14 && Date.now() < pg.until) { navTimer = setTimeout(afterPage, 110); return; }
    paging = null;
    if (best) { select(best); return; }
    navigate(pg.dir, true);
  }

  function navigate(dir, retried) {
    if (paging && !retried) {
      if (Date.now() < paging.until && (dir === paging.dir)) return;      // the row is still sliding: one page per press, no flying past titles
      if (navTimer) { clearTimeout(navTimer); navTimer = 0; }
      paging = null;
    }
    if (!retried && navTimer) { clearTimeout(navTimer); navTimer = 0; }   // a new press cancels an old retry (no jumping back)
    lastDir = dir;
    if (cur && !cur.rep.isConnected) relocate();
    const groups = collect();
    const w = W(), h = H();
    const r = cur && cur.rep.isConnected ? rectOfEls(cur.els) : null;
    if (!r) {   // first press: start near the top-left of what's on screen
      let best = null, bs = Infinity;
      for (const g of groups) {
        if (!onScreen(g.r)) continue;
        const d = Math.hypot((g.r.left + g.r.right) / 2 - w * 0.35, (g.r.top + g.r.bottom) / 2 - h * 0.4) * (isPlayish(g.rep) && g.r.top > h * 0.1 ? 0.25 : 1);
        if (d < bs && occludeOk(g)) { bs = d; best = g; }
      }
      if (best) select(best); else scrollPage(dir);
      return;
    }
    const scored = [];
    for (const g of groups) {
      if (g.rep === cur.rep) continue;
      if (insideFrac(g.r, r) > 0.6) continue;
      let s = score(g.r, r, dir);
      if (s < Infinity && isPlayish(g.rep) && (dir === 'U' || dir === 'D')) s = s * 0.5 - 40;     // the play button comes first, never skipped
      if (s < Infinity) scored.push([s, g]);
    }
    scored.sort((a, b) => a[0] - b[0]);
    if (!IS_TOP && !scored.length && !((dir === 'L' || dir === 'R') && !retried && pageRow(dir, r, groups))) { exitFrame(dir); return; }
    for (let i = 0; i < Math.min(scored.length, 8); i++) {
      const g = scored[i][1];
      const full = g.r.left >= -2 && g.r.right <= w + 2 && g.r.top >= -2 && g.r.bottom <= h + 2;
      if (full) { if (occludeOk(g)) { select(g); return; } continue; }
      // the row can slide (a real scroll strip): glide it one card, smoothly - never a whole-page jump
      if ((dir === 'L' || dir === 'R') && realScrollerX(g.rep)) { select(g); return; }
      if ((dir === 'L' || dir === 'R') && !retried && pageRow(dir, r, groups)) return;
      if ((dir === 'L' || dir === 'R') && !onScreen(g.r) && !findScroller(g.rep, 'x')) return;   // hidden past the edge, nothing to bring it in: stay put
      select(g); return;
    }
    if (scored.length) { select(scored[0][1]); return; }
    if ((dir === 'L' || dir === 'R') && !retried && pageRow(dir, r, groups)) return;
    if (dir === 'U' || dir === 'D') { scrollPage(dir); if (!retried) navTimer = setTimeout(() => navigate(dir, true), 380); }
  }

  // ------------------------------------------------------------------ the highlight
  function ensureRing() {
    if (ring && ring.isConnected) return;
    ring = document.createElement('div');
    ring.setAttribute('data-tvhub', 'ring');
    ring.style.cssText = [
      'position:fixed', 'left:0', 'top:0', 'width:0', 'height:0', 'pointer-events:none', 'z-index:2147483647',
      'box-sizing:border-box', 'border:2.5px solid rgba(255,255,255,.85)', 'border-radius:14px', 'opacity:0',
      'box-shadow:0 0 0 1px rgba(0,0,0,.35),0 0 16px 2px rgba(255,255,255,.16)',
      'transition:opacity .15s', 'will-change:transform,width,height'
    ].join(';');
    document.documentElement.appendChild(ring);
    applyAccent(); fetchAccent();
  }

  // the highlight takes TV Hub's theme colour (asked once a page, and again when you come back to it)
  let accent = null, accentAt = 0;
  function applyAccent() {
    if (!ring || !accent) return;
    const [a1, a2] = accent;
    ring.style.borderColor = 'rgba(255,255,255,.85)';
    ring.style.boxShadow = '0 0 0 1px rgba(0,0,0,.35),0 0 16px 2px ' + a1 + '40';
  }
  async function fetchAccent() {
    if (Date.now() - accentAt < 20000) return;
    accentAt = Date.now();
    const r = await hubAsk('accent');
    if (typeof r === 'string' && /^#[0-9a-f]{6},#[0-9a-f]{6}$/i.test(r.trim())) { accent = r.trim().split(','); applyAccent(); }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { accentAt = 0; fetchAccent(); } });

  let rp = null, ringLast = 0;          // where the highlight is drawn right now
  let lastR = null, lastRAt = 0;        // where the highlighted item last was (sites like Netflix rebuild their rows)

  // the highlighted item was swapped for a fresh copy by the site: stay on whatever is now in the same spot
  function relocate() {
    if (!lastR || Date.now() - lastRAt > 15000) return false;
    const cx = (lastR.left + lastR.right) / 2, cy = (lastR.top + lastR.bottom) / 2;
    let best = null, bd = Infinity;
    for (const g of collect()) {
      const gx = (g.r.left + g.r.right) / 2, gy = (g.r.top + g.r.bottom) / 2, d = Math.hypot(gx - cx, gy - cy);
      if (d < bd) { bd = d; best = g; }
    }
    if (!best || bd > Math.max(40, (lastR.right - lastR.left) * 0.5)) return false;
    cur = { els: best.els, rep: best.rep };
    return true;
  }

  let popAt = 0, popR = null, popFor = null;
  function popOut(r) {
    const now = Date.now();
    if (popFor === cur.rep && now - popAt < 150) return popR;
    popAt = now; popFor = cur.rep; popR = null;
    try {
      const cx = (Math.max(r.left, 0) + Math.min(r.right, W())) / 2, cy = (Math.max(r.top, 0) + Math.min(r.bottom, H())) / 2;
      ring.style.display = 'none';
      let hit = document.elementFromPoint(cx, cy);
      ring.style.display = '';
      if (!hit) return null;
      for (const e of cur.els) if (e === hit || e.contains(hit)) return null;        // nothing on top of the card
      const area = r.width * r.height;
      let best = null;
      for (let n = hit, i = 0; n && n !== document.body && i < 12; n = n.parentElement, i++) {
        const q = n.getBoundingClientRect(), a = q.width * q.height;
        if (q.left > cx || q.right < cx || q.top > cy || q.bottom < cy) continue;
        if (a < area * 1.15) continue;
        if (a > area * 7 || a > W() * H() * 0.5) break;
        const pos = getComputedStyle(n).position;
        best = q;
        if (pos === 'absolute' || pos === 'fixed') break;
      }
      popR = best ? { left: best.left, top: best.top, right: best.right, bottom: best.bottom, width: best.width, height: best.height } : null;
    } catch (e) { popR = null; }
    return popR;
  }

  function place() {
    if (!cur || !cur.rep.isConnected) { if (!(cur && relocate())) { cur = null; hideRing(); return; } }
    let r = rectOfEls(cur.els);
    if (r && ringOn && !NAV_ONLY) { const pr = popOut(r); if (pr) r = pr; }
    if (r) { lastR = r; lastRAt = Date.now(); }
    if (!r) { hideRing(); return; }
    if (r.width * r.height > W() * H() * (cur.rep.tagName === 'IFRAME' ? 0.96 : 0.55)) { ring.style.opacity = '0'; return; }
    if (ringOn) ring.style.opacity = paging ? '0' : '1';     // while a row slides to its next page the highlight fades, then lands on the new title
    const pad = 5, t = { x: r.left - pad, y: r.top - pad, w: r.width + pad * 2, h: r.height + pad * 2 };
    const now = performance.now(), dt = Math.min(50, Math.max(1, now - (ringLast || now - 16))); ringLast = now;
    if (!rp) rp = t;
    else {
      const k = 1 - Math.exp(-dt / 42);
      rp = { x: rp.x + (t.x - rp.x) * k, y: rp.y + (t.y - rp.y) * k, w: rp.w + (t.w - rp.w) * k, h: rp.h + (t.h - rp.h) * k };
    }
    ring.style.transform = 'translate3d(' + rp.x.toFixed(1) + 'px,' + rp.y.toFixed(1) + 'px,0)';
    ring.style.width = rp.w.toFixed(1) + 'px';
    ring.style.height = rp.h.toFixed(1) + 'px';
    ring.style.borderRadius = Math.min(18, Math.max(8, Math.min(r.width, r.height) * 0.08)) + 'px';
  }

  function loop() {
    raf = requestAnimationFrame(() => { raf = 0; if (!ringOn) return; place(); loop(); });
  }

  function showRing() { cursorOff(true); ensureRing(); ringOn = true; if (ring) ring.style.opacity = '1'; place(); if (!raf) loop(); }
  function hideRing() { ringOn = false; rp = null; if (ring) ring.style.opacity = '0'; }

  // ------------------------------------------------------------------ into and out of embedded players
  let enterAck = 0;
  function enterFrame(f, dir) {
    if (!f || !f.isConnected || !f.contentWindow) return;
    const q = f.getBoundingClientRect();
    const off = { x: frameOff.x + q.left + f.clientLeft, y: frameOff.y + q.top + f.clientTop, tw: IS_TOP ? W() : frameOff.tw, th: IS_TOP ? H() : frameOff.th };
    try { f.focus(); } catch (e) { }
    try { f.contentWindow.postMessage({ tvhub: 'enter', dir: dir || '', off }, '*'); } catch (e) { }
    const tag = ++enterAck;
    hideRing();
    setTimeout(() => {          // nothing answered (a page TV Mode can't run in): stay out here
      if (enterAck !== tag) return;
      enterAck++;
      try { f.blur(); } catch (e) { } try { window.focus(); } catch (e) { }
      if (cur && cur.rep === f) showRing();
    }, 600);
  }
  function exitFrame(dir) {
    entered = false;
    if (cur) hover(cur.rep, false);
    cur = null; hideRing();
    try { window.parent.postMessage({ tvhub: 'exit', dir: dir || '' }, '*'); } catch (e) { }
  }
  function frameOf(src) {
    for (const f of document.querySelectorAll('iframe')) if (f.contentWindow === src) return f;
    for (const r of hosts) { try { for (const f of r.querySelectorAll('iframe')) if (f.contentWindow === src) return f; } catch (e) { } }
    return null;
  }
  // first pick inside a player: its play button, else whatever is nearest the side you came in from
  function enterPick(dir) {
    const w = W(), h = H();
    const groups = collect().filter(g => onScreen(g.r) && occludeOk(g));
    if (!groups.length) { exitFrame(dir); return; }
    let best = null, bs = Infinity;
    for (const g of groups) {
      const cx = (g.r.left + g.r.right) / 2, cy = (g.r.top + g.r.bottom) / 2;
      let s = dir === 'D' ? g.r.top : dir === 'U' ? h - g.r.bottom : dir === 'R' ? g.r.left : dir === 'L' ? w - g.r.right : 0;
      s += Math.hypot(cx - w / 2, cy - h / 2) * 0.3;
      if (isPlayish(g.rep)) s -= 100000;
      if (s < bs) { bs = s; best = g; }
    }
    select(best);
  }
  window.addEventListener('message', (e) => {
    if (!alive()) return;
    const d = e.data;
    if (!d || typeof d !== 'object' || typeof d.tvhub !== 'string') return;
    if (!IS_TOP && e.source === window.parent) {
      if (d.tvhub === 'enter') {
        entered = true; tvHubWin = true;
        if (d.off && typeof d.off.x === 'number') frameOff = d.off;
        try { window.focus(); } catch (x) { }
        try { window.parent.postMessage({ tvhub: 'entered' }, '*'); } catch (x) { }
        lastKey = Date.now();
        enterPick(d.dir || null);
      } else if (d.tvhub === 'seek' && typeof d.secs === 'number') seekBy(d.secs, true);
      return;
    }
    const f = (d.tvhub === 'exit' || d.tvhub === 'entered') ? frameOf(e.source) : null;
    if (!f) return;
    if (d.tvhub === 'entered') { enterAck++; return; }
    // came back out of a player: carry on in the same direction from it
    try { f.blur(); } catch (x) { } try { window.focus(); } catch (x) { }
    if (!IS_TOP) entered = true;
    const g = { els: [f], rep: f };
    cur = g; lastKey = Date.now();
    if (!d.dir) { select(g, true); return; }
    navigate(d.dir, false);
    if (cur && cur.rep === f) select(g, true);
  });

  function allVideos() {
    const out = Array.from(document.querySelectorAll('video'));
    for (const r of hosts) { try { for (const v of r.querySelectorAll('video')) out.push(v); } catch (e) { } }
    return out;
  }

  function bigVideoPlaying() {
    const w = W(), h = H(), A = w * h;
    if (Date.now() - hostsAt > 1500) allCandidates();      // refreshes the shadow-DOM list
    for (const v of allVideos()) {
      if (v.paused || v.ended) continue;
      const q = v.getBoundingClientRect();
      const vw = Math.max(0, Math.min(q.right, w) - Math.max(q.left, 0)), vh = Math.max(0, Math.min(q.bottom, h) - Math.max(q.top, 0));
      if (vw * vh > A * 0.5 && !behindContent(v, q)) return true;
    }
    return false;
  }
  // a muted trailer playing behind a browse page (Disney+ / Netflix hero) isn't a video you're watching:
  // rows of titles or links that aren't part of the player sit on top of it
  function behindContent(v, q) {
    let box = v; for (let i = 0; i < 3 && box.parentElement; i++) box = box.parentElement;
    let over = 0;
    const xs = [0.2, 0.5, 0.8], ys = [0.55, 0.8, 0.95];
    for (const fy of ys) for (const fx of xs) {
      const x = q.left + q.width * fx, y = Math.min(q.top + q.height * fy, H() - 2);
      if (x < 0 || x >= W() || y < 0) continue;
      const el = document.elementFromPoint(x, y);
      if (!el || el === v || box.contains(el)) continue;
      if (el.closest('a[href], [data-testid=set-item], [role=link], [role=button], button')) over++;
      else if (v.muted && el.closest('[data-testid*=hero], [class*=billboard], [data-uia*=billboard]')) over++;
    }
    return over >= 2 || (over >= 1 && v.muted && !v.controls);
  }

  // while a big video plays, the highlight fades away after a few seconds (arrows then seek like a TV app)
  setInterval(() => { if (!NAV_ONLY && ringOn && Date.now() - lastKey > 2500 && bigVideoPlaying()) hideRing(); }, 700);
  window.addEventListener('play', () => { if (NAV_ONLY) return; setTimeout(() => { if (Date.now() - lastKey > 800 && bigVideoPlaying()) hideRing(); }, 600); }, true);
  document.addEventListener('fullscreenchange', () => { if (document.fullscreenElement) hideRing(); });

  // ------------------------------------------------------------------ search started from TV Hub's search bar
  // (for apps without a search link: find the app's own search box and type the search in)
  function deepAll(sel) {
    const out = Array.from(document.querySelectorAll(sel));
    if (Date.now() - hostsAt > 1500) allCandidates();
    for (const r of hosts) { try { for (const el of r.querySelectorAll(sel)) out.push(el); } catch (e) { } }
    return out;
  }
  function visibleEl(el) {
    const q = el.getBoundingClientRect();
    if (q.width < 12 || q.height < 8) return false;
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden';
  }
  function findSearchBox() {
    const sels = ['input[type="search"]', 'input[name*="search" i]', 'input[placeholder*="search" i]', 'input[aria-label*="search" i]',
                  'input[id*="search" i]', 'input[data-testid*="search" i]', '[role="searchbox"]', 'input[role="combobox"]'];
    for (const s of sels) for (const el of deepAll(s)) if (visibleEl(el)) return el;
    return null;
  }
  function findSearchOpener() {
    const sels = ['a[href$="/search"]', 'a[href*="/search?"]', 'a[href*="/search/"]', 'a[href*="/search"]',
                  'button[aria-label*="search" i]', '[role="button"][aria-label*="search" i]', 'a[aria-label*="search" i]',
                  '[data-testid*="search" i]', '[data-qa*="search" i]', '[class*="search" i] button', 'button[class*="search" i]'];
    for (const s of sels) for (const el of deepAll(s)) if (visibleEl(el)) return el;
    return null;
  }
  let autoSearching = false;
  function typeInto(el, q) {
    try { el.focus(); } catch (e) { }
    try { el.click(); } catch (e) { }
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) desc.set.call(el, q); else el.textContent = q;
    el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, data: q, inputType: 'insertText' }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    setTimeout(() => {
      const k = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
      el.dispatchEvent(new KeyboardEvent('keydown', k));
      el.dispatchEvent(new KeyboardEvent('keypress', k));
      el.dispatchEvent(new KeyboardEvent('keyup', k));
      try { if (el.form) { if (el.form.requestSubmit) el.form.requestSubmit(); else el.form.submit(); } } catch (e) { }
    }, 450);
  }
  let autoRunning = false;
  function hubAsk(p) {
    return new Promise((res) => {
      try { chrome.runtime.sendMessage({ p, want: true }, (r) => { res(chrome.runtime.lastError ? '' : (r || '')); }); }
      catch (e) { res(''); }
    });
  }
  function boxValue(el) { return (el.value !== undefined ? el.value : el.textContent) || ''; }
  function runAutoSearch(q) {
    if (autoRunning) return;
    autoRunning = true; autoSearching = true;   // no keyboard pop-up while TV Hub types the search for you
    const until = Date.now() + 60000;          // keeps trying while the app loads / you pick a profile
    let lastOpen = 0;
    const done = () => { autoRunning = false; setTimeout(() => { autoSearching = false; }, 1500); };
    const tick = async () => {
      if (Date.now() > until) { done(); return; }
      let box = findSearchBox();
      const ae = deepActive();
      if (!box && isTextInput(ae) && /search/i.test(location.pathname + location.search)) box = ae;
      // search box hidden inside a site's own locked component (focus is in it, but we can't see it): TV Hub's real key presses still land
      if (!box && ae && ae !== document.body && ae.tagName.indexOf('-') > 0 && !ae.shadowRoot && /search/i.test(location.pathname)) box = ae;
      if (box) {
        try { box.focus(); } catch (e) { }
        try { box.click(); } catch (e) { }
        await new Promise(r => setTimeout(r, 250));
        try { box.focus(); } catch (e) { }
        // TV Hub types it with real key presses (works on every site, even locked-down ones)
        const typed = await hubAsk('typeq?host=' + encodeURIComponent(location.hostname));
        if (typed === '1') {
          await new Promise(r => setTimeout(r, 1600));
          if (box.isConnected && isTextInput(box) && !boxValue(box).toLowerCase().includes(q.toLowerCase())) typeInto(box, q);   // backup
        }
        done(); return;
      }
      if (Date.now() - lastOpen > 3000) {
        const opener = findSearchOpener();
        if (opener) { lastOpen = Date.now(); activate(opener); }
      }
      setTimeout(tick, 700);
    };
    setTimeout(tick, 900);
  }
  async function askPending() {
    if (autoRunning) return;
    const q = await hubAsk('pending?host=' + encodeURIComponent(location.hostname));
    if (typeof q === 'string' && q.trim()) runAutoSearch(q.trim());
  }
  if (IS_TOP) {   // asked on every page load and page change: TV Hub only answers for the app you searched in, for 2 minutes
    askPending();
    let href = location.href; const watchUntil = Date.now() + 120000;
    const iv = setInterval(() => {
      if (Date.now() > watchUntil) { clearInterval(iv); return; }
      if (location.href !== href) { href = location.href; askPending(); }
    }, 800);
  }

  // ------------------------------------------------------------------ full screen, done from inside Chrome
  // (Windows can block TV Hub from pressing F11; asking Chrome directly always works)
  let fullTimer = 0;
  function checkFull() {
    try {
      chrome.runtime.sendMessage({ full: true, host: location.hostname }, (r) => {
        if (chrome.runtime.lastError || !r) return;
        if (r.tv) { if (!tvHubWin) { tvHubWin = true; syncOutlineStyle(); } }
        if (r.tv && !fullTimer) fullTimer = setInterval(checkFull, 1500);
      });
    } catch (e) { if (fullTimer) { clearInterval(fullTimer); fullTimer = 0; } }   // extension was reloaded
  }
  if (IS_TOP) checkFull();
  // a pop-up was blocked (Fracture's pop-up blocker in the background)
  try { chrome.runtime.onMessage.addListener((m) => { if (m && m.blocked && IS_TOP) showOsd('Pop-up blocked'); }); } catch (e) { }

  // ------------------------------------------------------------------ commands from Fracture for this app ("go to these results", "play the first one")
  const sleepMs = (ms) => new Promise(r => setTimeout(r, ms));
  function looksLikeResults(q) {
    const u = decodeURIComponent(location.href).toLowerCase(), words = (q || '').toLowerCase().split(/\s+/).filter(w => w.length > 2);
    return /search|results|query|[?&]q=|[?&]k=/.test(u) || (words.length && words.some(w => u.includes(w) || document.title.toLowerCase().includes(w)));
  }
  function firstResult() {
    const h = H(), w = W();
    // site favourites first: YouTube videos, Netflix / Disney+ / Max / Prime cards
    const fav = document.querySelector('ytd-video-renderer a#thumbnail[href*="/watch"], ytd-video-renderer a#video-title, a[data-uia="standard-card"], [data-uia="search-gallery-video-card"] a, .search-page .title-card a, .gallery .title-card a, [data-uia*="search"] .title-card a, [data-testid="set-item"] a, [data-testid="search-result"] a');
    if (fav && fav.getBoundingClientRect().width > 40) return fav;
    const gs = collect().filter(g => g.r.top > h * 0.12 && g.r.top < h * 1.5 && g.r.width > 90 && g.r.height > 50 && g.r.width < w * 0.6 && !inChrome(g.rep) && hasPic(g.rep));
    gs.sort((a, b) => (Math.abs(a.r.top - b.r.top) < 30 ? a.r.left - b.r.left : a.r.top - b.r.top));
    return gs.length ? gs[0].rep : null;
  }
  function playButton() {
    const b = document.querySelector('button[data-uia="play-button"], a[data-uia="play-button"], [data-testid="play-button"], [data-testid="playback-action-button"], button[aria-label^="Play" i], a[aria-label^="Play" i]');
    if (b && b.getBoundingClientRect().width > 20) return b;
    return [...document.querySelectorAll('button, a, [role="button"]')].find(e => {
      const t = ((e.innerText || '') + ' ' + (e.getAttribute('aria-label') || '')).trim();
      const q = e.getBoundingClientRect();
      return q.width > 30 && q.top < H() && /^(play|watch now|watch|resume|continue( watching)?|start watching|play episode|play movie)\b/i.test(t);
    }) || null;
  }
  // the videos / shows on screen, in reading order (left to right, top to bottom) - never channels, avatars, ads or menu items
  function playableItems(wantShorts) {
    const sels = 'ytd-rich-item-renderer, ytd-video-renderer, ytd-grid-video-renderer, ytd-compact-video-renderer, ytd-playlist-video-renderer, yt-lockup-view-model, ytd-reel-item-renderer, ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2, .title-card-container, .title-card, [data-uia="title-card"], a[data-uia="standard-card"], [data-uia="search-gallery-video-card"], [data-testid="set-item"], [data-testid="search-result"], [data-testid*="title-card" i]';
    const bad = (el) => el.closest('[data-uia="mini-modal"], [data-uia*="preview-modal" i], .previewModal--wrapper, [role="dialog"], ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer, ytd-promoted-video-renderer, ytd-channel-renderer, ytd-mini-guide-renderer, ytd-guide-renderer, #masthead, header, nav, [aria-label*="advert" i]') ||
      /\b(sponsored|ad\s*·)/i.test((el.querySelector('.badge, ytd-badge-supported-renderer, [class*="ad-badge"]') || {}).innerText || '');
    const isShort = (el) => /reel|shorts/i.test(el.tagName) || !!el.querySelector('a[href*="/shorts/"]');
    let els = [...document.querySelectorAll(sels)];
    els = els.filter(e => !els.some(o => o !== e && o.contains(e) && o.matches(sels) && !/title-card-container/.test(o.className)) || /title-card-container/.test(e.className));
    let items = [];
    const seen = new Set();
    for (const el of els) {
      if (bad(el)) continue;
      if (!wantShorts && isShort(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 90 || r.height < 60 || getComputedStyle(el).visibility === 'hidden' || el.closest('[hidden], [aria-hidden="true"]') || !el.getClientRects().length) continue;
      // on screen: it must really be what's drawn there (YouTube keeps hidden copies of earlier pages)
      const ytPages = !!document.querySelector('ytd-page-manager');
      if (ytPages && r.bottom > 0 && r.top < innerHeight) {
        const cx = Math.min(innerWidth - 2, Math.max(1, r.left + Math.min(r.width, 160) / 2)), cy = Math.min(innerHeight - 2, Math.max(1, r.top + Math.min(r.height, 90) / 2));
        const top = document.elementFromPoint(cx, cy);
        if (!top || !(el.contains(top) || top.contains(el))) continue;
      } else if (ytPages) {
        // below the screen: only from the page you're on (YouTube: the active page)
        const pm = document.querySelector('ytd-page-manager');
        if (pm) { const page = el.closest('ytd-page-manager > *'); if (page && (page.hidden || page.hasAttribute('hidden'))) continue; }
      }
      const link = el.querySelector('a#thumbnail[href], a#video-title-link[href], a#video-title[href], a[href*="/watch"], a[href*="/shorts/"], a[href*="/title/"], a[href*="/video/"], a[href*="/movie"], a[href*="/series"], a[href*="/episode"], a[href]') || el;
      const href = link.getAttribute && link.getAttribute('href') || '';
      if (/\/(channel|c|user)\/|\/@[^/]+\/?$|\/@[^/]+\/(videos|featured)?$/.test(href)) continue;
      if (href && seen.has(href)) continue; if (href) seen.add(href);
      const tEl = el.querySelector('#video-title, #video-title-link, h3, .yt-lockup-metadata-view-model__title, [class*="title" i] a, .fallback-text, p.fallback-text');
      let title = ((tEl && (tEl.getAttribute('title') || tEl.innerText)) || (el.getAttribute && el.getAttribute('aria-label')) || link.getAttribute && (link.getAttribute('aria-label') || link.getAttribute('title')) || (el.querySelector('img[alt]') || {}).alt || '').replace(/\s+/g, ' ').trim();
      items.push({ el, link, title: title.slice(0, 90), r });
    }
    // generic sites: pictures that link somewhere playable
    if (!items.length) {
      for (const a of document.querySelectorAll('a[href]')) {
        const href = a.getAttribute('href') || '';
        if (!/(watch|title|video|movie|episode|series|show|play|film)/i.test(href) || /(channel|profile|account|login|signup|help)/i.test(href) || seen.has(href) || bad(a)) continue;
        const r = a.getBoundingClientRect(); if (r.width < 100 || r.height < 60 || !a.querySelector('img, picture, [style*="background-image"]')) continue;
        seen.add(href);
        items.push({ el: a, link: a, title: (a.getAttribute('aria-label') || a.getAttribute('title') || a.innerText || (a.querySelector('img[alt]') || {}).alt || '').replace(/\s+/g, ' ').trim().slice(0, 90), r });
      }
    }
    // what you can see first, in reading order
    const H = innerHeight;
    items.sort((a, b) => {
      const av = a.r.bottom > 0 && a.r.top < H, bv = b.r.bottom > 0 && b.r.top < H;
      if (av !== bv) return av ? -1 : 1;
      return Math.abs(a.r.top - b.r.top) < 40 ? a.r.left - b.r.left : a.r.top - b.r.top;
    });
    return items;
  }
  const ORD = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  function pickItem(arg) {
    const shorts = /\bshorts?\b/i.test(arg);
    const items = playableItems(shorts);
    if (!items.length) { showOsd('No videos on screen'); return false; }
    let it = null; const a = arg.trim().toLowerCase().replace(/^(\d+)(st|nd|rd|th)\b/, '$1');
    const m = a.match(/^(\d+)/) || a.match(/^(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|one|two|three|four|five|six|seven|eight|nine|ten)\b/);
    if (/^last/.test(a)) it = items.filter(i => i.r.bottom > 0 && i.r.top < innerHeight).pop() || items[items.length - 1];
    else if (m) { const n = +m[1] || ORD[m[1]]; it = items[n - 1]; }
    else {
      // by name: the title that shares the most words
      const words = a.replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(w => w.length > 1 && !/^(the|one|video|about|with|and|a|of|on|that|called|named)$/.test(w));
      let best = 0;
      for (const i of items) { const t = i.title.toLowerCase(); const sc = words.filter(w => t.includes(w)).length; if (sc > best) { best = sc; it = i; } }
    }
    send('pagelog?m=' + encodeURIComponent('pick "' + arg + '" -> ' + (it ? (it.title || '(no title)') : 'nothing') + ' (' + items.length + ' videos on the page)'));
    if (!it) { showOsd('Couldn\'t find that one'); return false; }
    try { it.el.scrollIntoView({ block: 'center' }); } catch (e) { }
    showOsd('\u25B6  ' + (it.title || 'Playing'));
    // Netflix: every card knows its title id - straight to the player
    const jbv = /netflix\./.test(location.hostname) && ((it.link && it.link.getAttribute && it.link.getAttribute('href')) || '').match(/[?&]jbv=(\d+)|\/title\/(\d+)/);
    if (jbv) { netflixPlay(jbv[1] || jbv[2], it); return true; }
    const before = location.href;
    setTimeout(async () => {
      activate(it.link || it.el);
      // a details page / pop-up opens on Netflix, Disney+, Max...: press its Play too
      const t1 = Date.now();
      while (Date.now() - t1 < 8000) {
        await sleepMs(400);
        if (bigVideoPlaying() || (/\/watch/.test(location.pathname) && location.href !== before)) return;
        const b = playButton();
        if (b && !(it.el.contains(b))) { activate(b); return; }
      }
    }, 150);
    return true;
  }
  function reportItems() {
    const items = playableItems(false).slice(0, 12);
    send('pageitems?l=' + encodeURIComponent(items.map((i, k) => (k + 1) + '. ' + (i.title || '(untitled)')).join('\n')) + '&u=' + encodeURIComponent(location.pathname));
  }

  // the player opened but the browser held it paused (no key press since the page changed): Fracture presses Space for real
  // Netflix: open the title's details, press its real Play (episodes / movies), or say it isn't out yet
  // "season 4 episode 5" / "s4e5" / "episode 3" in what was asked
  function seasonEp(q) {
    const t = (q || '').toLowerCase(), words = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, first: 1, second: 2, third: 3, fourth: 4, fifth: 5, last: -1 };
    const num = (x) => x == null ? null : (/^\d+$/.test(x) ? +x : (words[x] != null ? words[x] : null));
    let m = t.match(/\bs(\d{1,2})\s*e(\d{1,3})\b/);
    if (m) return { s: +m[1], e: +m[2] };
    const ms = t.match(/season\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten|first|second|third|fourth|fifth|last)|(first|second|third|fourth|fifth|last)\s+season/);
    const me = t.match(/episode\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten|first|last)|(first|second|third|fourth|fifth|last)\s+episode/);
    if (!ms && !me) return null;
    return { s: ms ? num(ms[1] || ms[2]) : null, e: me ? num(me[1] || me[2]) : null };
  }
  async function netflixEpisode(want) {
    const t0 = Date.now();
    while (Date.now() - t0 < 6000 && !document.querySelector('.episode-item, [data-uia="dropdown-toggle"]')) await sleepMs(250);
    const dd = document.querySelector('[data-uia="dropdown-toggle"]');
    if (want.s != null && dd) {
      const items = () => [...document.querySelectorAll('li[data-uia="dropdown-menu-item"]')].filter(e => /^season\s+\d+/i.test(e.innerText.trim()));
      const cur = (dd.innerText.match(/\d+/) || [])[0];
      let target = want.s;
      if (!cur || +cur !== target || target < 0) {
        activate(dd); await sleepMs(600);
        const list = items();
        const it = target < 0 ? list[list.length - 1] : list.find(e => +((e.innerText.match(/season\s+(\d+)/i) || [])[1]) === target);
        if (!it) { showOsd('There\'s no season ' + target); send('pagesay?m=' + encodeURIComponent('There\'s no season ' + target + ' on Netflix')); return true; }
        activate(it); await sleepMs(1300);
      }
    }
    const eps = [...document.querySelectorAll('.episode-item')];
    if (!eps.length) return false;
    const n = want.e == null ? 1 : want.e;
    const ep = n < 0 ? eps[eps.length - 1] : eps.find(e => ((e.querySelector('.titleCard-title_index') || {}).innerText || '').trim() === String(n));
    if (!ep) { showOsd('There\'s no episode ' + n); send('pagesay?m=' + encodeURIComponent('That season doesn\'t have an episode ' + n)); return true; }
    showOsd('\u25B6  ' + (want.s ? 'Season ' + want.s + ', ' : '') + 'Episode ' + n + ': ' + (ep.getAttribute('aria-label') || ''));
    send('pagelog?m=' + encodeURIComponent('episode pick: ' + (want.s ? 'season ' + want.s + ' ' : '') + 'episode ' + n + ' - ' + (ep.getAttribute('aria-label') || ep.innerText || '').replace(/\s+/g, ' ').slice(0, 80)));
    try { sessionStorage.setItem('tvhub_after', 'playnow'); sessionStorage.setItem('tvhub_epok', String(Date.now())); } catch (e) { }
    activate(ep); ensurePlaying(); afterPlayFull();
    return true;
  }
  async function netflixPlay(id, it, want) {
    const findPlay = () => document.querySelector('[data-uia="play-button"], a[data-uia*="play-button"], button[data-uia*="play-button"], a[href^="/watch/"][data-uia]');
    try {
      const u = new URL(location.href); u.searchParams.set('jbv', id);
      history.pushState({}, '', u.pathname + u.search); dispatchEvent(new PopStateEvent('popstate', { state: {} }));
    } catch (e) { }
    let b = null, t0 = Date.now();
    while (!b && Date.now() - t0 < 4500) { await sleepMs(300); b = findPlay(); if (!b && Date.now() - t0 > 1800 && it && it.link) { activate(it.link); it = null; } }
    if (!b) {
      const soon = /coming soon|remind me|notify/i.test((document.querySelector('[role="dialog"], [data-uia*="modal" i]') || document.body).innerText || '');
      const msg = soon ? "That one isn't out yet on Netflix" : "I couldn't start that one";
      showOsd(msg); send('pagesay?m=' + encodeURIComponent(msg)); return;
    }
    if (want && (await netflixEpisode(want))) return;       // a specific season / episode
    try { sessionStorage.setItem('tvhub_after', 'playnow'); } catch (e) { }      // in case Play loads a new page
    activate(b);
    ensurePlaying(); afterPlayFull();
  }
  // every video goes full screen: once it's really playing, the player goes full screen
  function afterPlayFull() {
    (async () => {
      const t0 = Date.now();
      while (Date.now() - t0 < 25000) {
        if (document.fullscreenElement) return;
        const v = mainVideo();
        if (v && !v.paused && v.currentTime > 1 && v.getBoundingClientRect().width > innerWidth * 0.5) { send('presskey?k=f'); return; }
        await sleepMs(600);
      }
    })();
  }
  async function ensurePlaying() {
    const t0 = Date.now(); let asked = false;
    while (Date.now() - t0 < 12000) {
      await sleepMs(500);
      const vs = [...document.querySelectorAll('video')].filter(v => v.getBoundingClientRect().width > 300);
      const v = vs.sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width)[0];
      if (v && !v.paused && v.currentTime > 0) return;
      if (v && v.readyState >= 2 && Date.now() - t0 > 2000 && !asked) {
        asked = true;
        try { await v.play(); } catch (e) { }
        await sleepMs(700);
        if (v.paused && !(v.currentTime > 0.3)) send('presskey?k=space');     // only if it really didn't start (a press on a playing video would pause it)
      }
    }
  }

  // how well a result's title matches what was asked ("Spider-Man 2002" -> the 2002 one, not No Way Home)
  const STOP = /^(the|a|an|movie|film|show|series|with|in|on|and|of|starring|version|original|one)$/;
  function titleOf(el) {
    const a = el.closest && (el.closest('a') || el);
    let t = (el.getAttribute && el.getAttribute('aria-label')) || (a && a.getAttribute && a.getAttribute('aria-label')) || '';
    if (!t) { const img = el.querySelector && el.querySelector('img[alt]'); t = (img && img.alt) || el.innerText || ''; }
    return t.replace(/[\u2122\u00ae]/g, '');
  }
  function matchScore(q, el) {
    const t = titleOf(el).toLowerCase(), name = t.split(/ rated | released | select for /)[0].trim();
    const ws = q.toLowerCase().replace(/[\u2122\u00ae()]/g, ' ').split(/[^a-z0-9'-]+/).filter(w => w && !STOP.test(w));
    let sc = 0;
    for (const w of ws) {
      if (/^(19|20)\d\d$/.test(w)) { if (t.includes(w)) sc += 4; else if (/(19|20)\d\d/.test(t)) sc -= 3; continue; }
      if (name.split(/[^a-z0-9'-]+/).includes(w)) sc += 2; else if (t.includes(w)) sc += 1;
    }
    const qn = ws.filter(w => !/^(19|20)\d\d$/.test(w)).join(' ');
    if (qn && name.replace(/[^a-z0-9' -]/g, '').replace(/\s+/g, ' ') === qn) sc += 3;      // exactly that title
    return sc;
  }
  function bestResult(q, first) {
    let best = first, bs = first ? matchScore(q, first) : -99;
    const cands = [...document.querySelectorAll('a[data-testid="set-item"], a[data-uia="standard-card"], [data-uia="search-gallery-video-card"] a, .title-card a')].slice(0, 30);
    for (const c of cands) { const r = c.getBoundingClientRect(); if (r.width < 40) continue; const sc = matchScore(q, c); if (sc > bs) { bs = sc; best = c; } }
    return best;
  }
  // Disney+: its search page ignores the address - type the title into its own box
  async function disneySearch(q) {
    if (!/\/browse\/search/.test(location.pathname)) {
      const link = document.querySelector('a[href="/browse/search"]');
      if (link) activate(link); else { try { sessionStorage.setItem('tvhub_after', 'playfirst ' + q); } catch (e) { } location.href = '/browse/search'; return false; }
    }
    const t0 = Date.now(); let box = null;
    while (!(box = document.getElementById('searchInput')) && Date.now() - t0 < 8000) await sleepMs(250);
    if (!box) return false;
    const plain = q.replace(/\b(19|20)\d\d\b/g, '').replace(/\b(tobey|toby|andrew|tom) \w+\b/ig, '').replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim() || q;
    try { box.focus(); } catch (e) { }
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, plain);
    box.dispatchEvent(new Event('input', { bubbles: true }));
    const w1 = plain.toLowerCase().split(/\s+/)[0];
    const t1 = Date.now();
    while (Date.now() - t1 < 9000) {
      await sleepMs(400);
      const it = [...document.querySelectorAll('a[data-testid="set-item"]')].find(a => titleOf(a).toLowerCase().includes(w1));
      if (it) { await sleepMs(500); return true; }
    }
    return false;
  }
  // YouTube: the first (most recent) video in his watch history
  async function ytHistoryFirst() {
    if (!/youtube\./.test(location.hostname)) return;
    if (location.pathname !== '/feed/history') { try { sessionStorage.setItem('tvhub_after', 'ythistoryfirst'); } catch (e) { } location.href = 'https://www.youtube.com/feed/history'; return; }
    showOsd('\u25B6  Your last watched video');
    const t0 = Date.now();
    while (Date.now() - t0 < 12000) {
      await sleepMs(350);
      const a = document.querySelector('ytd-browse a#video-title[href*="/watch"], ytd-browse a#thumbnail[href*="/watch"], ytd-browse a[href*="/watch?v="]');
      if (a) { activate(a); const t2 = Date.now(); while (Date.now() - t2 < 8000) { await sleepMs(400); if (location.pathname === '/watch') { ensurePlaying(); afterPlayFull(); return; } } return; }
    }
    showOsd('Your history is empty or YouTube is signed out');
  }
  async function playFirst(q) {
    showOsd('\u25B6  Finding ' + q);
    if (/disneyplus\./.test(location.hostname)) {
      await pickProfile();
      if (!(await disneySearch(q))) { if (location.pathname.indexOf('/browse/search') < 0) return; showOsd('Couldn\'t find ' + q); return; }
      const pick = bestResult(q, document.querySelector('a[data-testid="set-item"]'));
      if (!pick) { showOsd('No results to play'); return; }
      showOsd('\u25B6  ' + titleOf(pick).split(/ Rated | Released | Select for /)[0]);
      activate(pick);
      const t2 = Date.now();
      while (Date.now() - t2 < 12000) { await sleepMs(400); if (/\/play\//.test(location.pathname)) { ensurePlaying(); afterPlayFull(); return; } const b = playButton(); if (b) { activate(b); afterPlayFull(); return; } }
      return;
    }
    const t0 = Date.now();
    while (Date.now() - t0 < 15000 && (autoRunning || !looksLikeResults(q))) await sleepMs(300);
    let picked = null, typed = false;
    const isNf = /netflix\./.test(location.hostname);
    await pickProfile();
    const nfResults = () => document.querySelector('a[data-uia="standard-card"], [data-uia="search-gallery-video-card"], [data-uia*="search-page"] .title-card, .search-page .title-card, .gallery .title-card, [data-uia*="search"] .title-card') ||
      (/^\/search/.test(location.pathname) && !document.querySelector('.billboard-row, .billboard, [data-uia*="billboard"]') && document.querySelector('.title-card, [data-uia*="title-card"]'));
    while (!picked && Date.now() - t0 < 22000) {
      await sleepMs(350);
      // the site didn't open results from the link (Netflix sometimes shows Home): type it into its own search box
      if (!typed && Date.now() - t0 > 2500 && (isNf ? !nfResults() : !looksLikeResults(q))) {
        typed = true;
        let box = findSearchBox();
        if (!box) { const op = findSearchOpener(); if (op) { activate(op); await sleepMs(500); box = findSearchBox(); } }
        if (box) { try { box.focus(); } catch (e) { } typeInto(box, q); await sleepMs(1200); }
      }
      if (isNf && !nfResults()) continue;          // only ever a real search result, never a random show from Home
      picked = firstResult();
      const qt = q.replace(/\b(season|episode)\s+\w+|\b\w+\s+(season|episode)\b|\bs\d{1,2}\s*e\d{1,3}\b/gi, ' ').replace(/\s+/g, ' ').trim() || q;
      if (picked && qt.split(/\s+/).length > 1) picked = bestResult(qt, picked);
    }
    if (!picked) { showOsd('No results to play'); return; }
    const pj = /netflix\./.test(location.hostname) && ((picked.getAttribute && picked.getAttribute('href')) || ((picked.querySelector && picked.querySelector('a[href]')) || { getAttribute: () => '' }).getAttribute('href') || '').match(/[?&]jbv=(\d+)|\/title\/(\d+)/);
    if (pj) { netflixPlay(pj[1] || pj[2], { link: picked, el: picked, title: '' }, seasonEp(q)); return; }
    const before = location.href;
    activate(picked);
    // a details page / pop-up with a Play button (Netflix, Disney+...), or the video just starts (YouTube)
    const t1 = Date.now();
    while (Date.now() - t1 < 12000) {
      await sleepMs(400);
      if (bigVideoPlaying() || /\/watch/.test(location.pathname) && location.href !== before && document.querySelector('video')) { afterPlayFull(); return; }
      const b = playButton();
      if (b) { activate(b); afterPlayFull(); return; }
    }
  }
  // "Who's watching?": picks the profile you last chose yourself, else the Fracture owner, else the first grown-up one.
  // Works on the page layout of the day: finds the gate by its heading and the profiles by their exact names.
  // every streaming app: their "Who's watching?" screen gets the owner picked too (other sites only by their exact name)
  const STREAM_SITE = /(^|\.)(netflix|disneyplus|max|hbomax|peacocktv|paramountplus|hulu|primevideo|amazon|crunchyroll|tubitv|pluto|youtube|tv\.youtube|appletv|apple|espn|starz|showtime|discoveryplus|fubo|sling)\.(com|tv)$/;
  function profileGate() {
    const known = /(^|\.)(netflix|disneyplus)\.com$/.test(location.hostname);
    if (!known && !STREAM_SITE.test(location.hostname)) return null;
    const head = [...document.querySelectorAll('h1, h2, h3, [data-uia*="profile-gate"], [data-uia*="who-is-watching"], [data-testid*="profile" i]')].some(h => /who['\u2019]?s (watching|this)|who is watching|choose (your |a )?(profile|account)|select (a |your )?profile|switch profile|pick (a |your )?profile/i.test(h.textContent || h.getAttribute('aria-label') || ''));
    const dpPath = /disneyplus\./.test(location.hostname) && /select-profile|profiles?\b/.test(location.pathname);
    if (!head && !dpPath && !document.querySelector('.profile-gate-container, .list-profiles')) return null;
    const nameOf = (e) => ((e.getAttribute('aria-label') || e.innerText || '') + '').replace(/\s+/g, ' ').trim();
    const cands = [...document.querySelectorAll('a, button, [role="button"], [role="link"], li[tabindex], div[tabindex]')]
      .filter(e => { const r = e.getBoundingClientRect(); const n = nameOf(e); return r.width > 40 && r.height > 40 && n.length > 0 && n.length < 30 && !/add profile|manage|edit|kids|transfer|sign out|help/i.test(n); });
    // the smallest element per name (the profile tile itself, not a container around all of them)
    const by = new Map();
    for (const e of cands) { const n = nameOf(e); const r = e.getBoundingClientRect(); const o = by.get(n); if (!o || r.width * r.height < o.a) by.set(n, { e, a: r.width * r.height }); }
    return by.size ? by : null;
  }
  let profileBusy = false;
  async function pickProfile() {
    if (profileBusy) return; profileBusy = true;
    try {
      for (let i = 0; i < 30; i++) {
        const by = profileGate();
        if (!by) { if (i > 3) return; await sleepMs(400); continue; }
        let saved = ''; try { saved = localStorage.getItem('tvhub_profile') || ''; } catch (e) { }
        const names = [...by.keys()];
        const known = /(^|\.)(netflix|disneyplus)\.com$/.test(location.hostname);
        const pickName = names.find(n => saved && n.toLowerCase() === saved.toLowerCase()) || names.find(n => ownerName && n.toLowerCase().split(/\s+/)[0] === ownerName.toLowerCase().split(/\s+/)[0]) || (known ? names[0] : null);
        if (!pickName) return;                   // another app's screen without the owner: leave it to them
        const el = by.get(pickName).e;
        showOsd('\u25B6  ' + pickName);
        send('pagelog?m=' + encodeURIComponent('profile gate: ' + names.join(', ') + ' -> ' + pickName) + '&host=' + encodeURIComponent(location.hostname));
        activate(el); await sleepMs(1800);
        if (!profileGate()) return;              // in
      }
    } finally { profileBusy = false; }
  }
  // Netflix: tell Fracture which video is on (the /watch/<id> page) - Jarvis can send that exact episode to the TV
  if (IS_TOP && /(netflix|disneyplus)\.com$/.test(location.hostname)) {
    let lastWatch = '';
    const isDp = /disneyplus\.com$/.test(location.hostname);
    setInterval(() => {
      const m = isDp ? location.pathname.match(/^\/(?:[a-z]{2}-[a-z]{2}\/)?play\/([\w-]{8,})/) : location.pathname.match(/^\/watch\/(\d+)/);
      if (m && m[1] !== lastWatch) {
        lastWatch = m[1];
        let ok = 0; try { ok = Date.now() - (+sessionStorage.getItem('tvhub_epok') || 0) < 30000 ? 1 : 0; } catch (e) { }
        send('nfwatch?id=' + m[1] + '&ep=' + ok + '&svc=' + (isDp ? 'disney' : 'netflix'));        // ep=1: the exact season/episode that was asked for
      }
      if (!m) lastWatch = '';
    }, 700);
  }
  // the gate can show up late (or again): keep an eye out for it
  if (IS_TOP && STREAM_SITE.test(location.hostname)) setInterval(() => { if (!profileBusy && tvWindow() && profileGate()) pickProfile(); }, 1500);
  // remember the profile you pick yourself
  document.addEventListener('click', (e) => {
    if (!STREAM_SITE.test(location.hostname)) return;
    const by = profileGate(); if (!by) return;
    let p = null; for (const [n, o] of by) if (o.e.contains(e.target)) p = o.e;
    if (p) { const n = (p.innerText || p.getAttribute('aria-label') || '').trim(); if (n && !/kids|add profile/i.test(n)) try { localStorage.setItem('tvhub_profile', n); } catch (e2) { } }
  }, true);
  if (IS_TOP) {
    setTimeout(() => { if (tvWindow()) pickProfile(); }, 1500);
    try { const after = sessionStorage.getItem('tvhub_after'); if (after) { sessionStorage.removeItem('tvhub_after'); if (after.startsWith('playfirst')) setTimeout(() => playFirst(after.slice(10)), 600); else if (after === 'ythistoryfirst') setTimeout(ytHistoryFirst, 600); else if (after === 'playnow') ensurePlaying(); } } catch (e) { }
    let pcBusy = false;
    const runCmd = (c) => { try { return runCmd2(c); } catch (e) { send('pagelog?m=' + encodeURIComponent('error: ' + e.message)); } };
    const runCmd2 = (c) => {
      for (const part of c.split('|')) {
        if (part.startsWith('goto ')) {
          const rest = c.slice(c.indexOf(part) + part.length + 1);
          try { if (rest) sessionStorage.setItem('tvhub_after', rest); } catch (e) { }
          location.href = part.slice(5);
          return;
        }
        if (part.startsWith('playfirst')) { playFirst(part.slice(10)); return; }
        if (part === 'ythistoryfirst') { ytHistoryFirst(); return; }
        if (part === 'sendurl') { const v = document.querySelector('video'); send('pageurl?u=' + encodeURIComponent(location.href) + '&t=' + encodeURIComponent(document.title) + '&s=' + (v ? Math.floor(v.currentTime) : -1)); return; }
        if (part.startsWith('pick ')) { pickItem(part.slice(5)); return; }
        if (part === 'list') { reportItems(); return; }
        if (part === 'back') { history.back(); return; }
        if (part === 'playvideo' || part === 'pausevideo') {
          const v = mainVideo() || [...document.querySelectorAll('video')].sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width)[0];
          if (!v) { const b = part === 'playvideo' && playButton(); if (b) { activate(b); ensurePlaying(); } return; }
          if (part === 'pausevideo') { if (!v.paused) { try { v.pause(); } catch (e) { } if (!v.paused) send('presskey?k=space'); } return; }
          if (v.paused) { v.play().catch(() => send('presskey?k=space')); }
          return;
        }
        // "skip 10 minutes" / "go back 30 seconds" / "skip to 1:20:00"
        if (part.startsWith('seek ')) { const n = Number(part.slice(5)); if (n) bigSeek(n, null); return; }
        if (part.startsWith('seekto ')) { const n = Number(part.slice(7)); if (n >= 0) bigSeek(0, n); return; }
        // "what quality is this playing in?": the real decoded size of the picture
        if (part === 'quality') {
          const v = mainVideo();
          if (!v || !v.videoHeight) { send('pagesay?m=' + encodeURIComponent('Nothing is playing in this app right now')); return; }
          const h = v.videoHeight, w = v.videoWidth, scrH = Math.round(screen.height * devicePixelRatio);
          const name = h >= 2000 ? '4K' : h >= 1400 ? '1440p' : h >= 1000 ? '1080p' : h >= 700 ? '720p' : h + 'p';
          const why = h < 2000 && scrH < 2000 ? ' - this screen is ' + scrH + 'p, so that is the most it will send' : '';
          send('pagesay?m=' + encodeURIComponent('It is playing in ' + name + ' (' + w + ' by ' + h + ')' + why));
          send('pagelog?m=' + encodeURIComponent('quality ' + location.host + ' ' + w + 'x' + h + ' screen ' + scrH));
          return;
        }
        if (part === 'fullvideo') {
          (async () => {
            const t0 = Date.now();
            while (Date.now() - t0 < 25000) {          // right after "play X": wait until the movie is actually playing
              if (document.fullscreenElement) return;
              const v = mainVideo();
              if (v && !v.paused && v.currentTime > 0.5) { send('presskey?k=f'); return; }
              await sleepMs(500);
            }
            send('presskey?k=f');
          })();
          return;
        }
        if (part.startsWith('moveto ')) { try { chrome.runtime.sendMessage({ moveTo: part.slice(7).split(',').map(Number) }); } catch (e) { } return; }
      }
    };
    const pagePoll = () => {
      if (!alive()) return;
      if (!tvWindow() || document.hidden) { setTimeout(pagePoll, 700); return; }     // a minimized or background copy of the app never takes your commands
      const asked = Date.now();
      try {
        chrome.runtime.sendMessage({ p: 'pagecmd?host=' + encodeURIComponent(location.hostname), want: true, long: true }, (r) => {
          if (r === '' && Date.now() - asked < 800) { setTimeout(pagePoll, 1500); return; }      // another window of this app took over: back off
          if (chrome.runtime.lastError || typeof r !== 'string') { setTimeout(pagePoll, 3000); return; }
          if (r) send('pagelog?m=' + encodeURIComponent('got "' + r.slice(0, 40) + '" on ' + location.pathname + (document.hidden ? ' (hidden window)' : '')));
          if (r && document.hidden) { send('pagerepush?host=' + encodeURIComponent(location.hostname) + '&c=' + encodeURIComponent(r)); setTimeout(pagePoll, 700); return; }   // not me: hand it back for the visible window
          if (r) runCmd(r);
          pagePoll();
        });
      } catch (e) { setTimeout(pagePoll, 3000); }
    };
    setTimeout(pagePoll, 800);
  }

  // ------------------------------------------------------------------ Spotify: play what you asked for, without opening the window
  // ("play Lucid Dreams" from a game). Fracture answers this question the moment you say it.
  if (IS_TOP && /(^|\.)open\.spotify\.com$/.test(location.hostname)) {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const setInput = (inp, v) => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; inp.focus(); set.call(inp, v); inp.dispatchEvent(new Event('input', { bubbles: true })); };
    const norm = (x) => { const t = (x || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim(); return t || (x || '').replace(/[\uFE0E\uFE0F\u200D\s]/g, '').trim(); };   // emoji-only names stay as their emoji
    // your playlists (the library list on the left), so Fracture knows their names
    function libItems() {
      return [...document.querySelectorAll('a[href^="/playlist/"], a[href="/collection/tracks"]')].filter(a => (a.innerText || a.getAttribute('aria-label') || '').trim().length);
    }
    let lastLib = '';
    function reportLib() {
      const names = [...new Set(libItems().filter(a => a.closest('nav, aside, [data-testid="rootlist"], [aria-label*="Library" i]')).map(a => (a.innerText || '').split('\n')[0].trim()).filter(n => n && n.length < 80))].slice(0, 60);
      const j = names.join('|');
      if (j && j !== lastLib) { lastLib = j; send('spplaylists?l=' + encodeURIComponent(j)); }
    }
    setTimeout(reportLib, 2500); setTimeout(reportLib, 8000); setInterval(reportLib, 60000);
    async function clickMainPlay(until) {
      const t0 = Date.now();
      while (Date.now() < until) {
        await sleep(350);
        // the big green Play of the playlist (any other play button only as a last resort)
        const bar = document.querySelector('main [data-testid="action-bar-row"] [data-testid="play-button"], main [data-testid="action-bar"] [data-testid="play-button"]') ||
          (Date.now() - t0 > 3500 ? document.querySelector('main button[data-testid="play-button"]') : null);
        if (bar && bar.getBoundingClientRect().width > 10) {
          if (/pause/i.test(bar.getAttribute('aria-label') || '')) return true;       // already playing it
          bar.click(); return true;
        }
      }
      return false;
    }
    async function spPlaylist(name) {
      const until = Date.now() + 20000, nn = norm(name);
      // 1. your own library first
      let best = null, bs = 0;
      for (let k = 0; k < 10 && !best; k++) {
        for (const a of libItems()) {
          const t = norm((a.innerText || a.getAttribute('aria-label') || '').split('\n')[0]);
          const sc = t === nn ? 3 : t.includes(nn) ? 2 : (nn.includes(t) && t.length > 2) ? 1 : 0;
          if (sc > bs) { bs = sc; best = a; }
        }
        if (!best) await sleep(400);
      }
      if (best) {
        const href = best.getAttribute('href');
        if (location.pathname !== href) best.click();
        const t0 = Date.now();
        while (location.pathname !== href && Date.now() - t0 < 5000) await sleep(200);
        return clickMainPlay(until);
      }
      // 2. not in your library: search Spotify's playlists
      const inp = document.querySelector('input[data-testid="search-input"], input[role="combobox"][type="search"], form[role="search"] input');
      await spSearch(inp, name, '/playlists');
      while (Date.now() < until) {
        await sleep(400);
        const chip = [...document.querySelectorAll('main a, main button, [role="tablist"] a, [role="tablist"] button')].find(e => /^playlists$/i.test((e.innerText || '').trim()));
        if (chip && !/\/playlists/.test(location.pathname)) { chip.click(); await sleep(700); }
        const card = document.querySelector('main a[href^="/playlist/"]');
        if (card) { const href = card.getAttribute('href'); card.click(); const t0 = Date.now(); while (location.pathname !== href && Date.now() - t0 < 5000) await sleep(200); return clickMainPlay(until); }
      }
      return false;
    }
    // Spotify (late 2026) only searches when you press Enter in the box: type it, press Enter, and if the page still isn't the results, go there directly
    async function spSearch(inp, text, tail) {
      const onResults = () => /^\/search\//.test(location.pathname) && decodeURIComponent(location.pathname).toLowerCase().includes(text.toLowerCase().split(' ')[0]);
      if (inp) {
        setInput(inp, text);
        await sleep(350);
        for (const type of ['keydown', 'keypress', 'keyup']) inp.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
        const f = inp.closest('form'); if (f) { try { if (f.requestSubmit) f.requestSubmit(); } catch (e) { } }
        const t0 = Date.now(); while (!onResults() && Date.now() - t0 < 1500) await sleep(150);
      }
      if (!onResults()) { history.pushState({}, '', '/search/' + encodeURIComponent(text) + tail); window.dispatchEvent(new PopStateEvent('popstate', { state: {} })); }
      try { inp && inp.blur(); } catch (e) { }
    }
    async function spPlay(q) {
      if (/^playlist:/i.test(q)) return spPlaylist(q.slice(9).trim());
      const want = q.toLowerCase();
      const inp = document.querySelector('input[data-testid="search-input"], input[role="combobox"][type="search"], form[role="search"] input');
      await spSearch(inp, q, '');
      const until = Date.now() + 15000, t0 = Date.now();
      while (Date.now() < until) {
        await sleep(300);
        if (!decodeURIComponent(location.pathname).toLowerCase().includes(want.split(' ')[0])) continue;
        if (Date.now() - t0 < 900) continue;            // give the new results a moment to replace the old ones
        const main = document.querySelector('main') || document.body;
        // Spotify (2026): the top result has a big "Play" button; result rows have "Play <title>" buttons
        const topBtn = main.querySelector('[data-testid="top-result-card"] [data-testid="play-button"], button[data-testid="play-button"]');
        if (topBtn) { topBtn.click(); return true; }
        const songRow = main.querySelector('[data-testid="tracklist-row"]');
        const rowBtn = (songRow && songRow.querySelector('button[aria-label^="Play" i]')) || main.querySelector('[data-testid="media"] button[aria-label^="Play " i], button[aria-label^="Play " i]');
        if (rowBtn) { rowBtn.click(); return true; }
        if (songRow) { songRow.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, view: window })); return true; }
      }
      send('pagelog?m=' + encodeURIComponent('spotify: no play button. path=' + location.pathname + ' input=' + !!inp + ' buttons=' + document.querySelectorAll('main button[data-testid="play-button"]').length + ' main=' + !!document.querySelector('main')));
      return false;
    }
    let busy = false, waiting = null;
    const playingNow = () => { const b = document.querySelector('[data-testid="control-button-playpause"]'); return !!b && /pause/i.test(b.getAttribute('aria-label') || ''); };
    const songNow = () => { const w = document.querySelector('[data-testid="now-playing-widget"]'); return ((w && w.getAttribute('aria-label')) || document.title || '').replace(/^Now playing:\s*/i, '').trim(); };
    // one song at a time: a new request while one is loading waits (the newest wins), and it only says "playing" once it really is
    async function runNext() {
      if (busy || !waiting) return;
      const r = waiting; waiting = null; busy = true;
      const before = songNow();
      let ok = false;
      try { ok = await spPlay(r); } catch (e) { ok = false; }
      if (ok) {
        const t0 = Date.now(); let good = false;
        while (Date.now() - t0 < 6000) { await sleep(300); if (playingNow() && (songNow() !== before || !before)) { good = true; break; } }
        if (!good && playingNow()) good = true;          // same song asked again: it's playing
        if (!good) send('pagelog?m=' + encodeURIComponent('spotify: clicked play but nothing started. button=' + ((document.querySelector('[data-testid="control-button-playpause"]') || {}).getAttribute ? document.querySelector('[data-testid="control-button-playpause"]').getAttribute('aria-label') : 'none') + ' title=' + document.title));
        if (good) send('spok?t=' + encodeURIComponent(songNow()) + '&q=' + encodeURIComponent(r)); else send('spfail?q=' + encodeURIComponent(r));
      } else send('spfail?q=' + encodeURIComponent(r));
      send('nowart?u=&t=');
      busy = false;
      if (waiting) runNext();
    }
    function poll() {
      if (!alive()) return;
      try {
        chrome.runtime.sendMessage({ p: 'spcmd', want: true, long: true }, (r) => {
          if (chrome.runtime.lastError || typeof r !== 'string') { setTimeout(poll, 4000); return; }
          if (r === '__pause' || r === '__play' || r === '__toggle') {      // pause / resume the music only
            const b = document.querySelector('[data-testid="control-button-playpause"]');
            if (b && (r === '__toggle' || (r === '__pause') === playingNow())) b.click();
            send('pagelog?m=' + encodeURIComponent('spotify: ' + r + (b ? '' : ' - no play button found')));
          }
          else if (r === '__next' || r === '__prev') {
            const b = document.querySelector(r === '__next' ? '[data-testid="control-button-skip-forward"]' : '[data-testid="control-button-skip-back"]');
            if (b) b.click();
            send('pagelog?m=' + encodeURIComponent('spotify: ' + r + (b ? '' : ' - button not found')));
            setTimeout(() => send('nowart?u=&t='), 1500);
          }
          else if (r) { waiting = r; runNext(); }
          poll();          // straight back to waiting (no timers: works even when Spotify is minimized)
        });
      } catch (e) { setTimeout(poll, 4000); }
    }
    poll();
  }

  if (IS_TOP) {
    let watchSent = '';
    setInterval(() => {
      if (!alive() || !tvWindow()) return;
      try {
        const v = mainVideo();
        if (!v || v.paused || !(v.currentTime > 30)) return;
        const md = navigator.mediaSession && navigator.mediaSession.metadata;
        let t = (md && md.title) || '';
        const nf = document.querySelector('[data-uia="video-title"]');
        if (nf) t = nf.innerText.replace(/\s*\n\s*/g, ' - ');
        if (!t || /^(video player|netflix|youtube)$/i.test(t)) { const og = document.querySelector('meta[property="og:title"]'); t = (og && og.content) || document.title; }
        t = t.replace(/\s*[|\u2013-]\s*(Netflix|YouTube|Disney\+|Max|Peacock|Crunchyroll|Paramount\+|Hulu|Prime Video|Tubi|Twitch).*$/i, '').replace(/^(watch|watching)\s+/i, '').trim();
        if (t && t !== watchSent) { watchSent = t; send('watching?h=' + encodeURIComponent(location.hostname) + '&t=' + encodeURIComponent(t)); }
      } catch (e) { }
    }, 15000);
    let artSent = '', artAt = 0;
    setInterval(() => {
      try {
        const ms = navigator.mediaSession, md = ms && ms.metadata;
        let url = '', title = '';
        if (md && md.artwork && md.artwork.length) {
          let best = null, bs = -1;
          for (const a of md.artwork) { const m = /(\d+)x(\d+)/.exec(a.sizes || ''); const z = m ? +m[1] : 0; if (z > bs) { bs = z; best = a; } }
          url = best ? best.src : ''; title = md.title || '';
        }
        if (!url && /(^|\.)spotify\.com$/.test(location.hostname)) {
          const im = document.querySelector('[data-testid="now-playing-widget"] img, [data-testid="cover-art-image"]');
          const tt = document.querySelector('[data-testid="context-item-link"], [data-testid="context-item-info-title"]');
          if (im && im.src) { url = im.src.replace(/ab67616d0000(4851|1e02)/, 'ab67616d0000b273'); title = tt ? tt.textContent : document.title; }
        }
        if (url && /^https:/.test(url) && (url + title !== artSent || Date.now() - artAt > 20000)) { artSent = url + title; artAt = Date.now(); send('nowart?u=' + encodeURIComponent(url) + '&t=' + encodeURIComponent(title)); }
      } catch (e) { }
    }, 2500);
  }

  // ------------------------------------------------------------------ console video controls: L1 = back 10 s, R1 = forward 10 s
  // (TV Hub sends F13 / F14 for those buttons - keys nobody types - so they never clash with a site's own shortcuts)
  let osd = null, osdTimer = 0;
  function showOsd(text) {
    if (!osd || !osd.isConnected) {
      osd = document.createElement('div');
      osd.setAttribute('data-tvhub', 'osd');
      osd.style.cssText = 'position:fixed;left:50%;top:18%;transform:translateX(-50%);z-index:2147483647;pointer-events:none;' +
        'padding:14px 28px;border-radius:999px;background:rgba(14,16,34,.78);color:#fff;font:600 28px/1.1 "Segoe UI",system-ui,sans-serif;' +
        'box-shadow:0 8px 30px rgba(0,0,0,.45);transition:opacity .25s;opacity:0;backdrop-filter:blur(6px)';
      document.documentElement.appendChild(osd);
    }
    if (accent) osd.style.border = '2px solid ' + accent[0];
    osd.textContent = text; osd.style.opacity = '1';
    clearTimeout(osdTimer); osdTimer = setTimeout(() => { if (osd) osd.style.opacity = '0'; }, 900);
  }
  function mainVideo() {
    if (Date.now() - hostsAt > 1500) allCandidates();
    let best = null, ba = 0;
    for (const v of allVideos()) {
      if (!(v.duration > 0)) continue;
      const q = v.getBoundingClientRect(), a = Math.max(0, q.width) * Math.max(0, q.height);
      if (a > ba) { ba = a; best = v; }
    }
    return best;
  }
  let seekSum = 0, seekSumAt = 0;
  function clock(s) { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0'); }
  function bigSeek(secs, to) {
    const span = (n) => { n = Math.abs(n); return n >= 60 ? (n % 60 ? Math.floor(n / 60) + ' min ' + (n % 60) + ' s' : (n / 60) + ' min') : n + ' s'; };
    if (/(^|\.)netflix\.com$/i.test(location.hostname)) {
      window.postMessage(to != null ? { tvhub: 'seek', to } : { tvhub: 'seek', secs }, '*');
      showOsd(to != null ? '\u23E9  ' + clock(to) : (secs < 0 ? '\u23EA  Back ' : '\u23E9  Ahead ') + span(secs)); return;
    }
    const v = mainVideo();
    if (!v) { if (to == null) seekBy(secs); return; }
    const t = to != null ? to : v.currentTime + secs;
    try { v.currentTime = Math.max(0, Math.min((v.duration || 1e9) - 1, t)); } catch (e) { return; }
    showOsd((to != null || secs > 0 ? '\u23E9  ' : '\u23EA  ') + clock(v.currentTime) + (to == null ? '   (' + (secs < 0 ? '-' : '+') + span(secs) + ')' : ''));
  }
  function seekBy(secs, quiet) {
    const now = Date.now();
    seekSum = now - seekSumAt < 1200 && Math.sign(seekSum) === Math.sign(secs) ? seekSum + secs : secs; seekSumAt = now;
    const label = (secs < 0 ? '\u23EA  ' : '') + (seekSum > 0 ? '+' : '\u2212') + Math.abs(seekSum) + ' s' + (secs > 0 ? '  \u23E9' : '');
    if (/(^|\.)netflix\.com$/i.test(location.hostname)) { window.postMessage({ tvhub: 'seek', secs }, '*'); showOsd(label); return true; }
    const v = mainVideo();
    if (!v) {           // the video is inside an embedded player: pass it on
      let sent = false;
      const fs = Array.from(document.querySelectorAll('iframe'));
      for (const r of hosts) { try { for (const f of r.querySelectorAll('iframe')) fs.push(f); } catch (e) { } }
      for (const f of fs) { if (!bigFrame(f.getBoundingClientRect())) continue; try { f.contentWindow.postMessage({ tvhub: 'seek', secs }, '*'); sent = true; } catch (e) { } }
      if (sent && !quiet) showOsd(label);
      return sent;
    }
    try { v.currentTime = Math.max(0, Math.min((v.duration || 1e9) - 0.5, v.currentTime + secs)); } catch (err) { return false; }
    if (!quiet) showOsd(label);
    return true;
  }
  window.addEventListener('keydown', (e) => {
    if (!e.isTrusted || !alive() || (e.key !== 'F13' && e.key !== 'F14')) return;
    if (seekBy(e.key === 'F13' ? -10 : 10)) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);

  // ------------------------------------------------------------------ input
  window.addEventListener('keydown', (e) => {
    if (!e.isTrusted || !alive()) return;
    lastInput = Date.now();
    if (!tvWindow()) return;
    // Circle inside a player: back out to the page
    if (!IS_TOP && entered && (e.key === 'Escape' || e.key === 'BrowserBack') && !document.fullscreenElement) {
      e.preventDefault(); e.stopImmediatePropagation(); exitFrame(null); return;
    }
    const dir = DIRS[e.key];
    if (dir) {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (document.fullscreenElement) return;
      const ae = deepActive();
      if (isTextInput(ae)) {
        if (ae.tagName === 'TEXTAREA' || ae.isContentEditable) return;
        if (dir === 'L' || dir === 'R') return;
      }
      if (ae && (ae.tagName === 'SELECT' || (ae.tagName === 'INPUT' && ae.type === 'range') || ae.getAttribute('role') === 'slider')) return;
      if (!NAV_ONLY && !ringOn && (dir === 'L' || dir === 'R') && bigVideoPlaying()) return;
      e.preventDefault(); e.stopImmediatePropagation();
      lastKey = Date.now(); mv = 0;
      if (!ringOn && cur && cur.rep.isConnected && onScreen(rectOfEls(cur.els))) { showRing(); return; }   // first press shows where you are
      navigate(dir, false);
      return;
    }
    if (e.key === 'Enter' && ringOn && cur && !cur.rep.isConnected) relocate();
    if (e.key === 'Enter' && ringOn && cur && cur.rep.isConnected && !isTextInput(deepActive())) {
      e.preventDefault(); e.stopImmediatePropagation();
      lastKey = Date.now();
      activate(cur.rep);
    }
  }, true);

  window.addEventListener('keyup', (e) => {
    if (!alive()) return;
    if (e.isTrusted && DIRS[e.key] && Date.now() - lastKey < 1500 && (ringOn || NAV_ONLY)) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);

  // a real mouse / air mouse moving hides the highlight (pointer mode)
  window.addEventListener('mousemove', (e) => {
    if (!e.isTrusted || !ringOn) return;
    if (Date.now() - lastKey < 900) return;
    mv += Math.abs(e.movementX || 0) + Math.abs(e.movementY || 0);
    if (mv > 40) { mv = 0; hideRing(); cursorOff(false); }
  }, true);
  window.addEventListener('mousemove', (e) => {        // pointer back for a real mouse even when the highlight is already gone
    if (!e.isTrusted || ringOn || !noCursor.isConnected || Date.now() - lastKey < 900) return;
    if (Math.abs(e.movementX || 0) + Math.abs(e.movementY || 0) > 6) cursorOff(false);
  }, true);
  window.addEventListener('pointerdown', (e) => { if (e.isTrusted) lastInput = Date.now(); }, true);

  let mbar = null, mbarTimer = 0;
  function mouseBar() {
    if (!IS_TOP || !tvWindow() || document.fullscreenElement && document.fullscreenElement.tagName === 'VIDEO') return;
    if (!mbar || !mbar.isConnected) {
      mbar = document.createElement('div'); mbar.setAttribute('data-tvhub', 'mousebar'); mbar.setAttribute('data-tvhub-v', chrome.runtime.getManifest().version);
      mbar.style.cssText = 'position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:2147483647;display:flex;gap:8px;padding:6px;border-radius:14px;background:rgba(20,21,28,.82);' +
        'box-shadow:0 6px 24px rgba(0,0,0,.45);border:1px solid rgba(255,255,255,.12);backdrop-filter:blur(8px);transition:opacity .2s;opacity:0;font:600 14px "Segoe UI",system-ui,sans-serif';
      const mk = (label, path) => {
        const b = document.createElement('button'); b.textContent = label;
        b.style.cssText = 'all:unset;cursor:pointer;color:#fff;padding:8px 14px;border-radius:10px;background:rgba(255,255,255,.08)';
        b.onmouseenter = () => b.style.background = 'rgba(255,255,255,.2)'; b.onmouseleave = () => b.style.background = 'rgba(255,255,255,.08)';
        b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); send(path); });
        return b;
      };
      mbar.appendChild(mk('\u2302  Home', 'apphome')); mbar.appendChild(mk('\u2715  Close app', 'appclose'));
      document.documentElement.appendChild(mbar);
    }
    mbar.style.opacity = '1'; mbar.style.pointerEvents = 'auto';
    clearTimeout(mbarTimer);
    mbarTimer = setTimeout(() => { if (mbar && !mbar.matches(':hover')) { mbar.style.opacity = '0'; mbar.style.pointerEvents = 'none'; } }, 3000);
  }
  // only when the mouse goes up to the very top edge (like a full-screen video's bar) - never over the page's own buttons
  window.addEventListener('mousemove', (e) => {
    if (!e.isTrusted || Date.now() - lastKey < 900) return;
    if (e.clientY <= 6) mouseBar();
    else if (mbar && mbar.style.opacity === '1' && e.clientY > 90 && !mbar.matches(':hover')) { clearTimeout(mbarTimer); mbar.style.opacity = '0'; mbar.style.pointerEvents = 'none'; }
  }, true);

  // search box selected -> TV Hub keyboard pops up; leaving it -> keyboard goes away
  // only when YOU move into the box (a page that puts the cursor there by itself, e.g. Netflix after a search, doesn't count)
  let userInputAt = 0;
  for (const ev of ['keydown', 'pointerdown', 'mousedown', 'touchstart']) document.addEventListener(ev, (e) => { if (e.isTrusted) userInputAt = Date.now(); }, true);
  document.addEventListener('focusin', (e) => {
    const t = (e.composedPath && e.composedPath()[0]) || e.target;
    if (isTextInput(t) && tvWindow() && !autoSearching && Date.now() - userInputAt < 1500) send('osk/show');      // every search / text box brings up the keyboard
  }, true);
  // picking a box that already had the focus
  document.addEventListener('click', (e) => {
    const t = (e.composedPath && e.composedPath()[0]) || e.target;
    if (isTextInput(t) && tvWindow() && !autoSearching) send('osk/show');
  }, true);
  document.addEventListener('focusout', (e) => {
    const t = (e.composedPath && e.composedPath()[0]) || e.target;
    if (isTextInput(t)) send('osk/hide');
  }, true);
})();

// Jarvis asks Claude for help: Fracture opens his saved Claude chat with a one-time code in the address; this types the message Fracture
// gives for that code (only Fracture on this PC knows it - a link from anywhere else can't make it send anything) and presses Send
(() => {
  if (window !== window.top || location.hostname !== 'claude.ai') return;
  const m = location.hash.match(/jarvis-msg=([A-Za-z0-9]{16,})/); if (!m) return;
  try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { }
  chrome.runtime.sendMessage({ jarvisMsg: m[1] }, (r) => {
    const text = r && r.t; if (!text) return;
    let tries = 0;
    const t = setInterval(() => {
      if (++tries > 80) { clearInterval(t); return; }
      const box = document.querySelector('div[contenteditable="true"].ProseMirror, div[contenteditable="true"][role="textbox"], div[contenteditable="true"], textarea');
      if (!box) return;
      clearInterval(t);
      box.focus();
      if (box.tagName === 'TEXTAREA') { const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(box, text); box.dispatchEvent(new Event('input', { bubbles: true })); }
      else document.execCommand('insertText', false, text);
      let k = 0;
      const s = setInterval(() => {
        k++;
        const b = document.querySelector('button[aria-label*="send" i]:not([disabled]), button[data-testid*="send" i]:not([disabled])');
        if (b) { clearInterval(s); b.click(); }
        else if (k > 20) { clearInterval(s); box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true })); }
      }, 500);
    }, 500);
  });
})();
