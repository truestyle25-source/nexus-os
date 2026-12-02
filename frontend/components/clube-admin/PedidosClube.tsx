'use client';
/**
 * Fase 4 · plano 4 — pedidos da loja do NEXUS CLUB (usado no painel do Clube e no PDV).
 * A loja avança o pedido (separar, pronto, saiu para entrega, cancelar). Com `caixaId` (no PDV),
 * "Registrar venda" grava a venda no caixa aberto com o preço do pedido; só então o estoque baixa.
 */
import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import { formatBRL } from '@/lib/format';
import CartaoPointModal from '@/components/CartaoPointModal';

type Pedido = {
  id: string; numero: number; status: string; statusRotulo: string; modalidade: 'RETIRADA' | 'ENTREGA'; pagamento: 'PIX' | 'DINHEIRO';
  pago: boolean; filial: string | null; cliente: string; telefone: string | null; total: number; taxaEntrega: number; distanciaKm?: number | null; trocoPara: number | null;
  endereco: { logradouro: string; numero: string; complemento?: string; bairro: string; referencia?: string } | null;
  observacao: string | null; criadoEm: string; podeVender: boolean;
  itens: Array<{ nome: string; quantidade: number; total: number }>;
};

const s = {
  card: 'bg-[var(--nexus-panel)] border border-[var(--nexus-border)] rounded-[16px] p-[18px]',
  btn: 'bg-[var(--nexus-accent)] hover:bg-[var(--nexus-accent-2)] text-white text-[12px] font-bold rounded-[8px] px-[12px] h-[32px] disabled:opacity-50',
  btn2: 'bg-[var(--nexus-panel-2)] border border-[var(--nexus-border)] text-[var(--nexus-text)] rounded-[8px] text-[12px] px-[10px] h-[32px] hover:border-[var(--nexus-accent)] disabled:opacity-50',
};
const erroDe = (e: unknown) => (e as Error)?.message || 'Não foi possível concluir.';
const COR: Record<string, string> = {
  AGUARDANDO_PAGAMENTO: 'text-amber-400 border-amber-400/40',
  RECEBIDO: 'text-sky-300 border-sky-300/40',
  SEPARANDO: 'text-sky-300 border-sky-300/40',
  PRONTO: 'text-[var(--nx-green)] border-[rgba(var(--nx-green-rgb),0.35)]',
  SAIU_PARA_ENTREGA: 'text-[var(--nx-green)] border-[rgba(var(--nx-green-rgb),0.35)]',
};

export default function PedidosClube({ caixaId, aoVender }: { caixaId?: string | null; aoVender?: (vendaId: string) => void }) {
  const [lista, setLista] = useState<Pedido[] | null>(null);
  const [msg, setMsg] = useState<{ tom: 'ok' | 'erro'; texto: string } | null>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);
  // Próxima fase · item 4 — pedido "pagar na loja": o caixa escolhe dinheiro ou cartão (maquininha).
  const [cartaoLigado, setCartaoLigado] = useState(false);
  const [escolhendo, setEscolhendo] = useState<string | null>(null);
  const [cartao, setCartao] = useState<{ pedido: Pedido; tipo: 'CREDITO' | 'DEBITO' } | null>(null);
  // Cartão já aprovado na maquininha cuja venda falhou: a nova tentativa usa a mesma cobrança (não cobra de novo).
  const [cartaoAprovado, setCartaoAprovado] = useState<Record<string, { forma: 'CARTAO_CREDITO' | 'CARTAO_DEBITO'; referencia: string }>>({});
  useEffect(() => {
    if (!caixaId) return;
    api.get<{ disponivel: boolean }>('/api/v1/pdv/cartao/disponivel').then(({ data }) => setCartaoLigado(!!data.disponivel)).catch(() => setCartaoLigado(false));
  }, [caixaId]);

  const carregar = useCallback(async () => {
    try { setLista((await api.get<{ pedidos: Pedido[] }>('/clientes/clube/pedidos')).data.pedidos); } catch (e) { setMsg({ tom: 'erro', texto: erroDe(e) }); }
  }, []);
  useEffect(() => { void carregar(); const t = setInterval(() => void carregar(), 30_000); return () => clearInterval(t); }, [carregar]);

  async function mover(p: Pedido, para: string) {
    let motivo: string | undefined;
    if (para === 'CANCELADO') {
      motivo = window.prompt(`Motivo do cancelamento do pedido ${p.numero}:`)?.trim();
      if (!motivo) return;
    }
    setOcupado(p.id); setMsg(null);
    try {
      const { data } = await api.post(`/clientes/clube/pedidos/${p.id}/status`, { para, motivo });
      if (data?.pixPagoADevolver) setMsg({ tom: 'erro', texto: `Pedido ${p.numero} cancelado. O PIX já estava pago: faça a devolução pelo Asaas ou Mercado Pago.` });
      await carregar();
    } catch (e) { setMsg({ tom: 'erro', texto: erroDe(e) }); } finally { setOcupado(null); }
  }

  async function vender(p: Pedido, cartaoAprovado?: { forma: 'CARTAO_CREDITO' | 'CARTAO_DEBITO'; referencia: string }) {
    if (!caixaId) return;
    setEscolhendo(null);
    let valorRecebido: number | undefined;
    if (p.pagamento === 'DINHEIRO' && !cartaoAprovado) {
      const txt = window.prompt(`Pedido ${p.numero}: total ${formatBRL(p.total)}. Valor recebido em dinheiro:`, p.trocoPara ? String(p.trocoPara) : String(p.total));
      if (txt == null) return;
      valorRecebido = Number(txt.replace(',', '.'));
      if (!Number.isFinite(valorRecebido) || valorRecebido < p.total) { setMsg({ tom: 'erro', texto: 'Valor recebido menor que o total.' }); return; }
    }
    setOcupado(p.id); setMsg(null);
    try {
      const { data } = await api.post(`/clientes/clube/pedidos/${p.id}/concluir`, cartaoAprovado
        ? { caixaId, forma: cartaoAprovado.forma, referenciaCartao: cartaoAprovado.referencia }
        : { caixaId, valorRecebido });
      const troco = valorRecebido != null ? valorRecebido - p.total : 0;
      setMsg({ tom: 'ok', texto: `Pedido ${p.numero} vendido: ${formatBRL(p.total)}${troco > 0.004 ? `. Troco: ${formatBRL(troco)}` : ''}.` });
      aoVender?.(data?.venda?.id);
      await carregar();
    } catch (e) {
      if (cartaoAprovado) {
        setCartaoAprovado((m) => ({ ...m, [p.id]: cartaoAprovado }));
        setMsg({ tom: 'erro', texto: `${erroDe(e)} O cartão já foi aprovado: corrija e clique de novo em "Registrar venda" (não cobra outra vez).` });
      } else setMsg({ tom: 'erro', texto: erroDe(e) });
    } finally { setOcupado(null); }
  }

  return (
    <div className={`${s.card} space-y-3`}>
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-[14px] font-semibold text-[var(--nexus-text)]">Pedidos do clube em aberto{lista ? ` · ${lista.length}` : ''}</h3>
        <button type="button" className={s.btn2} onClick={() => void carregar()}>Atualizar</button>
      </div>
      {msg && <div role={msg.tom === 'erro' ? 'alert' : 'status'} className={`border border-dashed rounded-[12px] px-4 py-3 text-[12.5px] ${msg.tom === 'erro' ? 'border-[rgba(var(--nx-red-rgb),0.4)] text-[var(--nx-red)]' : 'border-[rgba(var(--nx-green-rgb),0.4)] text-[var(--nx-green)]'}`}>{msg.texto}</div>}
      {lista && lista.length === 0 && <p className="text-[12.5px] text-[var(--nexus-muted)]">Nenhum pedido em aberto.</p>}
      {lista?.map((p) => (
        <div key={p.id} className="rounded-[12px] border border-[var(--nexus-border)] bg-[var(--nexus-panel-2)] p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-[var(--nexus-text)]">
                #{p.numero} · {p.cliente} · {formatBRL(p.total)}
                <span className={`ml-2 text-[10.5px] font-semibold border rounded-full px-2 py-0.5 ${COR[p.status] ?? 'text-[var(--nexus-muted)] border-[var(--nexus-border)]'}`}>{p.statusRotulo}</span>
              </div>
              <div className="text-[11.5px] text-[var(--nexus-muted)]">
                {p.modalidade === 'ENTREGA' ? `Entrega · ${p.endereco ? `${p.endereco.logradouro}, ${p.endereco.numero}${p.endereco.complemento ? ` ${p.endereco.complemento}` : ''} · ${p.endereco.bairro}` : ''}` : `Retirada · ${p.filial ?? ''}`}
                {' · '}{p.pagamento === 'PIX' ? (p.pago ? 'PIX pago' : 'PIX não pago') : `Dinheiro${p.trocoPara ? ` (troco para ${formatBRL(p.trocoPara)})` : ''}`}
                {p.telefone ? ` · ${p.telefone}` : ''}
              </div>
              <div className="text-[11.5px] text-[var(--nexus-muted)]">{p.itens.map((i) => `${i.quantidade}× ${i.nome}`).join(', ')}{p.taxaEntrega > 0 ? ` + entrega ${formatBRL(p.taxaEntrega)}${p.distanciaKm != null ? ` (${p.distanciaKm.toLocaleString('pt-BR')} km)` : ''}` : ''}</div>
              {p.observacao && <div className="text-[11.5px] text-[var(--nexus-text)]">Obs.: {p.observacao}</div>}
            </div>
            <div className="flex flex-wrap gap-2">
              {p.status === 'RECEBIDO' && <button type="button" className={s.btn2} disabled={ocupado === p.id} onClick={() => void mover(p, 'SEPARANDO')}>Separar</button>}
              {p.modalidade === 'RETIRADA' && ['RECEBIDO', 'SEPARANDO'].includes(p.status) && <button type="button" className={s.btn2} disabled={ocupado === p.id} onClick={() => void mover(p, 'PRONTO')}>Pronto para retirar</button>}
              {p.modalidade === 'ENTREGA' && ['RECEBIDO', 'SEPARANDO'].includes(p.status) && <button type="button" className={s.btn2} disabled={ocupado === p.id || !p.pago && p.pagamento === 'PIX'} onClick={() => void mover(p, 'SAIU_PARA_ENTREGA')}>Saiu para entrega</button>}
              {caixaId && p.podeVender && <button type="button" className={s.btn} disabled={ocupado === p.id} onClick={() => (cartaoAprovado[p.id] ? void vender(p, cartaoAprovado[p.id]) : p.pagamento === 'DINHEIRO' && cartaoLigado ? setEscolhendo(escolhendo === p.id ? null : p.id) : void vender(p))}>Registrar venda</button>}
              <button type="button" className={s.btn2} disabled={ocupado === p.id} onClick={() => void mover(p, 'CANCELADO')}>Cancelar</button>
            </div>
          </div>
          {escolhendo === p.id && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[12px] text-[var(--nexus-muted)]">Receber {formatBRL(p.total)} em:</span>
              <button type="button" className={s.btn2} disabled={ocupado === p.id} onClick={() => void vender(p)}>Dinheiro</button>
              <button type="button" className={s.btn2} disabled={ocupado === p.id} onClick={() => { setEscolhendo(null); setCartao({ pedido: p, tipo: 'DEBITO' }); }}>Cartão de débito</button>
              <button type="button" className={s.btn2} disabled={ocupado === p.id} onClick={() => { setEscolhendo(null); setCartao({ pedido: p, tipo: 'CREDITO' }); }}>Cartão de crédito</button>
            </div>
          )}
          {p.status === 'AGUARDANDO_PAGAMENTO' && <p className="text-[11.5px] text-amber-400">Aguardando o PIX do cliente. O pedido só é liberado depois de pago.</p>}
        </div>
      ))}
      {cartao && (
        <CartaoPointModal
          valor={cartao.pedido.total}
          tipo={cartao.tipo}
          parcelas={1}
          onClose={() => setCartao(null)}
          onAprovado={async (cobrancaId) => {
            const c = cartao;
            setCartao(null);
            await vender(c.pedido, { forma: c.tipo === 'CREDITO' ? 'CARTAO_CREDITO' : 'CARTAO_DEBITO', referencia: cobrancaId });
          }}
        />
      )}
      {!caixaId && <p className="text-[11.5px] text-[var(--nexus-muted)]">A venda do pedido é registrada no PDV (menu Pedidos do Clube), com o caixa aberto. Só então o estoque baixa.</p>}
    </div>
  );
}
