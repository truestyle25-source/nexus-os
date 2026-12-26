'use client';

import { useEffect, useState } from 'react';
import api from '@/lib/api';
import { SectionTitle } from '@/components/ui';
import { formatBRL, formatDate } from '@/lib/format';

/**
 * Devolução de itens de uma venda (10/12). As peças voltam ao estoque e o cliente recebe o
 * valor pago por elas (descontos proporcionais) de um destes jeitos:
 *  - vale-troca (como sempre foi);
 *  - dinheiro, que sai da gaveta aberta de quem devolve;
 *  - PIX, devolvido pelo Asaas/Mercado Pago (só para venda paga com PIX pelo provedor).
 * Dinheiro e PIX exigem gestor ou autorização do supervisor no balcão.
 * Usado na aba Trocas (Moda) e no detalhe da venda (Vendas).
 */
export interface Devolvivel {
  id: string; status: string; data: string; total: number; cliente: string | null;
  itens: Array<{ produtoId: string; nome: string; vendida: number; precoMedio: number; jaDevolvida: number; podeDevolver: number }>;
  crediarioEmAberto?: number;
  pix?: { recebido: number; devolvido: number; devolvivel: number; semProvedor: number };
}
type Destino = 'VALE_TROCA' | 'DINHEIRO' | 'PIX';

const campo = 'h-9 rounded-[10px] bg-[#121221] border border-white/10 px-3 text-[12.5px] text-white outline-none focus:border-[#7C3AED]';
const botao = 'h-9 px-4 rounded-[10px] bg-[#7C3AED] hover:bg-[#6B4FE0] text-white text-[12.5px] font-semibold disabled:opacity-40';
const botao2 = 'h-9 px-4 rounded-[10px] border border-white/10 text-white/70 hover:text-white text-[12.5px] disabled:opacity-40';
const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const msgErro = (e: any, padrao: string) => e?.response?.data?.error ?? e?.message ?? padrao;

const DESTINOS: Array<{ key: Destino; rotulo: string; ajuda: string }> = [
  { key: 'VALE_TROCA', rotulo: '🎟 Vale-troca', ajuda: 'O cliente leva um vale com o valor para usar numa próxima compra.' },
  { key: 'DINHEIRO', rotulo: '💵 Dinheiro', ajuda: 'O valor sai da gaveta do seu caixa aberto e fica no fechamento como estorno.' },
  { key: 'PIX', rotulo: '⚡ PIX', ajuda: 'O valor volta para quem pagou, pelo Asaas/Mercado Pago, na hora.' },
];

export function imprimirVale(v: { vale: { codigo: string; saldo: number; validade: string | null } }) {
  const w = window.open('', '_blank');
  if (!w) return;
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Vale-troca</title><style>body{font-family:Arial,sans-serif;width:72mm;margin:4mm;text-align:center}h1{font-size:14pt;margin:0 0 2mm}.c{font-size:18pt;font-weight:bold;letter-spacing:1px;border:2px dashed #000;padding:2mm;margin:3mm 0}.v{font-size:16pt;font-weight:bold}p{font-size:9pt;margin:1mm 0}</style></head><body><h1>VALE-TROCA</h1><div class="c">${esc(v.vale.codigo)}</div><div class="v">${formatBRL(v.vale.saldo)}</div>${v.vale.validade ? `<p>Válido até ${esc(formatDate(v.vale.validade))}</p>` : '<p>Sem prazo de validade</p>'}<p>Apresente este código no caixa.</p><script>window.onload=()=>window.print()</script></body></html>`);
  w.document.close();
}

export default function DevolucaoItens({ venda, aoAtualizar, motivoPadrao = 'Troca de tamanho' }: { venda: Devolvivel; aoAtualizar: () => void; motivoPadrao?: string }) {
  const [qtds, setQtds] = useState<Record<string, string>>({});
  const [motivo, setMotivo] = useState(motivoPadrao);
  const [validade, setValidade] = useState('90');
  const [destino, setDestino] = useState<Destino>('VALE_TROCA');
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [resultado, setResultado] = useState<any>(null);
  const [pedeSupervisor, setPedeSupervisor] = useState(false);
  const [supEmail, setSupEmail] = useState('');
  const [supSenha, setSupSenha] = useState('');

  useEffect(() => { setQtds({}); setErro(null); setPedeSupervisor(false); }, [venda.id]);

  const escolhidos = venda.itens.map((i) => ({ produtoId: i.produtoId, quantidade: Number((qtds[i.produtoId] ?? '').replace(',', '.')) || 0, preco: i.precoMedio })).filter((i) => i.quantidade > 0);
  const estimado = escolhidos.reduce((s, i) => s + i.quantidade * i.preco, 0);
  const pixLivre = venda.pix?.devolvivel ?? 0;
  const pixDisponivel = pixLivre > 0;

  async function devolver() {
    if (!escolhidos.length) return;
    setEnviando(true); setErro(null); setResultado(null);
    try {
      let headers: Record<string, string> | undefined;
      if (destino !== 'VALE_TROCA' && supEmail.trim() && supSenha) {
        const { data } = await api.post('/pdv/autorizacoes', { email: supEmail.trim(), senha: supSenha, acao: 'CANCELAMENTO' });
        headers = { 'x-autorizacao-supervisor': data.autorizacao };
      }
      const { data } = await api.post(`/vendas/${venda.id}/devolucao`, {
        itens: escolhidos.map(({ produtoId, quantidade }) => ({ produtoId, quantidade })), motivo, destino,
        ...(destino === 'VALE_TROCA' && Number(validade) > 0 ? { validadeDias: Number(validade) } : {}),
      }, headers ? { headers } : undefined);
      setResultado(data); setQtds({}); setPedeSupervisor(false);
      aoAtualizar();
    } catch (e: any) {
      const m = msgErro(e, 'Não foi possível registrar a devolução.');
      if (e?.response?.status === 403 && /supervisor/i.test(m)) setPedeSupervisor(true);
      setErro(m);
    } finally { setEnviando(false); setSupSenha(''); }
  }

  const textoBotao = destino === 'VALE_TROCA' ? 'Registrar troca e gerar vale' : destino === 'DINHEIRO' ? 'Devolver em dinheiro' : 'Devolver por PIX';

  return (
    <>
      <SectionTitle kicker={`${formatDate(venda.data)} · ${venda.cliente ?? 'Consumidor final'}`}>Venda #{venda.id.slice(-5)} · {formatBRL(venda.total)}</SectionTitle>
      <table className="mt-4 w-full text-[12.5px]">
        <thead><tr className="text-white/45 text-left"><th className="py-2 pr-3 font-medium">Item</th><th className="py-2 pr-3 font-medium text-right">Comprou</th><th className="py-2 pr-3 font-medium text-right">Já voltou</th><th className="py-2 font-medium text-right">Devolver agora</th></tr></thead>
        <tbody>
          {venda.itens.map((i) => (
            <tr key={i.produtoId} className="border-t border-white/[0.06]">
              <td className="py-2 pr-3 text-white">{i.nome}<div className="text-[11px] text-white/40">{formatBRL(i.precoMedio)} cada</div></td>
              <td className="py-2 pr-3 text-right text-white/70">{i.vendida}</td>
              <td className="py-2 pr-3 text-right text-white/50">{i.jaDevolvida || '—'}</td>
              <td className="py-2 text-right">
                <input type="number" min="0" max={i.podeDevolver} step="1" disabled={i.podeDevolver <= 0} value={qtds[i.produtoId] ?? ''} placeholder="0"
                  onChange={(e) => setQtds((q) => ({ ...q, [i.produtoId]: e.target.value }))} className={`${campo} w-20 text-right`} aria-label={`Devolver ${i.nome}`} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="mt-4">
        <div className="text-[12px] text-white/60 mb-1.5">Como o cliente recebe</div>
        <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Como o cliente recebe">
          {DESTINOS.map((d) => {
            const bloqueado = d.key === 'PIX' && !pixDisponivel;
            return (
              <button key={d.key} type="button" role="radio" aria-checked={destino === d.key} disabled={bloqueado} onClick={() => setDestino(d.key)}
                title={bloqueado ? 'Esta venda não tem PIX recebido pelo Asaas/Mercado Pago para devolver.' : d.ajuda}
                className={`h-10 rounded-[10px] border text-[12.5px] disabled:opacity-35 disabled:cursor-not-allowed ${destino === d.key ? 'border-[#7C3AED] bg-[#7C3AED]/20 text-white font-semibold' : 'border-white/10 text-white/65'}`}>
                {d.rotulo}
              </button>
            );
          })}
        </div>
        <p className="mt-1.5 text-[11.5px] text-white/45">
          {DESTINOS.find((d) => d.key === destino)!.ajuda}
          {destino === 'PIX' && ` Ainda dá para devolver até ${formatBRL(pixLivre)} em PIX nesta venda.`}
          {(venda.crediarioEmAberto ?? 0) > 0 && ` Esta venda tem ${formatBRL(venda.crediarioEmAberto!)} em aberto no crediário: a devolução abate primeiro essa dívida, e só o que sobrar vai para o cliente.`}
          {destino !== 'VALE_TROCA' && ' Precisa ser gestor ou ter a autorização do supervisor.'}
        </p>
      </div>

      <div className="mt-3 grid grid-cols-1 md:grid-cols-[1fr_160px] gap-3 text-[12px] text-white/60">
        <label className="space-y-1">Motivo<input value={motivo} onChange={(e) => setMotivo(e.target.value)} className={`${campo} w-full`} /></label>
        {destino === 'VALE_TROCA' && <label className="space-y-1">Vale válido por (dias)<input value={validade} onChange={(e) => setValidade(e.target.value)} inputMode="numeric" className={`${campo} w-full`} /></label>}
      </div>

      {pedeSupervisor && destino !== 'VALE_TROCA' && (
        <div className="mt-3 rounded-[12px] border border-amber-500/40 bg-amber-500/10 p-3 space-y-2">
          <p className="text-[12.5px] text-amber-200 font-semibold">🔐 Autorização do supervisor</p>
          <div className="grid grid-cols-2 gap-2">
            <input type="email" autoComplete="off" aria-label="E-mail do supervisor" placeholder="E-mail do supervisor" value={supEmail} onChange={(e) => setSupEmail(e.target.value)} className={campo} />
            <input type="password" autoComplete="off" aria-label="Senha do supervisor" placeholder="Senha do supervisor" value={supSenha} onChange={(e) => setSupSenha(e.target.value)} className={campo} />
          </div>
        </div>
      )}

      {erro && <p role="alert" className="mt-3 text-[12px] text-red-300">{erro}</p>}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button type="button" className={botao} disabled={enviando || !escolhidos.length || motivo.trim().length < 3 || (destino === 'PIX' && !pixDisponivel)} onClick={() => void devolver()}>{enviando ? 'Registrando…' : textoBotao}</button>
        {escolhidos.length > 0 && <span className="text-[12px] text-white/55">Cerca de <strong className="text-white">{formatBRL(estimado)}</strong> (o valor exato desconta o desconto da venda)</span>}
      </div>
      {resultado && (
        <div className="mt-4 rounded-[12px] border border-emerald-400/30 bg-emerald-500/10 p-4 flex flex-wrap items-center justify-between gap-3">
          {resultado.abatimento && (
            <div className="w-full text-[13px] text-emerald-100">
              Abatido do crediário: <strong className="text-white">{formatBRL(resultado.abatimento.valor)}</strong>. Ainda falta pagar: <strong className="text-white">{formatBRL(resultado.abatimento.saldoRestante)}</strong>.
              {resultado.abatimento.cobrancaEmAberto && ' Há boleto ou link de pagamento aberto com o valor antigo: cancele no provedor.'}
            </div>
          )}
          {resultado.vale ? (
            <>
              <div className="text-[13px] text-emerald-100">Vale <strong className="text-white text-[15px]">{resultado.vale.codigo}</strong> de <strong className="text-white">{formatBRL(resultado.vale.saldo)}</strong>. Os itens voltaram ao estoque.</div>
              <button type="button" className={botao2} onClick={() => imprimirVale(resultado)}>Imprimir vale</button>
            </>
          ) : resultado.entregue === 0 ? (
            <div className="text-[13px] text-emerald-100">Os itens voltaram ao estoque.</div>
          ) : (
            <div className="text-[13px] text-emerald-100">
              {resultado.destino === 'PIX' ? 'PIX de ' : 'Entregue em dinheiro: '}<strong className="text-white">{formatBRL(resultado.entregue ?? resultado.valor)}</strong>
              {resultado.destino === 'PIX' ? ' devolvido ao cliente pelo provedor.' : ' (saiu da gaveta do seu caixa).'} Os itens voltaram ao estoque.
            </div>
          )}
        </div>
      )}
    </>
  );
}
