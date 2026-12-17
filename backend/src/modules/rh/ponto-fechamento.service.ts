/**
 * Fechamento de expediente — apuração de FALTA (regra do negócio).
 *
 * A falta NÃO pode ser marcada no momento da marcação: bater ponto registra um
 * fato, e "a pessoa não apareceu" só é verdade depois que o dia terminou. Por
 * isso o campo `Ponto.falta` fica `false` enquanto o dia corre (ver
 * `/ponto/manual`) e é este serviço que o vira `true` ao fechar o expediente.
 *
 * REGRA
 * -----
 * Faltou quem tinha OBRIGAÇÃO de trabalhar no dia (escala > feriado > jornada >
 * segunda a sexta; nunca em férias, suspensão ou afastamento), está sob
 * controle de ponto (tela do NEXUS ou relógio integrado já sincronizado depois
 * do dia) e não tem NENHUMA batida, de nenhuma fonte. Ver `obrigacaoDoDia`.
 * A apuração automática só roda com `rh.faltaAutomatica` ligado e olha no
 * máximo 7 dias para trás (decisões do Samuel, 17/12/2026).
 *
 * O que NÃO é falta, e por quê:
 * - Dia não útil: sábado não gera falta, ninguém é escalado por padrao.
 * - Antes da admissão / depois do desligamento: não havia vínculo.
 * - Dia ainda em curso: enquanto o expediente não fecha, a pessoa pode estar
 *   trabalhando. Fechar o mesmo dia às 18h01 zeraria quem registrou a entrada
 *   às 18h05.
 * - Jornada incompleta (entrada sem saída): é divergência de registro, não
 *   ausência. Vira `inconsistencia`, e o RH decide.
 *
 * IDEMPOTÊNCIA
 * ------------
 * Rodar duas vezes no mesmo dia não duplica nem duplica desconto: a rotina só
 * atua sobre dias úteis ANTERIORES a hoje, e a folha só lê `falta` de linhas
 * existentes. A linha de falta é criada uma única vez (upsert por
 * funcionarioId+data, a chave única do modelo).
 */
import { prisma } from '../../lib/prisma.js';
import { dataNoFuso, normalizarFuso } from '../../lib/fuso.js';
import { previstoDaJornada, type DiaJornada } from './escala-banco.service.js';
import { filtroFeriasValidas } from './ferias-status.js';

/**
 * Janela da apuração automática (decisão do Samuel, 17/12/2026): no máximo 7
 * dias corridos para trás, nunca o dia de hoje. Período mais antigo só pela
 * rota manual, com justificativa e auditoria.
 */
export const JANELA_AUTOMATICA_DIAS = 7;

/** `YYYY-MM-DD` → `Date` de meia-noite UTC (como `Ponto.data`, que é `@db.Date`). */
export function diaDoPonto(data: string): Date {
  return new Date(`${data}T00:00:00.000Z`);
}

/** Avança `n` dias a partir de uma data `YYYY-MM-DD`, sem passar por `Date` local. */
export function somaDias(data: string, n: number): string {
  const [ano, mes, dia] = data.split('-').map(Number);
  const d = new Date(Date.UTC(ano, mes - 1, dia + n));
  return d.toISOString().slice(0, 10);
}

/** Dia da semana de uma data `YYYY-MM-DD`: 0 domingo, 6 sábado. */
export function diaDaSemana(data: string): number {
  const [ano, mes, dia] = data.split('-').map(Number);
  return new Date(Date.UTC(ano, mes - 1, dia)).getUTCDay();
}

export interface ResumoFechamento {
  /** Linhas de ponto criadas com `falta = true`. */
  faltasMarcadas: number;
  /** Cada falta criada (para a auditoria rastrear a origem). */
  faltas: { funcionarioId: string; data: string }[];
  /** Funcionários sem nenhuma batida real no NEXUS: não recebem falta automática. */
  semControleDePonto: number;
  /** Dias encerrados com entrada e sem saída, marcados como inconsistência. */
  saidasNaoRegistradas: number;
  /** Dias de quem usa relógio integrado que ficaram pendentes (relógio sem sincronizar depois do dia). */
  diasPendentesRelogio: number;
  /** A empresa ligou a falta automática (Configurações › RH)? Desligada: só a saída não registrada é anotada. */
  faltaAutomatica: boolean;
  /** Funcionários considerados no período. */
  funcionarios: number;
  /** Dias úteis apurados no período. */
  diasUteis: number;
  /** Primeiro dia apurado, inclusive. */
  de: string;
  /** Último dia apurado, inclusive. */
  ate: string;
  /**
   * Dia de referência da chamada (o "hoje" do fuso da empresa).
   *
   * Fica separado de `ate` porque são coisas diferentes: `ate` é o último dia
   * apurado, que é o dia anterior quando a chamada é a do dia, e o dia que o
   * RH pediu quando ele pediu um período antigo. Sem separar, a resposta dizia
   * que apurou até 27/09 num pedido de julho.
   */
  referencia: string;
}

/** Uma linha de ponto já existente, no formato enxuto que a apuração precisa. */
export interface BatidaExistente {
  funcionarioId: string;
  data: Date;
}

export interface FuncionarioApurado {
  id: string;
  dataAdmissao: Date | null;
  dataDesligamento: Date | null;
}

/**
 * Feriados nacionais de data fixa (Lei 662/1949, Lei 10.607/2002 e Lei
 * 14.759/2023 — Consciência Negra). Feriados estaduais, municipais e os
 * religiosos de data móvel (Sexta-feira Santa, Corpus Christi) dependem do
 * município e ainda não têm cadastro no NEXUS: nesses dias quem não usa a
 * escala pode receber falta — por isso a escala (folga) vence sempre.
 */
const FERIADOS_NACIONAIS = new Set(['01-01', '04-21', '05-01', '09-07', '10-12', '11-02', '11-15', '11-20', '12-25']);
export function feriadoNacional(data: string): boolean {
  return FERIADOS_NACIONAIS.has(data.slice(5));
}

/** Período em que a pessoa não deve trabalhar (férias, suspensão), `YYYY-MM-DD` inclusive. */
export interface PeriodoSemTrabalho { de: string; ate: string; motivo: 'FERIAS' | 'SUSPENSAO' }

/**
 * O que a apuração precisa saber, além das batidas, para decidir se havia
 * OBRIGAÇÃO de trabalhar no dia (Master Stress Lab 16/12, achado C-04).
 */
export interface ContextoApuracao {
  /**
   * Primeiro dia em que a pessoa registrou ponto de verdade no NEXUS.
   * `null` = nunca registrou: a empresa não controla o ponto dela pelo NEXUS,
   * e "não ter batida" não prova ausência. Nenhuma falta é apurada.
   * Também impede falta retroativa de antes de a pessoa começar a usar o ponto.
   */
  inicioDoControle: string | null;
  /** Escala do dia (`EscalaDia`): `true` = folga, `false` = dia de trabalho. */
  escala: Map<string, boolean>;
  /** Jornada vinculada ao cadastro, se houver (usada quando o dia não tem escala). */
  jornada: { tipo: string; dias: DiaJornada[]; entrada: string | null; saida: string | null; intervaloMin: number } | null;
  /** Férias e suspensões que cobrem o período. */
  semTrabalho: PeriodoSemTrabalho[];
  /** Status atual AFASTADO/FERIAS sem período cadastrado: não apura nada. */
  afastado: boolean;
  /**
   * Fonte do ponto da pessoa (decisão de 17/12: 3 fontes).
   * - NEXUS: batidas na tela/app de ponto do NEXUS (origem PONTO, sem id do equipamento).
   * - RELOGIO: relógio integrado (Control iD etc.; origem PONTO com id do equipamento).
   * Quem só tem lançamento manual autorizado (origem MANUAL) não tem
   * `inicioDoControle` e por isso nunca recebe falta automática.
   */
  fonte?: 'NEXUS' | 'RELOGIO';
  /**
   * Para RELOGIO: último dia inteiro coberto por uma sincronização com sucesso
   * (o dia anterior ao da última sincronização). Dia depois disso fica pendente.
   */
  relogioAte?: string | null;
}

/** De onde veio a obrigação de trabalhar no dia (vai no texto da falta, para rastrear). */
export type FonteDaObrigacao = 'escala' | 'jornada' | 'padrao-seg-sex';

/**
 * Havia obrigação de trabalhar no dia? `null` = não havia (não pode ser falta).
 * A ordem importa: ausência justificada > escala do dia > jornada > padrão.
 */
export function obrigacaoDoDia(data: string, ctx: ContextoApuracao): FonteDaObrigacao | null {
  if (ctx.afastado) return null;
  if (!ctx.inicioDoControle || data < ctx.inicioDoControle) return null;
  // Relógio integrado sem sincronizar depois do dia: não se sabe se a pessoa
  // bateu — o dia fica pendente, não vira falta.
  if (ctx.fonte === 'RELOGIO' && (!ctx.relogioAte || data > ctx.relogioAte)) return null;
  if (ctx.semTrabalho.some((p) => p.de <= data && data <= p.ate)) return null;
  const folga = ctx.escala.get(data);
  if (folga !== undefined) return folga ? null : 'escala';
  if (feriadoNacional(data)) return null;
  if (ctx.jornada) {
    // 12x36 depende do dia de início, que só a escala gerada conhece: sem a
    // escala do dia não há como afirmar que era plantão — não se acusa.
    if (ctx.jornada.tipo === 'DOZE_TRINTA_SEIS') return null;
    return previstoDaJornada({ ...ctx.jornada, dias: ctx.jornada.dias ?? [] }, data).folga ? null : 'jornada';
  }
  const dow = diaDaSemana(data);
  return dow === 0 || dow === 6 ? null : 'padrao-seg-sex';
}

/**
 * QUEM FALTOU — a regra, isolada do banco.
 *
 * Devolve as datas `YYYY-MM-DD` que devem virar falta para um funcionário.
 * Dia útil, com vínculo no período e sem nenhuma batida. Cada regra de exclusão
 * está comentada porque qualquer uma delas errada transforma um absences em
 * desconto na folha.
 */
export function diasDeFalta(
  funcionario: FuncionarioApurado,
  batidas: Set<string>,
  primeiro: string,
  ultimo: string,
  contexto?: ContextoApuracao,
): string[] {
  const datas: string[] = [];
  for (let data = primeiro; data <= ultimo; data = somaDias(data, 1)) {
    if (contexto) {
      // Sem obrigação de trabalhar (folga, férias, suspensão, afastamento,
      // feriado, ou a pessoa não usa o ponto do NEXUS) não existe falta.
      if (!obrigacaoDoDia(data, contexto)) continue;
    } else {
      // Sem contexto (uso isolado da regra): sábado e domingo não são dia útil.
      const dow = diaDaSemana(data);
      if (dow === 0 || dow === 6) continue;
    }

    // Antes da admissão não havia vínculo com a empresa.
    const admissao = funcionario.dataAdmissao ? dataNoFuso(funcionario.dataAdmissao, 'UTC') : null;
    if (admissao && admissao > data) continue;

    // No dia do desligamento a pessoa ainda é da empresa, mas NÃO se apura falta
    // nele: cobrar o functoolsário no último dia de vínculo é a acusação mais
    // contestável possível — ele já saiu, não registrou ponto e não tem como
    // recorrer. Entre acusar e não acusar, a folha não acusa. Por isso `<=`.
    const desligamento = funcionario.dataDesligamento ? dataNoFuso(funcionario.dataDesligamento, 'UTC') : null;
    if (desligamento && desligamento <= data) continue;

    // Compareceu: existe registro no dia, mesmo incompleto. Jornada sem saída é
    // divergência de registro (`inconsistencia`), não ausência de trabalho.
    if (batidas.has(`${funcionario.id}|${data}`)) continue;

    datas.push(data);
  }
  return datas;
}

/**
 * A data mais antiga de vínculo da empresa, para a apuração de um período longo.
 *
 * Fechar um trimestre inteiro não deveria falhar por causa de uma janela fixa:
 * a apuração começa onde a empresa começou a ter gente, e a regra de
 * `diasDeFalta` já descarta os dias anteriores a cada admissão.
 */
async function menorDataDeVinculo(empresaId: string, ate: string): Promise<string> {
  const maisAntigo = await prisma.funcionario.findFirst({
    where: { empresaId, dataAdmissao: { not: null, lte: diaDoPonto(ate) } },
    orderBy: { dataAdmissao: 'asc' },
    select: { dataAdmissao: true },
  });
  if (!maisAntigo?.dataAdmissao) return somaDias(ate, -90);
  const admissao = dataNoFuso(maisAntigo.dataAdmissao, 'UTC');
  // Não apura antes de dois anos atrás: mesmo que o cadastro seja antigo, um
  // volume absurdo de linhas atrasaria o fechamento sem nenhum ganho prático.
  return admissao < somaDias(ate, -730) ? somaDias(ate, -730) : admissao;
}

/**
 * Fecha o expediente de um dia e marca as faltas.
 *
 * @param empresaId Empresa dono do ponto.
 * @param refData   Data de referência (`YYYY-MM-DD`): o próprio dia da chamada,
 *                  usado como referência de fuso. O expediente do dia ainda
 *                  NÃO é fechado aqui — por isso a apuração vai até o dia
 *                  anterior.
 * @param ate      Apura o período todo até esta data, em vez da janela padrão
 *                  de 90 dias. É o que o RH usa para fechar um mês antigo que
 *                  ficou de fora; sem ele, a apuração é só a janela recente.
 */
export async function fecharExpediente(
  empresaId: string,
  refData?: string,
  ate?: string,
  opcoes: { marcarFaltas?: boolean } = {},
): Promise<ResumoFechamento> {
  const marcarFaltas = opcoes.marcarFaltas ?? true;
  const empresa = await prisma.empresa.findFirst({
    where: { id: empresaId },
    select: { fusoHorario: true },
  });
  const fuso = normalizarFuso(empresa?.fusoHorario);
  const hoje = refData ?? dataNoFuso(new Date(), fuso);

  // O expediente de HOJE nunca é fechado aqui: fechar o mesmo dia às 18h01
  // zeraria quem registrou a entrada às 18h05. Por isso o fim é sempre o dia
  // anterior. Sem `ate` a apuração cobre a janela padrão de 90 dias; com ele,
  // `ate` é o ÚLTIMO dia apurado — é o que permite fechar só o mês antigo que
  // ficou de fora, sem varrer o que já está em dia.
  const ultimo = ate ?? somaDias(hoje, -1);
  if (ultimo >= hoje) {
    throw new Error('O fechamento de expediente nao pode apurar o dia de hoje: o expediente ainda nao fechou.');
  }
  const primeiro = ate
    ? await menorDataDeVinculo(empresaId, ate)
    : somaDias(hoje, -JANELA_AUTOMATICA_DIAS);

  const funcionarios = await prisma.funcionario.findMany({
    where: { empresaId, status: { in: ['ATIVO', 'FERIAS', 'AFASTADO'] } },
    select: {
      id: true, status: true, dataAdmissao: true, dataDesligamento: true, jornadaTrabalhoId: true,
    },
  });
  const ids = funcionarios.map((f) => f.id);
  const jornadaIds = [...new Set(funcionarios.map((f) => f.jornadaTrabalhoId).filter((x): x is string => !!x))];
  const jornadas = new Map((jornadaIds.length
    ? await prisma.jornadaTrabalho.findMany({ where: { empresaId, id: { in: jornadaIds }, ativo: true }, select: { id: true, tipo: true, dias: true, entrada: true, saida: true, intervaloMin: true } })
    : []).map((j) => [j.id, j]));

  const inicioUtc = diaDoPonto(primeiro);
  const fimUtc = diaDoPonto(somaDias(ultimo, 1)); // exclusivo

  const [registros, inicioPorFuncionario, escalas, ferias, suspensoes, comRelogio, ultimaSync] = await Promise.all([
    prisma.ponto.findMany({
      where: { empresaId, data: { gte: inicioUtc, lt: fimUtc } },
      select: { funcionarioId: true, data: true },
    }),
    // Primeira batida REAL de ponto (tela do NEXUS ou relógio; origem PONTO),
    // em qualquer época: é o que prova que a empresa controla o ponto da
    // pessoa. Lançamento manual (origem MANUAL) não conta: ausência de
    // lançamento não prova ausência da pessoa.
    prisma.ponto.groupBy({
      by: ['funcionarioId'],
      where: { empresaId, funcionarioId: { in: ids }, falta: false, entrada: { not: null }, origem: 'PONTO' },
      _min: { data: true },
    }),
    prisma.escalaDia.findMany({
      where: { empresaId, funcionarioId: { in: ids }, data: { gte: primeiro, lte: ultimo } },
      select: { funcionarioId: true, data: true, folga: true },
    }),
    prisma.ferias.findMany({
      where: { funcionarioId: { in: ids }, status: filtroFeriasValidas, inicio: { lt: fimUtc }, fim: { gte: inicioUtc } },
      select: { funcionarioId: true, inicio: true, fim: true },
    }),
    prisma.suspensao.findMany({
      where: { empresaId, funcionarioId: { in: ids }, statusPedido: { not: 'CANCELADA' }, inicio: { lt: fimUtc }, fim: { gte: inicioUtc } },
      select: { funcionarioId: true, inicio: true, fim: true },
    }),
    // Quem tem batida vinda do relógio integrado (id do equipamento gravado).
    prisma.ponto.groupBy({ by: ['funcionarioId'], where: { empresaId, funcionarioId: { in: ids }, idExterno: { not: null } } }),
    // Última sincronização com SUCESSO do relógio (só o sucesso grava a data).
    prisma.integracaoPonto.aggregate({ where: { empresaId }, _max: { ultimaSincronizacao: true } }),
  ]);
  const usaRelogio = new Set(comRelogio.map((g) => g.funcionarioId));
  const relogioAte = ultimaSync._max.ultimaSincronizacao ? somaDias(dataNoFuso(ultimaSync._max.ultimaSincronizacao, fuso), -1) : null;
  let diasPendentesRelogio = 0;
  const comBatida = new Set(registros.map((r) => `${r.funcionarioId}|${dataNoFuso(r.data, 'UTC')}`));
  const inicioDoControle = new Map(inicioPorFuncionario.map((g) => [g.funcionarioId, g._min.data ? dataNoFuso(g._min.data, 'UTC') : null]));

  const aCriar: { empresaId: string; funcionarioId: string; data: Date; falta: boolean; inconsistencia: string | null; origem: 'AUTOMATICO' }[] = [];
  const semControle: string[] = [];
  let diasUteis = 0;

  for (let data = primeiro; data <= ultimo; data = somaDias(data, 1)) {
    const dow = diaDaSemana(data);
    if (dow === 0 || dow === 6) continue; // sábado e domingo: não são dia útil
    diasUteis += 1;
  }

  for (const f of funcionarios) {
    const escala = new Map(escalas.filter((e) => e.funcionarioId === f.id).map((e) => [e.data, e.folga]));
    const semTrabalho: PeriodoSemTrabalho[] = [
      ...ferias.filter((x) => x.funcionarioId === f.id).map((x) => ({ de: dataNoFuso(x.inicio, 'UTC'), ate: dataNoFuso(x.fim, 'UTC'), motivo: 'FERIAS' as const })),
      ...suspensoes.filter((x) => x.funcionarioId === f.id).map((x) => ({ de: dataNoFuso(x.inicio, 'UTC'), ate: dataNoFuso(x.fim, 'UTC'), motivo: 'SUSPENSAO' as const })),
    ];
    const ctx: ContextoApuracao = {
      inicioDoControle: inicioDoControle.get(f.id) ?? null,
      escala,
      jornada: (() => {
        const j = f.jornadaTrabalhoId ? jornadas.get(f.jornadaTrabalhoId) : undefined;
        return j ? { ...j, dias: (j.dias as unknown as DiaJornada[]) ?? [] } : null;
      })(),
      semTrabalho,
      // Status AFASTADO/FERIAS sem período cadastrado que cubra os dias: não se
      // sabe desde quando — na dúvida, não se acusa.
      afastado: f.status === 'AFASTADO' || (f.status === 'FERIAS' && semTrabalho.length === 0),
      fonte: usaRelogio.has(f.id) ? 'RELOGIO' : 'NEXUS',
      relogioAte,
    };
    if (!ctx.inicioDoControle) { semControle.push(f.id); continue; }
    if (!marcarFaltas) continue;
    if (ctx.fonte === 'RELOGIO') {
      // Conta os dias que só ficaram de fora por falta de sincronização.
      const semRelogio = { ...ctx, fonte: 'NEXUS' as const };
      for (const d of diasDeFalta(f, comBatida, primeiro, ultimo, semRelogio)) if (!relogioAte || d > relogioAte) diasPendentesRelogio += 1;
    }
    for (const data of diasDeFalta(f, comBatida, primeiro, ultimo, ctx)) {
      aCriar.push({
        empresaId,
        funcionarioId: f.id,
        data: diaDoPonto(data),
        falta: true,
        inconsistencia: `Falta apurada no fechamento automático: dia de trabalho previsto (${obrigacaoDoDia(data, ctx)}) sem nenhuma batida (fonte do ponto: ${ctx.fonte === 'RELOGIO' ? 'relógio integrado' : 'ponto do NEXUS'}).`,
        origem: 'AUTOMATICO',
      });
    }
  }

  if (aCriar.length > 0) {
    // `skipDuplicates` protege contra dois fechamentos simultâneos (a chave
    // única funcionarioId+data transformaria o segundo em erro).
    await prisma.ponto.createMany({ data: aCriar, skipDuplicates: true });
  }

  // C-07: entrada sem saída em dia já encerrado vira inconsistência para o RH
  // (não é falta: a pessoa compareceu). Só marca o que ainda não tem anotação.
  const semSaida = await prisma.ponto.updateMany({
    where: { empresaId, data: { gte: inicioUtc, lt: fimUtc }, falta: false, entrada: { not: null }, saida: null, inconsistencia: null },
    data: { inconsistencia: 'Saída não registrada: o dia foi encerrado só com a entrada. Corrija a batida ou justifique.' },
  });

  return {
    faltasMarcadas: aCriar.length,
    faltas: aCriar.map((x) => ({ funcionarioId: x.funcionarioId, data: dataNoFuso(x.data, 'UTC') })),
    semControleDePonto: semControle.length,
    diasPendentesRelogio,
    faltaAutomatica: marcarFaltas,
    saidasNaoRegistradas: semSaida.count,
    funcionarios: funcionarios.length,
    diasUteis,
    de: primeiro,
    ate: ultimo,
    referencia: hoje,
  };
}