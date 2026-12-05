'use client';
/**
 * Plano de melhoria 1.6 — Entrada de mercadoria pelo XML da nota do fornecedor.
 * 1) escolhe o arquivo .xml → o NEXUS lê a nota e sugere o produto de cada linha;
 * 2) confere / escolhe os produtos que faltam (e quantas unidades vêm na caixa);
 * 3) "Dar entrada" → compra recebida, estoque, custo e contas a pagar nas datas das duplicatas.
 */
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { Aviso, Botao, Secao, Selo, estilos as s } from '@/components/produto/ui';
import { fmtNum, mensagemDeErro } from '@/lib/produto-ficha';

type Sugestao = { produtoId: string; nome: string; sku: string | null; unidadeEstoque: string; motivo: string; ativo: boolean; fator: number | null; fatorLembrado?: boolean };
type Item = { nItem: number; codigo: string; ean: string | null; descricao: string; unidade: string; quantidade: number; valorUnit: number; valorProdutos: number; desconto: number; sugestao: Sugestao | null };
type Analise = {
  nota: { chave: string; numero: string; serie: string | null; dataEmissao: string | null; autorizada: boolean; totais: { produtos: number; desconto: number; frete: number; outros: number; total: number }; duplicatas: Array<{ numero: string | null; vencimento: string; valor: number }> };
  fornecedor: { encontrado: boolean; id: string | null; nome: string; nomeFantasia: string | null; status: string | null; documento: string };
  itens: Item[]; jaImportada: { compraId: string; numero: string | null } | null; avisos: string[]; filiais: Array<{ id: string; nome: string }>;
};
type Escolha = { produtoId: string; nome: string; unidadeEstoque: string; fator: string };

const brl = (v: number) => `R$ ${fmtNum(v)}`;
const dia = (v: string) => new Date(v).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
const doc = (d: string) => (d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : d);

function BuscaProduto({ aoEscolher }: { aoEscolher: (p: { id: string; nome: string; unidade: string }) => void }) {
  const [termo, setTermo] = useState('');
  const [lista, setLista] = useState<Array<{ id: string; nome: string; sku: string | null; unidade: string }>>([]);
  useEffect(() => {
    if (termo.trim().length < 2) { setLista([]); return; }
    const h = setTimeout(() => {
      api.get<{ produtos: any[] }>('/produtos', { params: { search: termo.trim(), status: 'ATIVO', take: 8, sortBy: 'nome', sortOrder: 'asc' } })
        .then((r) => setLista(r.data.produtos.map((p) => ({ id: p.id, nome: p.nome, sku: p.sku, unidade: p.unidadeBase?.simbolo ?? p.unidade ?? 'UN' }))))
        .catch(() => setLista([]));
    }, 250);
    return () => clearTimeout(h);
  }, [termo]);
  return (
    <div style={{ position: 'relative', minWidth: 220 }}>
      <input className={s.entrada} placeholder="Procurar produto…" value={termo} onChange={(e) => setTermo(e.target.value)} aria-label="Procurar produto" />
      {lista.length > 0 && (
        <div style={{ position: 'absolute', zIndex: 20, left: 0, right: 0, top: '100%', background: 'var(--nx-surface)', border: 'var(--pf-borda)', borderRadius: 8, marginTop: 2, maxHeight: 220, overflowY: 'auto' }}>
          {lista.map((p) => (
            <button key={p.id} type="button" className={s.botao} style={{ display: 'block', width: '100%', textAlign: 'left', border: 0, borderRadius: 0, height: 'auto', padding: '6px 10px' }}
              onClick={() => { aoEscolher(p); setTermo(''); setLista([]); }}>
              {p.nome}{p.sku ? <span style={{ opacity: 0.55 }}> · {p.sku}</span> : null}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function EntradaXml({ aoFechar, aoConcluir }: { aoFechar: () => void; aoConcluir: (compraId: string, texto: string) => void }) {
  const arquivo = useRef<HTMLInputElement>(null);
  const [xml, setXml] = useState('');
  const [nomeArquivo, setNomeArquivo] = useState('');
  const [analise, setAnalise] = useState<Analise | null>(null);
  const [escolhas, setEscolhas] = useState<Record<number, Escolha | null>>({});
  const [filialId, setFilialId] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState('');

  async function ler(f: File | undefined) {
    if (!f) return;
    setErro(''); setAnalise(null); setNomeArquivo(f.name);
    if (f.size > 5 * 1024 * 1024) { setErro('Arquivo grande demais (máximo 5 MB).'); return; }
    const conteudo = await f.text();
    setXml(conteudo); setOcupado(true);
    try {
      const { data } = await api.post<Analise>('/api/v1/compras/xml/analisar', { xml: conteudo });
      setAnalise(data);
      setFilialId(data.filiais[0]?.id ?? '');
      setEscolhas(Object.fromEntries(data.itens.map((i) => [i.nItem, i.sugestao ? { produtoId: i.sugestao.produtoId, nome: i.sugestao.nome, unidadeEstoque: i.sugestao.unidadeEstoque, fator: i.sugestao.fator ? String(i.sugestao.fator) : '' } : null])));
    } catch (e) { setErro(mensagemDeErro(e)); } finally { setOcupado(false); }
  }

  const pendentes = analise ? analise.itens.filter((i) => { const e = escolhas[i.nItem]; return !e || !(Number(e.fator.replace(',', '.')) > 0); }) : [];
  const bloqueado = !analise || !!analise.jaImportada || pendentes.length > 0 || !filialId || ocupado;

  async function darEntrada() {
    if (!analise || bloqueado) return;
    setOcupado(true); setErro('');
    try {
      const vinculos = analise.itens.map((i) => ({ nItem: i.nItem, produtoId: escolhas[i.nItem]!.produtoId, fator: Number(escolhas[i.nItem]!.fator.replace(',', '.')) }));
      const { data } = await api.post<{ compraId: string; numero: string; recebida: boolean; fornecedorNovo: boolean }>('/api/v1/compras/xml/importar', { xml, filialId, vinculos, receber: true });
      aoConcluir(data.compraId, data.recebida
        ? `Nota ${analise.nota.numero} lançada: compra ${data.numero} recebida, estoque e contas a pagar atualizados${data.fornecedorNovo ? ' (fornecedor cadastrado pela nota)' : ''}.`
        : `Nota ${analise.nota.numero} lançada na compra ${data.numero}. A entrada no estoque aguarda a aprovação da compra.`);
    } catch (e) { setErro(mensagemDeErro(e)); } finally { setOcupado(false); }
  }

  const n = analise?.nota;
  return (
    <Secao titulo="Entrada pela nota do fornecedor (XML)" descricao="Suba o XML da NF-e que o fornecedor enviou. O NEXUS lê os itens, reconhece os produtos e dá entrada no estoque e no contas a pagar."
      acoes={<Botao pequeno onClick={aoFechar}>Fechar</Botao>}>
      <div style={{ display: 'flex', gap: 'var(--pf-3)', alignItems: 'center', flexWrap: 'wrap' }}>
        <input ref={arquivo} type="file" accept=".xml,text/xml,application/xml" style={{ display: 'none' }} onChange={(e) => { void ler(e.target.files?.[0]); e.target.value = ''; }} aria-label="Arquivo XML" />
        <Botao primario={!analise} onClick={() => arquivo.current?.click()} desabilitado={ocupado}>{analise ? 'Escolher outro XML' : 'Escolher arquivo XML'}</Botao>
        {nomeArquivo && <span style={{ alignSelf: 'center', opacity: 0.7, fontSize: 12.5 }}>{nomeArquivo}{ocupado && !analise ? ' — lendo…' : ''}</span>}
      </div>
      {erro && <Aviso tom="erro">{erro}</Aviso>}

      {analise && n && (
        <div style={{ display: 'grid', gap: 'var(--pf-4)', marginTop: 'var(--pf-4)' }}>
          {analise.jaImportada && <Aviso tom="erro">Esta nota já foi lançada na compra {analise.jaImportada.numero}. Ela não entra duas vezes.</Aviso>}
          {analise.avisos.map((a) => <Aviso key={a}>{a}</Aviso>)}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--pf-5)', fontSize: 13 }}>
            <div><div style={{ opacity: 0.55, fontSize: 11.5 }}>Fornecedor</div><strong>{analise.fornecedor.nomeFantasia ?? analise.fornecedor.nome}</strong> <span style={{ opacity: 0.6 }}>{doc(analise.fornecedor.documento)}</span>{' '}
              {analise.fornecedor.encontrado ? <Selo tom="ok">Cadastrado</Selo> : <Selo tom="alerta">Novo: será cadastrado</Selo>}</div>
            <div><div style={{ opacity: 0.55, fontSize: 11.5 }}>Nota</div><strong>{n.numero}{n.serie ? `/${n.serie}` : ''}</strong> <span style={{ opacity: 0.6 }}>de {n.dataEmissao ? dia(n.dataEmissao) : '—'}</span></div>
            <div><div style={{ opacity: 0.55, fontSize: 11.5 }}>Total da nota</div><strong>{brl(n.totais.total)}</strong>
              <span style={{ opacity: 0.6 }}> (produtos {brl(n.totais.produtos)}{n.totais.desconto ? ` − desc. ${brl(n.totais.desconto)}` : ''}{n.totais.frete ? ` + frete ${brl(n.totais.frete)}` : ''}{n.totais.outros ? ` + impostos/outros ${brl(n.totais.outros)}` : ''})</span></div>
            <div><div style={{ opacity: 0.55, fontSize: 11.5 }}>Pagamento</div>{n.duplicatas.length ? n.duplicatas.map((d) => `${dia(d.vencimento)} ${brl(d.valor)}`).join(' · ') : 'Sem duplicatas (à vista)'}</div>
            <label><div style={{ opacity: 0.55, fontSize: 11.5 }}>Entrar no estoque da filial</div>
              <select className={s.entrada} value={filialId} onChange={(e) => setFilialId(e.target.value)}>{analise.filiais.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}</select></label>
          </div>

          <div style={{ overflowX: 'auto' }}>
            <table className={s.tabela}>
              <thead><tr><th>#</th><th>Item da nota</th><th style={{ textAlign: 'right' }}>Qtd.</th><th style={{ textAlign: 'right' }}>Valor</th><th>Produto no NEXUS</th><th>Conversão</th></tr></thead>
              <tbody>
                {analise.itens.map((i) => {
                  const e = escolhas[i.nItem];
                  const mesmaUnidade = e && e.unidadeEstoque.toUpperCase() === i.unidade.toUpperCase();
                  return (
                    <tr key={i.nItem}>
                      <td>{i.nItem}</td>
                      <td><div>{i.descricao}</div><div style={{ opacity: 0.55, fontSize: 11.5 }}>Cód. {i.codigo}{i.ean ? ` · EAN ${i.ean}` : ''}</div></td>
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{fmtNum(i.quantidade)} {i.unidade}</td>
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{brl(i.valorProdutos - i.desconto)}</td>
                      <td>
                        {e ? (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <strong>{e.nome}</strong>
                            {i.sugestao?.produtoId === e.produtoId && <Selo tom="ok">{i.sugestao.motivo}</Selo>}
                            <Botao pequeno onClick={() => setEscolhas((x) => ({ ...x, [i.nItem]: null }))}>Trocar</Botao>
                          </div>
                        ) : (
                          <BuscaProduto aoEscolher={(p) => setEscolhas((x) => ({ ...x, [i.nItem]: { produtoId: p.id, nome: p.nome, unidadeEstoque: p.unidade, fator: p.unidade.toUpperCase() === i.unidade.toUpperCase() ? '1' : '' } }))} />
                        )}
                      </td>
                      <td>
                        {e && (mesmaUnidade ? <span style={{ opacity: 0.6 }}>1 {i.unidade} = 1 {e.unidadeEstoque}</span> : (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }}>1 {i.unidade} =
                            <input className={s.entrada} style={{ width: 80 }} inputMode="decimal" value={e.fator} placeholder="?" aria-label={`Unidades por ${i.unidade} no item ${i.nItem}`}
                              onChange={(ev) => setEscolhas((x) => ({ ...x, [i.nItem]: { ...e, fator: ev.target.value } }))} /> {e.unidadeEstoque}</span>
                        ))}
                        {e && !mesmaUnidade && Number(e.fator.replace(',', '.')) > 0 && (
                          <div style={{ fontSize: 11.5, opacity: 0.7, marginTop: 4 }}>
                            Entra {fmtNum(Math.round(i.quantidade * Number(e.fator.replace(',', '.')) * 1000) / 1000)} {e.unidadeEstoque} no estoque
                            {i.sugestao?.produtoId === e.produtoId && i.sugestao.fatorLembrado && String(i.sugestao.fator) === e.fator ? ' · fator da última nota deste fornecedor' : ''}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--pf-3)', flexWrap: 'wrap' }}>
            <span style={{ fontSize: 12.5, opacity: 0.7 }}>
              {pendentes.length ? `Falta escolher o produto ou a quantidade por embalagem de ${pendentes.length} ${pendentes.length === 1 ? 'item' : 'itens'}.` : 'Tudo ligado. Na próxima nota deste fornecedor os itens e as quantidades por embalagem já vêm preenchidos.'}
            </span>
            <Botao primario desabilitado={bloqueado} onClick={() => void darEntrada()}>{ocupado ? 'Lançando…' : 'Dar entrada no estoque'}</Botao>
          </div>
        </div>
      )}
    </Secao>
  );
}
