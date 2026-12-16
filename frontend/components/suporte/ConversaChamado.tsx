'use client';
// Conversa do chamado (16/12/2026): texto, foto e áudio, do cliente (tela Ajuda) e da
// equipe de suporte (NEXUS Admin › Chamados). O anexo vem do servidor com login, nunca
// por link público; aqui ele vira um endereço temporário só desta aba.
import { useCallback, useEffect, useRef, useState } from 'react';
import api, { getApiBaseUrl, getToken } from '@/lib/api';

export interface Mensagem {
  id: string; autor: 'CLIENTE' | 'SUPORTE'; autorNome: string; texto: string | null;
  anexoTipo: 'IMAGEM' | 'AUDIO' | null; anexoMime: string | null; anexoTamanho: number | null; lidaEm: string | null; createdAt: string;
}

const ANEXO_MAXIMO = 5 * 1024 * 1024;
const hora = (d: string) => new Date(d).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const erroDe = (e: any, padrao: string) => e?.response?.data?.error ?? e?.data?.error ?? e?.message ?? padrao;

function Anexo({ m, base }: { m: Mensagem; base: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [falhou, setFalhou] = useState(false);
  useEffect(() => {
    let vivo = true;
    let criada: string | null = null;
    fetch(`${getApiBaseUrl()}${base}/${m.id}`, { headers: { Authorization: `Bearer ${getToken() ?? ''}`, 'x-nexus-app': '1' }, credentials: 'include' })
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
      .then((b) => { if (!vivo) return; criada = URL.createObjectURL(b); setUrl(criada); })
      .catch(() => vivo && setFalhou(true));
    return () => { vivo = false; if (criada) URL.revokeObjectURL(criada); };
  }, [m.id, base]);
  if (falhou) return <span className="text-[11px] text-red-300">Não foi possível abrir o anexo.</span>;
  if (!url) return <span className="block h-10 w-40 rounded-[8px] bg-white/[0.05] animate-pulse" />;
  if (m.anexoTipo === 'AUDIO') return <audio controls src={url} className="mt-1 h-10 max-w-full" aria-label="Áudio da mensagem" />;
  return (
    <a href={url} target="_blank" rel="noreferrer" title="Abrir a foto inteira">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={url} alt="Foto enviada na conversa" className="mt-1 max-h-60 max-w-full rounded-[10px] border border-white/10 object-contain" />
    </a>
  );
}

export default function ConversaChamado({ lado, chamadoId, fechado, aoMudar, rodape }: {
  lado: 'cliente' | 'equipe'; chamadoId: string; fechado?: boolean; aoMudar?: () => void; rodape?: React.ReactNode;
}) {
  const rotaMensagens = lado === 'cliente' ? `/suporte/chamados/${chamadoId}/mensagens` : `/plataforma/chamados/${chamadoId}/mensagens`;
  const rotaAnexo = lado === 'cliente' ? '/suporte/anexos' : '/plataforma/anexos';
  const [mensagens, setMensagens] = useState<Mensagem[] | null>(null);
  const [texto, setTexto] = useState('');
  const [anexo, setAnexo] = useState<{ base64: string; tipo: 'IMAGEM' | 'AUDIO'; previa: string } | null>(null);
  const [gravando, setGravando] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const gravador = useRef<MediaRecorder | null>(null);
  const pedacos = useRef<Blob[]>([]);
  const fim = useRef<HTMLDivElement>(null);
  const entradaFoto = useRef<HTMLInputElement>(null);

  const carregar = useCallback(() => {
    api.get<{ mensagens: Mensagem[] }>(rotaMensagens)
      .then(({ data }) => setMensagens(data.mensagens))
      .catch((e) => { setMensagens((m) => m ?? []); setErro(erroDe(e, 'Não foi possível carregar a conversa.')); });
  }, [rotaMensagens]);
  useEffect(() => { setMensagens(null); setErro(null); carregar(); }, [carregar]);
  // Novas mensagens do outro lado aparecem sozinhas (a cada 15 s, só com a aba à vista).
  useEffect(() => {
    const t = window.setInterval(() => { if (document.visibilityState === 'visible') carregar(); }, 15_000);
    return () => window.clearInterval(t);
  }, [carregar]);
  // Rola só a caixa da conversa (não a página inteira) até a última mensagem.
  useEffect(() => { const caixa = fim.current?.parentElement; if (caixa) caixa.scrollTop = caixa.scrollHeight; }, [mensagens?.length]);
  useEffect(() => () => { gravador.current?.stream.getTracks().forEach((t) => t.stop()); }, []);

  function lerArquivo(f: Blob, tipo: 'IMAGEM' | 'AUDIO') {
    if (f.size > ANEXO_MAXIMO) { setErro('Arquivo maior que 5 MB.'); return; }
    const r = new FileReader();
    r.onload = () => {
      const dataUrl = String(r.result);
      setAnexo({ base64: dataUrl.split(',')[1] ?? '', tipo, previa: dataUrl });
    };
    r.readAsDataURL(f);
  }

  async function gravarOuParar() {
    setErro(null);
    if (gravando) { gravador.current?.stop(); return; }
    if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) { setErro('Este navegador não grava áudio.'); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((t) => MediaRecorder.isTypeSupported(t));
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      pedacos.current = [];
      rec.ondataavailable = (e) => { if (e.data.size) pedacos.current.push(e.data); };
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        setGravando(false);
        lerArquivo(new Blob(pedacos.current, { type: rec.mimeType || 'audio/webm' }), 'AUDIO');
      };
      gravador.current = rec;
      rec.start();
      setGravando(true);
      // Áudio de no máximo 3 minutos.
      window.setTimeout(() => { if (rec.state === 'recording') rec.stop(); }, 180_000);
    } catch {
      setErro('Não foi possível usar o microfone. Libere o acesso ao microfone no navegador.');
    }
  }

  async function enviar(fechar = false) {
    if (!texto.trim() && !anexo) return;
    setEnviando(true); setErro(null);
    try {
      await api.post(rotaMensagens, { texto: texto.trim() || null, anexoBase64: anexo?.base64 ?? null, ...(lado === 'equipe' ? { fechar } : {}) });
      setTexto(''); setAnexo(null);
      carregar(); aoMudar?.();
    } catch (e) {
      setErro(erroDe(e, 'Não foi possível enviar.'));
    } finally {
      setEnviando(false);
    }
  }

  const minha = (m: Mensagem) => (lado === 'cliente' ? m.autor === 'CLIENTE' : m.autor === 'SUPORTE');

  return (
    <div className="flex flex-col gap-3">
      <div className="max-h-[52vh] min-h-[160px] overflow-y-auto rounded-[12px] border border-white/[0.06] bg-[#0E0E1A] p-3 space-y-2" aria-live="polite" aria-label="Conversa do chamado">
        {!mensagens ? <div className="h-16 rounded-[10px] bg-white/[0.03] animate-pulse" /> : mensagens.length === 0 ? (
          <p className="py-6 text-center text-[12px] text-white/40">{lado === 'cliente' ? 'A conversa com o suporte aparece aqui.' : 'Ainda não há mensagens nesta conversa.'}</p>
        ) : mensagens.map((m) => (
          <div key={m.id} className={`flex ${minha(m) ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[82%] rounded-[12px] px-3 py-2 text-[12.5px] ${minha(m) ? 'bg-[#7C3AED]/25 border border-[#7C3AED]/30 text-white' : 'bg-white/[0.05] border border-white/[0.06] text-white/85'}`}>
              <div className="text-[10.5px] text-white/45">{m.autorNome} · {hora(m.createdAt)}{minha(m) && m.lidaEm ? ' · lida' : ''}</div>
              {m.texto && <p className="mt-0.5 whitespace-pre-wrap break-words">{m.texto}</p>}
              {m.anexoTipo && <Anexo m={m} base={rotaAnexo} />}
            </div>
          </div>
        ))}
        <div ref={fim} />
      </div>

      {erro && <p role="alert" className="text-[12px] text-red-300">{erro}</p>}

      {fechado ? (
        <p className="text-[12px] text-white/45">{lado === 'cliente' ? 'Chamado fechado. Se precisar de novo, abra outro chamado.' : 'Chamado fechado. Reabra para responder.'}</p>
      ) : (
        <div className="space-y-2">
          {anexo && (
            <div className="flex items-center gap-3 rounded-[10px] border border-white/10 bg-white/[0.03] p-2 text-[12px] text-white/70">
              {anexo.tipo === 'IMAGEM'
                // eslint-disable-next-line @next/next/no-img-element
                ? <img src={anexo.previa} alt="Foto a enviar" className="h-12 w-12 rounded-[8px] object-cover" />
                : <audio controls src={anexo.previa} className="h-9" aria-label="Áudio gravado" />}
              <span className="flex-1">{anexo.tipo === 'IMAGEM' ? 'Foto pronta para enviar' : 'Áudio pronto para enviar'}</span>
              <button type="button" onClick={() => setAnexo(null)} className="text-white/50 hover:text-white">Tirar</button>
            </div>
          )}
          <textarea
            value={texto} onChange={(e) => setTexto(e.target.value)} rows={2} maxLength={4000}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void enviar(); } }}
            placeholder={lado === 'cliente' ? 'Escreva para o suporte. Não escreva senhas.' : 'Resposta para o cliente'}
            aria-label="Mensagem"
            className="w-full rounded-[10px] bg-[#0E0E1A] border border-white/10 p-2 text-[12.5px] text-white outline-none focus:border-[#7C3AED]/60"
          />
          <div className="flex flex-wrap items-center gap-2">
            <input ref={entradaFoto} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) lerArquivo(f, 'IMAGEM'); e.target.value = ''; }} />
            <button type="button" onClick={() => entradaFoto.current?.click()} disabled={enviando || gravando} className="h-8 px-3 rounded-[10px] border border-white/10 text-[12px] text-white/70 hover:text-white disabled:opacity-40">Foto</button>
            <button type="button" onClick={() => void gravarOuParar()} disabled={enviando} aria-pressed={gravando}
              className={`h-8 px-3 rounded-[10px] border text-[12px] disabled:opacity-40 ${gravando ? 'border-red-400/60 bg-red-500/15 text-red-200' : 'border-white/10 text-white/70 hover:text-white'}`}>
              {gravando ? '● Parar gravação' : 'Gravar áudio'}
            </button>
            <span className="flex-1" />
            {rodape}
            {lado === 'equipe' && (
              <button type="button" onClick={() => void enviar(true)} disabled={enviando || gravando || (!texto.trim() && !anexo)} className="h-8 px-3 rounded-[10px] border border-white/10 text-[12px] text-white/70 hover:text-white disabled:opacity-40">Enviar e fechar</button>
            )}
            <button type="button" onClick={() => void enviar()} disabled={enviando || gravando || (!texto.trim() && !anexo)} className="h-8 px-4 rounded-[10px] bg-[#7C3AED] text-[12px] font-semibold text-white disabled:opacity-40">{enviando ? 'Enviando…' : 'Enviar'}</button>
          </div>
        </div>
      )}
    </div>
  );
}
