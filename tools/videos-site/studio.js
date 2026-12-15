(function () {
  var TL = window.TL, cap = document.getElementById('cap');
  var brl = function (n) { return 'R$ ' + n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  var ease = function (x) { return 1 - Math.pow(1 - x, 3); };
  // legenda: palavras da cena, acesas conforme o tempo da fala (peso pelo tamanho da palavra)
  TL.scenes.forEach(function (s) {
    s.w = s.cap.split(/\s+/); var tot = 0; s.cum = s.w.map(function (w) { tot += w.length + 1; return tot; }); s.tot = tot;
  });
  var atual = -1;
  window.setTime = function (T) {
    document.getAnimations().forEach(function (a) { a.pause(); a.currentTime = T * 1000; });
    document.querySelectorAll('[data-count]').forEach(function (el) {
      var sc = el.closest('.scene'), s0 = parseFloat(getComputedStyle(sc).getPropertyValue('--s'));
      var from = s0 + parseFloat(el.dataset.from), d = parseFloat(el.dataset.dur), alvo = parseFloat(el.dataset.count);
      var x = Math.max(0, Math.min(1, (T - from) / d)), v = alvo * ease(x);
      if (el.dataset.money) el.textContent = brl(v);
      else if (el.dataset.hours) { var m = Math.round(v * 60); el.textContent = '+' + Math.floor(m / 60) + 'h' + String(m % 60).padStart(2, '0'); }
      else el.textContent = Math.round(v).toLocaleString('pt-BR') + (el.dataset.suf || '');
    });
    var i = TL.scenes.findIndex(function (s) { return T >= s.s && T < s.e; });
    if (i < 0) i = TL.scenes.length - 1;
    var s = TL.scenes[i];
    if (i !== atual) { cap.innerHTML = '<p>' + s.w.map(function (w) { return '<w>' + w + '</w>'; }).join(' ') + '</p>'; atual = i; }
    var p = (T - s.a0) / (s.a1 - s.a0), lim = p * s.tot, ws = cap.firstChild.children;
    for (var k = 0; k < ws.length; k++) {
      var on = T >= s.a0 && (s.cum[k] - s.w[k].length - 1) <= lim;
      ws[k].className = on ? ((p < 1 && s.cum[k] >= lim) ? 'on now' : 'on') : '';
    }
    cap.style.opacity = T > s.e - .35 && i < TL.scenes.length - 1 ? Math.max(0, (s.e - T) / .35) : 1;
  };
  window.setTime(0);
})();
