'use client';

/**
 * Fase 3 — cotação de rede (no visual da tela Compras): pede preço a vários fornecedores para
 * a rede toda, lança as respostas, compara, fecha (gera os pedidos de compra) e distribui às lojas.
 */
import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import { Aviso, Botao, Secao, Selo, Tabela, estilos as s } from '@/components/produto/ui';
import { fmtData, fmtNum, mensagemDeErro } from '@/lib/produto-ficha';
import { BuscaProduto } from '../base';

type Forn = { id: string; nome: string; nomeFantasia: string | null };
type Filial = { id: string; nome: string };
type Resumo = { id: string; numero: string; titulo: string; status: string; filialCompraId: string; prazoResposta: string | null; itens: number; fornecedores: number; criadaEm: string; fechadaEm: string | null };
type Proposta = { propostaId: string; cotacaoFornecedorId: string; fornecedor: string; precoUnitario: number; atendeTudo: boolean; quantidadeDisponivel: number | null; total: number; vencedora: boolean };
type Quadro = {
  id: string; numero: string; titulo: string; status: string; filialCompraId: string;
  fornecedores: Array<{ id: string; fornecedorId: string; nome: string; status: string; enviadoEm: string | null; respondeuEm: string | null; compraId: string | null }>;
  itens: Array<{ cotacaoItemId: string; produto: string; unidade: string; quantidade: number; custoAtual: number | null; distribuicao: Array<{ filialId: string; quantidade: number }>; propostas: Proposta[]; melhor: Proposta | null; economiaVsPior: number }>;
  totalMelhor: number; itensSemProposta: number;
};
const brl = (v: number | null | undefined) => (v == null ? '—' : `R$ ${fmtNum(v)}`);
const STATUS: Record<string, { r: string; t?: 'ok' | 'alerta' | 'erro' }> = { ABERTA: { r: 'Aberta', t: 'alerta' }, ENVIADA: { r: 'Enviada', t: 'alerta' }, FECHADA: { r: 'Fechada', t: 'ok' }, CANCELADA: { r: 'Cancelada', t: 'erro' } };
const resumoEnvio = (r: Array<{ fornecedor: string; status: string; erro?: string | null }>) => {
  const ok = r.filter((x) => ['ENVIADO', 'CONVERSA_ABERTA'].includes(x.status)).length;
  const sem = r.filter((x) => x.status === 'SEM_CONTATO').map((x) => x.fornecedor);
  const falha = r.filter((x) => !['ENVIADO', 'CONVERSA_ABERTA', 'SEM_CONTATO'].includes(x.status)).map((x) => `${x.fornecedor}${x.erro ? ` (${x.erro})` : ''}`);
  return [`${ok} de ${r.length} fornecedor(es) pronto(s)`, sem.length ? `sem contato: ${sem.join(', ')}` : '', falha.length ? `falhou: ${falha.join(', ')}` : ''].filter(Boolean).join(' · ') + '.';
};
const n = (t: string) => Number(String(t).replace(/\./g, '').replace(',', '.'));

export default function Cotacoes({ fornecedores, filiais }: { fornecedores: Forn[]; filiais: Filial[] }) {
  const [lista, setLista] = useState<Resumo[] | null>(null);
  const [aberta, setAberta] = useState<string | null>(null);
  const [nova, setNova] = useState(false);
  const [msg, setMsg] = useState<{ texto: string; erro?: boolean } | null>(null);
  const carregar = useCallback(() => { api.get<Resumo[]>('/compras/cotacoes').then(({ data }) => setLista(data)).catch((e) => setMsg({ texto: mensagemDeErro(e), erro: true })); }, []);
  useEffect(carregar, [carregar]);

  if (aberta) return <Detalhe id={aberta} filiais={filiais} onVoltar={() => { setAberta(null); carregar(); }} />;
  return (
    <>
      {msg && <Aviso tom={msg.erro ? 'erro' : 'ok'}>{msg.texto}</Aviso>}
      {nova && <Nova fornecedores={fornecedores} filiais={filiais} onCriada={(id) => { setNova(false); setAberta(id); }} onCancelar={() => setNova(false)} />}
      <Secao titulo="Cotação de rede" descricao="Um pedido de preço para vários fornecedores, com a quantidade de cada loja." acoes={!nova && <Botao primario onClick={() => setNova(true)}>+ Nova cotação</Botao>}>
        <Tabela linhas={lista ?? []} carregando={lista === null} chave={(l) => l.id} vazio="Nenhuma cotação. Use “+ Nova cotação”."
          colunas={[
            { chave: 'n', titulo: 'Cotação', render: (l) => <button type="button" className={s.botao} style={{ height: 28 }} onClick={() => setAberta(l.id)}>{l.numero}</button> },
            { chave: 't', titulo: 'Título', render: (l) => l.titulo },
            { chave: 'c', titulo: 'Compra pela loja', render: (l) => filiais.find((f) => f.id === l.filialCompraId)?.nome ?? '—' },
            { chave: 'i', titulo: 'Itens', num: true, render: (l) => l.itens },
            { chave: 'f', titulo: 'Fornecedores', num: true, render: (l) => l.fornecedores },
            { chave: 'p', titulo: 'Responder até', render: (l) => (l.prazoResposta ? fmtData(l.prazoResposta) : '—') },
            { chave: 's', titulo: 'Situação', render: (l) => <Selo tom={STATUS[l.status]?.t}>{STATUS[l.status]?.r ?? l.status}</Selo> },
          ]} />
      </Secao>
    </>
  );
}

function Nova({ fornecedores, filiais, onCriada, onCancelar }: { fornecedores: Forn[]; filiais: Filial[]; onCriada: (id: string) => void; onCancelar: () => void }) {
  const [titulo, setTitulo] = useState('');
  const [filialCompraId, setFilialCompraId] = useState(filiais[0]?.id ?? '');
  const [prazo, setPrazo] = useState('');
  const [forns, setForns] = useState<string[]>([]);
  const [itens, setItens] = useState<Array<{ produtoId: string; nome: string; porLoja: Record<string, string> }>>([]);
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  const salvar = async () => {
    setErro(null); setSalvando(true);
    try {
      const corpo = {
        titulo, filialCompraId, prazoResposta: prazo ? new Date(`${prazo}T23:59:00-03:00`).toISOString() : null, fornecedorIds: forns,
        itens: itens.map((i) => {
          const distribuicao = Object.entries(i.porLoja).map(([filialId, q]) => ({ filialId, quantidade: n(q) })).filter((d) => d.quantidade > 0);
          return { produtoId: i.produtoId, quantidade: distribuicao.reduce((t, d) => t + d.quantidade, 0), distribuicao };
        }),
      };
      const { data } = await api.post('/compras/cotacoes', corpo);
      onCriada(data.id);
    } catch (e) { setErro(mensagemDeErro(e)); } finally { setSalvando(false); }
  };
  return (
    <Secao titulo="Nova cotação" acoes={<><Botao onClick={onCancelar}>Cancelar</Botao><Botao primario onClick={salvar} desabilitado={salvando}>{salvando ? 'Salvando…' : 'Criar cotação'}</Botao></>}>
      {erro && <Aviso tom="erro">{erro}</Aviso>}
      <div className={s.filtros}>
        <input className={s.entrada} value={titulo} onChange={(e) => setTitulo(e.target.value)} placeholder="Título (ex.: Bebidas dezembro)" aria-label="Título" />
        <select className={s.entrada} value={filialCompraId} onChange={(e) => setFilialCompraId(e.target.value)} aria-label="Loja que compra e recebe">{filiais.map((f) => <option key={f.id} value={f.id}>Compra e recebe: {f.nome}</option>)}</select>
        <input className={s.entrada} type="date" value={prazo} onChange={(e) => setPrazo(e.target.value)} aria-label="Responder até" />
        <select className={s.entrada} value="" onChange={(e) => e.target.value && !forns.includes(e.target.value) && setForns([...forns, e.target.value])} aria-label="Fornecedor">
          <option value="">+ Fornecedor</option>{fornecedores.map((f) => <option key={f.id} value={f.id}>{f.nomeFantasia ?? f.nome}</option>)}
        </select>
      </div>
      {forns.length > 0 && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, margin: '8px 0' }}>{forns.map((id) => <button key={id} type="button" onClick={() => setForns(forns.filter((x) => x !== id))}><Selo>{fornecedores.find((f) => f.id === id)?.nomeFantasia ?? fornecedores.find((f) => f.id === id)?.nome} ✕</Selo></button>)}</div>}
      <div style={{ maxWidth: 420, margin: '8px 0' }}><BuscaProduto onEscolher={(p) => !itens.some((i) => i.produtoId === p.id) && setItens([...itens, { produtoId: p.id, nome: p.nome, porLoja: {} }])} /></div>
      {itens.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <table className={s.tabela}><thead><tr><th>Produto</th>{filiais.map((f) => <th key={f.id}>{f.nome}</th>)}<th /></tr></thead>
            <tbody>{itens.map((i, k) => (
              <tr key={i.produtoId}><td>{i.nome}</td>
                {filiais.map((f) => <td key={f.id}><input className={s.entrada} style={{ width: 80 }} value={i.porLoja[f.id] ?? ''} onChange={(e) => setItens(itens.map((x, j) => (j === k ? { ...x, porLoja: { ...x.porLoja, [f.id]: e.target.value } } : x)))} aria-label={`Quantidade ${f.nome}`} /></td>)}
                <td><Botao pequeno onClick={() => setItens(itens.filter((_, j) => j !== k))}>Tirar</Botao></td></tr>
            ))}</tbody></table>
        </div>
      )}
      <p className={s.secaoDescricao}>A quantidade total é a soma das lojas. Depois de fechar, a loja que compra recebe e transfere para as outras.</p>
    </Secao>
  );
}

function Detalhe({ id, filiais, onVoltar }: { id: string; filiais: Filial[]; onVoltar: () => void }) {
  const [q, setQ] = useState<Quadro | null>(null);
  const [msg, setMsg] = useState<{ texto: string; erro?: boolean } | null>(null);
  const [lancando, setLancando] = useState<string | null>(null);
  const [precos, setPrecos] = useState<Record<string, { preco: string; disp: string }>>({});
  const [escolhas, setEscolhas] = useState<Record<string, string>>({});
  const [links, setLinks] = useState<Array<{ fornecedor: string; link: string }>>([]);
  const carregar = useCallback(() => { api.get<Quadro>(`/compras/cotacoes/${id}`).then(({ data }) => setQ(data)).catch((e) => setMsg({ texto: mensagemDeErro(e), erro: true })); }, [id]);
  useEffect(carregar, [carregar]);
  const acao = async (fn: () => Promise<string>) => { setMsg(null); try { setMsg({ texto: await fn() }); carregar(); } catch (e) { setMsg({ texto: mensagemDeErro(e), erro: true }); } };
  if (!q) return <Secao titulo="Cotação">{msg ? <Aviso tom="erro">{msg.texto}</Aviso> : <p className={s.secaoDescricao}>Carregando…</p>}</Secao>;
  const aberta = ['ABERTA', 'ENVIADA'].includes(q.status);

  const salvarProposta = (cfId: string, recusou = false) => acao(async () => {
    const itens = recusou ? [] : q.itens.map((i) => ({ cotacaoItemId: i.cotacaoItemId, precoUnitario: n(precos[`${cfId}:${i.cotacaoItemId}`]?.preco ?? ''), quantidadeDisponivel: precos[`${cfId}:${i.cotacaoItemId}`]?.disp ? n(precos[`${cfId}:${i.cotacaoItemId}`].disp) : null })).filter((x) => x.precoUnitario > 0);
    await api.put(`/compras/cotacoes/${id}/fornecedores/${cfId}/proposta`, { recusou, itens });
    setLancando(null);
    return recusou ? 'Fornecedor marcado como sem proposta.' : 'Proposta lançada.';
  });

  return (
    <>
      {msg && <Aviso tom={msg.erro ? 'erro' : 'ok'}>{msg.texto}</Aviso>}
      <Secao titulo={`${q.numero} · ${q.titulo}`} descricao={`Compra e recebe: ${filiais.find((f) => f.id === q.filialCompraId)?.nome ?? '—'} · Melhor total ${brl(q.totalMelhor)}${q.itensSemProposta ? ` · ${q.itensSemProposta} item(ns) sem proposta` : ''}`}
        acoes={<>
          <Botao onClick={onVoltar}>Voltar</Botao>
          {aberta && <Botao onClick={() => acao(async () => { const { data } = await api.post(`/compras/cotacoes/${id}/enviar`, { canal: 'EMAIL' }); return resumoEnvio(data?.resultados ?? []); })}>Enviar por e-mail</Botao>}
          {aberta && <Botao onClick={() => acao(async () => { const { data } = await api.post(`/compras/cotacoes/${id}/enviar`, { canal: 'WHATSAPP', modo: 'CONVERSA' }); setLinks((data?.resultados ?? []).filter((r: any) => r.link)); return resumoEnvio(data?.resultados ?? []); })}>Enviar por WhatsApp</Botao>}
          {aberta && <Botao primario onClick={() => window.confirm('Fechar a cotação e gerar os pedidos de compra com os vencedores?') && acao(async () => { const { data } = await api.post(`/compras/cotacoes/${id}/fechar`, { escolhas }); return `${data.compras.length} pedido(s) de compra gerado(s)${data.itensSemProposta?.length ? `; sem proposta: ${data.itensSemProposta.join(', ')}` : ''}.`; })}>Fechar e gerar pedidos</Botao>}
          {q.status === 'FECHADA' && <Botao onClick={() => acao(async () => { const { data } = await api.post(`/compras/cotacoes/${id}/distribuir`); return `${data.feitas.length} transferência(s) feita(s)${data.pendentes.length ? `, ${data.pendentes.length} pendente(s): ${data.pendentes[0].motivo}` : ''}.`; })}>Distribuir às lojas</Botao>}
          {aberta && <Botao perigo onClick={() => window.confirm('Cancelar esta cotação?') && acao(async () => { await api.post(`/compras/cotacoes/${id}/cancelar`); return 'Cotação cancelada.'; })}>Cancelar</Botao>}
        </>}>
        <Tabela linhas={q.fornecedores} chave={(f) => f.id} vazio="Sem fornecedores."
          colunas={[
            { chave: 'n', titulo: 'Fornecedor', render: (f) => f.nome },
            { chave: 's', titulo: 'Situação', render: (f) => <Selo tom={f.status === 'RESPONDEU' ? 'ok' : f.status === 'RECUSOU' ? 'erro' : 'alerta'}>{f.status === 'RESPONDEU' ? 'Respondeu' : f.status === 'RECUSOU' ? 'Sem proposta' : f.enviadoEm ? 'Enviado' : 'Não enviado'}</Selo> },
            { chave: 'e', titulo: 'Enviado em', render: (f) => (f.enviadoEm ? fmtData(f.enviadoEm) : '—') },
            { chave: 'r', titulo: 'Respondeu em', render: (f) => (f.respondeuEm ? fmtData(f.respondeuEm) : '—') },
            { chave: 'a', titulo: 'Ações', render: (f) => (aberta ? <Botao pequeno onClick={() => setLancando(lancando === f.id ? null : f.id)}>{lancando === f.id ? 'Fechar' : 'Lançar proposta'}</Botao> : f.compraId ? 'Pedido gerado' : '—') },
          ]} />
      </Secao>

      {links.length > 0 && (
        <Aviso tom="ok">Abra a conversa de cada fornecedor e envie a mensagem: {links.map((l) => <a key={l.link} href={l.link} target="_blank" rel="noopener noreferrer" style={{ marginLeft: 8, textDecoration: 'underline' }}>{l.fornecedor}</a>)}</Aviso>
      )}

      {lancando && (
        <Secao titulo={`Proposta de ${q.fornecedores.find((f) => f.id === lancando)?.nome}`} descricao="Digite o preço unitário que o fornecedor mandou. Deixe em branco o que ele não cotou."
          acoes={<><Botao onClick={() => salvarProposta(lancando, true)}>Não vai cotar</Botao><Botao primario onClick={() => salvarProposta(lancando)}>Salvar proposta</Botao></>}>
          <table className={s.tabela}><thead><tr><th>Produto</th><th>Qtd.</th><th>Preço unitário</th><th>Qtd. disponível</th></tr></thead>
            <tbody>{q.itens.map((i) => { const k = `${lancando}:${i.cotacaoItemId}`; return (
              <tr key={i.cotacaoItemId}><td>{i.produto}</td><td>{fmtNum(i.quantidade)} {i.unidade}</td>
                <td><input className={s.entrada} style={{ width: 110 }} value={precos[k]?.preco ?? ''} onChange={(e) => setPrecos({ ...precos, [k]: { preco: e.target.value, disp: precos[k]?.disp ?? '' } })} aria-label={`Preço ${i.produto}`} /></td>
                <td><input className={s.entrada} style={{ width: 110 }} value={precos[k]?.disp ?? ''} onChange={(e) => setPrecos({ ...precos, [k]: { preco: precos[k]?.preco ?? '', disp: e.target.value } })} placeholder="tudo" aria-label={`Disponível ${i.produto}`} /></td></tr>
            ); })}</tbody></table>
        </Secao>
      )}

      <Secao titulo="Quadro comparativo" descricao="O mais barato que atende a quantidade toda vem marcado. Você pode trocar o vencedor antes de fechar.">
        <div style={{ overflowX: 'auto' }}>
          <table className={s.tabela}><thead><tr><th>Produto</th><th>Qtd.</th><th>Custo atual</th><th>Propostas</th><th>Economia</th></tr></thead>
            <tbody>{q.itens.map((i) => (
              <tr key={i.cotacaoItemId}>
                <td>{i.produto}<div className={s.secaoDescricao}>{i.distribuicao.map((d) => `${filiais.find((f) => f.id === d.filialId)?.nome ?? '—'}: ${fmtNum(d.quantidade)}`).join(' · ')}</div></td>
                <td>{fmtNum(i.quantidade)} {i.unidade}</td><td>{brl(i.custoAtual)}</td>
                <td>{i.propostas.length === 0 ? '—' : i.propostas.map((p) => {
                  const escolhida = escolhas[i.cotacaoItemId] ? escolhas[i.cotacaoItemId] === p.propostaId : p.vencedora || (!i.propostas.some((x) => x.vencedora) && i.melhor?.propostaId === p.propostaId);
                  return (
                    <label key={p.propostaId} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      {aberta && <input type="radio" name={`v-${i.cotacaoItemId}`} checked={escolhida} onChange={() => setEscolhas({ ...escolhas, [i.cotacaoItemId]: p.propostaId })} />}
                      <span>{p.fornecedor}: {brl(p.precoUnitario)} = {brl(p.total)}{!p.atendeTudo ? ` (só ${fmtNum(p.quantidadeDisponivel ?? 0)})` : ''}</span>
                      {escolhida && <Selo tom="ok">{aberta ? 'escolhida' : 'vencedora'}</Selo>}
                    </label>
                  );
                })}</td>
                <td>{brl(i.economiaVsPior)}</td>
              </tr>
            ))}</tbody></table>
        </div>
      </Secao>
    </>
  );
}
