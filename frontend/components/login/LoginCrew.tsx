'use client';

import { useEffect, useRef } from 'react';

/**
 * Personagens animados da tela de login.
 * - Seguem o ponteiro/toque com os olhos.
 * - Olham para o texto do campo marcado com data-crew="email".
 * - Desviam o olhar quando o campo data-crew="senha" está oculto,
 *   e espiam quando a senha está visível (senhaVisivel).
 * - `reacao` muda (contador) para disparar pulo (ok) ou balanço (erro).
 */
export default function LoginCrew({
  senhaVisivel,
  reacao,
}: {
  senhaVisivel: boolean;
  reacao: { tipo: 'ok' | 'erro'; n: number } | null;
}) {
  const crewRef = useRef<HTMLDivElement>(null);
  const visivelRef = useRef(senhaVisivel);
  const renderRef = useRef<() => void>(() => {});

  useEffect(() => {
    visivelRef.current = senhaVisivel;
    renderRef.current();
  }, [senhaVisivel]);

  useEffect(() => {
    const crew = crewRef.current;
    if (!crew) return;
    const chars = Array.from(crew.querySelectorAll<HTMLElement>('.lc-ch'));
    let target = { x: window.innerWidth / 2, y: window.innerHeight * 0.7 };
    let ativo: HTMLInputElement | null = null;

    const modo = () => {
      if (!ativo) return 'idle';
      if (ativo.dataset.crew === 'email') return 'email';
      return visivelRef.current ? 'peek' : 'hide';
    };

    const caret = (input: HTMLInputElement) => {
      const r = input.getBoundingClientRect();
      const frac = Math.min(input.value.length / 28, 1);
      return { x: r.left + 10 + frac * (r.width - 20), y: r.top + r.height / 2 };
    };

    const lookAt = (ch: HTMLElement, p: { x: number; y: number }, max: number) => {
      const face = ch.querySelector<HTMLElement>('.lc-face')!;
      const r = face.getBoundingClientRect();
      const dx = p.x - (r.left + r.width / 2);
      const dy = p.y - (r.top + r.height / 2);
      const d = Math.hypot(dx, dy) || 1;
      const k = Math.min(d / 180, 1);
      const ox = (dx / d) * max * k, oy = (dy / d) * max * k;
      ch.querySelectorAll<HTMLElement>('.lc-pupil,.lc-dot').forEach(el => {
        el.style.transform = `translate(${ox}px,${oy}px)`;
      });
      face.style.transform = `translate(${ox * 1.3}px,${oy * 1.1}px)`;
      return dx / d;
    };

    const render = () => {
      const m = modo();
      chars.forEach((ch, i) => {
        ch.classList.remove('lc-closed');
        if (m === 'hide') {
          lookAt(ch, { x: -9999, y: -2000 }, 4);
          const lean = [-10, -8, -6, -7][i];
          ch.style.transform = `skewX(${-lean * 0.6}deg) rotate(${lean * 0.4}deg)`;
          if (ch.id === 'lc-dark' || ch.id === 'lc-orange') ch.classList.add('lc-closed');
        } else if (m === 'peek' && ativo) {
          const dir = lookAt(ch, caret(ativo), 4);
          const lean = ch.id === 'lc-purple' ? 14 : 8;
          ch.style.transform = `skewX(${-dir * lean}deg)`;
        } else {
          const p = m === 'email' && ativo ? caret(ativo) : target;
          const dir = lookAt(ch, p, 4);
          const lean = m === 'email' ? 10 : 5;
          ch.style.transform = `skewX(${-dir * lean * (0.6 + i * 0.15)}deg)`;
        }
      });
      const om = crew.querySelector<HTMLElement>('#lc-orange .lc-mouth')!;
      const ym = crew.querySelector<HTMLElement>('#lc-yellow .lc-mouth')!;
      if (m === 'peek') { om.style.width = '10px'; om.style.height = '10px'; om.style.borderRadius = '50%'; }
      else { om.style.width = '22px'; om.style.height = '4px'; om.style.borderRadius = '3px'; }
      ym.style.transform = m === 'hide' ? 'rotate(-12deg)' : 'rotate(0)';
    };
    renderRef.current = render;

    const onMove = (e: PointerEvent) => { target = { x: e.clientX, y: e.clientY }; if (!ativo) render(); };
    const onTouch = (e: TouchEvent) => { const t = e.touches[0]; if (t) { target = { x: t.clientX, y: t.clientY }; if (!ativo) render(); } };
    const onFocusIn = (e: FocusEvent) => {
      const el = e.target as HTMLElement;
      ativo = el instanceof HTMLInputElement && el.dataset.crew ? el : null;
      render();
    };
    const onFocusOut = () => {
      setTimeout(() => {
        const el = document.activeElement;
        ativo = el instanceof HTMLInputElement && el.dataset.crew ? el : null;
        render();
      }, 0);
    };
    const onInput = (e: Event) => { if (e.target === ativo) render(); };

    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerdown', onMove);
    window.addEventListener('touchmove', onTouch, { passive: true });
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    document.addEventListener('input', onInput);

    let blinkTimer: ReturnType<typeof setTimeout>;
    const blink = () => {
      const ch = chars[Math.floor(Math.random() * chars.length)];
      if (modo() !== 'hide') {
        ch.classList.add('lc-blink');
        setTimeout(() => ch.classList.remove('lc-blink'), 140);
      }
      blinkTimer = setTimeout(blink, 900 + Math.random() * 2200);
    };
    blink();
    render();

    return () => {
      clearTimeout(blinkTimer);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerdown', onMove);
      window.removeEventListener('touchmove', onTouch);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      document.removeEventListener('input', onInput);
    };
  }, []);

  useEffect(() => {
    if (!reacao || !crewRef.current) return;
    const cls = reacao.tipo === 'ok' ? 'lc-hop' : 'lc-shake';
    const chars = Array.from(crewRef.current.querySelectorAll<HTMLElement>('.lc-ch'));
    const timers = chars.map((ch, i) => {
      ch.classList.remove('lc-hop', 'lc-shake');
      void ch.offsetWidth;
      return setTimeout(() => ch.classList.add(cls), i * 70);
    });
    return () => timers.forEach(clearTimeout);
  }, [reacao]);

  const olhos = (
    <div className="lc-face">
      <div className="lc-eye"><div className="lc-pupil" /></div>
      <div className="lc-eye"><div className="lc-pupil" /></div>
    </div>
  );
  const pontos = (
    <div className="lc-face"><div className="lc-dot" /><div className="lc-dot" /></div>
  );

  return (
    <div className="lc-stage" aria-hidden="true">
      <style>{CSS}</style>
      <div className="lc-crew" ref={crewRef}>
        <div className="lc-ch" id="lc-purple">{olhos}</div>
        <div className="lc-ch" id="lc-dark">{olhos}</div>
        <div className="lc-ch" id="lc-yellow">{pontos}<div className="lc-mouth" /></div>
        <div className="lc-ch" id="lc-orange">{pontos}<div className="lc-mouth" /></div>
      </div>
      <div className="lc-floor" />
    </div>
  );
}

const CSS = `
.lc-stage{position:relative;height:230px;margin:6px auto 0;width:100%;max-width:340px}
@media(min-width:860px){.lc-stage{height:380px;max-width:440px}}
.lc-crew{position:absolute;left:50%;bottom:0;width:300px;height:220px;transform:translateX(-50%) scale(.78);transform-origin:bottom center}
@media(min-width:860px){.lc-crew{transform:translateX(-50%) scale(1.25)}}
.lc-floor{position:absolute;left:50%;bottom:-2px;width:280px;height:14px;transform:translateX(-50%);background:radial-gradient(ellipse at center,#00000080,transparent 70%)}
.lc-ch{position:absolute;bottom:0;transform-origin:50% 100%;transition:transform .45s cubic-bezier(.34,1.56,.64,1)}
.lc-face{position:absolute;display:flex;gap:9px;transition:transform .25s ease-out}
.lc-eye{width:15px;height:15px;border-radius:50%;background:#fff;position:relative;overflow:hidden;transition:height .12s}
.lc-pupil{position:absolute;width:7px;height:7px;border-radius:50%;background:#111;left:4px;top:4px;transition:transform .08s linear}
.lc-dot{width:7px;height:7px;border-radius:50%;background:#111;transition:transform .08s linear,height .12s}
.lc-blink .lc-eye,.lc-closed .lc-eye{height:2px;margin-top:6px}
.lc-blink .lc-dot{height:1px;margin-top:3px}
.lc-closed .lc-dot{height:2px;margin-top:3px}
.lc-mouth{position:absolute;background:#111;border-radius:3px;transition:all .3s}
#lc-purple{left:28px;width:92px;height:200px;background:#6d28d9;border-radius:6px 6px 0 0;z-index:1;box-shadow:inset -8px 0 0 #00000022}
#lc-purple .lc-face{top:26px;left:22px}
#lc-dark{left:104px;width:68px;height:150px;background:#2a2440;border-radius:6px 6px 0 0;z-index:2;box-shadow:inset 0 0 0 1px #ffffff14}
#lc-dark .lc-face{top:22px;left:14px;gap:8px}
#lc-dark .lc-eye{width:14px;height:14px}
#lc-orange{left:118px;width:160px;height:84px;background:#f4793b;border-radius:80px 80px 0 0;z-index:4}
#lc-orange .lc-face{top:30px;left:58px;gap:12px}
#lc-orange .lc-mouth{width:22px;height:4px;left:66px;top:52px}
#lc-yellow{left:176px;width:76px;height:126px;background:#e8d21d;border-radius:38px 38px 0 0;z-index:3}
#lc-yellow .lc-face{top:30px;left:20px;gap:14px}
#lc-yellow .lc-mouth{width:28px;height:4px;left:24px;top:56px}
.lc-shake{animation:lc-shake .5s}
@keyframes lc-shake{0%,100%{translate:0}20%{translate:-7px}40%{translate:7px}60%{translate:-5px}80%{translate:4px}}
.lc-hop{animation:lc-hop .6s cubic-bezier(.34,1.56,.64,1)}
@keyframes lc-hop{0%,100%{translate:0 0}40%{translate:0 -22px}}
@media(prefers-reduced-motion:reduce){.lc-ch,.lc-face,.lc-pupil,.lc-dot{transition:none}.lc-shake,.lc-hop{animation:none}}
`;
