'use client';

/**
 * Plano de melhoria, Fase 1 (fiscal), na tela Fiscal:
 *  - "Notas que precisam de atenção": tudo que está rejeitado, sem resposta, não enviado,
 *    em contingência ou venda sem nota, com o motivo em português e "Tentar de novo".
 *  - "Enviar o mês ao contador": baixa um .zip com os XMLs do mês e o resumo.
 *  - "Inutilizar numeração": avisa a SEFAZ dos números pulados (com as lacunas sugeridas).
 */
import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, Hash, RefreshCw } from 'lucide-react';
import api from '@/lib/api';

type Item = {
  tipo: string; titulo: string; documentoId: string | null; vendaId: string; modelo: string;
  numero: string | null; serie: string | null; mensagem: string | null; dica: string | null; tentativas: number; desde: string;
};
type Pendencias = { total: number; contagem: Record<string, number>; itens: Item[] };
type Lacuna = { modelo: 'NFCE' | 'NFE'; serie: string; numeroInicial: number; numeroFinal: number };
type Inutilizacao = { id: string; modelo: string; serie: string; numeroInicial: number; numeroFinal: number; status: string; mensagem: string | null; createdAt: string };

const COR: Record<string, string> = {
  REJEITADO: 'text-[var(--nx-red,#f87171)]', PENDENTE_DADOS: 'text-amber-300', DESCONHECIDO: 'text-amber-300',
  PENDENTE: 'text-[var(--nx-ink-2)]', CONTINGENCIA: 'text-sky-300', SEM_NOTA: 'text-[var(--nx-ink-2)]',
};
const botao = 'flex h-8 items-center gap-1.5 rounded-full border border-[var(--nx-border)] bg-[var(--nx-surface-2)] px-3 text-[12px] font-medium text-[var(--nx-ink-2)] transition-all hover:bg-[var(--nx-surface-3)] disabled:opacity-50';
const campo = 'h-9 rounded-[10px] border border-[var(--nx-border)] bg-[var(--nx-surface)] px-3 text-[12px] text-[var(--nx-ink)] outline-none focus:border-[var(--nx-accent)]';

function mesAnterior() {
  const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export default function PainelAtencaoFiscal({ onAviso, onMudou }: { onAviso: (texto: string) => void; onMudou?: () => void }) {
  const [p, setP] = useState<Pendencias | null>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [mes, setMes] = useState(mesAnterior());
  const [inut, setInut] = useState<{ registros: Inutilizacao[]; lacunas: Lacuna[] } | null>(null);
  const [form, setForm] = useState<{ modelo: 'NFCE' | 'NFE'; serie: string; numeroInicial: string; numeroFinal: string; justificativa: string } | null>(null);

  const carregar = useCallback(async () => {
    try { setP((await api.get<Pendencias>('/fiscal/pendencias')).data); } catch { setP(null); }
  }, []);
  useEffect(() => { void carregar(); }, [carregar]);

  async function tentar(ids?: string[]) {
    setOcupado(ids?.[0] ?? 'todas');
    try {
      const { data } = await api.post<{ tentadas: number; resolvidas: number; continuam: number }>('/fiscal/pendencias/tentar-de-novo', ids ? { ids } : {});
      onAviso(`${data.resolvidas} de ${data.tentadas} resolvida(s)${data.continuam ? `; ${data.continuam} continua(m) com problema` : ''}.`);
      await carregar(); onMudou?.();
    } catch (e: any) {
      onAviso(e?.response?.data?.error || 'Não foi possível falar com o provedor fiscal.');
    } finally { setOcupado(null); }
  }

  async function baixarMes() {
    setOcupado('mes');
    try {
      const { blob, nome } = await api.download(`/fiscal/contador/${mes}`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = nome || `notas-fiscais-${mes}.zip`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      onAviso('Arquivo do mês baixado. Confira o LEIA-ME dentro do .zip e envie ao contador.');
    } catch (e: any) {
      onAviso(e?.message || 'Não foi possível gerar o arquivo do mês.');
    } finally { setOcupado(null); }
  }

  async function abrirInutilizacao() {
    if (form) { setForm(null); return; }
    try {
      const { data } = await api.get<{ registros: Inutilizacao[]; lacunas: Lacuna[] }>('/fiscal/inutilizacoes');
      setInut(data);
      const l = data.lacunas[0];
      setForm({ modelo: l?.modelo ?? 'NFCE', serie: l?.serie ?? '1', numeroInicial: l ? String(l.numeroInicial) : '', numeroFinal: l ? String(l.numeroFinal) : '', justificativa: '' });
    } catch (e: any) { onAviso(e?.response?.data?.error || 'Não foi possível carregar a numeração.'); }
  }

  async function inutilizar() {
    if (!form) return;
    if (!window.confirm(`Inutilizar ${form.modelo === 'NFE' ? 'NF-e' : 'NFC-e'} série ${form.serie}, números ${form.numeroInicial} a ${form.numeroFinal}? A SEFAZ registra e isso não pode ser desfeito.`)) return;
    setOcupado('inut');
    try {
      const { data } = await api.post<Inutilizacao>('/fiscal/inutilizacoes', { ...form, numeroInicial: Number(form.numeroInicial), numeroFinal: Number(form.numeroFinal) });
      onAviso(data.status === 'AUTORIZADO' ? 'Numeração inutilizada na SEFAZ.' : `Não inutilizada: ${data.mensagem ?? data.status}`);
      setForm(null); setInut(null);
    } catch (e: any) { onAviso(e?.response?.data?.error || 'Não foi possível inutilizar.'); } finally { setOcupado(null); }
  }

  const pendentes = p?.itens ?? [];
  return (
    <section className="mb-4 overflow-hidden rounded-[24px] border border-[var(--nx-border)] bg-[var(--nx-surface)]">
      <div className="flex flex-col gap-3 border-b border-[var(--nx-border)] bg-[var(--nx-surface-2)] px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <div className="flex items-center gap-2">
          {pendentes.length ? <AlertTriangle className="h-4 w-4 text-amber-300" /> : <CheckCircle2 className="h-4 w-4 text-emerald-400" />}
          <h2 className="text-[14px] font-semibold text-[var(--nx-ink)]">Notas que precisam de atenção</h2>
          <span className="rounded-full bg-[var(--nx-surface-3)] px-2 py-0.5 text-[11px] font-semibold text-[var(--nx-ink-2)]">{p ? p.total : '…'}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {pendentes.length > 0 && (
            <button type="button" className={botao} disabled={!!ocupado} onClick={() => void tentar()}>
              <RefreshCw className={`h-3.5 w-3.5 ${ocupado === 'todas' ? 'animate-spin' : ''}`} /> Tentar de novo todas
            </button>
          )}
          <label className="flex items-center gap-1.5 text-[12px] text-[var(--nx-ink-3)]">
            Mês
            <input type="month" value={mes} onChange={(e) => setMes(e.target.value)} className={`${campo} h-8`} aria-label="Mês para o contador" />
          </label>
          <button type="button" className={botao} disabled={!!ocupado || !mes} onClick={() => void baixarMes()}>
            <Download className="h-3.5 w-3.5" /> {ocupado === 'mes' ? 'Gerando…' : 'Enviar o mês ao contador'}
          </button>
          <button type="button" className={botao} disabled={!!ocupado} onClick={() => void abrirInutilizacao()}>
            <Hash className="h-3.5 w-3.5" /> Inutilizar numeração
          </button>
        </div>
      </div>

      {form && (
        <div className="space-y-3 border-b border-[var(--nx-border)] px-4 py-4 sm:px-6">
          <p className="text-[12px] text-[var(--nx-ink-2)]">
            Use quando um número de nota foi pulado (a nota nunca saiu). A SEFAZ registra que ele não será usado.
            {inut && (inut.lacunas.length
              ? <> Números faltando na sequência: {inut.lacunas.slice(0, 6).map((l) => `${l.modelo === 'NFE' ? 'NF-e' : 'NFC-e'} série ${l.serie}: ${l.numeroInicial}${l.numeroFinal > l.numeroInicial ? `–${l.numeroFinal}` : ''}`).join('; ')}.</>
              : <> Nenhum número faltando na sequência das notas do sistema.</>)}
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <select value={form.modelo} onChange={(e) => setForm({ ...form, modelo: e.target.value as 'NFCE' | 'NFE' })} className={campo} aria-label="Modelo">
              <option value="NFCE">NFC-e</option><option value="NFE">NF-e</option>
            </select>
            <input value={form.serie} onChange={(e) => setForm({ ...form, serie: e.target.value.replace(/\D/g, '').slice(0, 3) })} placeholder="Série" className={`${campo} w-20`} aria-label="Série" />
            <input value={form.numeroInicial} onChange={(e) => setForm({ ...form, numeroInicial: e.target.value.replace(/\D/g, '') })} placeholder="Do número" className={`${campo} w-28`} aria-label="Número inicial" />
            <input value={form.numeroFinal} onChange={(e) => setForm({ ...form, numeroFinal: e.target.value.replace(/\D/g, '') })} placeholder="Até o número" className={`${campo} w-28`} aria-label="Número final" />
            <input value={form.justificativa} onChange={(e) => setForm({ ...form, justificativa: e.target.value })} placeholder="Motivo (mínimo 15 letras)" maxLength={255} className={`${campo} min-w-[240px] flex-1`} aria-label="Justificativa" />
            <button type="button" className={`${botao} text-[var(--nx-ink)]`} disabled={ocupado === 'inut' || form.justificativa.trim().length < 15 || !form.numeroInicial || !form.numeroFinal} onClick={() => void inutilizar()}>
              Inutilizar na SEFAZ
            </button>
          </div>
          {inut && inut.registros.length > 0 && (
            <p className="text-[11.5px] text-[var(--nx-ink-3)]">
              Últimas: {inut.registros.slice(0, 3).map((r) => `${r.modelo === 'NFE' ? 'NF-e' : 'NFC-e'} ${r.serie}/${r.numeroInicial}${r.numeroFinal > r.numeroInicial ? `–${r.numeroFinal}` : ''} (${r.status === 'AUTORIZADO' ? 'feita' : 'recusada'})`).join('; ')}
            </p>
          )}
        </div>
      )}

      {pendentes.length === 0 ? (
        <p className="px-4 py-4 text-[12px] text-[var(--nx-ink-3)] sm:px-6">{p ? 'Tudo em dia: nenhuma nota rejeitada, pendente ou sem resposta.' : 'Carregando…'}</p>
      ) : (
        <ul className="divide-y divide-[var(--nx-border)]">
          {pendentes.slice(0, 30).map((i) => {
            const id = i.documentoId ?? i.vendaId;
            return (
              <li key={id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start sm:justify-between sm:px-6">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
                    <span className={`font-semibold ${COR[i.tipo] ?? ''}`}>{i.titulo}</span>
                    <span className="text-[var(--nx-ink-3)]">
                      {i.modelo === 'NFE' ? 'NF-e' : 'NFC-e'}{i.numero ? ` nº ${i.numero}` : ''}{i.serie ? ` série ${i.serie}` : ''} · venda de {new Date(i.desde).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}
                      {i.tentativas > 1 ? ` · ${i.tentativas} tentativas` : ''}
                    </span>
                  </div>
                  {i.dica && <p className="mt-1 text-[12px] text-[var(--nx-ink)]">{i.dica}</p>}
                  {i.mensagem && <p className="mt-0.5 text-[11px] text-[var(--nx-ink-3)]">SEFAZ/provedor: {i.mensagem}</p>}
                </div>
                <button type="button" className={`${botao} shrink-0`} disabled={!!ocupado} onClick={() => void tentar([id])}>
                  <RefreshCw className={`h-3.5 w-3.5 ${ocupado === id ? 'animate-spin' : ''}`} />
                  {i.tipo === 'DESCONHECIDO' || i.tipo === 'CONTINGENCIA' ? 'Consultar' : 'Tentar de novo'}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
