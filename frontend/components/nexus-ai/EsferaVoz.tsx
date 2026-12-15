'use client';

/**
 * Esfera do Modo Voz do NEXUS (15/12/2026, pedido do Samuel): um anel de ondas luminosas
 * (laranja no alto, rosa nas laterais, azul embaixo) que se mexe com a voz.
 *
 *  - NEXUS falando: a amplitude vem do áudio de verdade (Web Audio, AnalyserNode ligado ao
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
  /** O <audio> que está tocando a voz do NEXUS (pode mudar a cada fala). */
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
    const pequeno = tamanho < 280 || window.innerWidth < 640;
    const ANEIS = pequeno ? 60 : 90;
    const MERIDIANOS = pequeno ? 22 : 34;
    const PONTOS = pequeno ? 140 : 180;
    const cx = lado / 2; const cy = lado / 2; const R = tamanho * 0.36;
    const buf = new Uint8Array(256);
    let nivel = 0; let giro = 0; let raf = 0; let ultimo = performance.now(); let tempo = 0;

    // As linhas são desenhadas numa camada à parte e coladas duas vezes: uma desfocada (o brilho)
    // e uma nítida por cima. Assim o brilho custa uma cópia, não um blur por linha.
    const camada = document.createElement('canvas');
    camada.width = canvas.width; camada.height = canvas.height;
    const lc = camada.getContext('2d')!;
    lc.setTransform(dpr, 0, 0, dpr, 0, 0);

    const grad = lc.createLinearGradient(0, cy - R * 1.3, 0, cy + R * 1.3);
    grad.addColorStop(0, '#fff1d6');
    grad.addColorStop(0.1, '#ffab4a');
    grad.addColorStop(0.24, '#ff4d3a');
    grad.addColorStop(0.45, '#ff5fae');
    grad.addColorStop(0.62, '#c9a0ff');
    grad.addColorStop(0.82, '#4f8dff');
    grad.addColorStop(0.94, '#9fd8ff');
    grad.addColorStop(1, '#ffffff');

    /** Deslocamento "orgânico" de um ponto da superfície: soma de ondas que andam em sentidos diferentes. */
    const onda = (th: number, fase: number, n: number) =>
      Math.sin(th * 2 + tempo * 0.9 + fase) * 0.42 +
      Math.sin(th * 5 - tempo * 1.7 + fase * 1.6) * 0.3 +
      Math.sin(th * 9 + tempo * 2.6 - fase * 0.7) * (0.12 + n * 0.35) +
      Math.sin(th * 17 - tempo * 4.3 + fase * 2.1) * n * 0.32 +
      Math.sin(th * 29 + tempo * 6.1 + fase * 3.3) * n * 0.14;

    const quadro = (agora: number) => {
      const dt = Math.min(0.05, (agora - ultimo) / 1000); ultimo = agora;
      tempo += dt * lento;
      const est = estadoRef.current;

      let alvo = 0.1;
      if (est === 'speaking') {
        const a = audioRef.current;
        const an = a && !a.paused ? analisadorDo(a) : null;
        alvo = an ? 0.15 + nivelDo(an, buf) * 0.9 : 0.18 + falaSimulada(tempo) * 0.7;
      } else if (est === 'listening') alvo = 0.14 + (Math.sin(tempo * 1.4) * 0.5 + 0.5) * 0.1;
      else if (est === 'thinking') alvo = 0.24 + Math.sin(tempo * 2.7) * 0.06;
      nivel += (alvo - nivel) * (alvo > nivel ? 0.3 : 0.07);
      giro += dt * (est === 'thinking' ? 0.8 : 0.22) * lento;

      lc.clearRect(0, 0, lado, lado);
      lc.globalCompositeOperation = 'lighter';
      lc.strokeStyle = grad;

      // 1. Casca: muitos contornos ondulados, mais densos e fortes na borda (como na referência).
      const amp = R * (0.06 + nivel * 0.22);
      for (let k = 0; k < ANEIS; k++) {
        const f = k / (ANEIS - 1);
        const raio = R * (0.82 + Math.pow(f, 0.7) * 0.2);
        const fase = k * 0.13 + giro;
        lc.beginPath();
        for (let i = 0; i <= PONTOS; i++) {
          const th = (i / PONTOS) * Math.PI * 2;
          const polo = 0.45 + 0.55 * Math.pow(Math.abs(Math.sin(th)), 1.5); // mais onda no alto e embaixo
          const r = raio + amp * onda(th, fase, nivel) * polo * (0.5 + f);
          const x = cx + Math.cos(th) * r; const y = cy + Math.sin(th) * r;
          if (i) lc.lineTo(x, y); else lc.moveTo(x, y);
        }
        lc.globalAlpha = 0.035 + f * 0.09 + nivel * 0.05;
        lc.lineWidth = 0.55 + f * 0.45;
        lc.stroke();
      }

      // 2. Meridianos (linhas verticais da bola, girando): dão o volume 3D.
      for (let m = 0; m < MERIDIANOS; m++) {
        const ang = (m / MERIDIANOS) * Math.PI * 2 + giro * 0.7;
        const frente = Math.cos(ang); // >0 = lado da frente
        const sx = Math.sin(ang);
        lc.beginPath();
        for (let i = 0; i <= 60; i++) {
          const phi = -Math.PI / 2 + (i / 60) * Math.PI;
          const w = 1 + (amp / R) * 0.6 * onda(phi * 2 + ang, m * 0.4, nivel) * Math.cos(phi);
          const x = cx + R * 0.84 * Math.cos(phi) * sx * w;
          const y = cy + R * 0.84 * Math.sin(phi) * w;
          if (i) lc.lineTo(x, y); else lc.moveTo(x, y);
        }
        lc.globalAlpha = (frente > 0 ? 0.05 : 0.025) + nivel * 0.03;
        lc.lineWidth = 0.5;
        lc.stroke();
      }

      // 3. Pontos quentes no alto (laranja/branco) e embaixo (azul/branco), que pulsam com a voz.
      const quente = (y: number, cor: string, forca: number) => {
        const g = lc.createRadialGradient(cx, y, 0, cx, y, R * 0.55);
        g.addColorStop(0, cor.replace('A', String(forca)));
        g.addColorStop(1, cor.replace('A', '0'));
        lc.globalAlpha = 1; lc.fillStyle = g;
        lc.fillRect(cx - R * 0.6, y - R * 0.6, R * 1.2, R * 1.2);
      };
      quente(cy - R * 0.98, 'rgba(255,170,90,A)', 0.22 + nivel * 0.45);
      quente(cy + R * 0.98, 'rgba(110,170,255,A)', 0.18 + nivel * 0.4);

      // Composição: fundo + brilho (camada desfocada) + linhas nítidas.
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, lado, lado);
      const halo = ctx.createRadialGradient(cx, cy, R * 0.5, cx, cy, R * 1.75);
      halo.addColorStop(0, `rgba(90,70,200,${0.12 + nivel * 0.1})`);
      halo.addColorStop(1, 'rgba(10,12,30,0)');
      ctx.fillStyle = halo; ctx.fillRect(0, 0, lado, lado);
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'lighter';
      ctx.filter = `blur(${Math.round((7 + nivel * 6) * dpr)}px)`;
      ctx.globalAlpha = 0.9;
      ctx.drawImage(camada, 0, 0);
      ctx.filter = 'none';
      ctx.globalAlpha = 1;
      ctx.drawImage(camada, 0, 0);
      ctx.restore();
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
