'use client';
/**
 * Fase 4 · plano 4 — sub-aba "Loja e entrega" do NEXUS CLUB: liga a loja do app, retirada e entrega
 * (filial que entrega, taxa por bairro ou por distância pela rua) e mostra os pedidos.
 * Os produtos entram na loja pela chave "Mostrar na loja do Clube" (cadastro do produto, aba Preços).
 */
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import api from '@/lib/api';
import PedidosClube from './PedidosClube';

const s = {
  card: 'bg-[var(--nexus-panel)] border border-[var(--nexus-border)] rounded-[16px] p-[18px]',
  input: 'w-full bg-[var(--nexus-panel-2)] border border-[var(--nexus-border)] rounded-[8px] h-[40px] px-[12px] text-[var(--nexus-text)] text-[13px] placeholder:text-[var(--nexus-muted)] focus:border-[var(--nexus-accent)] focus:outline-none',
  btn: 'bg-[var(--nexus-accent)] hover:bg-[var(--nexus-accent-2)] text-white text-[12px] font-bold rounded-[8px] px-[16px] h-[36px] disabled:opacity-50',
  btn2: 'bg-[var(--nexus-panel-2)] border border-[var(--nexus-border)] text-[var(--nexus-text)] rounded-[8px] text-[12px] px-[12px] h-[34px] hover:border-[var(--nexus-accent)] disabled:opacity-50',
  rotulo: 'text-[10px] uppercase tracking-[0.14em] text-[var(--nexus-muted)] font-semibold',
};

type ConfigLoja = {
  clubeCriado: boolean; lojaAtiva: boolean; retiradaAtiva: boolean; entregaAtiva: boolean; taxaEntregaPadrao: number | null;
  filialEntregaId: string | null; reservaHoras: number; bairros: Array<{ bairro: string; taxa: number }>;
  filiais: Array<{ id: string; nome: string }>; pixDisponivel: boolean; produtosNaLoja: number;
  taxaEntregaModo: 'BAIRRO' | 'DISTANCIA'; taxaKmFixa: number | null; taxaKmValor: number | null; taxaKmRaioMax: number | null;
  entregaOrigemEndereco: string | null; entregaOrigemLocalizada: boolean; entregaOrigemLat: number | null; entregaOrigemLng: number | null; mapasConectado: boolean;
};
type Simulacao = { taxa: number; distanciaKm: number | null; modo: 'BAIRRO' | 'DISTANCIA'; aviso: string | null };
const reais = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const txt = (v: number | null) => (v == null ? '' : String(v).replace('.', ','));
const erroDe = (e: unknown) => (e as Error)?.message || 'Não foi possível concluir.';
const num = (v: string) => (v.trim() ? Number(v.replace(',', '.')) : null);

export default function LojaClube({ pode }: { pode: (a: string) => boolean }) {
  const [cfg, setCfg] = useState<ConfigLoja | null>(null);
  const [f, setF] = useState({ lojaAtiva: false, retiradaAtiva: true, entregaAtiva: false, taxaPadrao: '', filialEntregaId: '', reservaHoras: '24' });
  const [km, setKm] = useState({ modo: 'BAIRRO' as 'BAIRRO' | 'DISTANCIA', fixa: '', valor: '', raio: '', origem: '' });
  const [sim, setSim] = useState({ logradouro: '', numero: '', bairro: '', cidade: '' });
  const [simulacao, setSimulacao] = useState<{ ok: Simulacao } | { erro: string } | null>(null);
  const [simulando, setSimulando] = useState(false);
  const [bairros, setBairros] = useState<Array<{ bairro: string; taxa: string }>>([]);
  const [msg, setMsg] = useState<{ tom: 'ok' | 'erro'; texto: string } | null>(null);
  const [salvando, setSalvando] = useState(false);
  const editavel = pode('administrar');

  const carregar = useCallback(async () => {
    try {
      const { data } = await api.get<ConfigLoja>('/clientes/clube/loja');
      setCfg(data);
      setF({ lojaAtiva: data.lojaAtiva, retiradaAtiva: data.retiradaAtiva, entregaAtiva: data.entregaAtiva, taxaPadrao: data.taxaEntregaPadrao?.toString() ?? '', filialEntregaId: data.filialEntregaId ?? '', reservaHoras: String(data.reservaHoras) });
      setBairros(data.bairros.map((b) => ({ bairro: b.bairro, taxa: b.taxa.toString() })));
      setKm({ modo: data.taxaEntregaModo, fixa: txt(data.taxaKmFixa), valor: txt(data.taxaKmValor), raio: txt(data.taxaKmRaioMax), origem: data.entregaOrigemEndereco ?? '' });
    } catch (e) { setMsg({ tom: 'erro', texto: erroDe(e) }); }
  }, []);
  useEffect(() => { void carregar(); }, [carregar]);

  const salvar = async (e: FormEvent) => {
    e.preventDefault(); setMsg(null); setSalvando(true);
    try {
      await api.put('/clientes/clube/loja', {
        lojaAtiva: f.lojaAtiva, retiradaAtiva: f.retiradaAtiva, entregaAtiva: f.entregaAtiva,
        taxaEntregaPadrao: num(f.taxaPadrao), filialEntregaId: f.filialEntregaId || null, reservaHoras: Number(f.reservaHoras) || 24,
        bairros: bairros.filter((b) => b.bairro.trim()).map((b) => ({ bairro: b.bairro.trim(), taxa: num(b.taxa) ?? 0 })),
        taxaEntregaModo: km.modo, taxaKmFixa: num(km.fixa), taxaKmValor: num(km.valor), taxaKmRaioMax: num(km.raio), entregaOrigemEndereco: km.origem.trim() || null,
      });
      setMsg({ tom: 'ok', texto: 'Loja do clube salva.' });
      await carregar();
    } catch (err) { setMsg({ tom: 'erro', texto: erroDe(err) }); } finally { setSalvando(false); }
  };

  const simular = async () => {
    setSimulacao(null); setSimulando(true);
    try {
      const { data } = await api.post<Simulacao>('/clientes/clube/loja/simular-taxa', { endereco: { logradouro: sim.logradouro, numero: sim.numero, bairro: sim.bairro, ...(sim.cidade.trim() ? { cidade: sim.cidade.trim() } : {}) } });
      setSimulacao({ ok: data });
    } catch (err) { setSimulacao({ erro: erroDe(err) }); } finally { setSimulando(false); }
  };

  const Chave = ({ campo, rotulo, ajuda }: { campo: 'lojaAtiva' | 'retiradaAtiva' | 'entregaAtiva'; rotulo: string; ajuda: string }) => (
    <label className="flex items-start gap-3 cursor-pointer">
      <input type="checkbox" checked={f[campo]} disabled={!editavel} onChange={(e) => setF({ ...f, [campo]: e.target.checked })} className="mt-1 h-4 w-4 accent-[var(--nexus-accent)]" />
      <span><span className="text-[13px] font-semibold text-[var(--nexus-text)]">{rotulo}</span><span className="block text-[12px] text-[var(--nexus-muted)]">{ajuda}</span></span>
    </label>
  );

  if (!cfg) return <div className={s.card}>{msg ? <p className="text-[12.5px] text-[var(--nx-red)]">{msg.texto}</p> : <p className="text-[12.5px] text-[var(--nexus-muted)]">Carregando…</p>}</div>;
  if (!cfg.clubeCriado) return <div className={s.card}><p className="text-[12.5px] text-[var(--nexus-muted)]">Crie o clube em Configurações antes de abrir a loja.</p></div>;

  return (
    <div className="space-y-4">
      <form onSubmit={salvar} className={`${s.card} space-y-4 max-w-[760px]`}>
        {msg && <div role={msg.tom === 'erro' ? 'alert' : 'status'} className={`border border-dashed rounded-[12px] px-4 py-3 text-[12.5px] ${msg.tom === 'erro' ? 'border-[rgba(var(--nx-red-rgb),0.4)] text-[var(--nx-red)]' : 'border-[rgba(var(--nx-green-rgb),0.4)] text-[var(--nx-green)]'}`}>{msg.texto}</div>}
        {!editavel && <p className="text-[12px] text-[var(--nexus-muted)]">Somente leitura: alterar exige a permissão clientes.administrar.</p>}
        <Chave campo="lojaAtiva" rotulo="Loja do clube no app" ajuda={`O membro vê o catálogo e faz pedidos pelo app. Produtos na loja agora: ${cfg.produtosNaLoja} (ligue "Mostrar na loja do Clube" no cadastro do produto, aba Preços).`} />
        <Chave campo="retiradaAtiva" rotulo="Retirada na loja" ajuda="O cliente escolhe a filial e retira no balcão. Paga por PIX no app ou em dinheiro na hora." />
        <Chave campo="entregaAtiva" rotulo="Entrega em casa" ajuda="A própria loja entrega. PIX pelo app antes de sair (o pedido só é liberado depois de pago) ou dinheiro na entrega." />
        {f.entregaAtiva && (
          <div className="space-y-3 border-t border-[var(--nexus-border)] pt-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="block sm:col-span-2"><span className={s.rotulo}>Filial que faz as entregas *</span>
                <select value={f.filialEntregaId} disabled={!editavel} onChange={(e) => setF({ ...f, filialEntregaId: e.target.value })} className={`${s.input} mt-1`}>
                  <option value="">Escolha…</option>
                  {cfg.filiais.map((x) => <option key={x.id} value={x.id}>{x.nome}</option>)}
                </select>
              </label>
              {km.modo === 'BAIRRO' && (
                <label className="block"><span className={s.rotulo}>Taxa para outros bairros (R$)</span>
                  <input value={f.taxaPadrao} disabled={!editavel} onChange={(e) => setF({ ...f, taxaPadrao: e.target.value })} inputMode="decimal" className={`${s.input} mt-1`} placeholder="Vazio = só os bairros da lista" />
                </label>
              )}
            </div>
            <div>
              <span className={s.rotulo}>Como cobrar a entrega</span>
              <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label="Como cobrar a entrega">
                {([['BAIRRO', 'Por bairro'], ['DISTANCIA', 'Por distância (km pela rua)']] as const).map(([v, r]) => (
                  <button key={v} type="button" role="radio" aria-checked={km.modo === v} disabled={!editavel} onClick={() => { setKm({ ...km, modo: v }); setSimulacao(null); }}
                    className={`${s.btn2} ${km.modo === v ? '!border-[var(--nexus-accent)] !text-[var(--nexus-accent)] font-semibold' : ''}`}>{r}</button>
                ))}
              </div>
            </div>
            {km.modo === 'DISTANCIA' && (
              <div className="space-y-3">
                {!cfg.mapasConectado && (
                  <div role="alert" className="border border-dashed border-[rgba(var(--nx-red-rgb),0.4)] rounded-[12px] px-4 py-3 text-[12.5px] text-[var(--nx-red)]">
                    Para cobrar por distância, conecte o Google Maps na <a href="/central-integracoes" className="underline font-semibold">Central de Integrações</a> (card Google Maps, em Logística).
                  </div>
                )}
                <label className="block"><span className={s.rotulo}>Endereço de onde saem as entregas *</span>
                  <input value={km.origem} disabled={!editavel} onChange={(e) => setKm({ ...km, origem: e.target.value })} className={`${s.input} mt-1`} placeholder="Rua, número, bairro, cidade - UF" maxLength={200} />
                  {cfg.entregaOrigemLocalizada && km.origem.trim() === (cfg.entregaOrigemEndereco ?? '') && (
                    <span className="block mt-1 text-[11.5px] text-[var(--nx-green)]">
                      ✓ Localizado no mapa.{' '}
                      <a className="underline" target="_blank" rel="noopener noreferrer" href={`https://www.google.com/maps/search/?api=1&query=${cfg.entregaOrigemLat},${cfg.entregaOrigemLng}`}>Conferir no Google Maps</a>
                    </span>
                  )}
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <label className="block"><span className={s.rotulo}>Valor fixo (R$)</span>
                    <input value={km.fixa} disabled={!editavel} onChange={(e) => setKm({ ...km, fixa: e.target.value })} inputMode="decimal" className={`${s.input} mt-1`} placeholder="Ex.: 3,00" />
                  </label>
                  <label className="block"><span className={s.rotulo}>Valor por km (R$) *</span>
                    <input value={km.valor} disabled={!editavel} onChange={(e) => setKm({ ...km, valor: e.target.value })} inputMode="decimal" className={`${s.input} mt-1`} placeholder="Ex.: 1,50" />
                  </label>
                  <label className="block"><span className={s.rotulo}>Entrega até (km) *</span>
                    <input value={km.raio} disabled={!editavel} onChange={(e) => setKm({ ...km, raio: e.target.value })} inputMode="decimal" className={`${s.input} mt-1`} placeholder="Ex.: 8" />
                  </label>
                </div>
                <p className="text-[11.5px] text-[var(--nexus-muted)]">
                  Taxa = valor fixo + valor por km × distância pela rua, de carro, da loja até o endereço do cliente (arredondada para cima em 0,1 km).
                  {(num(km.valor) ?? 0) > 0 && ` Exemplo: 4 km = ${reais(Math.round(((num(km.fixa) ?? 0) + (num(km.valor) ?? 0) * 4) * 100) / 100)}.`}
                  {' '}Acima do limite de km, o app avisa que a loja não entrega. Se o mapa ficar fora do ar, vale a tabela de bairros (se houver).
                </p>
                <div className="border border-[var(--nexus-border)] rounded-[12px] p-3 space-y-2">
                  <span className={s.rotulo}>Testar um endereço (usa a configuração salva)</span>
                  <div className="grid grid-cols-1 sm:grid-cols-[1fr_80px_1fr_1fr] gap-2">
                    <input value={sim.logradouro} onChange={(e) => setSim({ ...sim, logradouro: e.target.value })} className={s.input} placeholder="Rua" maxLength={120} />
                    <input value={sim.numero} onChange={(e) => setSim({ ...sim, numero: e.target.value })} className={s.input} placeholder="Nº" maxLength={20} />
                    <input value={sim.bairro} onChange={(e) => setSim({ ...sim, bairro: e.target.value })} className={s.input} placeholder="Bairro" maxLength={60} />
                    <input value={sim.cidade} onChange={(e) => setSim({ ...sim, cidade: e.target.value })} className={s.input} placeholder="Cidade (opcional)" maxLength={60} />
                  </div>
                  <div className="flex items-center gap-3 flex-wrap">
                    <button type="button" className={s.btn2} disabled={simulando || !editavel || !sim.logradouro.trim() || !sim.numero.trim() || !sim.bairro.trim()} onClick={() => void simular()}>{simulando ? 'Calculando…' : 'Calcular taxa'}</button>
                    {simulacao && 'ok' in simulacao && (
                      <span className="text-[12.5px] text-[var(--nexus-text)]" role="status">
                        {simulacao.ok.distanciaKm != null ? `${simulacao.ok.distanciaKm.toLocaleString('pt-BR')} km pela rua · ` : ''}<b>{reais(simulacao.ok.taxa)}</b>{simulacao.ok.aviso ? ` (${simulacao.ok.aviso})` : ''}
                      </span>
                    )}
                    {simulacao && 'erro' in simulacao && <span className="text-[12.5px] text-[var(--nx-red)]" role="alert">{simulacao.erro}</span>}
                  </div>
                </div>
              </div>
            )}
            {km.modo === 'BAIRRO' && <div>
              <span className={s.rotulo}>Bairros atendidos e taxa</span>
              <div className="mt-2 space-y-2">
                {bairros.map((b, i) => (
                  <div key={i} className="grid grid-cols-[1fr_110px_auto] gap-2">
                    <input value={b.bairro} disabled={!editavel} onChange={(e) => setBairros(bairros.map((x, k) => (k === i ? { ...x, bairro: e.target.value } : x)))} className={s.input} placeholder="Bairro" maxLength={60} />
                    <input value={b.taxa} disabled={!editavel} onChange={(e) => setBairros(bairros.map((x, k) => (k === i ? { ...x, taxa: e.target.value } : x)))} inputMode="decimal" className={s.input} placeholder="R$" />
                    {editavel && <button type="button" className={s.btn2} onClick={() => setBairros(bairros.filter((_, k) => k !== i))} aria-label={`Remover ${b.bairro || 'bairro'}`}>Remover</button>}
                  </div>
                ))}
                {editavel && <button type="button" className={s.btn2} onClick={() => setBairros([...bairros, { bairro: '', taxa: '' }])}>+ Bairro</button>}
              </div>
            </div>}
          </div>
        )}
        <label className="block max-w-[260px]"><span className={s.rotulo}>Reserva do estoque (horas)</span>
          <input value={f.reservaHoras} disabled={!editavel} onChange={(e) => setF({ ...f, reservaHoras: e.target.value })} inputMode="numeric" className={`${s.input} mt-1`} />
        </label>
        <p className="text-[11.5px] text-[var(--nexus-muted)]">
          O pedido segura o estoque enquanto está aberto. PIX não pago dentro da reserva expira sozinho. O preço é o do dia do pedido, com as regras do Clube, e o caixa cobra exatamente esse valor.
          {!cfg.pixDisponivel && ' PIX pelo app: conecte o Asaas ou o Mercado Pago na Central de Integrações. Sem isso, o cliente só paga em dinheiro.'}
        </p>
        {editavel && <button type="submit" className={s.btn} disabled={salvando}>{salvando ? 'Salvando…' : 'Salvar'}</button>}
      </form>
      <PedidosClube />
    </div>
  );
}
