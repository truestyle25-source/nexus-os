'use client';

/**
 * Fase 2 (fiscal), na aba NF-e da tela Fiscal: NF-e de devolução (mercadoria que o cliente devolveu)
 * e de transferência entre lojas de CNPJ diferente. Normalmente saem sozinhas; aqui aparece o que
 * ficou sem nota, com o botão para emitir.
 */
import { useCallback, useEffect, useState } from 'react';
import { FileOutput, RefreshCw } from 'lucide-react';
import api from '@/lib/api';

type Nota = { id: string; status: string; numero: string | null; serie: string | null; mensagem: string | null; urlDanfe: string | null } | null;
type Dados = {
  devolucoes: Array<{ id: string; vendaTotal: number; valor: number; motivo: string; destino: string; em: string; vendaTemNota: boolean; nota: Nota }>;
  transferencias: Array<{ id: string; documento: string; produto: string; quantidade: number; status: string; em: string; origem: string; destino: string; pedeNota: boolean; nota: Nota }>;
};
const botao = 'flex h-8 items-center gap-1.5 rounded-full border border-[var(--nx-border)] bg-[var(--nx-surface-2)] px-3 text-[12px] font-medium text-[var(--nx-ink-2)] transition-all hover:bg-[var(--nx-surface-3)] disabled:opacity-50';
const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const SIT: Record<string, string> = { AUTORIZADO: 'Autorizada', PENDENTE: 'Enviando', PROCESSANDO: 'Enviando', REJEITADO: 'Rejeitada', ERRO: 'Erro', CANCELADO: 'Cancelada' };

function Situacao({ nota, pode, motivo }: { nota: Nota; pode: boolean; motivo: string }) {
  if (nota) return <span className={nota.status === 'AUTORIZADO' ? 'text-emerald-400' : 'text-amber-300'} title={nota.mensagem ?? undefined}>{SIT[nota.status] ?? nota.status}{nota.numero ? ` nº ${nota.numero}` : ''}</span>;
  return <span className="text-[var(--nx-ink-3)]">{pode ? 'Sem nota' : motivo}</span>;
}

export default function NotasAvulsas({ onAviso }: { onAviso: (texto: string) => void }) {
  const [d, setD] = useState<Dados | null>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const carregar = useCallback(() => { api.get<Dados>('/fiscal/avulsas', { params: { dias: 60 } }).then(({ data }) => setD(data)).catch(() => setD({ devolucoes: [], transferencias: [] })); }, []);
  useEffect(carregar, [carregar]);
  async function emitir(tipo: 'devolucoes' | 'transferencias', id: string) {
    setOcupado(id);
    try {
      const { data } = await api.post(`/fiscal/${tipo}/${id}/nfe`);
      onAviso(data?.status === 'AUTORIZADO' ? 'NF-e autorizada.' : `NF-e enviada (${SIT[data?.status] ?? data?.status}). ${data?.mensagem ?? ''}`);
      carregar();
    } catch (e: any) { onAviso(e?.response?.data?.error || 'Não foi possível emitir a NF-e.'); } finally { setOcupado(null); }
  }
  if (!d || (d.devolucoes.length === 0 && d.transferencias.every((t) => !t.pedeNota))) return null;
  const transfs = d.transferencias.filter((t) => t.pedeNota);
  return (
    <section className="mb-4 overflow-hidden rounded-[24px] border border-[var(--nx-border)] bg-[var(--nx-surface)]">
      <div className="flex flex-col gap-3 border-b border-[var(--nx-border)] bg-[var(--nx-surface-2)] px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <div className="flex items-center gap-2"><FileOutput className="h-4 w-4 text-[var(--nx-accent)]" /><h2 className="text-[14px] font-semibold text-[var(--nx-ink)]">NF-e de devolução e de transferência</h2><span className="text-[11px] text-[var(--nx-ink-3)]">últimos 60 dias</span></div>
        <button type="button" className={botao} onClick={carregar}><RefreshCw className="h-3.5 w-3.5" /> Atualizar</button>
      </div>
      <div className="space-y-4 px-4 py-4 sm:px-6">
        {d.devolucoes.length > 0 && (
          <div className="overflow-x-auto">
            <p className="mb-1 text-[12.5px] font-semibold text-[var(--nx-ink)]">Devoluções de clientes</p>
            <table className="w-full text-[12px] text-[var(--nx-ink-2)]">
              <thead className="text-left text-[var(--nx-ink-3)]"><tr><th className="py-1 pr-3">Data</th><th className="pr-3">Valor devolvido</th><th className="pr-3">Venda</th><th className="pr-3">Motivo</th><th className="pr-3">NF-e</th><th /></tr></thead>
              <tbody>{d.devolucoes.map((x) => (
                <tr key={x.id} className="border-t border-[var(--nx-border)]">
                  <td className="py-1 pr-3">{new Date(x.em).toLocaleDateString('pt-BR')}</td><td className="pr-3">{brl(x.valor)}</td><td className="pr-3">{brl(x.vendaTotal)}</td><td className="pr-3">{x.motivo}</td>
                  <td className="pr-3"><Situacao nota={x.nota} pode={x.vendaTemNota} motivo="Venda sem nota autorizada" /></td>
                  <td>{x.vendaTemNota && x.nota?.status !== 'AUTORIZADO' && <button type="button" className={botao} disabled={ocupado === x.id} onClick={() => emitir('devolucoes', x.id)}>{ocupado === x.id ? 'Emitindo…' : 'Emitir NF-e'}</button>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
        {transfs.length > 0 && (
          <div className="overflow-x-auto">
            <p className="mb-1 text-[12.5px] font-semibold text-[var(--nx-ink)]">Transferências entre lojas (CNPJ diferente)</p>
            <table className="w-full text-[12px] text-[var(--nx-ink-2)]">
              <thead className="text-left text-[var(--nx-ink-3)]"><tr><th className="py-1 pr-3">Data</th><th className="pr-3">Documento</th><th className="pr-3">Produto</th><th className="pr-3">Qtd.</th><th className="pr-3">De → Para</th><th className="pr-3">NF-e</th><th /></tr></thead>
              <tbody>{transfs.map((t) => (
                <tr key={t.id} className="border-t border-[var(--nx-border)]">
                  <td className="py-1 pr-3">{new Date(t.em).toLocaleDateString('pt-BR')}</td><td className="pr-3">{t.documento}</td><td className="pr-3">{t.produto}</td><td className="pr-3">{t.quantidade.toLocaleString('pt-BR')}</td><td className="pr-3">{t.origem} → {t.destino}</td>
                  <td className="pr-3"><Situacao nota={t.nota} pode motivo="" /></td>
                  <td>{t.nota?.status !== 'AUTORIZADO' && <button type="button" className={botao} disabled={ocupado === t.id} onClick={() => emitir('transferencias', t.id)}>{ocupado === t.id ? 'Emitindo…' : 'Emitir NF-e'}</button>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
