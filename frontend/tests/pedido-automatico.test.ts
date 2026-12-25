import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  agrupar, corpoDosPedidos, motivos, precoDe, quantidade, quantidadeDoPedido, revisar, textoCaixa, textoCobertura, textoCriados, textoCriar, textoItens, textoMinimo, textoMinimoDoItem, trocarFornecedor, type ItemSugerido,
} from '../lib/pedido-automatico';
import { criarTradutor } from '../lib/traducao/motor';

const CX = { unidade: 'CX', quantidade: 12 };
const sug = (x: Partial<ItemSugerido> = {}): ItemSugerido => ({
  produtoId: 'p', nome: 'Arroz', sku: null, unidade: 'UN', mediaDia: 2, saldo: 10, aCaminho: 0, diasDeEstoque: 5, poucosDados: false, urgente: false, emRascunho: 0, emPedidos: 3, necessario: 20, quantidade: 24,
  fornecedorId: 'a', impedido: null, caixaPadrao: null, custo: 10, opcoes: [{ fornecedorId: 'a', minimo: null, caixa: CX, preco: 7.5 }, { fornecedorId: 'b', minimo: 48, caixa: null, preco: 6 }], ...x,
});
const item = (x: Partial<ItemSugerido> = {}) => revisar([sug(x)])[0];
const FORN = [{ id: 'a', nome: 'Atacado', prazoEntregaDias: 5, pedidoMinimo: 200 }, { id: 'b', nome: 'Serra', prazoEntregaDias: null, pedidoMinimo: null }, { id: 'c', nome: 'Sem vínculo', prazoEntregaDias: null }];

test('a conta da caixa é a mesma do servidor', () => {
  assert.deepEqual([[20, null, null], [20, CX, null], [24, CX, null], [5, CX, 30], [0, CX, 30], [3.3, { unidade: 'CX', quantidade: 1.1 }, null]]
    .map(([n, caixa, minimo]: any) => quantidadeDoPedido(n, { caixa, minimo })), [20, 24, 24, 36, 0, 3.3]);
});

test('trocar fornecedor refaz a quantidade e o preço, mas respeita o que foi digitado', () => {
  const b = trocarFornecedor(item(), 'b');
  assert.deepEqual([b.texto, precoDe(b)], ['48', 6]);
  const c = trocarFornecedor(item(), 'c');
  assert.deepEqual([c.texto, precoDe(c)], ['20', 10], 'sem vínculo: sem caixa e pelo custo');
  assert.equal(trocarFornecedor(item({ caixaPadrao: { unidade: 'FD', quantidade: 6 } }), 'c').texto, '24');
  assert.equal(trocarFornecedor({ ...item(), texto: '7', mexeu: true }, 'b').texto, '7');
  assert.equal(trocarFornecedor(item(), '').fornecedorId, null);
});

test('quantidade digitada: aceita vírgula e recusa o que não serve', () => {
  const q = (texto: string) => quantidade({ ...item(), texto });
  assert.deepEqual(['24', ' 1,5 ', '1.234,5', '0,125'].map(q), [24, 1.5, 1234.5, 0.125]);
  assert.deepEqual(['', '0', '-3', 'abc', '1,2345'].map(q), [null, null, null, null, null]);
});

test('agrupa por fornecedor, soma, avisa o mínimo e envia só o que ficou', () => {
  const itens = [item(), { ...item({ produtoId: 'q', nome: 'Café' }), fora: true }, item({ produtoId: 'r', fornecedorId: 'b' }), item({ produtoId: 's', fornecedorId: null })];
  const { grupos, semFornecedor } = agrupar(itens, FORN);
  assert.deepEqual(grupos.map((g) => [g.fornecedor.id, g.itens.length, g.ativos, g.total, g.faltaParaMinimo]), [['a', 2, 1, 180, 20], ['b', 1, 1, 144, 0]]);
  assert.match(textoMinimo(grupos[0])!, /^Pedido mínimo de R\$ 200,00: faltam R\$ 20,00$/);
  assert.equal(textoMinimo(grupos[1]), null);
  assert.deepEqual(semFornecedor.map((i) => i.produtoId), ['s']);
  assert.deepEqual(corpoDosPedidos('f', grupos), { filialId: 'f', pedidos: [{ fornecedorId: 'a', itens: [{ produtoId: 'p', quantidade: 24, emPedidos: 3 }] }, { fornecedorId: 'b', itens: [{ produtoId: 'r', quantidade: 24, emPedidos: 3 }] }] });
  // Tudo retirado de um fornecedor: ele continua na tela (para colocar de volta), mas não vira pedido.
  const vazio = agrupar([{ ...item(), fora: true }], FORN).grupos;
  assert.deepEqual([vazio.length, vazio[0].faltaParaMinimo, corpoDosPedidos('f', vazio).pedidos], [1, 0, []]);
});

test('textos e tradução para inglês e espanhol', () => {
  assert.deepEqual(motivos(sug({ aCaminho: 4, emRascunho: 6 })), ['Vende 2 por dia', 'Em estoque: 10 UN', 'Dura 5 dias', '4 UN a caminho', '6 UN em rascunho']);
  assert.deepEqual(motivos(sug({ saldo: -2, diasDeEstoque: 0 })), ['Vende 2 por dia', 'Acabou', 'Nada a caminho']);
  assert.deepEqual(textoCaixa(item()), { texto: '2 CX com 12', alerta: false });
  const solta = { ...item(), texto: '20' };
  assert.deepEqual(textoCaixa(solta), { texto: 'Não fecha a caixa de 12', alerta: true });
  // (10 em estoque + 24) ÷ 2 por dia = 17.
  assert.equal(textoCobertura(item()), 'Com o pedido, dura 17 dias');
  const pouco = { ...trocarFornecedor(item(), 'b'), texto: '10' };
  assert.equal(textoMinimoDoItem(pouco), 'O mínimo deste item é 48');
  assert.equal(textoMinimoDoItem(item()), null);

  const tela = readFileSync(new URL('../app/(dashboard)/compras/pedido-automatico/page.tsx', import.meta.url), 'utf8');
  // Todo texto fixo da tela: conteúdo entre tags, títulos, descrições e as frases dos ternários.
  const fixos = [...tela.matchAll(/>([A-ZÀ-Ú][^<>{}\n]{3,})</g), ...tela.matchAll(/(?:titulo|descricao)="([^"]+)"/g), ...tela.matchAll(/[?:] '([A-ZÀ-Ú][^']{3,})'/g)].map((m) => m[1]);
  assert.ok(fixos.length > 15, String(fixos.length));
  const { grupos } = agrupar([item()], FORN);
  const frases = [...fixos, ...motivos(sug({ aCaminho: 4, emRascunho: 6 })), 'Nada a caminho', 'Acabou', textoCaixa(solta)!.texto, textoCobertura(item()), textoCobertura({ ...item({ saldo: 0 }), texto: '2' }), textoMinimoDoItem(pouco)!, textoMinimo(grupos[0])!,
    textoItens(5), textoCriar(1), textoCriar(3), textoCriados(1), textoCriados(3), 'Quantidade a pedir: Arroz', 'Fornecedor do item: Arroz', 'Atacado não pode receber este pedido', 'Um pedido aceita até 300 itens. Tire alguns para continuar.',
    'Já existe um pedido mais novo com Arroz, Café e mais 2. Atualize a sugestão antes de criar.', 'Os pedidos desta revisão já foram criados (CP-000001). Altere por lá ou monte uma nova sugestão.', 'Estes pedidos já estão sendo criados. Aguarde alguns segundos.'];
  for (const idioma of ['en', 'es']) {
    const dic = JSON.parse(readFileSync(new URL(`../lib/traducao/${idioma}.json`, import.meta.url), 'utf8'));
    const traduzir = criarTradutor(dic);
    // Palavra igual nos dois idiomas ("Abrir pedido" em espanhol): o motor devolve nulo e o texto fica como está.
    for (const f of frases) assert.ok(traduzir(f) || dic.e[f] === f, `${idioma}: "${f}" sem tradução`);
  }
});
