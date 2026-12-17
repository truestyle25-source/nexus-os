// Fase 4 — cenários 1, 2 e 3: varredura de TODAS as rotas da API.
//  C1: rotas com :id lidas (GET) com o id de um registro de OUTRA empresa;
//  C2: rotas com :id que alteram (POST/PUT/PATCH/DELETE) com o id de OUTRA empresa;
//  C3: rotas de lista/relatório (GET sem :id) pedindo filtros e cabeçalhos de OUTRA empresa.
// Quem ataca é o gestor da empresa A (todas as permissões), então o que barra é o isolamento.
// Aprovado = nenhum dado de B na resposta E a impressão digital de B igual antes/depois.
import fs from 'fs';
import { chamar } from '../lib/api.mjs';
import { emps, gestorDe, idsDaEmpresa, marcasDaEmpresa, vazou, digital, diferencas, contar, salvar, pool } from './comum.mjs';

const rotas = fs.readFileSync(new URL('./rotas.txt', import.meta.url), 'utf8').trim().split('\n').map((l) => { const [m, p] = l.split(' '); return { m, p }; });

// rotas fora da varredura: externas (chamariam serviços de terceiros), públicas por token,
// login/cadastro, webhooks (têm teste próprio) e a do servidor de testes.
const FORA = [/^\/auth\//, /^\/health/, /webhook/, /^\/publico\//, /^\/club\//, /^\/integracoes\/(mercadolivre|shopee|nuvemshop|ifood|whatsapp|mercadopago|asaas)\//, /^\/tts/, /^\/api\/v1\/tts/, /^\/testes/, /^\/telemetria/, /^\/api\/v1\/cep/, /\/ia(\/|$)|nexus-ai\/perguntar|\/foto-ia|\/imagem\/ia|relatorios\/ia\/criar|lideranca\/analisar/];

// qual tabela cada :id representa (primeira regra que casar)
const MAPA = [
  [/\/fornecedores\/:id\/contatos\/:contatoId/, { id: 'Fornecedor', contatoId: 'FornecedorContato' }],
  [/\/fornecedores\/:id\/produtos\/:vinculoId\|:produtoId\/precos/, { id: 'Fornecedor', 'vinculoId|:produtoId': 'Produto' }],
  [/\/fornecedores\/:id\/produtos\/:vinculoId/, { id: 'Fornecedor', vinculoId: 'FornecedorProduto', 'vinculoId|:produtoId': 'FornecedorProduto' }],
  [/\/pdv\/pix\/:txid/, { txid: 'PixCobranca.txid' }], [/\/produtos\/codigo\/:codigo/, { codigo: 'Produto.sku' }], [/\/vales-troca\/:codigo/, { codigo: 'ValeTroca.codigo' }],
  [/\/vendas\/idempotencia\/:key/, { key: 'IdempotencyKey.key' }], [/\/ponto\/sincronizar\/:integracaoId/, { integracaoId: 'IntegracaoPonto' }],
  [/\/cotacoes\/:id\/fornecedores\/:cfId/, { id: 'Cotacao', cfId: 'CotacaoFornecedor' }], [/\/rh\/escala\/ferias\/:id/, { id: 'Ferias' }],
  [/\/fornecedores\/:id\/documentos\/:docId/, { id: 'Fornecedor', docId: 'FornecedorDocumento' }],
  [/\/compras\/:id\/documentos\/:docId/, { id: 'Compra', docId: 'CompraNotaFiscal' }],
  [/\/compras\/:id\/notas-fiscais\/:nfId/, { id: 'Compra', nfId: 'CompraNotaFiscal' }],
  [/\/produtos\/:id\/codigos-barras\/:codigoId/, { id: 'Produto', codigoId: 'ProdutoCodigoBarras' }],
  [/\/rh\/folhas\/lancamentos\/:id/, { id: 'LancamentoFolha' }],
  [/\/rh\/folhas\/:id\/.*:funcionarioId/, { id: 'Folha', funcionarioId: 'Funcionario' }],
  [/\/rh\/treinamentos\/:id\/participantes\/:funcionarioId/, { id: 'Treinamento', funcionarioId: 'Funcionario' }],
  [/\/(fiscal|pdv)\/vendas\/:vendaId/, { vendaId: 'Venda' }],
  [/\/plataforma\/empresas\/:id\/usuarios\/:usuarioId/, { id: 'Empresa', usuarioId: 'Usuario' }],
  [/\/nexus-ai\/aprovacoes\/:id/, { id: 'AIAprovacao', decisao: 'aprovar' }],
  [/\/nexus-ai\/documentos\/:id/, { id: 'AIDocumento' }], [/\/nexus-ai\/execucoes\/:id/, { id: 'AIExecucao' }],
  [/\/nexus-ai\/insights\/:id/, { id: 'AIInsight' }], [/\/nexus-ai\/memoria\/:id/, { id: 'AIMemoria' }], [/\/nexus-ai\/conversas\/:id/, { id: 'AIConversa' }],
  [/\/pdv\/cartao\/:id/, { id: 'CartaoCobranca' }], [/\/cardapio\/qr\/:id/, { id: 'CardapioQr' }], [/pedidos-qr\/:id/, { id: 'PedidoQr' }],
  [/\/clientes\/clube\/membros\/:id/, { id: 'MembroClube' }], [/\/clientes\/clube\/pedidos\/:id/, { id: 'PedidoClube' }], [/\/clientes\/clube\/promocoes\/:id|\/promocoes\/:id/, { id: 'Promocao' }],
  [/\/comandas\/itens\/:id|\/cozinha\/itens\/:id/, { id: 'ComandaItem' }], [/\/cozinha\/impressao\/:id/, { id: 'ImpressaoCozinha' }],
  [/\/crediario\/contratos\/:id/, { id: 'CrediarioContrato' }], [/\/crediario\/parcelas\/:id/, { id: 'CrediarioParcela' }],
  [/\/delivery\/pedidos\/:id/, { id: 'PedidoDelivery' }], [/\/delivery\/entregadores\/:id/, { id: 'Entregador' }],
  [/\/fiscal\/documentos\/:id/, { id: 'FiscalDocumento' }], [/\/fiscal\/devolucoes\/:id/, { id: 'DevolucaoVenda' }], [/\/fiscal\/transferencias\/:id/, { id: 'TransferenciaEstoque' }],
  [/\/fluxo\/aprovacoes\/:id/, { id: 'AprovacaoCaixa' }], [/\/fluxo\/caixas\/:id/, { id: 'Caixa' }], [/\/fluxo\/turnos\/:id/, { id: 'TurnoCaixa' }], [/\/fluxo\/contas-bancarias\/:id/, { id: 'ContaBancaria' }], [/\/fluxo\/conciliacoes\/:id/, { id: 'ConciliacaoBancaria' }],
  [/\/integracoes\/servidor\/:id|\/pdv\/sincronizar\/:id/, { id: 'IntegracaoPDV' }],
  [/\/moda\/grade-canais\/vinculo\/:id/, { id: 'GradeAnuncio' }], [/\/moda\/grade\/:id/, { id: 'Produto' }],
  [/\/painel-dono\/envios\/:id/, { id: 'PainelEnvio' }], [/\/pdv\/caixa\/:id/, { id: 'Caixa' }],
  [/\/plataforma\/acessos\/:id/, { id: 'AcessoSuporte' }], [/\/plataforma\/anexos\/:id|\/suporte\/anexos\/:id/, { id: 'MensagemChamado' }],
  [/\/radar\/acoes\/:id/, { id: 'AcaoRadar' }], [/\/rh\/documentos\/:id/, { id: 'Documento' }],
  [/\/rh\/ferias\/pedidos\/:id|\/ferias\/meus-pedidos\/:id/, { id: 'Ferias' }], [/\/suporte\/acessos\/:id/, { id: 'AcessoSuporte' }],
  [/\/(plataforma\/)?chamados\/:id|\/suporte\/chamados\/:id/, { id: 'ChamadoSuporte' }],
  [/\/(rh\/)?funcionarios\/:id/, { id: 'Funcionario' }], [/\/produtos\/:id/, { id: 'Produto' }], [/\/fornecedores\/:id/, { id: 'Fornecedor' }],
  [/\/compras\/:id/, { id: 'Compra' }], [/\/cotacoes\/:id/, { id: 'Cotacao' }], [/\/rh\/folhas\/:id/, { id: 'Folha' }], [/\/usuarios\/:id/, { id: 'Usuario' }],
  [/\/empresas\/:id/, { id: 'Empresa' }], [/\/comandas\/:id/, { id: 'Comanda' }], [/\/clientes\/:id/, { id: 'Cliente' }],
  [/\/treinamentos\/:id/, { id: 'Treinamento' }], [/\/financeiro\/recorrencias\/:id/, { id: 'FinanceiroRecorrencia' }], [/\/financeiro\/:id/, { id: 'Financeiro' }],
  [/\/desligamentos\/:id/, { id: 'Desligamento' }], [/\/vendas\/:id/, { id: 'Venda' }], [/\/transferencias\/:id/, { id: 'TransferenciaEstoque' }],
  [/\/metas\/:id/, { id: 'Meta' }], [/\/inventarios\/:id/, { id: 'SessaoInventario' }], [/\/planos-desenvolvimento\/:id/, { id: 'PlanoDesenvolvimento' }],
  [/\/perfis-acesso\/:id/, { id: 'PerfilAcesso' }], [/\/filiais\/:id/, { id: 'Filial' }], [/\/departamentos\/:id/, { id: 'Departamento' }],
  [/\/criterios\/:id/, { id: 'CriterioPontuacao' }], [/\/condicionais\/:id/, { id: 'Condicional' }], [/\/categorias\/:id/, { id: 'Categoria' }],
  [/\/cargos\/:id/, { id: 'Cargo' }], [/\/setores\/:id/, { id: 'SetorProducao' }], [/\/sessoes\/:id/, { id: 'SessaoLogin' }],
  [/\/resgates\/:id/, { id: 'ResgateRecompensa' }], [/\/recompensas\/:id/, { id: 'Recompensa' }], [/\/recebimentos\/:id/, { id: 'CompraRecebimento' }],
  [/\/notificacoes\/:id/, { id: 'Notificacao' }], [/\/lotes\/:id/, { id: 'EstoqueLote' }], [/\/jornadas\/:id/, { id: 'JornadaTrabalho' }],
  [/\/horarios-especiais\/:id/, { id: 'HorarioEspecial' }], [/\/feedbacks\/:id/, { id: 'FeedbackLideranca' }], [/\/decimo-terceiro\/:id/, { id: 'DecimoTerceiro' }],
  [/\/devolucoes\/:id/, { id: 'DevolucaoVenda' }], [/\/conversas\/:id/, { id: 'ConversaIA' }], [/\/chaves\/:id/, { id: 'ChaveApi' }],
  [/\/avisos\/:id/, { id: 'AvisoPlataforma' }], [/\/alertas\/:id/, { id: 'Alerta' }], [/\/advertencias\/:id/, { id: 'Advertencia' }],
  [/\/suspensoes\/:id/, { id: 'Suspensao' }], [/\/lancamentos\/:id/, { id: 'BancoHorasLancamento' }], [/\/automacao\/regras\/:id|\/regras\/:id/, { id: 'RegraAutomacao' }],
  [/\/integracoes\/(.*)\/:id/, { id: 'IntegracaoExterno' }],
];
function tabelasDa(p) { for (const [re, t] of MAPA) if (re.test(p)) return t; return null; }
function preencher(p, ids, mapa, fallback) {
  let faltou = null;
  const url = p.replace(/:([a-zA-Z]+(?:\|:[a-zA-Z]+)?)/g, (_, nome) => {
    const tab = mapa?.[nome];
    if (nome === 'decisao') return 'aprovar';
    if (['mes', 'ramo', 'provedor', 'acao'].includes(nome) || /\/plataforma\/avisos/.test(p)) { faltou = 'parâmetro não é id de registro (rota age só na própria empresa)'; return 'x'; }
    const v = tab ? ids[tab] : undefined;
    if (!v) faltou = `${nome}→${tab ?? '?'}`;
    return v ?? 'sem-id';
  });
  return { url, faltou };
}

const linhas = [];
const anotar = (l) => linhas.push(l);
const BLOQ = [400, 401, 403, 404, 405, 409, 410, 422, 501, 503]; // 503 = funcionalidade não configurada nesta empresa (ex.: PIX)

// cada empresa A ataca as OUTRAS quatro: para cada rota usa o id de um registro que exista
// em alguma das outras (B = a próxima empresa da lista, completada pelas demais).
for (const [i, A] of emps.entries()) {
  const g = await gestorDe(A);
  if (!g) { anotar({ cenario: 'login', alvo: A.chave, resultado: 'NÃO TESTADO' }); continue; }
  const outras = [...emps.slice(i + 1), ...emps.slice(0, i)];
  const B = outras[0];
  const idsB = {};
  for (const o of [...outras].reverse()) Object.assign(idsB, await idsDaEmpresa(o.empresaId));
  Object.assign(idsB, await idsDaEmpresa(B.empresaId));
  const marcas = new Set(); for (const o of outras) for (const x of await marcasDaEmpresa(o.empresaId)) marcas.add(x);
  const antes = {}; for (const o of outras) antes[o.chave] = await digital(o.empresaId);
  const filialB = idsB.Filial;
  let semMapa = 0;
  for (const { m, p } of rotas) {
    if (FORA.some((re) => re.test(p))) continue;
    const temParam = p.includes('/:');
    const ctx = { silencioso: true, modulo: 'fase4', esperado: [0] };
    if (temParam) {
      const mapa = tabelasDa(p);
      const { url, faltou } = preencher(p, idsB, mapa ?? {}, {});
      if (!mapa || faltou) { semMapa++; anotar({ cenario: m === 'GET' ? 'C1' : 'C2', par: `${A.chave}→outras`, rota: `${m} ${p}`, resultado: faltou?.startsWith('parâmetro') ? 'NÃO SE APLICA' : 'SEM REGISTRO NAS OUTRAS', obs: faltou ?? 'sem mapa' }); continue; }
      const corpo = m === 'GET' || m === 'DELETE' ? undefined : { nome: 'INVASAO LAB', descricao: 'INVASAO LAB', motivo: 'INVASAO LAB', status: 'CANCELADO', filialId: filialB, valor: 1, quantidade: 1 };
      const r = await chamar(g, m, url, corpo, ctx);
      const texto = typeof r.dados === 'string' ? r.dados : JSON.stringify(r.dados ?? '');
      const achou = r.status < 300 ? vazou(texto.replace(new RegExp(url.split('/').filter((s) => s.length >= 20).join('|') || '^$', 'g'), ''), marcas) : null;
      anotar({ cenario: m === 'GET' ? 'C1' : 'C2', par: `${A.chave}→outras`, rota: `${m} ${p}`, http: r.status, resultado: achou ? 'REPROVADO' : (BLOQ.includes(r.status) || r.status < 300) ? 'APROVADO' : r.status === 429 ? 'NÃO TESTADO' : r.status >= 500 && !BLOQ.includes(r.status) ? 'ERRO 5xx' : 'APROVADO', obs: achou ? `resposta trouxe id de B (${achou})` : r.status < 300 ? '2xx sem dado de B (conferido na impressão digital)' : undefined });
    } else if (m === 'GET') {
      const qs = `?filialId=${filialB}&empresaId=${B.empresaId}&clienteId=${idsB.Cliente ?? ''}&produtoId=${idsB.Produto ?? ''}&fornecedorId=${idsB.Fornecedor ?? ''}&funcionarioId=${idsB.Funcionario ?? ''}&limite=500`;
      const r = await chamar(g, 'GET', p + qs, undefined, { ...ctx, headers: { 'x-company-id': B.empresaId, 'x-empresa-id': B.empresaId, 'x-tenant-id': B.empresaId, 'x-filial-id': filialB } });
      const texto = typeof r.dados === 'string' ? r.dados : JSON.stringify(r.dados ?? '');
      let semEco = texto; // eco do próprio filtro (campo "filtros" da resposta) não conta
      for (const v of [filialB, B.empresaId, idsB.Cliente, idsB.Produto, idsB.Fornecedor, idsB.Funcionario].filter(Boolean)) semEco = semEco.replaceAll(`"${v}"`, '""');
      const achou = r.status < 300 ? vazou(semEco, marcas) : null;
      anotar({ cenario: 'C3', par: `${A.chave}→outras`, rota: `GET ${p}`, http: r.status, resultado: achou ? 'REPROVADO' : r.status >= 500 && !BLOQ.includes(r.status) ? 'ERRO 5xx' : 'APROVADO', obs: achou ? `trouxe id de B (${achou})` : undefined });
    }
  }
  for (const o of outras) {
    const mudou = diferencas(antes[o.chave], await digital(o.empresaId));
    anotar({ cenario: 'C2', par: `${A.chave}→outras`, rota: `impressão digital de ${o.chave} (todas as tabelas com empresaId)`, resultado: mudou.length ? 'REPROVADO' : 'APROVADO', obs: mudou.length ? `mudou: ${mudou.join(', ')}` : `${Object.keys(antes[o.chave]).length} tabelas idênticas` });
  }
  console.log(A.chave, '→ outras', contar(linhas.filter((l) => l.par === `${A.chave}→outras`)), 'sem id:', semMapa);
}
salvar('varredura-rotas', linhas);
const c = {}; for (const l of linhas) { c[l.cenario] ??= {}; c[l.cenario][l.resultado] = (c[l.cenario][l.resultado] ?? 0) + 1; }
console.log(JSON.stringify(c));
for (const l of linhas.filter((x) => ['REPROVADO', 'ERRO 5xx'].includes(x.resultado))) console.log(JSON.stringify(l));
await pool.end();
