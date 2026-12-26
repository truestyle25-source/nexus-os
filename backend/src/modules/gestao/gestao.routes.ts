
import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { permissaoMiddleware, permissaoQualquerDas } from '../../middlewares/auth.js';
import { filtroMetas } from '../../lib/escopo-proprio.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { quitarParcelaPelaBaixa } from '../roupas/crediario.service.js';
import { registrarMovimento } from '../financeiro/financeiro-avancado.service.js';
import { ErroDeNegocio } from '../../lib/erros.js';
import { exigirFilialPermitida, filialDoUsuario, filtroDeFilial, GESTAO_FINANCEIRO } from '../../lib/escopo-filial.js';
import { ehSoData, instanteDoDiaLocal } from '../../lib/periodo-relatorio.js';
import { valoresEfetivos } from '../parametros/parametros.service.js';
import { zDataOuInstante, zDia } from '../../lib/data-calendario.js';
import { descontarValesRecebidos, devolucoesDoPeriodo, totalDevolvido } from '../../lib/devolucoes.js';
import { apurarMeta, metasComVendas } from '../../lib/metas-vendas.js';

/**
 * Categorias de lançamento que entram como DEDUÇÃO DA RECEITA, e não como
 * despesa operacional.
 *
 * A comparação é feita em minúsculas e sem acento de propósito: a categoria é
 * texto digitado (`POST /financeiro` aceita qualquer string com 2+ caracteres),
 * então "Impostos", "impostos" e "IMPOSTOS" precisam cair na mesma regra. Antes
 * a checagem era `categoria === 'impostos'` — sensível a caixa e a acento, e a
 * mesma lista aparecia repetida em três lugares do cálculo, onde qualquer
 * divergência viraria dedução contada duas vezes (ou nunca contada).
 *
 * Categoria que não for desta lista é despesa operacional — que é o padrão
 * seguro: um erro de digitação vira despesa, não um ajuste na receita bruta.
 */
const CATEGORIAS_DEDUCAO = ['deducoes', 'imposto', 'impostos', 'devolucao', 'devolucoes'];

/** Normaliza a categoria para comparar (minúsculas, sem acento). */
const chaveCategoria = (c: string): string =>
  c
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

/** Verdadeiro quando o lançamento é dedução da receita. */
const ehDeducao = (categoria: string): boolean =>
  CATEGORIAS_DEDUCAO.includes(chaveCategoria(categoria));

export async function gestaoRoutes(app: FastifyInstance) {
  /** Filial a que a pessoa está presa no Financeiro (null = todas): vale para ler e para dar baixa. */
  const limiteDoFinanceiro = (req: any): Promise<string | null> => filialDoUsuario(req.user.id, req.user.empresaId, GESTAO_FINANCEIRO);

  // Financeiro completo Seção 15
  //
  // LIMITE E HONESTIDADE DO CORTE
  // ------------------------------
  // A lista vem limitada a 200 lançamentos (a mais recente primeiro). Antes
  // esse corte era SILENCIOSO: uma empresa com 900 lançamentos no período via
  // 200 na tela, mas os totais eram calculados só sobre esses 200 — o KPI
  // "Receitas" ficava errado e, pior, sem nenhum aviso de que estava cortado.
  // Era exatamente o defeito que o módulo de Ponto já resolveu com
  // `X-Truncated`/`X-Total-Count`; aqui o mesmo aviso é aplicado, e os totais
  // passam a ser calculados sobre o conjunto INTEIRO do filtro (aggregate),
  // não sobre a página exibida.
  app.get('/financeiro', { preHandler: [app.authenticate, await permissaoMiddleware('financeiro', 'visualizar')] }, async (req:any, reply:any) => {
    const { tipo, status, periodoInicio, periodoFim, filialId } = req.query as any;
    const where:any = { empresaId: req.user.empresaId };
    if (tipo) where.tipo = tipo;
    // P8: filtro por filial; `filialId=GERAL` = lançamentos gerais da empresa (sem filial).
    // Quem está preso a uma filial só vê os lançamentos dela (os gerais são da empresa inteira).
    const limiteFilial = await limiteDoFinanceiro(req);
    exigirFilialPermitida(limiteFilial, filialId);
    if (limiteFilial) where.filialId = limiteFilial;
    else if (filialId === 'GERAL') where.filialId = null;
    else if (filialId) where.filialId = String(filialId);
    // `VENCIDO` é DERIVADO (abaixo), nunca gravado. Filtrar por ele no banco
    // como `status = 'VENCIDO'` nunca encontraria nada, porque o valor real é
    // PENDENTE — o filtro "Vencido" voltaria vazio mesmo com contas vencidas na
    // tela. Por isso ele vira uma condição sobre `vencimento`.
    //
    // O mesmo vale para o filtro inverso: "PENDENTE" precisa SIGNIFICAR
    // "em aberto e ainda não vencido". Sem a exclusão por vencimento, um
    // PENDENTE vencido entrava nos DOIS filtros ao mesmo tempo, mas era
    // rotulado VENCIDO na resposta — o filtro "Pendente" mostrava um item que
    // a própria tela insistia em chamar de Vencido. Filtro e rótulo precisam
    // contar a mesma história.
    const hoje0 = new Date(); hoje0.setHours(0, 0, 0, 0);
    if (status === 'VENCIDO') {
      where.status = 'PENDENTE';
      where.vencimento = { lt: hoje0 };
    } else if (status === 'PENDENTE') {
      where.status = 'PENDENTE';
      // Sem vencimento definido a conta não é vencida: o `OR` traz as que
      // ainda não venceram e as que vieram sem data.
      where.OR = [{ vencimento: { gte: hoje0 } }, { vencimento: null }];
    } else if (status) {
      where.status = status;
    }
    if (periodoInicio && periodoFim) where.createdAt = { gte: new Date(periodoInicio), lte: new Date(periodoFim) };

    const LIMITE = 200;
    const lancamentosBrutos = await prisma.financeiro.findMany({ where, orderBy: { createdAt: 'desc' }, take: LIMITE });

    // ── STATUS DERIVADO (VENCIDO) ────────────────────────────────────────
    // `VENCIDO` existe no enum do Prisma e aparece no filtro da tela, mas
    // NADA o escrevia: o `POST /financeiro` grava o que o corpo manda, o
    // frontend manda sempre PENDENTE, e não há job que vire o status. O filtro
    // "Vencido" portanto devolvia vazio para sempre, e o gráfico de "Atrasadas"
    // só funcionava por causa de uma conta de dias calculada no navegador.
    //
    // Em vez de inventar um agendador, o status de exibição é DERIVADO na
    // leitura: um PENDENTE cujo vencimento já passou responde como VENCIDO.
    // Isso não grava nada no banco (o valor real continua PENDENTE, e é isso
    // que o fluxo de caixa usa para projetar) — apenas passa a refletir a
    // realidade que o usuário já via na coluna de atraso.
    const lancamentos = lancamentosBrutos.map((l: any) => {
      const vencido =
        l.status === 'PENDENTE' && l.vencimento !== null && l.vencimento < hoje0;
      return vencido ? { ...l, status: 'VENCIDO' } : l;
    });

    // Totais do PERÍODO INTEIRO, somados no banco (aggregate). Somar em JS
    // sobre os 200 truncados daria um número errado silenciosamente sempre que
    // houvesse mais de 200 lançamentos no filtro.
    // Cancelado não é receita nem despesa: aparece na lista, mas não entra na soma.
    const ondeSoma = { AND: [where, { status: { not: 'CANCELADO' as const } }] };
    const somaDe = (t: 'RECEITA' | 'DESPESA') => prisma.financeiro.aggregate({ where: { AND: [ondeSoma, { tipo: t }] }, _sum: { valor: true } });
    const [agReceitas, agDespesas, totalPeriodo] = await Promise.all([
      somaDe('RECEITA'),
      somaDe('DESPESA'),
      prisma.financeiro.count({ where }),
    ]);
    const receitas = Number(agReceitas._sum.valor ?? 0);
    const despesas = Number(agDespesas._sum.valor ?? 0);
    const resultado = receitas - despesas;

    // Sinaliza o corte para a tela avisar (mesmo contrato de /ponto).
    reply.header('X-Total-Count', String(totalPeriodo));
    if (totalPeriodo > lancamentosBrutos.length) reply.header('X-Truncated', 'true');

    // Contas a pagar/receber: VALORES em aberto, não quantidade de registros.
    // O nome da chave é `contasAPagar`/`contasAReceber` e é usada como dinheiro
    // — antes vinha `count()`, que é a QUANTIDADE de lançamentos, então o
    // mesmo nome devolvia duas grandezas diferentes conforme o contexto.
    // Essas duas NÃO são filtradas por período: uma conta a pagar vence na data
    // dela, e um filtro por data de criação esconderia o que está vencido hoje.
    const [abertoPagar, abertoReceber] = await Promise.all([
      prisma.financeiro.aggregate({
        where: { empresaId: req.user.empresaId, ...(limiteFilial ? { filialId: limiteFilial } : {}), tipo: 'DESPESA', status: { in: ['PENDENTE', 'VENCIDO'] } },
        _sum: { valor: true },
      }),
      prisma.financeiro.aggregate({
        where: { empresaId: req.user.empresaId, ...(limiteFilial ? { filialId: limiteFilial } : {}), tipo: 'RECEITA', status: { in: ['PENDENTE', 'VENCIDO'] } },
        _sum: { valor: true },
      }),
    ]);

    return {
      lancamentos,
      fluxo: {
        receitas,
        despesas,
        resultado,
        contasAPagar: Number(abertoPagar._sum.valor ?? 0),
        contasAReceber: Number(abertoReceber._sum.valor ?? 0),
      },
    };
  });

  app.post('/financeiro', { preHandler: [(app as any).authenticate, await permissaoMiddleware('financeiro', 'criar')] }, async (req:any) => {
    const schema = z.object({
      tipo: z.enum(['RECEITA','DESPESA']),
      categoria: z.string().min(2), // vendas, fornecedores, salarios, servicos, impostos, operacionais
      centroCusto: z.string().optional(),
      descricao: z.string().min(2),
      // `valor` é `Decimal @db.Decimal(12, 2)` no schema: até 9.999.999.999,99.
      // Sem este teto, um valor maior passava pelo zod e quebrava DENTRO do
      // Prisma, devolvendo um erro interno genérico em vez de dizer ao usuário
      // que o valor não cabe no campo. `finite` barra `NaN`/`Infinity`, que o
      // `JSON.stringify` do navegador também não pode gerar.
      valor: z.number().positive().finite().max(9_999_999_999.99),
      // Data de vencimento precisa ser uma data REAL. `z.string()` aceitava
      // "abc" e virava `new Date("abc")` → `Invalid Date`, que o Prisma
      // rejeitava com erro interno. Aceita o ISO que o frontend envia e o
      // formato `YYYY-MM-DD` do `<input type="date">`.
      vencimento: zDataOuInstante('Vencimento inválido. Use uma data real.').optional(),
      // P7: VENCIDO é calculado na leitura (PENDENTE com vencimento passado) e
      // CANCELADO só existe por `POST /financeiro/:id/cancelar`, com motivo e
      // auditoria. Na criação, só PENDENTE ou PAGO (já quitado).
      status: z.enum(['PENDENTE','PAGO']).default('PENDENTE'),
      origem: z.enum(['MANUAL','IMPORTADO','API','AUTOMATICO']).default('MANUAL'),
      // P8: filial do lançamento. Vazio/null = "Geral da empresa" (custo que
      // não é de uma filial só). Antes o campo não existia e todo lançamento
      // manual nascia sem filial, sumindo do DRE por filial.
      filialId: z.string().trim().min(1).nullable().optional(),
    });
    const data = schema.parse(req.body);
    // Escopo do P3: quem está limitado a uma filial lança sempre nela.
    const limiteFilial = await limiteDoFinanceiro(req);
    let filialId: string | null = data.filialId ?? null;
    if (limiteFilial) {
      if (filialId && filialId !== limiteFilial) throw new ErroDeNegocio('Você só pode lançar na sua filial.', 403);
      filialId = limiteFilial;
    } else if (filialId) {
      const filial = await prisma.filial.findFirst({ where: { id: filialId, empresaId: req.user.empresaId }, select: { id: true } });
      if (!filial) throw new ErroDeNegocio('Filial não encontrada nesta empresa.', 404);
    }
    // Configurações › Financeiro.
    const regras = await valoresEfetivos(req.user.empresaId, null);
    if (data.tipo === 'DESPESA' && regras['financeiro.centroCustoObrigatorio'].valor === true && !(data.centroCusto ?? '').trim()) {
      throw new ErroDeNegocio('Informe o centro de custo da despesa (exigido em Configurações › Financeiro).', 422);
    }
    const limiteDespesa = Number(regras['financeiro.limiteDespesaSemAprovacao'].valor);
    if (data.tipo === 'DESPESA' && limiteDespesa > 0 && data.valor > limiteDespesa) {
      const adm = await prisma.permissao.findFirst({ where: { usuarioId: req.user.id, modulo: 'financeiro', acao: 'administrar', permitido: true }, select: { id: true } });
      if (!adm) throw new ErroDeNegocio(`Despesa acima de ${limiteDespesa.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} precisa ser lançada por quem administra o financeiro (Configurações › Financeiro).`, 403);
    }
    const diasPadrao = Number(regras['financeiro.vencimentoPadraoDias'].valor);
    const vencimentoPadrao = !data.vencimento && data.status === 'PENDENTE' && diasPadrao > 0
      ? new Date(Date.now() + diasPadrao * 86_400_000)
      : null;
    const fin = await prisma.financeiro.create({
      data: {
        empresaId: req.user.empresaId,
        tipo: data.tipo as any,
        categoria: data.categoria,
        centroCusto: data.centroCusto,
        descricao: data.descricao,
        valor: data.valor,
        vencimento: data.vencimento ? new Date(data.vencimento) : vencimentoPadrao,
        status: data.status as any,
        filialId,
        // P7: lançamento criado já pago guarda a data do pagamento.
        ...(data.status === 'PAGO' ? { pagoEm: new Date() } : {}),
        origem: data.origem as any
      }
    });
    await registrarAuditoria({ usuarioId: req.user.id, empresaId: req.user.empresaId, acao: 'CRIAR', entidade: 'Financeiro', entidadeId: fin.id, valorNovo: fin, origem: data.origem as any, ip: req.ip });
    return fin;
  });

  // ── P7: baixa, estorno de baixa e cancelamento de títulos ─────────────
  // Antes não existia nenhuma rota que mudasse o status: contas a pagar de
  // compras, aluguel e salários ficavam PENDENTE para sempre, o Fluxo de Caixa
  // nunca via a saída e a conciliação bancária (que só aceita PAGO) não tinha
  // com o que casar o extrato. Cada transição é condicionada ao status atual
  // no próprio UPDATE (`updateMany` com `status` no where), então dois cliques
  // simultâneos não dão baixa duas vezes.
  const cobrancaAtiva = (f: { cobrancaId: string | null; cobrancaStatus: string | null }) =>
    Boolean(f.cobrancaId) && f.cobrancaStatus !== 'CANCELADA';
  const tituloDaEmpresa = async (req: any, id: string) => {
    const limite = await limiteDoFinanceiro(req);
    const f = await prisma.financeiro.findFirst({ where: { id, empresaId: req.user.empresaId, ...(limite ? { filialId: limite } : {}) } });
    if (!f) throw new ErroDeNegocio('Lançamento não encontrado.', 404);
    return f;
  };
  const resposta = (l: any) => {
    const hoje0 = new Date(); hoje0.setHours(0, 0, 0, 0);
    return l.status === 'PENDENTE' && l.vencimento && l.vencimento < hoje0 ? { ...l, status: 'VENCIDO' } : l;
  };

  app.post('/financeiro/:id/baixa', { preHandler: [(app as any).authenticate, await permissaoMiddleware('financeiro', 'editar')] }, async (req: any) => {
    const { id } = req.params as { id: string };
    const empresaId = req.user.empresaId;
    const body = z.object({
      // Dia do pagamento (AAAA-MM-DD). Sem ele, hoje. Não aceita data futura.
      dataPagamento: zDia('Use a data no formato AAAA-MM-DD.').optional(),
    }).parse(req.body ?? {});
    const f = await tituloDaEmpresa(req, id);
    if (f.status !== 'PENDENTE') throw new ErroDeNegocio(`Este lançamento já está ${f.status === 'PAGO' ? 'pago' : 'cancelado'}.`, 409);
    if (cobrancaAtiva(f)) throw new ErroDeNegocio('Este lançamento tem cobrança em andamento no provedor: a baixa acontece quando o provedor confirmar o pagamento.', 409);
    const fuso = (await prisma.empresa.findUnique({ where: { id: empresaId }, select: { fusoHorario: true } }))?.fusoHorario || 'America/Sao_Paulo';
    const hojeLocal = new Intl.DateTimeFormat('en-CA', { timeZone: fuso, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const dia = body.dataPagamento ?? hojeLocal;
    if (!ehSoData(dia)) throw new ErroDeNegocio('Data do pagamento inválida.', 400);
    if (dia > hojeLocal) throw new ErroDeNegocio('A data do pagamento não pode ser futura.', 400);
    // Meio-dia local do dia informado: o dia não muda ao converter de fuso.
    const pagoEm = body.dataPagamento ? new Date(instanteDoDiaLocal(dia, fuso).getTime() + 12 * 3600_000) : new Date();
    const chave = `MANUAL:${id}:BAIXA:${Date.now()}`;
    await prisma.$transaction(async (tx) => {
      // Parcela de crediário: quita também no crediário, senão ela continuaria em aberto lá.
      // Vem antes do título: o recebimento pelo crediário trava a parcela primeiro.
      const daParcela = await quitarParcelaPelaBaixa(tx, { empresaId, financeiroId: id, usuarioId: req.user.id, pagoEm, chave });
      const r = await tx.financeiro.updateMany({ where: { id, empresaId, status: 'PENDENTE' }, data: { status: 'PAGO', pagoEm } });
      if (r.count === 0) throw new ErroDeNegocio('O lançamento mudou enquanto a baixa era feita. Atualize a tela.', 409);
      await registrarMovimento(tx, { empresaId, financeiroId: id, tipo: 'BAIXA', valor: daParcela ?? Number(f.valor), origem: 'MANUAL', chave, usuarioId: req.user.id });
    });
    const depois = await prisma.financeiro.findUnique({ where: { id } });
    await registrarAuditoria({ usuarioId: req.user.id, empresaId, acao: 'EDITAR', entidade: 'Financeiro', entidadeId: id, valorAnterior: { status: f.status }, valorNovo: { status: 'PAGO', pagoEm: pagoEm.toISOString(), acao: 'BAIXA' }, origem: 'MANUAL', ip: req.ip, contexto: 'Baixa manual de título (P7)' });
    return resposta(depois);
  });

  app.post('/financeiro/:id/estornar-baixa', { preHandler: [(app as any).authenticate, await permissaoMiddleware('financeiro', 'editar')] }, async (req: any) => {
    const { id } = req.params as { id: string };
    const empresaId = req.user.empresaId;
    const body = z.object({ motivo: z.string().trim().min(10, 'Explique o estorno (mínimo 10 letras).').max(300) }).parse(req.body ?? {});
    const f = await tituloDaEmpresa(req, id);
    if (f.status !== 'PAGO') throw new ErroDeNegocio('Só um lançamento pago pode ter a baixa estornada.', 409);
    if (f.vendaId) throw new ErroDeNegocio('Receita de venda: para desfazer, cancele a venda com estorno do financeiro.', 409);
    if (f.pagamentoExternoId) throw new ErroDeNegocio('Pagamento confirmado pelo provedor da cobrança: não pode ser estornado aqui.', 409);
    const conciliado = await prisma.conciliacaoBancaria.findFirst({ where: { empresaId, financeiroId: id, desfeitaEm: null }, select: { id: true } });
    if (conciliado) throw new ErroDeNegocio('Lançamento conciliado com o extrato: desfaça a conciliação no Fluxo de Caixa antes.', 409);
    const r = await prisma.financeiro.updateMany({ where: { id, empresaId, status: 'PAGO' }, data: { status: 'PENDENTE', pagoEm: null } });
    if (r.count === 0) throw new ErroDeNegocio('O lançamento mudou enquanto o estorno era feito. Atualize a tela.', 409);
    await registrarMovimento(prisma, { empresaId, financeiroId: id, tipo: 'ESTORNO', valor: Number(f.valor), origem: 'MANUAL', chave: `MANUAL:${id}:ESTORNO:${Date.now()}`, motivo: body.motivo, usuarioId: req.user.id });
    const depois = await prisma.financeiro.findUnique({ where: { id } });
    await registrarAuditoria({ usuarioId: req.user.id, empresaId, acao: 'EDITAR', entidade: 'Financeiro', entidadeId: id, valorAnterior: { status: 'PAGO', pagoEm: f.pagoEm ? f.pagoEm.toISOString() : null }, valorNovo: { status: 'PENDENTE', acao: 'ESTORNO_BAIXA', motivo: body.motivo }, origem: 'MANUAL', ip: req.ip, contexto: 'Estorno de baixa (P7)' });
    return resposta(depois);
  });

  app.post('/financeiro/:id/cancelar', { preHandler: [(app as any).authenticate, await permissaoMiddleware('financeiro', 'cancelar')] }, async (req: any) => {
    const { id } = req.params as { id: string };
    const empresaId = req.user.empresaId;
    const body = z.object({ motivo: z.string().trim().min(10, 'Explique o cancelamento (mínimo 10 letras).').max(300) }).parse(req.body ?? {});
    const f = await tituloDaEmpresa(req, id);
    if (f.status !== 'PENDENTE') throw new ErroDeNegocio(`Só um lançamento em aberto pode ser cancelado (este está ${f.status === 'PAGO' ? 'pago' : 'cancelado'}).`, 409);
    if (f.vendaId) throw new ErroDeNegocio('Receita de venda: cancele pela venda, que estorna o financeiro junto.', 409);
    if (cobrancaAtiva(f)) throw new ErroDeNegocio('Este lançamento tem cobrança em andamento no provedor: cancele a cobrança antes.', 409);
    const r = await prisma.financeiro.updateMany({ where: { id, empresaId, status: 'PENDENTE' }, data: { status: 'CANCELADO' } });
    if (r.count === 0) throw new ErroDeNegocio('O lançamento mudou enquanto o cancelamento era feito. Atualize a tela.', 409);
    const depois = await prisma.financeiro.findUnique({ where: { id } });
    await registrarAuditoria({ usuarioId: req.user.id, empresaId, acao: 'EDITAR', entidade: 'Financeiro', entidadeId: id, valorAnterior: { status: f.status }, valorNovo: { status: 'CANCELADO', acao: 'CANCELAMENTO', motivo: body.motivo }, origem: 'MANUAL', ip: req.ip, contexto: 'Cancelamento de título (P7)' });
    return depois;
  });

  // Fluxo de caixa (item do menu "Fluxo" — antes não existia nenhum
  // endpoint pra isso; /financeiro já devolvia um resumo, mas não a
  // série diária de entradas/saídas/saldo que "fluxo de caixa" pede).
  // Série diária por DIA LOCAL DA EMPRESA (ver `diaDe` abaixo) — não por dia UTC.
  // Entradas/saídas realizadas = lançamentos com status PAGO no período.
  // Projeção = PENDENTES com vencimento em até +30 dias (vencidos inclusos).
  // Período por `periodoInicio`/`periodoFim` (offset real enviado pela tela);
  // sem período, assume o mês corrente.
  app.get('/fluxo-caixa', { preHandler: [(app as any).authenticate, await permissaoMiddleware('financeiro', 'visualizar')] }, async (req:any, reply:any) => {
    // `periodoInicio`/`periodoFim` chegam como texto e viram `Date` na linha
    // seguinte. `new Date('lixo')` é um `Invalid Date`, e comparar com um
    // `Invalid Date` no Prisma derrubava a rota com 500 — mensagem interna que
    // não diz nada ao usuário. Aqui a data é validada na entrada, devolvendo
    // 400 com o motivo (tratado pelo handler global de ZodError).
    const query = z.object({
      periodoInicio: zDataOuInstante('periodoInicio inválido. Use uma data real.').optional(),
      periodoFim: zDataOuInstante('periodoFim inválido. Use uma data real.').optional(),
    }).parse(req.query);
    const hoje = new Date(); hoje.setHours(0,0,0,0);
    const inicio = query.periodoInicio ? new Date(query.periodoInicio) : new Date(hoje.getFullYear(), hoje.getMonth(), 1);
    const fim = query.periodoFim ? new Date(query.periodoFim) : new Date(hoje.getFullYear(), hoje.getMonth() + 1, 0, 23, 59, 59);
    // Janela invertida é erro de uso, não "resultado vazio": sem esta guarda,
    // `lte < gte` devolvia lista vazia e a tela mostrava "sem movimento",
    // parecendo que a empresa não tinha nada no período.
    if (inicio > fim) {
      return reply.status(400).send({ error: 'O início do período é posterior ao fim.' });
    }
    const limiteFilial = await limiteDoFinanceiro(req);
    const daFilial = limiteFilial ? { filialId: limiteFilial } : {};
    const proximos30 = new Date(hoje); proximos30.setDate(proximos30.getDate() + 30);

    // A parte da venda paga com vale-troca não é dinheiro novo: sai das entradas.
    const realizados = await descontarValesRecebidos(req.user.empresaId, await prisma.financeiro.findMany({
      // P7: realizado pela DATA DO PAGAMENTO (pagoEm); sem ela (vendas e
      // lançamentos antigos), pela data de criação — a mesma regra da IA.
      where: { empresaId: req.user.empresaId, ...daFilial, status: 'PAGO', OR: [{ pagoEm: { gte: inicio, lte: fim } }, { pagoEm: null, createdAt: { gte: inicio, lte: fim } }] },
      orderBy: { createdAt: 'asc' },
    }));
    // Contas em aberto que entram na projeção: PENDENTE com vencimento ATÉ +30 dias.
    // `VENCIDO` é DERIVADO na leitura (ver GET /financeiro) — o valor gravado é
    // PENDENTE — e a projeção precisa incluir a conta vencida, porque é
    // exatamente ela cujo dinheiro não vai cair.
    const pendentes = await prisma.financeiro.findMany({
      where: {
        empresaId: req.user.empresaId,
        ...daFilial,
        status: 'PENDENTE',
        // `lte: proximos30` e NÃO `gte: hoje`: uma conta JÁ VENCIDA é exatamente
        // o que o gestor precisa ver — o dinheiro não vai cair, e escondê-la da
        // projeção dava uma falsa sensação de saldo. O limite superior mantém
        // o horizonte em 30 dias; o inferior fica aberto para o passado.
        vencimento: { lte: proximos30 },
      },
      orderBy: { vencimento: 'asc' },
    });

    // ── DIA LOCAL DA EMPRESA, não o dia UTC ──────────────────────────────
    // Antes: `l.createdAt.toISOString().slice(0, 10)`. `toISOString()` converte
    // para UTC, e o servidor roda em UTC — mas o ANTES-DE-MEIA-NOITE local
    // virava o dia SEGUINTE no rótulo. Um pagamento de 21h de uma empresa em
    // São Paulo aparecia na série do dia seguinte, e a linha do dia correto
    // ficava zerada. O filtro do período também usa `inicio`/`fim` com o offset
    // real enviado pela tela (`comFuso`), então o corte e o rótulo precisam
    // falar do MESMO dia: o do fuso em que a empresa opera.
    const TZ = String(process.env.EMPRESA_FUSO || 'America/Sao_Paulo');
    const diaDe = (d: Date): string => {
      try {
        return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
      } catch {
        return d.toISOString().slice(0, 10);
      }
    };

    const porDia: Record<string, { entradas: number; saidas: number }> = {};
    for (const l of realizados) {
      const dia = diaDe(l.pagoEm ?? l.createdAt);
      porDia[dia] = porDia[dia] || { entradas: 0, saidas: 0 };
      if (l.tipo === 'RECEITA') porDia[dia].entradas += Number(l.valor); else porDia[dia].saidas += Number(l.valor);
    }
    const dias = Object.keys(porDia).sort();
    let saldoAcumulado = 0;
    const serie = dias.map((dia) => {
      const { entradas, saidas } = porDia[dia];
      saldoAcumulado += entradas - saidas;
      return { dia, entradas, saidas, saldoDia: entradas - saidas, saldoAcumulado };
    });

    const totalEntradas = realizados.filter((l:any)=>l.tipo==='RECEITA').reduce((s:number,l:any)=>s+Number(l.valor),0);
    const totalSaidas = realizados.filter((l:any)=>l.tipo==='DESPESA').reduce((s:number,l:any)=>s+Number(l.valor),0);
    const projecaoEntradas = pendentes.filter((l:any)=>l.tipo==='RECEITA').reduce((s:number,l:any)=>s+Number(l.valor),0);
    const projecaoSaidas = pendentes.filter((l:any)=>l.tipo==='DESPESA').reduce((s:number,l:any)=>s+Number(l.valor),0);

    // ── PROJEÇÃO: SOMENTE O QUE VENCE NOS PRÓXIMOS 30 DIAS ───────────────
    // `pendentes` acima já restringe a `vencimento <= hoje+30dias`, então a
    // projeção inclui o que vence nesse intervalo e o que já está vencido, e
    // exclui o que vence depois. Não é preciso refiltrar aqui.
    return {
      periodo: { inicio, fim, fuso: TZ },
      serie,
      resumo: { totalEntradas, totalSaidas, saldo: totalEntradas - totalSaidas },
      projecao30dias: {
        entradas: projecaoEntradas,
        saidas: projecaoSaidas,
        // Contribuição líquida do horizonte de 30 dias, sobre o saldo do período.
        saldoProjetado: (totalEntradas - totalSaidas) + (projecaoEntradas - projecaoSaidas),
      },
    };
  });

  // DRE Seção 16 - baseada em dados reais, nunca fictícios
  app.get('/dre', { preHandler: [(app as any).authenticate, await permissaoMiddleware('financeiro', 'visualizar')] }, async (req:any, reply:any) => {
    // Mesma validação de `/fluxo-caixa`: `new Date('lixo')` é `Invalid Date` e
    // quebrava a comparação no Prisma, devolvendo 500 em vez de dizer o motivo.
    const query = z.object({
      periodoInicio: zDataOuInstante('periodoInicio inválido. Use uma data real.').optional(),
      periodoFim: zDataOuInstante('periodoFim inválido. Use uma data real.').optional(),
      filialId: z.string().optional(),
    }).parse(req.query);
    const { periodoInicio, periodoFim } = query as any;
    const limiteFilial = await limiteDoFinanceiro(req);
    const filialId = filtroDeFilial(limiteFilial, query.filialId);
    const inicio = periodoInicio ? new Date(periodoInicio) : new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    const fim = periodoFim ? new Date(periodoFim) : new Date();
    if (inicio > fim) {
      return reply.status(400).send({ error: 'O início do período é posterior ao fim.' });
    }
    // ── P4: REGIME DE COMPETÊNCIA ────────────────────────────────────────
    // Antes: tudo pelo `createdAt` (data de lançamento) — um aluguel lançado
    // em 29/11 com vencimento em 10/12 entrava em novembro. Agora:
    //   • receita de VENDA entra pela data da venda (a mesma base do CMV);
    //   • demais lançamentos entram pelo VENCIMENTO; sem vencimento, pelo
    //     lançamento.
    const periodo = { gte: inicio, lte: fim };
    const whereFin:any = {
      empresaId: req.user.empresaId,
      status: { not: 'CANCELADO' },
      OR: [
        { vendaId: { not: null }, createdAt: periodo },
        { vendaId: null, vencimento: periodo },
        { vendaId: null, vencimento: null, createdAt: periodo },
      ],
    };
    if (filialId) whereFin.filialId = filialId;

    const financeiros = await prisma.financeiro.findMany({ where: whereFin });
    // P8: no DRE por filial, os lançamentos SEM filial ("Geral da empresa") não
    // são de nenhuma filial e não são rateados. Saem à parte, informativos,
    // para que soma das filiais + geral = DRE da empresa.
    const gerais = filialId && !limiteFilial ? await prisma.financeiro.findMany({ where: { ...whereFin, filialId: null } }) : [];
    const receitas = financeiros.filter((f:any)=>f.tipo==='RECEITA');
    // ── P4: COMPRA DE MERCADORIA NÃO É DESPESA DO DRE ────────────────────
    // A conta a pagar do recebimento de compra (`compraId`) é estoque: vira
    // custo quando a mercadoria é vendida, e isso já entra pelo CMV. Somá-la
    // às despesas contava o custo duas vezes. Ela continua no Financeiro e no
    // Fluxo de Caixa; aqui só aparece como informação (`comprasParaEstoque`).
    const comprasParaEstoque = financeiros.filter((f:any)=>f.tipo==='DESPESA' && f.compraId);
    const despesas = financeiros.filter((f:any)=>f.tipo==='DESPESA' && !f.compraId);
    const somaCentavos = (lista:any[]) => lista.reduce((s:number,f:any)=>s+Math.round(Number(f.valor)*100),0);
    const reais = (centavos:number) => Math.round(centavos) / 100;

    const receitaBrutaC = somaCentavos(receitas);
    // Deduções = impostos sobre vendas e devoluções. Só contam lançamentos de
    // DESPESA: um lançamento de RECEITA com categoria "impostos" (estorno,
    // por exemplo) NÃO reduz a receita — ele já entra em `receitaBruta` pelo
    // próprio tipo, e descontá-lo aqui contaria o mesmo valor duas vezes.
    // Devolução em dinheiro ou PIX já lança a despesa "devolucoes"; a que virou
    // vale-troca não tem lançamento, então entra aqui. Sem ela, a venda nova paga
    // com o vale contava o mesmo dinheiro duas vezes na receita.
    const devolucoesPeriodo = await devolucoesDoPeriodo(req.user.empresaId, periodo, filialId ? { filialId } : {});
    const valesC = Math.round(totalDevolvido(devolucoesPeriodo.filter((d) => d.destino === 'VALE_TROCA')).valor * 100);
    const deducoesC = somaCentavos(despesas.filter((f:any)=>ehDeducao(f.categoria))) + valesC;
    const receitaLiquidaC = receitaBrutaC - deducoesC;

    // Custos = custo dos produtos vendidos - calcular pelas vendas no período
    const vendasPeriodo = await prisma.venda.findMany({ where: { empresaId: req.user.empresaId, createdAt: { gte: inicio, lte: fim }, status: 'FINALIZADA', ...(filialId?{filialId}:{}) }, include: { itens: true } });
    const custosC = vendasPeriodo.reduce((s,v)=>s+v.itens.reduce((si,item)=>si+Number(item.custoUnitario)*Number(item.quantidade)*100,0),0)
      // A peça devolvida voltou para o estoque: o custo dela não é custo de venda.
      - totalDevolvido(devolucoesPeriodo).custo * 100;

    // P4: a MESMA regra de dedução (sem diferenciar caixa e acento) separa as
    // despesas operacionais — antes "Impostos" entrava nas duas linhas.
    const despesasC = somaCentavos(despesas.filter((f:any)=>!ehDeducao(f.categoria)));
    const receitaBruta = reais(receitaBrutaC);
    const deducoes = reais(deducoesC);
    const receitaLiquida = reais(receitaLiquidaC);
    const custos = reais(custosC);
    const despesasOperacionais = reais(despesasC);
    const resultadoOperacional = reais(receitaLiquidaC - Math.round(custosC) - despesasC);
    const lucroPrejuizo = resultadoOperacional; // simplificado sem IR

    // ── MARGEM SEM RECEITA NÃO É "0%", é "não calculável" ────────────────
    // Antes: `receitaLiquida ? ... : 0`. Uma empresa com R$ 0 de receita e
    // R$ 5.000 de CMV recebia margem bruta de 0,0% — que se lê como
    // "empate", quando na verdade não vendeu nada e perdeu tudo. O valor
    // impossível de calcular volta como `null`, e a interface mostra "—"
    // (padrão que o próprio módulo já usa em `num()`/KpiCard).
    const margemBruta = receitaLiquida > 0 ? ((receitaLiquida - custos) / receitaLiquida) * 100 : null;
    const margemLiquida = receitaBruta > 0 ? (lucroPrejuizo / receitaBruta) * 100 : null;

    // ── GET /dre NÃO GRAVA NADA ───────────────────────────────────────────
    // Esta rota fazia `prisma.dRE.findFirst` + `update`/`create` a CADA
    // leitura. Um GET deve ser seguro e idempotente: abrir a aba, alternar
    // "Comparar" (que consulta o período anterior) ou apenas abrir o Dashboard
    // — que também chama /dre — gravavam linhas na tabela `DRE`. Cada
    // combinação de datas criava um registro novo e nenhuma era consultada de
    // volta: era escrita sem leitor, sem propósito e sem trilha de auditoria.
    //
    // O `dre` devolvido mantém o mesmo formato (a tela lê `dre.origem` no
    // rodapé), mas passa a descrever o período CALCULADO, sem persistir.
    // Quem quiser histórico de DRE fechado precisa de um POST próprio, com
    // nome e data de fechamento — não de um GET que grava por efeito colateral.
    const dre = {
      periodoInicio: inicio.toISOString(),
      periodoFim: fim.toISOString(),
      origem: 'AUTOMATICO',
    };

    return {
      dre,
      detalhes: {
        receitaBruta, deducoes, receitaLiquida, custos, despesas: despesasOperacionais, resultadoOperacional, lucroPrejuizo, margemBruta, margemLiquida, qtdVendas: vendasPeriodo.length,
        // De onde vem a receita bruta: vendas do caixa + outras receitas lançadas à mão no
        // Financeiro. Sem essa divisão, a Receita do DRE parecia "não bater" com a tela Vendas.
        receitaDeVendas: reais(somaCentavos(receitas.filter((f:any)=>f.vendaId))),
        outrasReceitas: reais(somaCentavos(receitas.filter((f:any)=>!f.vendaId))),
      },
      // P4: informativo — não entra no resultado (vira custo pelo CMV quando vendido).
      comprasParaEstoque: reais(somaCentavos(comprasParaEstoque)),
      ...(filialId ? {
        // P8: informativo — lançamentos gerais da empresa no período, fora deste DRE de filial.
        geralDaEmpresa: (() => {
          const desp = gerais.filter((f:any)=>f.tipo==='DESPESA' && !f.compraId);
          return {
            receitas: reais(somaCentavos(gerais.filter((f:any)=>f.tipo==='RECEITA'))),
            deducoes: reais(somaCentavos(desp.filter((f:any)=>ehDeducao(f.categoria)))),
            despesas: reais(somaCentavos(desp.filter((f:any)=>!ehDeducao(f.categoria)))),
          };
        })(),
      } : {}),
      regime: 'competencia: vendas pela data da venda; demais lançamentos pelo vencimento (sem vencimento, pela data de lançamento)',
    };
  });

  // ROI Seção 17
  app.get('/roi', { preHandler: [(app as any).authenticate, await permissaoMiddleware('financeiro', 'visualizar')] }, async (req:any) => {
    const { periodoInicio, periodoFim } = req.query as any;
    const filialId = filtroDeFilial(await limiteDoFinanceiro(req), (req.query as any).filialId);
    const inicio=periodoInicio?new Date(periodoInicio):new Date(new Date().getFullYear(),new Date().getMonth(),1); const fim=periodoFim?new Date(periodoFim):new Date();
    const vendas=await prisma.venda.findMany({where:{empresaId:req.user.empresaId,status:'FINALIZADA',createdAt:{gte:inicio,lte:fim},...(filialId?{filialId}:{})},include:{itens:true}});
    const devolvido=totalDevolvido(await devolucoesDoPeriodo(req.user.empresaId,{gte:inicio,lte:fim},filialId?{filialId}:{})).valor;
    const retorno=vendas.reduce((s,v)=>s+Number(v.total),0)-devolvido;
    const compras=await prisma.compra.findMany({where:{empresaId:req.user.empresaId,status:'RECEBIDA',dataRecebimento:{gte:inicio,lte:fim},...(filialId?{filialId}:{})}});
    const investimento=compras.reduce((s,c)=>s+Number(c.valorTotal),0);
    const roi=investimento?((retorno-investimento)/investimento)*100:0;
    return {periodo:{inicio,fim},investimento,retorno,resultado:retorno-investimento,roi,base:'compras recebidas no período x vendas finalizadas no período',limitacao:'O projeto não possui ainda entidade específica de campanha/projeto/investimento; o cálculo usa somente dados financeiros existentes.'};
  });

  // Ticket Médio Seção 18 - por período, setor, funcionário, filial
  app.get('/ticket-medio', { preHandler: [(app as any).authenticate, await permissaoMiddleware('financeiro', 'visualizar')] }, async (req:any) => {
    const { setorId, funcionarioId, periodoInicio, periodoFim } = req.query as any;
    const filialId = filtroDeFilial(await limiteDoFinanceiro(req), (req.query as any).filialId);
    const where:any = { empresaId: req.user.empresaId };
    if (filialId) where.filialId = filialId;
    if (setorId) where.setorId = setorId;
    if (funcionarioId) where.funcionarioId = funcionarioId;
    const inicio = periodoInicio ? new Date(periodoInicio) : new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    const fim = periodoFim ? new Date(periodoFim) : new Date();
    where.createdAt = { gte: inicio, lte: fim };
    where.status = 'FINALIZADA';
    const vendas = await prisma.venda.findMany({ where });
    const faturamento = vendas.reduce((s,v)=>s+Number(v.total),0);
    const qtd = vendas.length;
    const ticket = qtd ? faturamento/qtd : 0;
    // Agrupado por dia
    const porDia = await prisma.indicadorDiario.findMany({ where: { empresaId: req.user.empresaId, ...(filialId?{filialId}:{}), data: { gte: inicio, lte: fim } }, orderBy: { data: 'asc' } });
    return { geral: { faturamento, qtdVendas: qtd, ticketMedio: ticket, formula: 'faturamento / numero de vendas' }, porDia, porPeriodo: { inicio, fim } };
  });

  // Metas Seção 19 - CRUD + ranking + progresso
  // `metas:equipe` (Supervisor) vê o setor; `metas:proprio` (Operador) só as suas.
  app.get('/metas', { preHandler: [(app as any).authenticate, permissaoQualquerDas([{ modulo: 'metas', acao: 'visualizar' }, { modulo: 'metas', acao: 'equipe' }, { modulo: 'metas', acao: 'proprio' }])] }, async (req: any) => {
    const { tipo, periodo, status, filialId, setorId, funcionarioId } = req.query as any;
    const where: any = { empresaId: req.user.empresaId };
    if (tipo) where.tipo = tipo;
    if (periodo) where.periodo = periodo;
    if (filialId) where.filialId = filialId;
    if (setorId) where.setorId = setorId;
    if (funcionarioId) where.funcionarioId = funcionarioId;
    const escopo = await filtroMetas(req.user.id, req.user.empresaId);
    const filtro = escopo ? { AND: [where, escopo] } : where;

    // A situação das metas de venda é apurada na leitura: o filtro por status vem depois da conta.
    const apuradas = await metasComVendas(req.user.empresaId, await prisma.meta.findMany({ where: filtro }));
    const metas = apuradas
      .filter((m) => !status || m.status === status)
      .sort((a, b) => Number(b.percentual) - Number(a.percentual));
    return { metas, ranking: metas };
  });

  app.post('/metas', { preHandler: [(app as any).authenticate, await permissaoMiddleware('metas', 'criar')] }, async (req: any) => {
    const schema = z.object({
      // Nome digitado na tela "Nova meta" (antes era descartado: não havia coluna).
      nome: z.string().trim().max(120).optional(),
      tipo: z.string().min(1, 'Tipo é obrigatório.'),
      periodo: z.string().min(1, 'Período é obrigatório.'),
      metaValor: z.number().positive('Valor da meta deve ser maior que zero.').finite().max(9_999_999_999.99),
      realizado: z.number().nonnegative().finite().max(9_999_999_999.99).default(0),
      filialId: z.string().optional(),
      setorId: z.string().optional(),
      funcionarioId: z.string().optional(),
      status: z.string().optional(),
      origem: z.enum(['MANUAL', 'IMPORTADO', 'API', 'AUTOMATICO']).default('MANUAL'),
    });
    const data = schema.parse(req.body);
    if (data.filialId) {
      const f = await prisma.filial.findFirst({ where: { id: data.filialId, empresaId: req.user.empresaId } });
      if (!f) throw new Error('Filial inválida para esta empresa.');
    }
    if (data.setorId) {
      const setor = await prisma.setor.findFirst({ where: { id: data.setorId, empresaId: req.user.empresaId } });
      if (!setor) throw new Error('Setor inválido para esta empresa.');
    }
    if (data.funcionarioId) {
      const func = await prisma.funcionario.findFirst({ where: { id: data.funcionarioId, empresaId: req.user.empresaId } });
      if (!func) throw new Error('Funcionário inválido para esta empresa.');
    }

    const valorMeta = data.metaValor;
    const realizado = data.realizado ?? 0;
    const { percentual, diferenca, status: statusPadrao } = apurarMeta(realizado, valorMeta);

    const meta = await prisma.meta.create({
      data: {
        empresaId: req.user.empresaId,
        filialId: data.filialId || null,
        setorId: data.setorId || null,
        funcionarioId: data.funcionarioId || null,
        nome: data.nome || null,
        tipo: data.tipo,
        periodo: data.periodo,
        metaValor: valorMeta,
        realizado,
        percentual,
        diferenca,
        status: data.status || statusPadrao,
        origem: data.origem as any,
      },
    });
    await registrarAuditoria({
      usuarioId: req.user.id,
      empresaId: req.user.empresaId,
      acao: 'CRIAR',
      entidade: 'Meta',
      entidadeId: meta.id,
      valorNovo: meta,
      origem: data.origem as any,
      ip: req.ip,
    });
    return (await metasComVendas(req.user.empresaId, [meta]))[0];
  });

  app.put('/metas/:id', { preHandler: [(app as any).authenticate, await permissaoMiddleware('metas', 'editar')] }, async (req: any, reply: any) => {
    const existing = await prisma.meta.findFirst({
      where: { id: req.params.id, empresaId: req.user.empresaId },
    });
    if (!existing) {
      return reply.status(404).send({ error: 'Meta não encontrada.' });
    }

    const schema = z.object({
      nome: z.string().trim().max(120).optional(),
      tipo: z.string().min(1).optional(),
      periodo: z.string().min(1).optional(),
      metaValor: z.number().positive().finite().max(9_999_999_999.99).optional(),
      realizado: z.number().nonnegative().finite().max(9_999_999_999.99).optional(),
      filialId: z.string().nullable().optional(),
      setorId: z.string().nullable().optional(),
      funcionarioId: z.string().nullable().optional(),
      status: z.string().optional(),
      projecao: z.number().finite().optional(),
    });
    const data = schema.parse(req.body);

    if (data.filialId) {
      const f = await prisma.filial.findFirst({ where: { id: data.filialId, empresaId: req.user.empresaId } });
      if (!f) throw new Error('Filial inválida para esta empresa.');
    }
    if (data.setorId) {
      const setor = await prisma.setor.findFirst({ where: { id: data.setorId, empresaId: req.user.empresaId } });
      if (!setor) throw new Error('Setor inválido para esta empresa.');
    }
    if (data.funcionarioId) {
      const func = await prisma.funcionario.findFirst({ where: { id: data.funcionarioId, empresaId: req.user.empresaId } });
      if (!func) throw new Error('Funcionário inválido para esta empresa.');
    }

    const valorMeta = data.metaValor !== undefined ? data.metaValor : Number(existing.metaValor);
    const realizado = data.realizado !== undefined ? data.realizado : Number(existing.realizado);
    const percentualBruto = valorMeta > 0 ? (realizado / valorMeta) * 100 : 0;
    const percentual = Math.min(999.99, Number(percentualBruto.toFixed(2)));
    const diferenca = Number((realizado - valorMeta).toFixed(2));

    let status = data.status;
    if (!status) {
      if (existing.status === 'PAUSADA' || existing.status === 'CANCELADA') {
        status = existing.status;
      } else {
        status = percentual >= 100 ? 'ATINGIDA' : percentual >= 90 ? 'QUASE_ATINGIDA' : percentual < 75 ? 'EM_RISCO' : 'EM_ANDAMENTO';
      }
    }

    const updated = await prisma.meta.update({
      where: { id: existing.id },
      data: {
        nome: data.nome !== undefined ? (data.nome || null) : existing.nome,
        tipo: data.tipo ?? existing.tipo,
        periodo: data.periodo ?? existing.periodo,
        metaValor: valorMeta,
        realizado,
        percentual,
        diferenca,
        status,
        projecao: data.projecao !== undefined ? data.projecao : existing.projecao,
        filialId: data.filialId !== undefined ? data.filialId : existing.filialId,
        setorId: data.setorId !== undefined ? data.setorId : existing.setorId,
        funcionarioId: data.funcionarioId !== undefined ? data.funcionarioId : existing.funcionarioId,
      },
    });

    await registrarAuditoria({
      usuarioId: req.user.id,
      empresaId: req.user.empresaId,
      acao: 'EDITAR',
      entidade: 'Meta',
      entidadeId: updated.id,
      valorAnterior: existing,
      valorNovo: updated,
      origem: 'MANUAL',
      ip: req.ip,
    });

    return (await metasComVendas(req.user.empresaId, [updated]))[0];
  });

  app.delete('/metas/:id', { preHandler: [(app as any).authenticate, await permissaoMiddleware('metas', 'excluir')] }, async (req: any, reply: any) => {
    const existing = await prisma.meta.findFirst({
      where: { id: req.params.id, empresaId: req.user.empresaId },
    });
    if (!existing) {
      return reply.status(404).send({ error: 'Meta não encontrada.' });
    }

    await prisma.meta.delete({ where: { id: existing.id } });

    await registrarAuditoria({
      usuarioId: req.user.id,
      empresaId: req.user.empresaId,
      acao: 'EXCLUIR',
      entidade: 'Meta',
      entidadeId: existing.id,
      valorAnterior: existing,
      origem: 'MANUAL',
      ip: req.ip,
    });

    return { ok: true, id: existing.id };
  });

  app.patch('/metas/:id/progresso', { preHandler: [(app as any).authenticate, await permissaoMiddleware('metas', 'editar')] }, async (req: any, reply: any) => {
    const existing = await prisma.meta.findFirst({
      where: { id: req.params.id, empresaId: req.user.empresaId },
    });
    if (!existing) {
      return reply.status(404).send({ error: 'Meta não encontrada.' });
    }

    if ((await metasComVendas(req.user.empresaId, [existing]))[0].automatica) {
      return reply.status(422).send({ error: 'O realizado desta meta vem das vendas do mês e se atualiza sozinho.' });
    }

    const schema = z.object({
      novoValor: z.number().nonnegative().finite().max(9_999_999_999.99).optional(),
      incremento: z.number().finite().optional(),
      motivo: z.string().optional(),
      obs: z.string().optional(),
    });
    const data = schema.parse(req.body);

    let realizado: number;
    if (data.novoValor !== undefined) {
      realizado = data.novoValor;
    } else if (data.incremento !== undefined) {
      realizado = Math.max(0, Number(existing.realizado) + data.incremento);
    } else {
      realizado = Number(existing.realizado);
    }

    const valorMeta = Number(existing.metaValor);
    const percentualBruto = valorMeta > 0 ? (realizado / valorMeta) * 100 : 0;
    const percentual = Math.min(999.99, Number(percentualBruto.toFixed(2)));
    const diferenca = Number((realizado - valorMeta).toFixed(2));
    const status = percentual >= 100 ? 'ATINGIDA' : percentual >= 90 ? 'QUASE_ATINGIDA' : percentual < 75 ? 'EM_RISCO' : 'EM_ANDAMENTO';

    const updated = await prisma.meta.update({
      where: { id: existing.id },
      data: {
        realizado,
        percentual,
        diferenca,
        status: existing.status === 'PAUSADA' ? 'PAUSADA' : status,
      },
    });

    await registrarAuditoria({
      usuarioId: req.user.id,
      empresaId: req.user.empresaId,
      acao: 'EDITAR',
      entidade: 'Meta',
      entidadeId: updated.id,
      valorAnterior: existing,
      valorNovo: { ...updated, motivo: data.motivo, obs: data.obs },
      origem: 'MANUAL',
      ip: req.ip,
    });

    return (await metasComVendas(req.user.empresaId, [updated]))[0];
  });
}
