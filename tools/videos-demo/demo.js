(function () {
  var TL = window.TL, cap = document.getElementById('capt');
  var jan = document.getElementById('jan'), camEl = document.getElementById('cam');
  var A = document.getElementById('a'), B = document.getElementById('b');
  var cur = document.getElementById('cur'), rip = document.getElementById('rip'), hl = document.getElementById('hl');
  var ease = function (x) { x = Math.max(0, Math.min(1, x)); return x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
  var lerp = function (a, b, k) { return a + (b - a) * k; };
  TL.scenes.forEach(function (s) { s.w = s.cap.split(/\s+/); var tot = 0; s.cum = s.w.map(function (w) { tot += w.length + 1; return tot; }); s.tot = tot; });
  function cenaDe(T) { var i = TL.scenes.findIndex(function (s) { return T >= s.s && T < s.e; }); return i < 0 ? TL.scenes.length - 1 : i; }
  function segDe(T) { for (var i = 0; i < TL.segs.length; i++) if (T >= TL.segs[i].t0 && T < TL.segs[i].t1) return i; return -1; }
  function view(c) {
    var z = c[2], vw = TL.JW / z, vh = TL.JH / z;
    var cx = vw >= TL.W ? TL.W / 2 : Math.max(vw / 2, Math.min(TL.W - vw / 2, c[0]));
    var cy = vh >= TL.H ? TL.H / 2 : Math.max(vh / 2, Math.min(TL.H - vh / 2, c[1]));
    return { x0: cx - vw / 2, y0: cy - vh / 2, z: z };
  }
  var atual = -1;
  async function trocar(img, src) { if (img.getAttribute('src') !== src) { img.setAttribute('src', src); try { await img.decode(); } catch (e) {} } }
  window.setTime = async function (T) {
    document.getAnimations().forEach(function (a) { a.pause(); a.currentTime = T * 1000; });
    var ci = cenaDe(T), sc = TL.scenes[ci];
    // legenda karaokê
    if (ci !== atual) { cap.innerHTML = '<p>' + sc.w.map(function (w) { return '<w>' + w + '</w>'; }).join(' ') + '</p>'; atual = ci; }
    var p = (T - sc.a0) / (sc.a1 - sc.a0), lim = p * sc.tot, ws = cap.firstChild.children;
    for (var k = 0; k < ws.length; k++) {
      var on = T >= sc.a0 && (sc.cum[k] - sc.w[k].length - 1) <= lim;
      ws[k].className = on ? ((p < 1 && sc.cum[k] >= lim) ? 'on now' : 'on') : '';
    }
    cap.style.opacity = T > sc.e - .3 && ci < TL.scenes.length - 1 ? Math.max(0, (sc.e - T) / .3) : 1;
    // janela com a tela gravada
    var si = segDe(T);
    if (!sc.tela || si < 0) { jan.style.opacity = 0; return; }
    var fin = Math.min(1, (T - sc.s) / .4), fout = Math.min(1, (sc.e - T) / .35), vis = Math.min(fin, fout);
    jan.style.opacity = vis; jan.style.transform = 'translateY(' + ((1 - ease(fin)) * 26) + 'px) scale(' + (0.96 + 0.04 * ease(vis)) + ')';
    var s = TL.segs[si], ant = si > 0 && TL.segs[si - 1].t1 >= s.t0 - .01 && TL.segs[si - 1].t0 >= sc.s - .01 ? TL.segs[si - 1] : null;
    await trocar(A, s.src);
    var fb = ant && ant.src !== s.src ? 1 - Math.min(1, (T - s.t0) / .16) : 0;
    if (fb > 0) { await trocar(B, ant.src); B.style.opacity = fb; } else B.style.opacity = 0;
    // câmera
    var kc = ant ? ease((T - s.t0) / Math.max(.25, Math.min(.75, s.t1 - s.t0))) : 1;
    var c0 = ant ? ant.cam : s.cam, c = [lerp(c0[0], s.cam[0], kc), lerp(c0[1], s.cam[1], kc), lerp(c0[2], s.cam[2], kc)];
    var drift = 1 + .025 * Math.min(1, (T - sc.s) / (sc.e - sc.s)); c[2] *= drift;
    var v = view(c);
    camEl.style.transform = 'translate(' + (-v.x0 * v.z) + 'px,' + (-v.y0 * v.z) + 'px) scale(' + v.z + ')';
    // cursor
    if (s.cur) {
      var p0 = ant && ant.cur ? ant.cur : s.cur, kk = ease((T - s.t0) / .45);
      var px = lerp(p0[0], s.cur[0], kk), py = lerp(p0[1], s.cur[1], kk);
      var sx = (px - v.x0) * v.z, sy = (py - v.y0) * v.z;
      var press = s.click ? Math.max(0, 1 - Math.abs((T - s.t0) - .08) / .12) : 0;
      cur.style.opacity = vis; cur.style.transform = 'translate(' + (sx - 4) + 'px,' + (sy - 2) + 'px) scale(' + (1 - .18 * press) + ')';
      if (s.click && T - s.t0 < .55) { var r = (T - s.t0) / .55; rip.style.opacity = (1 - r) * .95; rip.style.left = sx + 'px'; rip.style.top = sy + 'px'; rip.style.transform = 'scale(' + (.35 + 1.1 * r) + ')'; }
      else rip.style.opacity = 0;
    } else { cur.style.opacity = 0; rip.style.opacity = 0; }
    // destaque
    if (s.hl) {
      var h = s.hl, kh = Math.min(1, (T - s.t0) / .3);
      hl.style.opacity = kh * vis; hl.style.left = ((h.x - 6 - v.x0) * v.z) + 'px'; hl.style.top = ((h.y - 6 - v.y0) * v.z) + 'px';
      hl.style.width = ((h.w + 12) * v.z) + 'px'; hl.style.height = ((h.h + 12) * v.z) + 'px';
    } else hl.style.opacity = 0;
  };
  window.setTime(0);
})();
