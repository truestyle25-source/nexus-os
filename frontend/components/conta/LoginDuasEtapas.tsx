'use client';

/**
 * Plano de melhoria 0.5 — "Login em duas etapas" em Minha conta.
 * Liga com o aplicativo autenticador do celular (Google Authenticator, Microsoft
 * Authenticator, Authy…): lê o QR code, confirma com o primeiro código e guarda
 * os 10 códigos de recuperação (aparecem uma única vez).
 */
import { useEffect, useState } from 'react';
import api from '@/lib/api';

type Status = { ativo: boolean; ativoEm: string | null; codigosRecuperacaoRestantes: number; recomendado: boolean };
type Etapa = 'parado' | 'senha' | 'qr' | 'codigos' | 'desligar' | 'novos';

const campo = 'h-10 w-full rounded-[10px] bg-[var(--card2)] border border-[var(--border)] px-3 text-[13px] text-white outline-none focus:border-[var(--primary)]';
const botao = 'h-10 px-4 rounded-[10px] text-[12.5px] font-semibold disabled:opacity-50 disabled:cursor-not-allowed';

export default function LoginDuasEtapas() {
  const [status, setStatus] = useState<Status | null>(null);
  const [etapa, setEtapa] = useState<Etapa>('parado');
  const [senha, setSenha] = useState('');
  const [codigo, setCodigo] = useState('');
  const [qr, setQr] = useState<{ qrCode: string; segredo: string } | null>(null);
  const [codigos, setCodigos] = useState<string[]>([]);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const carregar = () => api.get<Status>('/auth/dois-fatores')
    .then(({ data }) => setStatus(data))
    .catch(() => setErro('Não foi possível carregar o login em duas etapas.'));
  useEffect(() => { void carregar(); }, []);

  const limpar = () => { setSenha(''); setCodigo(''); setErro(null); };
  async function executar(fn: () => Promise<void>) {
    setOcupado(true); setErro(null);
    try { await fn(); } catch (e: any) {
      setErro(e?.response?.data?.error || e?.response?.data?.message || 'Não foi possível concluir.');
    } finally { setOcupado(false); }
  }

  const iniciar = () => executar(async () => {
    const { data } = await api.post<{ qrCode: string; segredo: string }>('/auth/dois-fatores/iniciar', { senhaAtual: senha });
    setQr(data); setSenha(''); setEtapa('qr');
  });
  const confirmar = () => executar(async () => {
    const { data } = await api.post<{ codigosRecuperacao: string[] }>('/auth/dois-fatores/confirmar', { codigo: codigo.trim() });
    setCodigos(data.codigosRecuperacao); setQr(null); setCodigo(''); setEtapa('codigos'); void carregar();
  });
  const desligar = () => executar(async () => {
    await api.post('/auth/dois-fatores/desativar', { senhaAtual: senha, codigo: codigo.trim() });
    limpar(); setEtapa('parado'); void carregar();
  });
  const novosCodigos = () => executar(async () => {
    const { data } = await api.post<{ codigosRecuperacao: string[] }>('/auth/dois-fatores/novos-codigos', { codigo: codigo.trim() });
    setCodigos(data.codigosRecuperacao); setCodigo(''); setEtapa('codigos'); void carregar();
  });

  if (!status) return <p className="text-[12px] text-white/45">{erro ?? 'Carregando…'}</p>;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 max-w-[560px]">
          <div className="text-[13.5px] text-white font-medium flex items-center gap-2">
            Login em duas etapas
            <span className={`text-[10.5px] font-semibold px-2 py-0.5 rounded-full ${status.ativo ? 'bg-emerald-500/15 text-emerald-300' : 'bg-white/5 text-white/50'}`}>
              {status.ativo ? 'Ligado' : 'Desligado'}
            </span>
          </div>
          <p className="text-[11.5px] text-white/45 mt-1 leading-relaxed">
            Além da senha, o NEXUS pede um código de 6 dígitos do aplicativo autenticador do seu celular. Se a senha vazar, ninguém entra só com ela.
            {status.ativo && <> Códigos de recuperação restantes: <span className="text-white/70">{status.codigosRecuperacaoRestantes}</span>.</>}
          </p>
          {!status.ativo && status.recomendado && (
            <p className="text-[11.5px] text-amber-300/90 mt-1">Recomendado para o seu cargo, porque você acessa financeiro, fiscal e usuários.</p>
          )}
        </div>
        {etapa === 'parado' && (
          status.ativo ? (
            <div className="flex gap-2">
              <button type="button" onClick={() => { limpar(); setEtapa('novos'); }} className={`${botao} bg-[var(--card2)] border border-[var(--border)] text-white/80`}>Novos códigos</button>
              <button type="button" onClick={() => { limpar(); setEtapa('desligar'); }} className={`${botao} bg-[var(--card2)] border border-[var(--border)] text-white/80`}>Desligar</button>
            </div>
          ) : (
            <button type="button" onClick={() => { limpar(); setEtapa('senha'); }} className={`${botao} btn-nexus-primary text-white`}>Ligar</button>
          )
        )}
      </div>

      {etapa === 'senha' && (
        <form onSubmit={(e) => { e.preventDefault(); void iniciar(); }} className="flex flex-wrap items-end gap-2">
          <label className="flex-1 min-w-[220px]">
            <span className="block text-[11px] text-white/50 mb-1">Confirme sua senha atual</span>
            <input type="password" autoComplete="current-password" value={senha} onChange={(e) => setSenha(e.target.value)} className={campo} autoFocus />
          </label>
          <button type="submit" disabled={ocupado || !senha} className={`${botao} btn-nexus-primary text-white`}>Continuar</button>
          <button type="button" onClick={() => setEtapa('parado')} className={`${botao} text-white/60`}>Cancelar</button>
        </form>
      )}

      {etapa === 'qr' && qr && (
        <form onSubmit={(e) => { e.preventDefault(); void confirmar(); }} className="flex flex-wrap gap-5 items-start rounded-[12px] border border-[var(--border)] p-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={qr.qrCode} alt="QR code para o aplicativo autenticador" width={180} height={180} className="rounded-lg bg-white p-2" />
          <div className="flex-1 min-w-[240px] space-y-2 text-[12.5px] text-white/70">
            <p><b className="text-white">1.</b> No celular, abra o aplicativo autenticador (Google Authenticator, Microsoft Authenticator ou Authy) e leia o QR code.</p>
            <p className="text-[11.5px] text-white/45">Se a câmera não ler, digite esta chave no aplicativo: <code className="text-white/80 break-all">{qr.segredo}</code></p>
            <p><b className="text-white">2.</b> Digite o código de 6 dígitos que apareceu:</p>
            <div className="flex gap-2">
              <input value={codigo} onChange={(e) => setCodigo(e.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="000000" className={`${campo} max-w-[160px] tracking-[0.3em] text-center`} autoFocus />
              <button type="submit" disabled={ocupado || codigo.trim().length !== 6} className={`${botao} btn-nexus-primary text-white`}>Ligar</button>
            </div>
          </div>
        </form>
      )}

      {etapa === 'codigos' && (
        <div className="rounded-[12px] border border-amber-400/40 bg-amber-400/5 p-4 space-y-3">
          <p className="text-[12.5px] text-amber-200">
            Guarde estes códigos de recuperação num lugar seguro (anote no papel ou no gerenciador de senhas). Cada um entra uma vez, se você perder o celular. <b>Eles não aparecem de novo.</b>
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 font-mono text-[13px] text-white">
            {codigos.map((c) => <span key={c} className="rounded-md bg-black/30 px-2 py-1 text-center">{c}</span>)}
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={() => void navigator.clipboard?.writeText(codigos.join('\n'))} className={`${botao} bg-[var(--card2)] border border-[var(--border)] text-white/80`}>Copiar</button>
            <button type="button" onClick={() => { setCodigos([]); setEtapa('parado'); }} className={`${botao} btn-nexus-primary text-white`}>Já guardei</button>
          </div>
        </div>
      )}

      {(etapa === 'desligar' || etapa === 'novos') && (
        <form onSubmit={(e) => { e.preventDefault(); void (etapa === 'desligar' ? desligar() : novosCodigos()); }} className="flex flex-wrap items-end gap-2">
          {etapa === 'desligar' && (
            <label className="flex-1 min-w-[200px]">
              <span className="block text-[11px] text-white/50 mb-1">Senha atual</span>
              <input type="password" autoComplete="current-password" value={senha} onChange={(e) => setSenha(e.target.value)} className={campo} autoFocus />
            </label>
          )}
          <label className="min-w-[180px]">
            <span className="block text-[11px] text-white/50 mb-1">Código do aplicativo</span>
            <input value={codigo} onChange={(e) => setCodigo(e.target.value)} autoComplete="one-time-code" maxLength={20} placeholder="000000" className={campo} autoFocus={etapa === 'novos'} />
          </label>
          <button type="submit" disabled={ocupado || codigo.trim().length < 6 || (etapa === 'desligar' && !senha)} className={`${botao} ${etapa === 'desligar' ? 'bg-[var(--red)] text-white' : 'btn-nexus-primary text-white'}`}>
            {etapa === 'desligar' ? 'Desligar' : 'Gerar novos códigos'}
          </button>
          <button type="button" onClick={() => setEtapa('parado')} className={`${botao} text-white/60`}>Cancelar</button>
        </form>
      )}

      {erro && <p className="text-[12px] text-[var(--red)]">{erro}</p>}
    </div>
  );
}
