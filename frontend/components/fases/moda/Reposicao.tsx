'use client';

/** Moda › Reposição: sugestão de compra por tamanho/cor, curva de tamanhos e transferência da grade entre lojas. */
import { useEffect, useState } from 'react';
import api from '@/lib/api';
import { Panel, SectionTitle, EmptyState } from '@/components/ui';
import { formatBRL } from '@/lib/format';
import { carregarPermissoes, pode } from '@/lib/permissoes';
import { campo, botao2, th, tr, msgErro, Aviso, Carregando, useFiliais, SeletorFilial, diasAtras } from '../base';

export default function Reposicao() {
  const filiais = useFiliais();
  const [filialId, setFilialId] = useState('');
  const [dias, setDias] = useState('30');
  const [cobertura, setCobertura] = useState('30');
  const [colecao, setColecao] = useState('');
  const [rep, setRep] = useState<any>(null);
  const [curva, setCurva] = useState<any>(null);
  const [destino, setDestino] = useState('');
  const [qtd, setQtd] = useState<Record<string, string>>({});
  const [erro, setErro] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  useEffect(() => { if (!filialId && filiais.length) setFilialId(filiais[0].id); }, [filiais, filialId]);

  useEffect(() => {
    if (!filialId) return;
    setRep(null); setErro(null);
    api.get('/moda/grade/reposicao', { params: { filialId, dias: Number(dias) || 30, cobertura: Number(cobertura) || 30, colecao: colecao.trim() || undefined } })
      .then(({ data }) => setRep(data)).catch((e) => { setRep({ itens: [], totalSugerido: 0 }); setErro(msgErro(e, 'Não foi possível calcular a reposição.')); });
    // Fase 5 (C-10): a curva de tamanhos lê vendas; sem a permissão, não pede.
    void carregarPermissoes().then((perms) => {
      if (!pode(perms, 'vendas:visualizar')) { setCurva(null); return; }
      api.get('/moda/grade/curva-tamanhos', { params: { de: `${diasAtras(Number(dias) || 30)}T03:00:00Z`, ate: new Date().toISOString(), filialId } })
        .then(({ data }) => setCurva(data)).catch(() => setCurva(null));
    });
  }, [filialId, dias, cobertura, colecao]);

  async function transferir() {
    setErro(null); setOk(null);
    const itens = Object.entries(qtd).filter(([, v]) => Number(v) > 0).map(([produtoId, v]) => ({ produtoId, quantidade: Math.floor(Number(v)) }));
    try { const { data } = await api.post('/moda/grade/transferencia', { filialOrigemId: filialId, filialDestinoId: destino, itens, motivo: 'Reposição da grade' }); setOk(`${data.pecas} peça(s) enviadas em ${data.transferencias} transferência(s). A loja de destino confirma o recebimento em Estoque.`); setQtd({}); }
    catch (e) { setErro(msgErro(e, 'Não foi possível transferir.')); }
  }

  return (
    <div className="space-y-4">
      <Panel>
        <SectionTitle kicker="Grade no dia a dia" right={
          <div className="flex flex-wrap items-center gap-2 text-[12px] text-white/60">
            <SeletorFilial value={filialId} onChange={setFilialId} filiais={filiais} />
            <label>vendas dos últimos <input value={dias} onChange={(e) => setDias(e.target.value.replace(/\D/g, ''))} className={`${campo} w-14 text-right`} /> dias</label>
            <label>cobrir <input value={cobertura} onChange={(e) => setCobertura(e.target.value.replace(/\D/g, ''))} className={`${campo} w-14 text-right`} /> dias</label>
            <input value={colecao} onChange={(e) => setColecao(e.target.value)} placeholder="Coleção" className={`${campo} w-28`} />
          </div>
        }>Reposição por tamanho e cor</SectionTitle>
        <div className="mt-2"><Aviso erro={erro} ok={ok} /></div>
        {!rep ? <div className="mt-3"><Carregando /></div> : rep.itens.length === 0 ? <EmptyState className="mt-4" title="Nada para repor" description="Nenhuma variação vendeu mais do que tem em estoque para o período escolhido." /> : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-[12.5px]">
              <thead><tr className="text-white/45 text-left"><th className={th}>Modelo</th><th className={th}>Tam.</th><th className={th}>Cor</th><th className={`${th} text-right`}>Vendidos</th><th className={`${th} text-right`}>Estoque</th><th className={`${th} text-right`}>Dias de estoque</th><th className={`${th} text-right`}>Comprar</th><th className="py-2 font-medium text-right">Transferir</th></tr></thead>
              <tbody>{rep.itens.map((i: any) => (
                <tr key={i.produtoId} className={tr}>
                  <td className="py-2 pr-3 text-white">{i.modelo}{(i.aCaminho > 0 || i.poucosDados) && <div className="text-[11px] text-amber-300/80">{[i.aCaminho > 0 && `${i.aCaminho} a caminho`, i.poucosDados && 'Poucos dados'].filter(Boolean).join(' · ')}</div>}</td><td className="py-2 pr-3 text-white/70">{i.tamanho ?? '—'}</td><td className="py-2 pr-3 text-white/70">{i.cor ?? '—'}</td>
                  <td className="py-2 pr-3 text-right text-white/70">{i.vendidos}</td><td className="py-2 pr-3 text-right text-white/70">{i.estoque}</td>
                  <td className="py-2 pr-3 text-right text-white/70">{i.diasDeEstoque ?? '—'}</td><td className="py-2 pr-3 text-right text-amber-300 font-bold">{i.sugerido}</td>
                  <td className="py-2 text-right"><input value={qtd[i.produtoId] ?? ''} onChange={(e) => setQtd((q) => ({ ...q, [i.produtoId]: e.target.value.replace(/\D/g, '') }))} placeholder="0" className={`${campo} w-14 text-right`} aria-label="Quantidade a transferir" /></td>
                </tr>
              ))}</tbody>
              <tfoot><tr className="border-t border-white/10"><td colSpan={6} className="py-2 pr-3 text-right text-white/55">Total a comprar</td><td className="py-2 pr-3 text-right text-white font-bold">{rep.totalSugerido}</td><td /></tr></tfoot>
            </table>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-[12px] text-white/60">
              Transferir as quantidades marcadas para
              <select value={destino} onChange={(e) => setDestino(e.target.value)} className={campo} aria-label="Loja de destino"><option value="">Escolha a loja</option>{filiais.filter((f) => f.id !== filialId).map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}</select>
              <button type="button" className={botao2} disabled={!destino || !Object.values(qtd).some((v) => Number(v) > 0)} onClick={() => void transferir()}>Transferir</button>
            </div>
          </div>
        )}
      </Panel>
      <Panel>
        <SectionTitle kicker="Compra da próxima grade">Curva de tamanhos e cores</SectionTitle>
        {!curva ? <div className="mt-3"><Carregando altura="h-16" /></div> : curva.pecas === 0 ? <p className="mt-3 text-[12px] text-white/40">Sem vendas de peças com grade no período.</p> : (
          <div className="mt-3 grid grid-cols-1 md:grid-cols-2 gap-4 text-[12.5px]">
            {[['Tamanho', curva.tamanhos, 'tamanho'], ['Cor', curva.cores, 'cor']].map(([titulo, linhas, k]: any) => (
              <div key={titulo}>
                <div className="text-white/50 mb-2">{titulo}</div>
                {linhas.map((l: any) => (
                  <div key={l[k]} className="flex items-center gap-2 mb-1">
                    <span className="w-16 text-white">{l[k]}</span>
                    <div className="flex-1 h-2 rounded bg-white/[0.06]"><div className="h-2 rounded bg-[#7C3AED]" style={{ width: `${Math.min(100, l.pct)}%` }} /></div>
                    <span className="w-28 text-right text-white/70">{l.pecas} · {String(l.pct).replace('.', ',')}%</span>
                    <span className="w-24 text-right text-white/45">{formatBRL(l.valor)}</span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}
        <p className="mt-3 text-[11px] text-white/40">Use a proporção para pedir a próxima grade ao fornecedor (ex.: 40% M, 30% G).</p>
      </Panel>
    </div>
  );
}
