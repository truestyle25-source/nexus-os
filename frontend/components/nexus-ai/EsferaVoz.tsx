'use client';

/**
 * Esfera do Modo Voz da ATMA (15/12/2026, pedido do Samuel): um anel de ondas luminosas
 * (laranja no alto, rosa nas laterais, azul embaixo) que se mexe com a voz.
 *
 *  - ATMA falando: a amplitude vem do áudio de verdade (Web Audio, AnalyserNode ligado ao
 *    <audio> da voz neural). Se a fala for a voz reserva do navegador (speechSynthesis, que não
 *    expõe o áudio), a esfera simula o ritmo de uma fala.
 *  - Ouvindo: respiração calma. O microfone NÃO é aberto aqui: no celular, abrir o microfone
 *    uma segunda vez pode derrubar o reconhecimento de voz que já está ouvindo.
 *  - Pensando: gira devagar, com brilho médio.
 *
 * Desenho em <canvas> (2D), ~50 anéis finos com ruído suave somados com 'lighter'. Respeita
 * prefers-reduced-motion (anda mais devagar). O laço para quando o componente sai da tela.
 */
import { useEffect, useRef, type MutableRefObject } from 'react';

export type EstadoVoz = 'idle' | 'listening' | 'thinking' | 'speaking';

type Props = {
  estado: EstadoVoz;
  /** O <audio> que está tocando a voz da ATMA (pode mudar a cada fala). */
  audioRef: MutableRefObject<HTMLAudioElement | null>;
  tamanho?: number;
  onClick?: () => void;
  titulo?: string;
};

// Um AudioContext e uma fonte por <audio> (createMediaElementSource só pode ser chamado uma vez
// por elemento). Ficam no módulo para sobreviver a re-renderizações.
let contexto: AudioContext | null = null;
const fontes = new WeakMap<HTMLAudioElement, AnalyserNode>();

function analisadorDo(audio: HTMLAudioElement): AnalyserNode | null {
  const ja = fontes.get(audio);
  if (ja) return ja;
  try {
    const Ctx = window.AudioContext || (window as any).webkitAudioContext;
    if (!Ctx) return null;
    contexto ??= new Ctx();
    if (contexto.state === 'suspended') void contexto.resume();
    // Com o contexto parado, ligar o <audio> nele deixaria a fala MUDA: nesse caso não liga e
    // a esfera usa o ritmo simulado.
    if (contexto.state !== 'running') return null;
    const fonte = contexto.createMediaElementSource(audio);
    const an = contexto.createAnalyser();
    an.fftSize = 512;
    an.smoothingTimeConstant = 0.6;
    fonte.connect(an);
    an.connect(contexto.destination);
    fontes.set(audio, an);
    return an;
  } catch {
    return null;
  }
}

/** Nível (0–1) do áudio pelo RMS da forma de onda. */
function nivelDo(an: AnalyserNode, buf: Uint8Array): number {
  an.getByteTimeDomainData(buf);
  let soma = 0;
  for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; soma += v * v; }
  return Math.min(1, Math.sqrt(soma / buf.length) * 3.2);
}

/** Ritmo de fala simulado: sílabas (picos curtos) dentro de frases, com pausas. */
function falaSimulada(t: number): number {
  const silaba = Math.max(0, Math.sin(t * 13.0) * 0.5 + Math.sin(t * 7.3 + 1.1) * 0.35 + Math.sin(t * 21.7) * 0.15);
  const frase = Math.sin(t * 0.9) > -0.55 ? 1 : 0.15;
  return Math.min(1, silaba * frase * 0.9);
}

export default function EsferaVoz({ estado, audioRef, tamanho = 280, onClick, titulo }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const estadoRef = useRef(estado);
  estadoRef.current = estado;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    // A esfera ocupa ~62% do quadro; o resto é espaço para as ondas e o brilho.
    const lado = Math.round(tamanho * 1.35);
    canvas.width = lado * dpr; canvas.height = lado * dpr;
    canvas.style.width = `${lado}px`; canvas.style.height = `${lado}px`; canvas.style.maxWidth = 'none'; canvas.style.flexShrink = '0';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const lento = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0.35 : 1;
    const ANEIS = 48;
    const PONTOS = 150;
    const cx = lado / 2; const cy = lado / 2; const R = tamanho * 0.34;
    const buf = new Uint8Array(256);
    let nivel = 0; let giro = 0; let raf = 0; let ultimo = performance.now(); let tempo = 0;

    const grad = ctx.createLinearGradient(0, cy - R * 1.4, 0, cy + R * 1.4);
    grad.addColorStop(0, '#ffb15e');
    grad.addColorStop(0.18, '#ff5a3c');
    grad.addColorStop(0.42, '#ff5fa8');
    grad.addColorStop(0.62, '#c69cff');
    grad.addColorStop(0.85, '#5aa8ff');
    grad.addColorStop(1, '#8fd3ff');

    const quadro = (agora: number) => {
      const dt = Math.min(0.05, (agora - ultimo) / 1000); ultimo = agora;
      tempo += dt * lento;
      const est = estadoRef.current;

      // Alvo de amplitude por estado.
      let alvo = 0.08;
      if (est === 'speaking') {
        const a = audioRef.current;
        const an = a && !a.paused ? analisadorDo(a) : null;
        alvo = an ? 0.12 + nivelDo(an, buf) * 0.95 : 0.15 + falaSimulada(tempo) * 0.75;
      } else if (est === 'listening') alvo = 0.14 + (Math.sin(tempo * 1.6) * 0.5 + 0.5) * 0.12;
      else if (est === 'thinking') alvo = 0.22 + Math.sin(tempo * 3.1) * 0.06;
      // Sobe rápido, desce devagar (como um medidor de áudio).
      nivel += (alvo - nivel) * (alvo > nivel ? 0.35 : 0.08);
      giro += dt * (est === 'thinking' ? 0.9 : 0.25) * lento;

      ctx.clearRect(0, 0, lado, lado);

      // Brilho de fundo.
      const halo = ctx.createRadialGradient(cx, cy, R * 0.6, cx, cy, R * 1.7);
      halo.addColorStop(0, `rgba(120,90,255,${0.10 + nivel * 0.12})`);
      halo.addColorStop(1, 'rgba(20,20,40,0)');
      ctx.fillStyle = halo; ctx.fillRect(0, 0, lado, lado);

      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = grad;
      const amp = R * (0.05 + nivel * 0.26);
      for (let k = 0; k < ANEIS; k++) {
        const f = k / (ANEIS - 1);
        const raio = R * (0.8 + f * 0.24);
        const fase = k * 0.21;
        ctx.beginPath();
        for (let i = 0; i <= PONTOS; i++) {
          const th = (i / PONTOS) * Math.PI * 2;
          // Ondas mais fortes no alto e embaixo (como na referência), suaves nas laterais.
          const polo = 0.55 + 0.45 * Math.abs(Math.sin(th));
          const ruido =
            Math.sin(th * 3 + tempo * 1.3 + fase + giro) * 0.45 +
            Math.sin(th * 7 - tempo * 2.1 + fase * 1.7) * 0.3 +
            Math.sin(th * 13 + tempo * 3.4 - fase * 0.9) * 0.18 * (0.4 + nivel) +
            Math.sin(th * 23 - tempo * 5.2 + fase * 2.3) * 0.07 * nivel * 2;
          const r = raio + amp * ruido * polo * (0.6 + f * 0.8);
          const x = cx + Math.cos(th) * r;
          const y = cy + Math.sin(th) * r;
          if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
        }
        ctx.globalAlpha = 0.09 + f * 0.13 + nivel * 0.1;
        ctx.lineWidth = 0.7 + f * 0.5;
        // Brilho (como na referência): só em alguns anéis, para não pesar no celular.
        if (k % 8 === 7) { ctx.shadowColor = 'rgba(255,130,190,0.7)'; ctx.shadowBlur = 10 + nivel * 14; } else ctx.shadowBlur = 0;
        ctx.stroke();
      }

      // Meridianos finos dentro da esfera (dão o volume da bola).
      ctx.globalAlpha = 0.05 + nivel * 0.04;
      ctx.lineWidth = 0.6;
      for (let m = 0; m < 14; m++) {
        const ang = (m / 14) * Math.PI + giro * 0.6;
        const rx = Math.abs(Math.cos(ang)) * R * 0.92 + 1;
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, R * 0.92, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.shadowBlur = 0;
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      raf = requestAnimationFrame(quadro);
    };
    raf = requestAnimationFrame(quadro);
    return () => cancelAnimationFrame(raf);
  }, [tamanho, audioRef]);

  return (
    <button
      type="button"
      onClick={onClick}
      title={titulo}
      aria-label={titulo ?? 'Modo voz'}
      className="esfera-voz"
      style={{ position: 'absolute', left: '50%', top: '50%', transform: 'translate(-50%, -50%)', width: Math.round(tamanho * 1.35), height: Math.round(tamanho * 1.35), background: 'transparent', border: 'none', padding: 0, cursor: 'pointer', display: 'grid', placeItems: 'center', zIndex: 2 }}
    >
      <canvas ref={canvasRef} aria-hidden="true" />
    </button>
  );
}
