'use client';

/**
 * Fase 5 — painel do garçom (feito para o celular): mesas abertas com o que está pronto para levar
 * e os pedidos feitos pelo QR esperando confirmação.
 */
import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import { Badge, EmptyState, Panel, SectionTitle } from '@/components/ui';
import { formatBRL } from '@/lib/format';
import { falhaIgnorada } from '@/lib/falha-ignorada';
import { LinhasDeAviso, type Avisos } from './AvisosMonitor';
import { Aviso, Carregando, SeletorFilial, botao, botao2, msgErro, useFiliais } from '../base';

type Painel = {
  mesas: Array<{ id: string; tipo: string; identificacao: string; status: string; pessoas: number | null; minutosAberta: number; total: number; prontosParaLevar: Array<{ id: string; nome: string; quantidade: number }>; emPreparo: number }>;
  pedidosQr: Array<{ id: string; mesa: string | null; itens: Array<{ nome: string; quantidade: number; observacao?: string | null; escolhas?: Array<{ nome: string }> }>; observacao: string | null; minutos: number }>;
};

export default function Garcom() {
  const filiais = useFiliais();
  const [filialId, setFilialId] = useState('');
  const [p, setP] = useState<Painel | null>(null);
  const [avisos, setAvisos] = useState<Avisos | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);
  useEffect(() => { if (!filialId && filiais[0]) setFilialId(filiais[0].id); }, [filiais, filialId]);
  const carregar = useCallback(() => {
    if (!filialId) return;
    api.get<Painel>('/garcom/painel', { params: { filialId } }).then(({ data }) => { setP(data); setErro(null); }).catch((e) => setErro(msgErro(e, 'Não foi possível carregar o painel.')));
    api.get<Avisos>('/garcom/avisos', { params: { filialId } }).then(({ data }) => setAvisos(data)).catch(falhaIgnorada('mesas/garcom'));
  }, [filialId]);
  useEffect(() => { carregar(); const t = setInterval(carregar, 10_000); return () => clearInterval(t); }, [carregar]);

  const aceitar = async (id: string) => {
    setOcupado(id); setErro(null); setOk(null);
    try { await api.post(`/garcom/pedidos-qr/${id}/aceitar`); setOk('Pedido lançado na mesa e enviado à cozinha.'); carregar(); }
    catch (e) { setErro(msgErro(e, 'Não foi possível aceitar.')); } finally { setOcupado(null); }
  };
  const recusar = async (id: string) => {
    const motivo = window.prompt('Motivo da recusa (o cliente vê):');
    if (!motivo || motivo.trim().length < 3) return;
    setOcupado(id);
    try { await api.post(`/garcom/pedidos-qr/${id}/recusar`, { motivo: motivo.trim() }); setOk('Pedido recusado.'); carregar(); }
    catch (e) { setErro(msgErro(e, 'Não foi possível recusar.')); } finally { setOcupado(null); }
  };
  const servido = async (itemId: string) => {
    try { await api.post(`/cozinha/itens/${itemId}/avancar`, { status: 'ENTREGUE' }); carregar(); } catch (e) { setErro(msgErro(e, 'Não foi possível marcar como servido.')); }
  };

  return (
    <div className="space-y-4">
      <Panel>
        <div className="flex flex-wrap items-center gap-2"><SeletorFilial value={filialId} onChange={setFilialId} filiais={filiais} /><span className="text-[11.5px] text-white/40 ml-auto">Atualiza a cada 10 s</span></div>
        <div className="mt-2"><Aviso erro={erro} ok={ok} /></div>
      </Panel>
      {avisos?.ativo && (
        <Panel>
          <SectionTitle kicker="Chamados das mesas">Chamados e pagamentos com PIX</SectionTitle>
          {!avisos.chamados.length && !avisos.pagamentos.length && <p className="text-[12.5px] text-white/50">Ninguém chamando agora. Quando uma mesa chamar pelo celular ou pelo monitor, ou pagar com PIX, aparece aqui e no caixa.</p>}
          <LinhasDeAviso chamados={avisos.chamados} pagamentos={avisos.pagamentos} aoMudar={carregar} />
        </Panel>
      )}
      <Panel>
        <SectionTitle kicker="Pedidos pelo QR e pelo monitor">{p ? `${p.pedidosQr.length} esperando` : '…'}</SectionTitle>
        {p === null ? <Carregando /> : p.pedidosQr.length === 0 ? <EmptyState title="Nenhum pedido esperando" description="Quando o cliente pedir pelo QR ou pelo monitor da mesa, o pedido aparece aqui para você confirmar." /> : (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {p.pedidosQr.map((q) => (
              <div key={q.id} className="rounded-[12px] border border-amber-400/30 bg-amber-400/[0.04] p-3 space-y-2">
                <div className="flex items-center gap-2"><span className="text-[14px] font-semibold text-white">Mesa {q.mesa}</span><Badge tone="amber">há {q.minutos} min</Badge></div>
                <ul className="text-[12.5px] text-white/80">{q.itens.map((i, k) => <li key={k}>{i.quantidade}× {i.nome}{i.escolhas?.length ? <span className="text-white/45"> ({i.escolhas.map((e) => e.nome).join(', ')})</span> : null}{i.observacao ? <span className="text-white/45"> · {i.observacao}</span> : null}</li>)}</ul>
                {q.observacao && <p className="text-[12px] text-white/50">Obs.: {q.observacao}</p>}
                <div className="flex gap-2"><button className={botao} disabled={ocupado === q.id} onClick={() => aceitar(q.id)}>Aceitar</button><button className={botao2} disabled={ocupado === q.id} onClick={() => recusar(q.id)}>Recusar</button></div>
              </div>
            ))}
          </div>
        )}
      </Panel>
      <Panel>
        <SectionTitle kicker="Mesas abertas">{p ? `${p.mesas.length} aberta(s)` : '…'}</SectionTitle>
        {p === null ? <Carregando /> : p.mesas.length === 0 ? <EmptyState title="Nenhuma mesa aberta" description="Abra mesas na aba Salão." /> : (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {p.mesas.map((m) => (
              <div key={m.id} className={`rounded-[12px] border p-3 space-y-2 ${m.prontosParaLevar.length ? 'border-emerald-400/40 bg-emerald-400/[0.04]' : 'border-white/[0.08] bg-white/[0.02]'}`}>
                <div className="flex items-center gap-2">
                  <span className="text-[14px] font-semibold text-white">{m.tipo === 'MESA' ? 'Mesa' : m.tipo === 'COMANDA' ? 'Comanda' : m.tipo} {m.identificacao}</span>
                  {m.status === 'FECHANDO' && <Badge tone="amber">Fechando</Badge>}
                  <span className="ml-auto text-[11.5px] text-white/45">{m.minutosAberta} min · {formatBRL(m.total)}</span>
                </div>
                {m.prontosParaLevar.length > 0 && (
                  <div className="space-y-1">
                    <p className="text-[11.5px] text-emerald-300">Pronto para levar</p>
                    {m.prontosParaLevar.map((i) => (
                      <div key={i.id} className="flex items-center gap-2 text-[12.5px] text-white/85"><span>{i.quantidade}× {i.nome}</span><button className="ml-auto text-[#A78BFA] hover:underline" onClick={() => servido(i.id)}>Servido</button></div>
                    ))}
                  </div>
                )}
                {m.emPreparo > 0 && <p className="text-[12px] text-white/50">{m.emPreparo} item(ns) na cozinha</p>}
              </div>
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
}
