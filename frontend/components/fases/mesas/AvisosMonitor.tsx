'use client';

/**
 * 26/12 — avisos dos monitores das mesas: quem chamou e quem pagou com PIX. Aparecem com som em
 * qualquer tela do sistema (o caixa fica no PDV) e, com mais detalhe, em Mesas › Garçom.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { ConciergeBell, QrCode, X } from 'lucide-react';
import api from '@/lib/api';
import { formatBRL } from '@/lib/format';
import { falhaIgnorada } from '@/lib/falha-ignorada';
import { Aviso, botao, botao2, msgErro } from '../base';

export type Chamado = { id: string; filialId: string; mesa: string; motivo: string; criadoEm: string };
export type PagamentoMonitor = { id: string; filialId: string; mesa: string; status: string; total: number; pago: number; partes: number; partesPagas: number };
export type Avisos = { ativo: boolean; meuCaixaEm: string[]; chamados: Chamado[]; pagamentos: PagamentoMonitor[] };

const MOTIVO: Record<string, string> = { ATENDENTE: 'está chamando', MAQUININHA: 'quer pagar no cartão. Leve a maquininha', DINHEIRO: 'quer pagar em dinheiro' };
const EVENTO = 'nexus:avisos-monitor';

function tocar() {
  try {
    const ctx = new AudioContext();
    [880, 1175].forEach((f, k) => { const o = ctx.createOscillator(); o.frequency.value = f; o.connect(ctx.destination); o.start(ctx.currentTime + k * 0.18); o.stop(ctx.currentTime + k * 0.18 + 0.15); });
  } catch { /* sem som */ }
}

/** Botões e texto de cada aviso; usados no aviso que aparece por cima das telas e no painel do garçom. */
export function LinhasDeAviso({ chamados, pagamentos, aoMudar }: { chamados: Chamado[]; pagamentos: PagamentoMonitor[]; aoMudar: () => void }) {
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const fazer = async (id: string, url: string, corpo: unknown, feito: string | null, padrao: string) => {
    setOcupado(id); setErro(null); setOk(null);
    try { await api.post(url, corpo); setOk(feito); window.dispatchEvent(new Event(EVENTO)); aoMudar(); } catch (e) { setErro(msgErro(e, padrao)); } finally { setOcupado(null); }
  };
  const registrar = (p: PagamentoMonitor, completarEmDinheiro: boolean) => {
    if (completarEmDinheiro && !window.confirm(`Você recebeu ${formatBRL(p.total - p.pago)} em dinheiro da mesa ${p.mesa}?`)) return;
    void fazer(p.id, `/garcom/pagamentos-mesa/${p.id}/registrar-venda`, { completarEmDinheiro }, `Venda da mesa ${p.mesa} registrada.`, 'Não foi possível registrar a venda.');
  };
  return (
    <div className="space-y-2">
      <Aviso erro={erro} ok={ok} />
      {pagamentos.map((p) => (
        <div key={p.id} className={`rounded-[12px] border p-3 ${p.status === 'PAGO' ? 'border-emerald-400/40 bg-emerald-400/[0.06]' : p.status === 'DEVOLVER' ? 'border-red-400/40 bg-red-400/[0.06]' : 'border-white/10 bg-white/[0.02]'}`}>
          <p className="text-[14px] font-semibold text-white">{p.status === 'PAGO' ? `Mesa ${p.mesa} pagou ${formatBRL(p.total)} com PIX` : p.status === 'DEVOLVER' ? `Mesa ${p.mesa}: devolver ${formatBRL(p.pago)}` : `Mesa ${p.mesa} está pagando ${formatBRL(p.total)}`}</p>
          <p className="text-[12px] text-white/55 mt-0.5">
            {p.status === 'PAGO' ? 'Confirmado pelo provedor. Falta registrar a venda.' : p.status === 'DEVOLVER' ? 'Este PIX caiu depois de a conta ter sido fechada de outro jeito. Devolva pelo app do Asaas ou do Mercado Pago.' : p.partes > 1 ? `${p.partesPagas} de ${p.partes} partes pagas (${formatBRL(p.pago)}).` : 'Esperando o PIX cair.'}
          </p>
          <div className="flex flex-wrap gap-2 mt-2">
            {p.status === 'PAGO' && <button className={botao} disabled={ocupado === p.id} onClick={() => registrar(p, false)}>{ocupado === p.id ? 'Registrando…' : 'Registrar venda'}</button>}
            {p.status === 'AGUARDANDO' && p.partesPagas > 0 && <button className={botao} disabled={ocupado === p.id} onClick={() => registrar(p, true)}>Recebi o resto em dinheiro</button>}
            {p.status === 'AGUARDANDO' && p.partesPagas === 0 && <button className={botao2} disabled={ocupado === p.id} onClick={() => fazer(p.id, `/garcom/pagamentos-mesa/${p.id}/cancelar`, {}, 'Pagamento cancelado. A conta voltou a ficar aberta.', 'Não foi possível cancelar.')}>Cancelar este PIX</button>}
            {p.status === 'DEVOLVER' && <button className={botao2} disabled={ocupado === p.id} onClick={() => { if (window.confirm('Confirma que o PIX já foi devolvido ao cliente?')) void fazer(p.id, `/garcom/pagamentos-mesa/${p.id}/devolvido`, {}, 'Devolução anotada.', 'Só o gestor pode confirmar a devolução.'); }}>Já devolvi</button>}
          </div>
        </div>
      ))}
      {chamados.map((c) => (
        <div key={c.id} className="flex items-center gap-3 rounded-[12px] border border-amber-400/30 bg-amber-400/[0.05] p-3">
          <p className="text-[13.5px] text-white"><b>Mesa {c.mesa}</b> {MOTIVO[c.motivo] ?? 'está chamando'}.</p>
          <button className={`${botao2} ml-auto shrink-0`} disabled={ocupado === c.id} onClick={() => fazer(c.id, `/garcom/chamados/${c.id}/atender`, {}, null, 'Não foi possível marcar.')}>Já vou</button>
        </div>
      ))}
    </div>
  );
}

/** Aviso por cima de qualquer tela (no alto, para não cobrir o fechamento da venda no PDV), com som quando chega algo novo. */
export default function AvisoDosMonitores() {
  const pathname = usePathname();
  const [avisos, setAvisos] = useState<Avisos | null>(null);
  const [dispensados, setDispensados] = useState<string[]>([]);
  const [registradas, setRegistradas] = useState<PagamentoMonitor[]>([]);
  const conhecidos = useRef<Set<string>>(new Set());
  const tentados = useRef<Set<string>>(new Set());
  const carregar = useCallback(() => api.get<Avisos>('/garcom/avisos').then(async ({ data }) => {
    // Só interrompe com o que pede ação: PIX que caiu, devolução e chamado.
    const chaves = [...data.pagamentos.filter((p) => p.status !== 'AGUARDANDO').map((p) => p.id), ...data.chamados.map((c) => c.id)];
    if (chaves.some((k) => !conhecidos.current.has(k))) tocar();
    conhecidos.current = new Set(chaves);
    setAvisos(data);
    // Quem está com o caixa aberto não precisa tocar em nada: a venda entra e o estoque baixa sozinhos.
    // Uma tentativa só; se a venda for recusada (ex.: falta de estoque), o botão fica no aviso com o motivo.
    for (const p of data.pagamentos.filter((x) => x.status === 'PAGO' && data.meuCaixaEm.includes(x.filialId) && !tentados.current.has(x.id))) {
      tentados.current.add(p.id);
      try {
        const { data: r } = await api.post<{ jaRegistrada?: boolean }>(`/garcom/pagamentos-mesa/${p.id}/registrar-venda`, {});
        if (!r.jaRegistrada) setRegistradas((l) => [...l, p]);
        setAvisos((a) => a && { ...a, pagamentos: a.pagamentos.filter((x) => x.id !== p.id) });
      } catch (e) { falhaIgnorada('mesas/avisos-monitor')(e); }
    }
  }).catch(falhaIgnorada('mesas/avisos-monitor')), []);
  // Loja sem QR nem monitor nas mesas: só confere de vez em quando se criaram algum.
  const ativo = avisos?.ativo ?? false;
  useEffect(() => {
    void carregar();
    const t = setInterval(carregar, ativo ? 8_000 : 5 * 60_000);
    window.addEventListener(EVENTO, carregar);
    return () => { clearInterval(t); window.removeEventListener(EVENTO, carregar); };
  }, [carregar, ativo]);

  // Em Mesas › Garçom o que pede ação já aparece no painel; aqui fica só o que o sistema fez sozinho.
  const noPainel = pathname?.startsWith('/mesas');
  const pagamentos = noPainel ? [] : (avisos?.pagamentos ?? []).filter((p) => p.status !== 'AGUARDANDO' && !dispensados.includes(p.id));
  const chamados = noPainel ? [] : (avisos?.chamados ?? []).filter((c) => !dispensados.includes(c.id));
  if (!pagamentos.length && !chamados.length && !registradas.length) return null;
  return (
    <section role="alert" aria-label="Avisos das mesas" className="fixed right-4 top-[136px] z-[70] w-[360px] max-w-[calc(100vw-2rem)] rounded-[16px] border border-white/10 bg-[#121221] p-3 shadow-2xl">
      <div className="flex items-center gap-2 mb-2">
        {pagamentos.length || registradas.length ? <QrCode className="w-4 h-4 text-emerald-300" aria-hidden /> : <ConciergeBell className="w-4 h-4 text-amber-300" aria-hidden />}
        <span className="text-[12.5px] font-semibold text-white">Avisos das mesas</span>
        <button className="ml-auto text-white/50 hover:text-white" aria-label="Fechar avisos" title="Continua em Mesas › Garçom" onClick={() => { setRegistradas([]); setDispensados((d) => [...d, ...pagamentos.map((p) => p.id), ...chamados.map((c) => c.id)]); }}><X className="w-4 h-4" /></button>
      </div>
      <div className="max-h-[50vh] overflow-y-auto space-y-2">
        {registradas.map((p) => (
          <div key={p.id} className="rounded-[12px] border border-emerald-400/40 bg-emerald-400/[0.06] p-3">
            <p className="text-[14px] font-semibold text-white">Mesa {p.mesa} pagou {formatBRL(p.total)} com PIX</p>
            <p className="text-[12px] text-white/55 mt-0.5">Venda registrada no seu caixa e estoque baixado.</p>
          </div>
        ))}
        <LinhasDeAviso chamados={chamados} pagamentos={pagamentos} aoMudar={carregar} />
      </div>
    </section>
  );
}
