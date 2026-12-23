// TV Hub - TV Mode: Netflix only. Netflix ignores normal skipping on its video, so L1 / R1 (-10 s / +10 s) go through its own player.
(() => {
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window || !d || d.tvhub !== 'seek') return;
    try {
      const vp = window.netflix.appContext.state.playerApp.getAPI().videoPlayer;
      const ids = vp.getAllPlayerSessionIds();
      const p = vp.getVideoPlayerBySessionId(ids[ids.length - 1]);
      const t = Math.max(0, Math.min(p.getDuration() - 1000, d.to != null ? d.to * 1000 : p.getCurrentTime() + d.secs * 1000));
      p.seek(t);
      window.postMessage({ tvhub: 'seeked', ok: true }, '*');
    } catch (err) { window.postMessage({ tvhub: 'seeked', ok: false }, '*'); }
  });
})();
