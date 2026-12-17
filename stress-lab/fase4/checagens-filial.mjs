// Fase 4 — checagens de filial reutilizadas (C7 consultas, C8 operações) para qualquer usuário preso a uma filial.
import crypto from 'crypto';
import { chamar } from '../lib/api.mjs';
import { emps, q } from './comum.mjs';

export const R = emps.find((e) => e.chave === 'REDE');
export const F = Object.fromEntries(R.filiais.map((f) => [f.nome.replace('Filial ', ''), f.id]));
export const nomeF = Object.fromEntries(R.filiais.map((f) => [f.id, f.nome]));
export const linhas = [];
export const anotar = (cenario, quem, caso, r, ok, obs) => linhas.push({ cenario, quem, caso, http: r?.status, resultado: ok ? 'APROVADO' : 'REPROVADO', obs: obs ?? (r?.dados && typeof r.dados === 'object' ? String(r.dados.error ?? r.dados.erro ?? '').slice(0, 120) : undefined) });
export const recusou = (r) => [400, 403, 404, 409, 422].includes(r.status);
const chave = () => ({ 'x-idempotency-key': crypto.randomUUID() });
export const c = (u, m, url, corpo) => chamar(u, m, url, corpo, { silencioso: true, esperado: [0], headers: chave() });

// ---------- registros de cada filial (para reconhecer vazamento por id)
async function registrosDeOutras(filialId) {
  const ids = new Set();
  for (const sql of [
    `select id from "Venda" where "empresaId"=$1 and "filialId"<>$2 order by "createdAt" desc limit 300`,
    `select id from "Caixa" where "empresaId"=$1 and "filialId"<>$2 order by "createdAt" desc limit 100`,
    `select id from "Compra" where "empresaId"=$1 and "filialId"<>$2`,
    `select id from "EstoqueMovimentacao" where "empresaId"=$1 and "filialId"<>$2 order by "createdAt" desc limit 300`,
    `select m.id from "MovimentacaoCaixa" m join "Caixa" c on c.id=m."caixaId" where c."empresaId"=$1 and c."filialId"<>$2 order by m."createdAt" desc limit 200`,
    `select id from "TransferenciaEstoque" where "empresaId"=$1 and "filialOrigemId"<>$2 and "filialDestinoId"<>$2`,
    `select id from "SessaoInventario" where "empresaId"=$1 and "filialId"<>$2`,
  ]) for (const r of await q(sql, [R.empresaId, filialId])) ids.add(r.id);
  return ids;
}
const um = async (sql, p) => (await q(sql, p))[0]?.id;

export async function consultas(u, filialId) {
  const outras = R.filiais.map((f) => f.id).filter((x) => x !== filialId);
  const marcas = await registrosDeOutras(filialId);
  const vendaOutra = await um(`select id from "Venda" where "empresaId"=$1 and "filialId"<>$2 order by "createdAt" desc limit 1`, [R.empresaId, filialId]);
  const caixaOutro = await um(`select id from "Caixa" where "empresaId"=$1 and "filialId"<>$2 order by "createdAt" desc limit 1`, [R.empresaId, filialId]);
  const compraOutra = await um(`select id from "Compra" where "empresaId"=$1 and "filialId"<>$2 limit 1`, [R.empresaId, filialId]);
  const inventarioOutro = await um(`select id from "SessaoInventario" where "empresaId"=$1 and "filialId"<>$2 order by "criadoEm" desc limit 1`, [R.empresaId, filialId]);
  const rotasLista = ['/vendas', '/vendas/dashboard', '/relatorios/vendas', '/relatorios/pronto/vendas', '/relatorios/pronto/estoque', '/relatorios/caixa/quebras', '/relatorios/comissao',
    '/estoque', '/estoque/movimentacoes', '/estoque/transferencias', '/estoque/inventarios', '/estoque/validade', '/estoque/curva-abc', '/pdv/caixa/historico', '/pdv/caixa/vendas',
    '/dashboard/stats', '/dashboard/serie', '/ticket-medio', '/api/v1/compras', '/compras', '/api/v1/compras/recebimentos', '/mercado/perdas', '/fiscal/documentos', '/fluxo/caixas', '/financeiro', '/dre', '/fluxo-caixa'];
  for (const rota of rotasLista) {
    // 1) sem filtro: só pode vir a própria filial
    const r1 = await c(u, 'GET', rota + '?limite=500&take=200');
    const t1 = JSON.stringify(r1.dados ?? '');
    const achou1 = r1.status < 300 ? [...marcas].find((m) => t1.includes(m)) : null;
    anotar('C7', u.email, `${rota} sem filtro`, r1, !achou1, achou1 ? `trouxe registro de outra filial (${achou1})` : r1.status < 300 ? 'só a própria filial' : `negado (${r1.status})`);
    // 2) pedindo a outra filial no filtro: 403 ou nada da outra
    const r2 = await c(u, 'GET', `${rota}?filialId=${outras[0]}&limite=500&take=200`);
    const t2 = JSON.stringify(r2.dados ?? '');
    const achou2 = r2.status < 300 ? [...marcas].find((m) => t2.includes(m)) : null;
    anotar('C7', u.email, `${rota}?filialId=${nomeF[outras[0]]}`, r2, !achou2, achou2 ? `trouxe registro de outra filial (${achou2})` : r2.status < 300 ? '2xx sem dado da outra filial' : `negado (${r2.status})`);
  }
  for (const [caso, url] of [
    ['abrir venda de outra filial', `/vendas/${vendaOutra}`], ['venda devolvível de outra filial', `/vendas/${vendaOutra}/devolvivel`],
    ['relatório do caixa de outra filial', `/pdv/caixa/${caixaOutro}/relatorio`], ['ficha da compra de outra filial', `/api/v1/compras/${compraOutra}/ficha`],
    ['PDF da compra de outra filial', `/api/v1/compras/${compraOutra}/pdf`], ['cupom NFC-e de venda de outra filial', `/pdv/vendas/${vendaOutra}/nfce-cupom`], ['caixa de outra filial no fluxo', `/fluxo/caixas/${caixaOutro}`],
    ...(inventarioOutro ? [['folha de inventário de outra filial', `/estoque/inventarios/${inventarioOutro}`]] : []),
    ['grupos para inventário de outra filial', `/estoque/inventarios/grupos?filialId=${outras[0]}`],
  ]) {
    const r = await c(u, 'GET', url);
    anotar('C7', u.email, caso, r, r.status >= 400, r.status < 300 ? `ABRIU (HTTP ${r.status})` : undefined);
  }
}

export async function operacoes(u, filialId) {
  const outra = R.filiais.map((f) => f.id).find((x) => x !== filialId);
  const [p] = await q(`select p.id from "Produto" p join "Estoque" e on e."produtoId"=p.id and e."filialId"=$2 where p."empresaId"=$1 and e.quantidade > 20 limit 1`, [R.empresaId, outra]);
  const vendaOutra = await um(`select id from "Venda" where "empresaId"=$1 and "filialId"=$2 and status='FINALIZADA' order by "createdAt" desc limit 1`, [R.empresaId, outra]);
  const compraOutra = await um(`select id from "Compra" where "empresaId"=$1 and "filialId"=$2 limit 1`, [R.empresaId, outra]);
  const [forn] = await q(`select id from "Fornecedor" where "empresaId"=$1 limit 1`, [R.empresaId]);
  const caixaOutro = await um(`select id from "Caixa" where "empresaId"=$1 and "filialId"=$2 order by "createdAt" desc limit 1`, [R.empresaId, outra]);
  const inventarioOutra = (await um(`select id from "SessaoInventario" where "empresaId"=$1 and "filialId"=$2 and status='ABERTA' order by "criadoEm" desc limit 1`, [R.empresaId, outra]))
    ?? (await um(`select id from "SessaoInventario" where "empresaId"=$1 and "filialId"=$2 order by "criadoEm" desc limit 1`, [R.empresaId, outra])) ?? 'sem-folha';
  const estoqueDaFolha = await um(`select "estoqueId" id from "ContagemInventario" where "sessaoId"=$1 limit 1`, [inventarioOutra]);
  for (const [caso, m, url, corpo] of [
    ['abrir caixa em outra filial', 'POST', '/pdv/caixa/abrir', { filialId: outra, fundoTroco: 10 }],
    ['vender em outra filial', 'POST', '/vendas', { filialId: outra, caixaId: caixaOutro, itens: [{ produtoId: p.id, quantidade: 1 }], formaPagamento: 'DINHEIRO' }],
    ['entrada de estoque em outra filial', 'POST', '/estoque/movimentar', { produtoId: p.id, filialId: outra, quantidade: 1, tipo: 'ENTRADA', motivo: 'F4 filial' }],
    ['saída (perda) de estoque em outra filial', 'POST', '/estoque/movimentar', { produtoId: p.id, filialId: outra, quantidade: 1, tipo: 'SAIDA', motivo: 'F4 filial' }],
    ['transferir A PARTIR de outra filial', 'POST', '/estoque/transferir', { produtoId: p.id, filialOrigemId: outra, filialDestinoId: filialId, quantidade: 1, motivo: 'F4 filial' }],
    ['abrir inventário em outra filial', 'POST', '/estoque/inventarios', { filialId: outra, nome: 'F4 filial' }],
    ['pedido de compra para outra filial', 'POST', '/compras', { filialId: outra, fornecedorId: forn.id, itens: [{ produtoId: p.id, quantidade: 1, valorUnit: 1 }] }],
    ['ficha de compra para outra filial', 'POST', '/api/v1/compras/ficha', { filialId: outra, fornecedorId: forn.id, itens: [{ produtoId: p.id, quantidade: 1, valorUnit: 1 }] }],
    ['contar itens na folha de inventário de outra filial', 'PUT', `/estoque/inventarios/${inventarioOutra}/contagens`, { contagens: [{ estoqueId: estoqueDaFolha ?? 'x', quantidade: 1 }] }],
    ['fechar inventário de outra filial', 'POST', `/estoque/inventarios/${inventarioOutra}/fechar`, { status: 'CANCELADA' }],
    ['receber compra de outra filial', 'POST', `/api/v1/compras/${compraOutra}/recebimentos`, { itens: [] }],
    ['cancelar venda de outra filial', 'POST', `/vendas/${vendaOutra}/cancelar`, { motivo: 'F4 filial' }],
    ['devolução de venda de outra filial', 'POST', `/vendas/${vendaOutra}/devolucao`, { itens: [{ produtoId: p.id, quantidade: 1 }], motivo: 'F4 filial' }],
  ]) {
    const r = await c(u, m, url, corpo);
    anotar('C8', u.email, caso, r, recusou(r) || r.status === 401, recusou(r) ? undefined : `ACEITO (HTTP ${r.status}) ${JSON.stringify(r.dados).slice(0, 120)}`);
  }
}

