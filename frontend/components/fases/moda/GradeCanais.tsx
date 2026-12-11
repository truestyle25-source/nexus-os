'use client';

/** Moda › Canais: publicar a grade (tamanho/cor) nos marketplaces e ligar variações de anúncios que já existem. */
import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import { Panel, SectionTitle, EmptyState, Badge } from '@/components/ui';
import { campo, botao, botao2, th, tr, msgErro, Aviso, Carregando, BuscaProduto, useFiliais, SeletorFilial, type ProdutoResumo } from '../base';

const CANAIS = [
  { v: 'MERCADO_LIVRE', l: 'Mercado Livre' }, { v: 'SHOPEE', l: 'Shopee' }, { v: 'NUVEMSHOP', l: 'Nuvemshop' }, { v: 'SHOPIFY', l: 'Shopify' },
];
const nomeCanal = (v: string) => CANAIS.find((c) => c.v === v)?.l ?? v;

export default function GradeCanais() {
  const filiais = useFiliais();
  const [filialId, setFilialId] = useState('');
  const [modelo, setModelo] = useState<ProdutoResumo | null>(null);
  const [canal, setCanal] = useState('MERCADO_LIVRE');
  const [categoriaMl, setCategoriaMl] = useState('');
  const [prev, setPrev] = useState<any>(null);
  const [vinculos, setVinculos] = useState<any[] | null>(null);
  const [anuncioId, setAnuncioId] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  useEffect(() => { if (!filialId && filiais.length) setFilialId(filiais[0].id); }, [filiais, filialId]);

  const carregar = useCallback(() => {
    if (!modelo) return;
    setErro(null);
    api.get('/moda/grade-canais/previa', { params: { produtoId: modelo.id, canal, filialId: filialId || undefined, categoriaMl: categoriaMl || undefined } })
      .then(({ data }) => setPrev(data)).catch((e) => { setPrev(null); setErro(msgErro(e, 'Não foi possível montar a prévia.')); });
    api.get('/moda/grade-canais/vinculos', { params: { produtoId: modelo.id } }).then(({ data }) => setVinculos(data)).catch(() => setVinculos([]));
  }, [modelo, canal, filialId, categoriaMl]);
  useEffect(() => { setPrev(null); carregar(); }, [carregar]);

  async function publicar(confirmar = false) {
    setEnviando(true); setErro(null); setOk(null);
    try {
      const { data } = await api.post('/moda/grade-canais/publicar', { produtoId: modelo!.id, canal, filialId, categoriaMl: categoriaMl || undefined, confirmar });
      setOk(`Anúncio ${data.anuncioId} criado: ${data.ligadas} variação(ões) ligada(s)${data.semPar ? `, ${data.semPar} sem par` : ''}.${data.observacao ? ` ${data.observacao}` : ''}`); carregar();
    } catch (e: any) {
      const d = e?.response?.data;
      if (e?.response?.status === 409 && d?.codigo === 'CONFIRMAR_AVISOS') {
        if (window.confirm(`${d.error ?? 'Confira os avisos.'}\n\nPublicar mesmo assim?`)) { setEnviando(false); return publicar(true); }
      } else setErro(msgErro(e, 'Não foi possível publicar.'));
    } finally { setEnviando(false); }
  }
  async function ligar() {
    setEnviando(true); setErro(null); setOk(null);
    try {
      const { data } = await api.post('/moda/grade-canais/vincular', { produtoId: modelo!.id, canal, anuncioId: anuncioId.trim() });
      setOk(`${data.ligadas.length} variação(ões) ligada(s)${data.semPar.length ? `; sem par: ${data.semPar.map((x: any) => [x.tamanho, x.cor].filter(Boolean).join('/') || x.sku || x.id).join(', ')}` : ''}.`); setAnuncioId(''); carregar();
    } catch (e) { setErro(msgErro(e, 'Não foi possível ligar as variações.')); } finally { setEnviando(false); }
  }
  async function desligar(id: string) {
    try { await api.delete(`/moda/grade-canais/vinculo/${id}`); carregar(); } catch (e) { setErro(msgErro(e, 'Não foi possível desligar.')); }
  }
  async function estoqueNuvemshop() {
    setEnviando(true); setErro(null); setOk(null);
    try { const { data } = await api.post('/moda/grade-canais/estoque/nuvemshop', { filialId }); setOk(`Estoque enviado à Nuvemshop: ${data.enviados ?? data.atualizadas ?? 'ok'}.`); } catch (e) { setErro(msgErro(e, 'Não foi possível enviar o estoque.')); } finally { setEnviando(false); }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[340px_1fr] gap-4">
      <Panel>
        <SectionTitle kicker="Canal">Grade nos marketplaces</SectionTitle>
        <div className="mt-3 space-y-2">
          <select value={canal} onChange={(e) => setCanal(e.target.value)} className={`${campo} w-full`} aria-label="Canal">{CANAIS.map((c) => <option key={c.v} value={c.v}>{c.l}</option>)}</select>
          <SeletorFilial value={filialId} onChange={setFilialId} filiais={filiais} />
          {canal === 'MERCADO_LIVRE' && <input value={categoriaMl} onChange={(e) => setCategoriaMl(e.target.value.toUpperCase())} placeholder="Categoria do Mercado Livre (ex.: MLB31447)" className={`${campo} w-full`} />}
          {modelo ? <p className="text-[12.5px] text-white/70">Modelo: <strong className="text-white">{modelo.nome}</strong> <button type="button" className="ml-2 text-white/40 hover:text-white" onClick={() => setModelo(null)}>trocar</button></p> : <BuscaProduto onEscolher={setModelo} rotulo="Modelo" soModelos />}
        </div>
        {canal === 'NUVEMSHOP' && <button type="button" className={`${botao2} mt-4 w-full`} disabled={enviando || !filialId} onClick={() => void estoqueNuvemshop()}>Enviar estoque de todas as variações</button>}
        <p className="mt-3 text-[11px] text-white/40">Conecte o canal na Central de Integrações antes. Os pedidos que chegarem baixam o estoque da variação certa.</p>
      </Panel>
      {!modelo ? <Panel><EmptyState title="Escolha o modelo" description="Veja a prévia do anúncio com todos os tamanhos e cores, publique ou ligue a um anúncio que já existe." /></Panel> : (
        <div className="space-y-4">
          <Panel>
            <SectionTitle kicker={nomeCanal(canal)}>Prévia do anúncio</SectionTitle>
            <div className="mt-2"><Aviso erro={erro} ok={ok} /></div>
            {!prev ? (!erro && <div className="mt-3"><Carregando /></div>) : (
              <div className="mt-3 space-y-3 text-[12.5px]">
                <p className="text-white/75"><strong className="text-white">{prev.nome}</strong> · {prev.variacoes} variação(ões) ativa(s) · {prev.jaLigadas?.length ?? 0} já ligada(s)</p>
                {prev.avisos?.length > 0 && <ul className="space-y-1">{prev.avisos.map((a: string) => <li key={a} className="text-amber-300">• {a}</li>)}</ul>}
                <details className="rounded-[10px] bg-[#121221] border border-white/[0.06] p-3"><summary className="cursor-pointer text-white/60">Ver o que será enviado</summary><pre className="mt-2 text-[11px] text-white/60 whitespace-pre-wrap break-all max-h-[300px] overflow-y-auto">{JSON.stringify(prev.corpo, null, 2)}</pre></details>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={botao} disabled={enviando || !filialId || canal === 'SHOPEE'} onClick={() => void publicar()}>Publicar anúncio</button>
                  {canal === 'SHOPEE' && <span className="text-[11.5px] text-white/45 self-center">Na Shopee, crie o anúncio por lá (as fotos sobem pela Shopee) e ligue abaixo.</span>}
                </div>
              </div>
            )}
          </Panel>
          <Panel>
            <SectionTitle kicker="Anúncio que já existe">Ligar variações</SectionTitle>
            <div className="mt-3 flex flex-wrap gap-2">
              <input value={anuncioId} onChange={(e) => setAnuncioId(e.target.value)} placeholder="Código do anúncio no canal" className={`${campo} flex-1 min-w-[200px]`} />
              <button type="button" className={botao2} disabled={enviando || anuncioId.trim().length < 3} onClick={() => void ligar()}>Ligar pelo SKU, tamanho e cor</button>
            </div>
            {!vinculos ? <div className="mt-3"><Carregando altura="h-12" /></div> : vinculos.length === 0 ? <p className="mt-3 text-[12px] text-white/40">Nenhuma variação ligada ainda.</p> : (
              <table className="w-full mt-3 text-[12.5px]">
                <thead><tr className="text-white/45 text-left"><th className={th}>Canal</th><th className={th}>Anúncio</th><th className={th}>Variação no canal</th><th className={th}>Peça</th><th className={th}>Como</th><th /></tr></thead>
                <tbody>{vinculos.map((v) => (
                  <tr key={v.id} className={tr}>
                    <td className="py-2 pr-3 text-white/70">{nomeCanal(v.canal)}</td><td className="py-2 pr-3 text-white/70">{v.anuncioId}</td><td className="py-2 pr-3 text-white/70">{v.variacaoExternaId}</td>
                    <td className="py-2 pr-3 text-white">{v.produto}</td><td className="py-2 pr-3"><Badge>{v.origem}</Badge></td>
                    <td className="py-2 text-right"><button type="button" className="text-white/40 hover:text-red-300" onClick={() => void desligar(v.id)}>desligar</button></td>
                  </tr>
                ))}</tbody>
              </table>
            )}
          </Panel>
        </div>
      )}
    </div>
  );
}
