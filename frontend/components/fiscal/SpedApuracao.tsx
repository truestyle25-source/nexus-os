'use client';

/**
 * Fase 2 (fiscal), na aba Relatórios da tela Fiscal: apuração do mês (ICMS, PIS/COFINS, IBS/CBS),
 * os dois arquivos do SPED (EFD ICMS/IPI por loja e EFD-Contribuições da empresa), o histórico
 * gerado, os dados do contador e a situação do certificado A1.
 */
import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, FileCheck2, KeyRound } from 'lucide-react';
import api from '@/lib/api';

type Apuracao = {
  mes: string; regime: string; vendas: number; devolucoes: number; entradas: number;
  icms: { debitos: number; creditos: number; saldo: number }; pisCofins: { pis: number; cofins: number };
  ibsCbs: { cbs: number; ibsUf: number; ibsMun: number; creditoDevolucoes: { cbs: number; ibs: number }; observacao: string };
  porCfop: Array<{ cfop: string; operacao: string; valor: number; baseIcms: number; icms: number; pis: number; cofins: number }>;
  pendencias: string[];
};
type Historico = { id: string; filialId: string | null; mes: string; tipo: string; erros: string[] | null; avisos: string[] | null; hashArquivo: string | null; linhas: number | null; createdAt: string };
type Certificado = { revenda: boolean; revendaDisponivel: boolean; validoAte: string | null; diasParaVencer: number | null; situacao: string };

const botao = 'flex h-8 items-center gap-1.5 rounded-full border border-[var(--nx-border)] bg-[var(--nx-surface-2)] px-3 text-[12px] font-medium text-[var(--nx-ink-2)] transition-all hover:bg-[var(--nx-surface-3)] disabled:opacity-50';
const campo = 'h-9 rounded-[10px] border border-[var(--nx-border)] bg-[var(--nx-surface)] px-3 text-[12px] text-[var(--nx-ink)] outline-none focus:border-[var(--nx-accent)]';
const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const TIPO: Record<string, string> = { EFD_ICMS_IPI: 'EFD ICMS/IPI', EFD_CONTRIBUICOES: 'EFD-Contribuições' };
const SIT: Record<string, string> = { OK: 'Certificado válido', VENCE_EM_BREVE: 'Vence em breve', VENCIDO: 'Vencido', SEM_CERTIFICADO: 'Sem certificado' };

function mesAnterior() {
  const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function Bloco({ titulo, icone, children, direita }: { titulo: string; icone?: React.ReactNode; children: React.ReactNode; direita?: React.ReactNode }) {
  return (
    <section className="mb-4 overflow-hidden rounded-[24px] border border-[var(--nx-border)] bg-[var(--nx-surface)]">
      <div className="flex flex-col gap-3 border-b border-[var(--nx-border)] bg-[var(--nx-surface-2)] px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <div className="flex items-center gap-2">{icone}<h2 className="text-[14px] font-semibold text-[var(--nx-ink)]">{titulo}</h2></div>
        {direita && <div className="flex flex-wrap items-center gap-2">{direita}</div>}
      </div>
      <div className="px-4 py-4 sm:px-6">{children}</div>
    </section>
  );
}

export default function SpedApuracao({ onAviso }: { onAviso: (texto: string) => void }) {
  const [mes, setMes] = useState(mesAnterior());
  const [filiais, setFiliais] = useState<Array<{ id: string; nome: string }>>([]);
  const [filialId, setFilialId] = useState('');
  const [ap, setAp] = useState<Apuracao | null>(null);
  const [hist, setHist] = useState<Historico[]>([]);
  const [cert, setCert] = useState<Certificado | null>(null);
  const [inventario, setInventario] = useState(false);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [contador, setContador] = useState<null | { nome: string; cpf: string; crc: string; email: string; codigoMunicipio: string; spedPerfil: 'A' | 'B' | 'C' }>(null);
  const [envCert, setEnvCert] = useState<null | { arquivo: string; nome: string; senha: string }>(null);

  useEffect(() => {
    api.get('/filiais').then(({ data }) => { const f = Array.isArray(data) ? data : data?.filiais ?? []; setFiliais(f); setFilialId((x) => x || f[0]?.id || ''); }).catch(() => setFiliais([]));
    api.get<Certificado>('/fiscal/certificado').then(({ data }) => setCert(data)).catch(() => setCert(null));
  }, []);
  const carregar = useCallback(() => {
    setAp(null);
    api.get<Apuracao>(`/fiscal/apuracao/${mes}`, { params: filialId ? { filialId } : {} }).then(({ data }) => setAp(data)).catch((e) => onAviso(e?.response?.data?.error || 'Não foi possível calcular a apuração.'));
    api.get<Historico[]>('/fiscal/apuracoes').then(({ data }) => setHist(data)).catch(() => setHist([]));
  }, [mes, filialId, onAviso]);
  useEffect(carregar, [carregar]);

  async function baixar(tipo: 'icms' | 'contrib', forcar = false) {
    setOcupado(tipo);
    try {
      const caminho = tipo === 'icms'
        ? `/fiscal/sped/icms-ipi/${mes}?filialId=${encodeURIComponent(filialId)}&inventario=${inventario ? 1 : 0}&forcar=${forcar ? 1 : 0}`
        : `/fiscal/sped/contribuicoes/${mes}?forcar=${forcar ? 1 : 0}`;
      const { blob, nome } = await api.download(caminho);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = nome; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      onAviso('Arquivo gerado. Valide no PVA da Receita antes de transmitir.');
      carregar();
    } catch (e: any) {
      const msg = e?.message || 'Não foi possível gerar o arquivo.';
      if (!forcar && /pend[eê]ncias/i.test(msg) && window.confirm(`${msg}\n\nAs pendências aparecem na apuração abaixo. Baixar assim mesmo para conferir?`)) { setOcupado(null); return baixar(tipo, true); }
      onAviso(msg);
    } finally { setOcupado(null); }
  }

  async function salvarContador() {
    if (!contador) return;
    setOcupado('contador');
    try {
      await api.put('/fiscal/configuracao-sped', { codigoMunicipio: contador.codigoMunicipio || null, spedPerfil: contador.spedPerfil, contador: { nome: contador.nome, cpf: contador.cpf, crc: contador.crc, email: contador.email || null } });
      onAviso('Dados do SPED salvos.'); setContador(null);
    } catch (e: any) { onAviso(e?.response?.data?.error || e?.response?.data?.message || 'Não foi possível salvar.'); } finally { setOcupado(null); }
  }

  async function enviarCertificado() {
    if (!envCert?.arquivo || !envCert.senha) return;
    setOcupado('cert');
    try {
      await api.post('/fiscal/certificado', { certificadoBase64: envCert.arquivo, senha: envCert.senha });
      onAviso('Certificado enviado. A emissão passa a usar este A1.');
      setEnvCert(null);
      setCert((await api.get<Certificado>('/fiscal/certificado')).data);
    } catch (e: any) { onAviso(e?.response?.data?.error || 'Não foi possível enviar o certificado.'); } finally { setOcupado(null); }
  }

  const lerArquivo = (f: File) => {
    const r = new FileReader();
    r.onload = () => { const b64 = String(r.result).split(',')[1] ?? ''; setEnvCert((x) => ({ arquivo: b64, nome: f.name, senha: x?.senha ?? '' })); };
    r.readAsDataURL(f);
  };

  return (
    <>
      <Bloco titulo="SPED e apuração do mês" icone={<FileCheck2 className="h-4 w-4 text-[var(--nx-accent)]" />}
        direita={<>
          <input type="month" className={campo} value={mes} onChange={(e) => setMes(e.target.value)} aria-label="Mês" />
          <select className={campo} value={filialId} onChange={(e) => setFilialId(e.target.value)} aria-label="Loja">{filiais.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}</select>
          <label className="flex items-center gap-1.5 text-[12px] text-[var(--nx-ink-3)]"><input type="checkbox" checked={inventario} onChange={(e) => setInventario(e.target.checked)} /> Com inventário (bloco H)</label>
          <button type="button" className={botao} disabled={!filialId || ocupado === 'icms'} onClick={() => baixar('icms')}><Download className="h-3.5 w-3.5" /> {ocupado === 'icms' ? 'Gerando…' : 'EFD ICMS/IPI da loja'}</button>
          <button type="button" className={botao} disabled={ocupado === 'contrib'} onClick={() => baixar('contrib')}><Download className="h-3.5 w-3.5" /> {ocupado === 'contrib' ? 'Gerando…' : 'EFD-Contribuições'}</button>
        </>}>
        {!ap ? <div className="h-24 animate-pulse rounded-[12px] bg-[var(--nx-surface-2)]" /> : (
          <div className="space-y-4">
            <div className="grid gap-3 grid-cols-2 md:grid-cols-4">
              {[['Vendas', ap.vendas], ['Devoluções', ap.devolucoes], ['Entradas', ap.entradas], ['ICMS a recolher', ap.icms.saldo], ['ICMS débitos', ap.icms.debitos], ['ICMS créditos', ap.icms.creditos], ['PIS', ap.pisCofins.pis], ['COFINS', ap.pisCofins.cofins]].map(([r, v]) => (
                <div key={r as string} className="rounded-[14px] border border-[var(--nx-border)] bg-[var(--nx-surface-2)] px-3 py-2">
                  <p className="text-[11px] text-[var(--nx-ink-3)]">{r}</p><p className="text-[15px] font-semibold text-[var(--nx-ink)]">{brl(v as number)}</p>
                </div>
              ))}
            </div>
            <div className="rounded-[14px] border border-[var(--nx-border)] px-3 py-2 text-[12px] text-[var(--nx-ink-2)]">
              <b className="text-[var(--nx-ink)]">Reforma (IBS/CBS):</b> CBS {brl(ap.ibsCbs.cbs)} · IBS estadual {brl(ap.ibsCbs.ibsUf)} · IBS municipal {brl(ap.ibsCbs.ibsMun)} · crédito de devoluções CBS {brl(ap.ibsCbs.creditoDevolucoes.cbs)} / IBS {brl(ap.ibsCbs.creditoDevolucoes.ibs)}
              <p className="text-[11px] text-[var(--nx-ink-3)] mt-1">{ap.ibsCbs.observacao} Regime: {ap.regime === 'SIMPLES_NACIONAL' ? 'Simples Nacional' : ap.regime}.</p>
            </div>
            {ap.pendencias.length > 0 && (
              <div className="rounded-[14px] border border-amber-400/40 bg-amber-400/[0.06] px-3 py-2">
                <p className="flex items-center gap-1.5 text-[12.5px] font-semibold text-amber-300"><AlertTriangle className="h-3.5 w-3.5" /> {ap.pendencias.length} pendência(s) para o SPED</p>
                <ul className="mt-1 list-disc pl-5 text-[12px] text-[var(--nx-ink-2)]">{ap.pendencias.slice(0, 15).map((p, i) => <li key={i}>{p}</li>)}</ul>
              </div>
            )}
            {ap.porCfop.length > 0 && (
              <div className="overflow-x-auto"><table className="w-full text-[12px] text-[var(--nx-ink-2)]">
                <thead className="text-left text-[var(--nx-ink-3)]"><tr><th className="py-1 pr-3">CFOP</th><th className="pr-3">Operação</th><th className="pr-3">Valor</th><th className="pr-3">Base ICMS</th><th className="pr-3">ICMS</th><th className="pr-3">PIS</th><th className="pr-3">COFINS</th></tr></thead>
                <tbody>{ap.porCfop.map((c) => <tr key={`${c.operacao}${c.cfop}`} className="border-t border-[var(--nx-border)]"><td className="py-1 pr-3">{c.cfop}</td><td className="pr-3">{c.operacao === 'SAIDA' ? 'Saída' : 'Entrada'}</td><td className="pr-3">{brl(c.valor)}</td><td className="pr-3">{brl(c.baseIcms)}</td><td className="pr-3">{brl(c.icms)}</td><td className="pr-3">{brl(c.pis)}</td><td className="pr-3">{brl(c.cofins)}</td></tr>)}</tbody>
              </table></div>
            )}
          </div>
        )}
      </Bloco>

      <Bloco titulo="Arquivos gerados" direita={<button type="button" className={botao} onClick={() => setContador(contador ? null : { nome: '', cpf: '', crc: '', email: '', codigoMunicipio: '', spedPerfil: 'A' })}>{contador ? 'Fechar' : 'Contador e município'}</button>}>
        {contador && (
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <input className={campo} value={contador.nome} onChange={(e) => setContador({ ...contador, nome: e.target.value })} placeholder="Nome do contador" aria-label="Nome do contador" />
            <input className={campo} value={contador.cpf} onChange={(e) => setContador({ ...contador, cpf: e.target.value })} placeholder="CPF" aria-label="CPF do contador" />
            <input className={campo} value={contador.crc} onChange={(e) => setContador({ ...contador, crc: e.target.value })} placeholder="CRC" aria-label="CRC" />
            <input className={campo} value={contador.email} onChange={(e) => setContador({ ...contador, email: e.target.value })} placeholder="E-mail" aria-label="E-mail do contador" />
            <input className={campo} value={contador.codigoMunicipio} onChange={(e) => setContador({ ...contador, codigoMunicipio: e.target.value.replace(/\D/g, '').slice(0, 7) })} placeholder="Código IBGE do município" aria-label="Código IBGE" />
            <select className={campo} value={contador.spedPerfil} onChange={(e) => setContador({ ...contador, spedPerfil: e.target.value as 'A' | 'B' | 'C' })} aria-label="Perfil do SPED"><option value="A">Perfil A</option><option value="B">Perfil B</option><option value="C">Perfil C</option></select>
            <button type="button" className={botao} disabled={ocupado === 'contador'} onClick={salvarContador}>Salvar</button>
          </div>
        )}
        {hist.length === 0 ? <p className="text-[12px] text-[var(--nx-ink-3)]">Nenhum arquivo gerado ainda.</p> : (
          <table className="w-full text-[12px] text-[var(--nx-ink-2)]">
            <thead className="text-left text-[var(--nx-ink-3)]"><tr><th className="py-1 pr-3">Mês</th><th className="pr-3">Arquivo</th><th className="pr-3">Loja</th><th className="pr-3">Linhas</th><th className="pr-3">Pendências</th><th className="pr-3">Gerado em</th></tr></thead>
            <tbody>{hist.map((h) => <tr key={h.id} className="border-t border-[var(--nx-border)]"><td className="py-1 pr-3">{h.mes}</td><td className="pr-3">{TIPO[h.tipo] ?? h.tipo}</td><td className="pr-3">{filiais.find((f) => f.id === h.filialId)?.nome ?? 'Empresa'}</td><td className="pr-3">{h.linhas ?? '—'}</td><td className="pr-3">{h.erros?.length ? <span className="text-amber-300">{h.erros.length}</span> : <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />}</td><td className="pr-3">{new Date(h.createdAt).toLocaleString('pt-BR')}</td></tr>)}</tbody>
          </table>
        )}
      </Bloco>

      <Bloco titulo="Certificado digital A1" icone={<KeyRound className="h-4 w-4 text-[var(--nx-accent)]" />}
        direita={cert?.revendaDisponivel ? <button type="button" className={botao} onClick={() => setEnvCert(envCert ? null : { arquivo: '', nome: '', senha: '' })}>{envCert ? 'Fechar' : cert.situacao === 'SEM_CERTIFICADO' ? 'Enviar certificado' : 'Trocar certificado'}</button> : undefined}>
        <p className="text-[12.5px] text-[var(--nx-ink-2)]">
          {cert ? <>{SIT[cert.situacao] ?? cert.situacao}{cert.validoAte ? ` · válido até ${new Date(cert.validoAte).toLocaleDateString('pt-BR')}` : ''}{cert.diasParaVencer != null && cert.diasParaVencer >= 0 ? ` (${cert.diasParaVencer} dias)` : ''}</> : 'Carregando…'}
        </p>
        {cert && !cert.revendaDisponivel && <p className="mt-1 text-[11.5px] text-[var(--nx-ink-3)]">O envio do certificado por aqui fica disponível quando a conta de revenda da Focus estiver ativa. Até lá, use o card Focus NFe da Central de Integrações.</p>}
        {envCert && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <input type="file" accept=".pfx,.p12" className="text-[12px] text-[var(--nx-ink-2)]" onChange={(e) => e.target.files?.[0] && lerArquivo(e.target.files[0])} aria-label="Arquivo do certificado" />
            <input type="password" autoComplete="off" className={campo} value={envCert.senha} onChange={(e) => setEnvCert({ ...envCert, senha: e.target.value })} placeholder="Senha do certificado" aria-label="Senha do certificado" />
            <button type="button" className={botao} disabled={!envCert.arquivo || !envCert.senha || ocupado === 'cert'} onClick={enviarCertificado}>{ocupado === 'cert' ? 'Enviando…' : 'Enviar'}</button>
            <span className="text-[11px] text-[var(--nx-ink-3)]">O arquivo e a senha vão direto à Focus; o NEXUS não guarda a senha.</span>
          </div>
        )}
      </Bloco>
    </>
  );
}
