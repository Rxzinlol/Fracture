// Fracture: YouTube always plays at the best quality the screen can show (4K on a 4K TV), once per video - if you pick
// a quality yourself in the player, that choice is kept for that video.
(() => {
  let doneFor = '';
  function best(levels) {
    const scr = Math.round(screen.height * (window.devicePixelRatio || 1));
    const map = { highres: 4320, hd2160: 2160, hd1440: 1440, hd1080: 1080, hd720: 720, large: 480, medium: 360, small: 240, tiny: 144 };
    const ok = levels.filter(l => map[l] && map[l] <= Math.max(scr, 1080) * 1.05);   // never below 1080p, never above the screen (4K TV -> 2160p)
    return ok.length ? ok[0] : levels.find(l => l !== 'auto');
  }
  setInterval(() => {
    try {
      const p = document.getElementById('movie_player');
      if (!p || !p.getVideoData || !p.getAvailableQualityLevels) return;
      const id = (p.getVideoData() || {}).video_id || '';
      if (!id || id === doneFor) return;
      const levels = p.getAvailableQualityLevels();
      if (!levels || levels.length < 2) return;
      const q = best(levels);
      if (!q) return;
      if (p.setPlaybackQualityRange) p.setPlaybackQualityRange(q, q);
      if (p.setPlaybackQuality) p.setPlaybackQuality(q);
      doneFor = id;
      console.log('[Fracture] YouTube quality ->', q);
    } catch (e) { }
  }, 1500);
})();
