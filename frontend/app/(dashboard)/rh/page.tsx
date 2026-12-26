'use client';
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Users, Clock, Activity, FileWarning, Ban, Upload, ScrollText, Layers, Briefcase, Shield,
  AlertTriangle, Timer, UploadCloud, CheckCircle2, LogOut, Sparkles, ArrowRight,
  Filter, Search, Plus, X, Calendar, Building2, Fingerprint, BadgeCheck,
  ShieldCheck, FileText, ChevronRight, UserCheck, Printer, Check, Download,
  Wallet, Banknote, Receipt, TrendingUp, Lock, Trash2,
} from 'lucide-react';
import { CalendarClock } from 'lucide-react';
import EscalaBanco from '@/components/fases/rh/EscalaBanco';
import api, { getToken } from '@/lib/api';
// Upload REAL de documentos: lê o arquivo do disco e sobe para o bucket.
// O download é importado como `baixarArquivoBucket` porque a página JÁ tem
// uma `baixarDocumento(tipo, id)` local (advertências/suspensões) — importar
// com o mesmo nome a sombrearia e quebraria as chamadas das linhas 2010/2073.
import {
  TAMANHO_MAXIMO_BYTES,
  baixarDocumento as baixarArquivoBucket,
  excluirDocumento, enviarDocumentos, listarDocumentos,
  statusStorage, validarArquivo,
  type Documento,
} from '@/lib/uploadDocumento';
import ModuleHeader from '@/components/ModuleHeader';
// Respeita Moeda / Idioma / Formato de hora da aba Configuracoes.
import { formatBRL, formatClock, formatDate, formatDateTime, formatTime } from '@/lib/format';
import { t as traduzir, tMenu } from '@/lib/i18n';
// Ciclo 3 — Gestão de Tempo. Vive dentro do Espelho de Ponto (é de onde vêm os
// dados) e não é uma aba nova: o layout do RH não muda.
import GestaoTempoPainel from '@/components/rh/GestaoTempoPainel';

/** Cargos do login (definidos em Configurações → Usuários), só para exibir. */
const CARGOS_REFERENCIA = [{ valor: 'OPERADOR', rotulo: 'Operador' }, { valor: 'SUPERVISOR', rotulo: 'Supervisor' }, { valor: 'FINANCEIRO', rotulo: 'Financeiro / RH' }, { valor: 'GERENTE', rotulo: 'Gerente de filial' }, { valor: 'GESTOR', rotulo: 'Gestor' }];
const rotuloCargoLogin = (c?: string | null) => CARGOS_REFERENCIA.find((x) => x.valor === c)?.rotulo ?? 'Sem cargo';

type Aba = 'funcionarios' | 'presenca' | 'desempenho' | 'advertencias' | 'suspensoes' | 'desligamento' | 'folha' | 'espelho' | 'escala';

const ABAS: { key: Aba; label: string; icon: any }[] = [
  { key: 'funcionarios', label: 'Funcionários', icon: Users },
  { key: 'presenca', label: 'Presença', icon: Clock },
  { key: 'desempenho', label: 'Desempenho', icon: Activity },
  { key: 'advertencias', label: 'Advertências', icon: FileWarning },
  { key: 'suspensoes', label: 'Suspensões', icon: Ban },
  { key: 'desligamento', label: 'Desligamento', icon: LogOut },
  { key: 'folha', label: 'Folha de Pagamento', icon: Wallet },
  { key: 'espelho', label: 'Espelho de Ponto', icon: ScrollText },
  { key: 'escala', label: 'Escala e Banco de Horas', icon: CalendarClock },
];

const FUNC_VAZIO = {
  nome: '', cpf: '', email: '', telefone: '', dataNascimento: '', dataAdmissao: '',
  // Departamento e cargo são TEXTO LIVRE: o gestor escreve o que a empresa usa.
  // `departamentoId`/`cargoId` continuam guardando o vínculo quando o rótulo
  // escrito já existe — é o que o Radar e a listagem leem. O servidor resolve
  // os dois no mesmo lugar, então nada aqui precisa saber qual é o id.
  departamentoId: '', cargoId: '', departamentoTexto: '', cargoTexto: '',
  usuarioId: '', idExternoPonto: '', matricula: '',
  salario: '', tipoContrato: 'CLT', cargaHoraria: '', jornada: '',
  // Horários previstos da jornada, separados do texto livre `jornada`. Vazio é
  // "não cadastrado" — o Ponto usa 08:00/18:00 nesse caso, que é o padrão
  // anterior, e não chuta um horário para o funcionário.
  horarioEntradaPrevisto: '', horarioSaidaPrevisto: '', status: 'ATIVO',
  // Benefícios: VA e VR independentes, ambos desligados por padrão. "Não recebe"
  // é a resposta mais comum e precisa ser a que aparece sem nada digitado.
  valeAlimentacao: false, valorValeAlimentacao: '', valeRefeicao: false, valorValeRefeicao: '',
};

function iniciais(nome: string) {
  return (nome || '?').trim().split(/\s+/).slice(0, 2).map((p) => p[0]?.toUpperCase() ?? '').join('');
}

const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

/* ==========================================================================
   Desligamento (CLT) + Espelho de Ponto — tipos, constantes e utilitários.

   Os desligamentos vêm de `GET /rh/desligamentos` (tabela `Desligamento` do
   Prisma) e as batidas de `GET /rh/ponto` — ambos reais. Nenhuma linha de
   exemplo é gerada: um espelho de ponto é documento de trabalho, e dado
   fictício em documento de trabalho é pior que dado ausente.
   ========================================================================== */

type AvisoTipo = 'trabalhado' | 'indenizado' | 'dispensado';
type DesligStatus = 'PENDENTE' | 'ASSINADO' | 'HOMOLOGADO' | 'CANCELADO';
type CorDeslig = 'amber' | 'red' | 'zinc' | 'violet';
type StatusLinha = 'ok' | 'falta' | 'atraso' | 'domingo' | 'sem-registro';

type Verbas = {
  /** Valor em REAIS do saldo de dias (nunca a contagem de dias). */
  saldo: number;
  decimo: number;
  /** Férias vencidas + proporcionais, como gravado pelo servidor. */
  ferias: number;
  /** Férias proporcionais, para exibir separado das vencidas. */
  feriasProporc: number;
  terco: number;
  avisoPrevio: number;
  /** Multa do FGTS gravada (`null` em registros anteriores ao cálculo). */
  fgtsMulta: number | null;
  /** true = saldo do extrato informado; false = estimativa pelo histórico. */
  fgtsApurado: boolean;
  total: number;
};

type Desligamento = {
  id: string;
  funcionarioId: string;
  data: string;
  tipo: string;
  tipoLabel: string;
  art: string;
  cor: CorDeslig;
  motivo: string;
  alineas: string[];
  aviso: AvisoTipo;
  saldoDias: number;
  obs: string;
  docs: string[];
  status: DesligStatus;
  verbas: Verbas;
  /** Quando o dossie completo foi gerado (null = ainda nao). */
  dossieGeradoEm: string | null;
  /** FGTS da rescisão calculado pelo servidor (null = registro antigo). */
  fgts: { fgtsMes: number; multa: number; percentualMulta: number; totalGuia: number; depositosContrato: number; origemSaldo: 'EXTRATO' | 'ESTIMADO' } | null;
  /** Nome do PDF do termo ja gerado no servidor (null = ainda nao gerado). */
  documentoNome: string | null;
  /** Quantos atos disciplinares existem de verdade (timeline do fluxo). */
  advertencias: number;
  suspensoes: number;
  criadoEm: string;
};

/**
 * Minutos de jornada no formato hh:mm.
 *
 * `formatClock` do lib/format recebe uma Data (é o relógio do PDV); para
 * duração em minutos do espelho, converter na hora — usar `toLocaleTimeString`
 * com um número daria sempre 00:00.
 */
function horasMin(min: number): string {
  if (!min) return '—';
  const m = Math.round(min);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** Rótulo e cor de cada status de linha do espelho, espelhando o backend. */
const ROTULO_STATUS_LINHA: Record<StatusLinha, string> = {
  ok: 'Presente',
  falta: 'Falta',
  atraso: 'Atraso',
  domingo: '—',
  'sem-registro': 'Sem registro',
};

const STATUS_LINHA_COR: Record<StatusLinha, React.CSSProperties> = {
  ok: {
    background: 'color-mix(in srgb, var(--nx-green) 14%, transparent)',
    color: 'var(--nx-green)',
    border: '1px solid color-mix(in srgb, var(--nx-green) 32%, transparent)',
  },
  falta: {
    background: 'color-mix(in srgb, var(--nx-red) 14%, transparent)',
    color: 'var(--nx-red)',
    border: '1px solid color-mix(in srgb, var(--nx-red) 32%, transparent)',
  },
  atraso: {
    background: 'color-mix(in srgb, var(--nx-amber) 14%, transparent)',
    color: 'var(--nx-amber)',
    border: '1px solid color-mix(in srgb, var(--nx-amber) 32%, transparent)',
  },
  domingo: {
    background: 'color-mix(in srgb, var(--nx-ink-3) 12%, transparent)',
    color: 'var(--nx-ink-2)',
    border: '1px solid var(--nx-border)',
  },
  'sem-registro': {
    background: 'color-mix(in srgb, var(--nx-ink-3) 12%, transparent)',
    color: 'var(--nx-ink-2)',
    border: '1px solid var(--nx-border)',
  },
};

type LinhaPonto = {
  dia: number;
  dow: string;
  status: StatusLinha;
  entrada: string;
  saidaIntervalo: string;
  retornoIntervalo: string;
  saida: string;
  min: number;
  extraMin: number;
};

/**
 * Converte o registro do banco (`Desligamento` do Prisma) no formato que a
 * tela usa. As VERBAS vêm prontas do servidor, calculadas a partir do salário
 * persistido — a tela não recalcula nem inventa valor, e `demo` deixa de
 * existir: registro agora é sempre real (a rota devolve 404/409 em vez de
 * fabricar).
 */
/**
 * Etapa real do fluxo disciplinar, a partir do HISTÓRICO do funcionário.
 *
 * Antes era `HOMOLOGADO ? 4 : ASSINADO ? 3 : 2`: a timeline acendia 4/4
 * apenas porque o status era HOMOLOGADO, sem olhar se a pessoa passou por
 * advertência ou suspensão — e nada impedia pular direto para HOMOLOGADO.
 * Agora cada etapa depende de existir ato correspondente no banco.
 */
function etapaFluxoReal(d: Desligamento): { etapa: number; rotulo: string } {
  if (d.status === 'CANCELADO') return { etapa: 0, rotulo: 'Cancelado' };
  const temAdvertencia = d.advertencias > 0;
  const temSuspensao = d.suspensoes > 0;
  // 1 = advertência, 2 = suspensão, 3 = justa causa/desligamento, 4 = homologado
  let etapa = 1;
  if (temSuspensao) etapa = 2;
  if (temAdvertencia || temSuspensao) etapa = Math.max(etapa, 2);
  if (d.status === 'HOMOLOGADO') etapa = 4;
  else if (d.status === 'ASSINADO') etapa = 3;
  else etapa = temAdvertencia || temSuspensao ? 2 : 1;
  const rotulo =
    etapa === 4 ? 'Homologado'
    : etapa === 3 ? 'Assinado'
    : etapa === 2 ? 'Em processo disciplinar'
    : 'Advertência registrada';
  return { etapa, rotulo };
}

function normalizarDesligamento(d: any): Desligamento {
  const tipo = TIPOS_DESLIG.find((t) => t.value === d.tipo);
  const num = (v: any) => Number(v ?? 0);
  return {
    id: String(d.id),
    funcionarioId: String(d.funcionarioId),
    data: d.data ? String(d.data).slice(0, 10) : '',
    tipo: String(d.tipo ?? ''),
    tipoLabel: String(d.tipoLabel ?? tipo?.label ?? ''),
    art: String(d.art ?? tipo?.art ?? ''),
    cor: tipo?.cor ?? 'zinc',
    motivo: String(d.motivo ?? ''),
    alineas: Array.isArray(d.alineas) ? d.alineas : [],
    aviso: (d.aviso === 'dispensado' || d.aviso === 'trabalhado' ? d.aviso : 'indenizado') as AvisoTipo,
    saldoDias: num(d.saldoDias),
    obs: String(d.observacoes ?? ''),
    docs: Array.isArray(d.documentos) ? d.documentos : [],
    status: (d.status === 'ASSINADO' || d.status === 'HOMOLOGADO' ? d.status : 'PENDENTE') as DesligStatus,
    verbas: {
      // `saldo` é o VALOR em reais do saldo de dias (salário ÷ 30 × dias),
      // gravado pelo servidor em `verbasSaldo`. Antes aqui vinha
      // `num(d.saldoDias)` — a contagem de dias — e o termo imprimia
      // "R$ 10,00" para 10 dias de saldo, que valem R$ 1.000 num salário de
      // R$ 3.000.
      saldo: num(d.verbasSaldo),
      decimo: num(d.verbas13),
      // O banco guarda `verbasFerias` = vencidas + proporcionais; o
      // proporcional vem separado em `verbasFeriasProporc`.
      ferias: num(d.verbasFerias),
      feriasProporc: num(d.verbasFeriasProporc),
      terco: num(d.verbasTerco),
      avisoPrevio: num(d.verbasAviso),
      // `null` = registro gravado antes do cálculo do FGTS (não é zero).
      fgtsMulta: d.multaFgts === null || d.multaFgts === undefined ? null : num(d.multaFgts),
      fgtsApurado: d.fgtsApurado === true,
      total: num(d.verbasTotal),
    },
    // Rótulo da etapa do fluxo disciplinar calculado a partir do HISTÓRICO
    // real do funcionário (quantas advertências e suspensões existem), e não
    // só do status. Ver `etapaFluxoReal`.
    dossieGeradoEm: d.dossieGeradoEm ? String(d.dossieGeradoEm) : null,
    // Detalhe do FGTS calculado pelo servidor (FGTS do mês, multa, guia).
    fgts: d.fgts && d.saldoFgts !== null && d.saldoFgts !== undefined ? d.fgts : null,
    documentoNome: d.documentoNome ? String(d.documentoNome) : null,
    advertencias: 0,
    suspensoes: 0,
    criadoEm: d.createdAt ? String(d.createdAt) : new Date().toISOString(),
  };
}

const TIPOS_DESLIG: { value: string; label: string; art: string; cor: CorDeslig }[] = [
  { value: 'sem-justa-causa', label: 'Sem justa causa', art: 'ART. 487 CLT', cor: 'amber' },
  { value: 'justa-causa', label: 'Justa causa', art: 'ART. 482 CLT', cor: 'red' },
  { value: 'pedido', label: 'Pedido de demissão', art: 'ART. 487 §2º', cor: 'zinc' },
  { value: 'acordo', label: 'Acordo / Consolidação', art: 'ART. 428 CLT', cor: 'violet' },
];

/** Alíneas do Art. 482 CLT — base do processo disciplinar. */
const ALINEAS: { id: string; label: string; desc: string }[] = [
  { id: 'a', label: 'Ato de improbidade', desc: 'CLT Art. 482, I' },
  { id: 'b', label: 'Insubordinação / desrespeito', desc: 'CLT Art. 482, II' },
  { id: 'c', label: 'Falta de pontualidade reiterada', desc: 'CLT Art. 482, III' },
  { id: 'd', label: 'Tarefas não cumpridas', desc: 'CLT Art. 482, IV' },
  { id: 'e', label: 'Violação de sigilo / confidencialidade', desc: 'CLT Art. 482, V' },
  { id: 'f', label: 'Alteração brusca de comportamento', desc: 'CLT Art. 482, VI' },
  { id: 'g', label: 'Ofensa moral a colegas ou superiores', desc: 'CLT Art. 482, VII' },
  { id: 'h', label: 'Falta injustificada / absenteísmo', desc: 'CLT Art. 482 c/p 3ª CLT' },
  { id: 'i', label: 'Uso indevido de recursos da empresa', desc: 'CLT Art. 482, VIII' },
  { id: 'j', label: 'Negligência no desempenho das funções', desc: 'CLT Art. 482, IX' },
  { id: 'k', label: 'Falsificação de registros', desc: 'CLT Art. 483' },
  { id: 'l', label: 'Conduta incompatível com o ambiente de trabalho', desc: 'CLT Art. 482, X' },
  { id: 'm', label: 'Descumprimento de procedimento interno', desc: 'Acordo / convenção coletiva' },
];

/** Fluxo disciplinar validado: cada etapa só faz sentido depois da anterior. */
const FLUXO_DISCIPLINAR: { titulo: string; desc: string; cor: string }[] = [
  { titulo: 'Advertência', desc: 'Ato leve · verbal ou escrito', cor: 'var(--nx-accent)' },
  { titulo: 'Suspensão', desc: 'Art. 474 CLT · máx. 30 dias', cor: 'var(--nx-amber)' },
  { titulo: 'Justa Causa', desc: 'Escalonamento após advertências', cor: 'var(--nx-red)' },
  { titulo: 'Desligamento', desc: 'Homologação e verbas', cor: 'var(--nx-green)' },
];

const GRADIENTES = [
  'linear-gradient(135deg,#8B5CF6,#4F46E5)',
  'linear-gradient(135deg,#D946EF,#EC4899)',
  'linear-gradient(135deg,#F59E0B,#EA580C)',
  'linear-gradient(135deg,#10B981,#14B8A6)',
  'linear-gradient(135deg,#3B82F6,#06B6D4)',
];

/**
 * Cores das etiquetas de tipo de desligamento.
 *
 * O tipo é `React.CSSProperties` e não `string` porque o React exige um
 * OBJETO no prop `style`. Antes These mapas guardavam uma string CSS completa
 * (`"background:...;color:..."`) e iam direto em `style={...}` — o React lançava
 * em runtime: 'The `style` prop expects a mapping from style properties to values, not a
 * string'. O `as any` no JSX mascarava o erro do compilador.
 */
const TAG_COR: Record<CorDeslig, React.CSSProperties> = {
  amber: {
    background: 'color-mix(in srgb, var(--nx-amber) 14%, transparent)',
    color: 'var(--nx-amber)',
    border: '1px solid color-mix(in srgb, var(--nx-amber) 32%, transparent)',
  },
  red: {
    background: 'color-mix(in srgb, var(--nx-red) 14%, transparent)',
    color: 'var(--nx-red)',
    border: '1px solid color-mix(in srgb, var(--nx-red) 32%, transparent)',
  },
  zinc: {
    background: 'var(--nx-surface-2)',
    color: 'var(--nx-ink-2)',
    border: '1px solid var(--nx-border)',
  },
  violet: {
    background: 'color-mix(in srgb, var(--nx-accent) 14%, transparent)',
    color: 'var(--nx-accent-ink)',
    border: '1px solid color-mix(in srgb, var(--nx-accent) 32%, transparent)',
  },
};

/**
 * Cores dos status de desligamento. Objeto (e não string) pelo mesmo motivo
 * de `TAG_COR`: o prop `style` do React só aceita mapeamento.
 */
const STATUS_COR: Record<DesligStatus, React.CSSProperties> = {
  PENDENTE: {
    background: 'color-mix(in srgb, var(--nx-amber) 14%, transparent)',
    color: 'var(--nx-amber)',
    border: '1px solid color-mix(in srgb, var(--nx-amber) 32%, transparent)',
  },
  ASSINADO: {
    background: 'color-mix(in srgb, var(--nx-accent) 14%, transparent)',
    color: 'var(--nx-accent-ink)',
    border: '1px solid color-mix(in srgb, var(--nx-accent) 32%, transparent)',
  },
  HOMOLOGADO: {
    background: 'color-mix(in srgb, var(--nx-green) 14%, transparent)',
    color: 'var(--nx-green)',
    border: '1px solid color-mix(in srgb, var(--nx-green) 32%, transparent)',
  },
  CANCELADO: {
    background: 'var(--nx-surface-2)',
    color: 'var(--nx-ink-2)',
    border: '1px solid var(--nx-border)',
  },
};

const ROTULO_LINHA: Record<StatusLinha, string> = {
  ok: 'Normal',
  falta: 'Falta',
  atraso: 'Atraso',
  domingo: 'DSR',
  'sem-registro': 'Sem registro',
};

const ROTULO_AVISO: Record<AvisoTipo, string> = {
  trabalhado: 'Cumprido (7 dias)',
  indenizado: 'Indenizado',
  dispensado: 'Dispensado',
};

/**
 * Etapas do fluxo disciplinar mostradas no Kanban da aba Desligamento.
 *
 * A ordem acompanha a progressão real do processo. Rótulo e descrição passam por
 * `traduzir` para os três idiomas; a etapa ACESA é calculada por
 * `etapaFluxoReal`, que olha o histórico do funcionário (quantas advertências e
 * suspensões existem) e não apenas o status do desligamento.
 */
const ETAPAS_FLUXO: { key: string; chave: string; rotulo: string; descChave: string; desc: string }[] = [
  { key: 'advertencia', chave: 'etapa_advertencia', rotulo: 'Advertência', descChave: 'etapa_advertencia_desc', desc: 'Ato disciplinar registrado' },
  { key: 'suspensao', chave: 'etapa_suspensao', rotulo: 'Suspensão', descChave: 'etapa_suspensao_desc', desc: 'Afastamento temporário' },
  { key: 'justa_causa', chave: 'etapa_justa_causa', rotulo: 'Justa causa', descChave: 'etapa_justa_causa_desc', desc: 'Encerramento do contrato' },
  { key: 'desligamento', chave: 'etapa_desligamento', rotulo: 'Desligamento', descChave: 'etapa_desligamento_desc', desc: 'Homologação e verbas' },
];

const CORES_AVATAR = ['violet', 'fuchsia', 'amber', 'emerald', 'blue'] as const;

/**
 * Gradiente estável do avatar a partir do nome.
 *
 * Deriva do próprio nome (e não de um índice fixo na lista) para que o mesmo
 * funcionário tenha sempre a mesma cor, independentemente de quantos existem.
 */
/** Mesma paleta do avatar, mas no formato de gradiente Tailwind. */
function gradienteAvatar(id?: string): string {
  const mapa: Record<string, string> = {
    violet: 'from-violet-500 to-indigo-600',
    fuchsia: 'from-fuchsia-500 to-pink-500',
    amber: 'from-amber-500 to-orange-500',
    emerald: 'from-emerald-400 to-teal-500',
    blue: 'from-blue-500 to-cyan-500',
  };
  return mapa[id ? avatarCor(id) : 'violet'];
}

function avatarCor(nome?: string): string {
  if (!nome) return 'violet';
  let h = 0;
  for (let i = 0; i < nome.length; i++) h = (h * 31 + nome.charCodeAt(i)) >>> 0;
  return CORES_AVATAR[h % CORES_AVATAR.length];
}

const FORM_DESLIG_VAZIO = {
  funcionarioId: '',
  data: new Date().toISOString().slice(0, 10),
  tipo: 'sem-justa-causa',
  motivo: '',
  alineas: [] as string[],
  aviso: 'indenizado' as AvisoTipo,
  saldoDias: '',
  /** Saldo do FGTS para fins rescisórios (extrato da Caixa). Vazio = estimar. */
  saldoFgts: '',
  obs: '',
  docs: [] as string[],
  status: 'PENDENTE' as DesligStatus,
};

function brl(v: number) {
  return formatBRL(v);
}

/**
 * Chave de dia de um registro de ponto, no MESMO fuso em que o banco grava.
 *
 * `Ponto.data` é `@db.Date`: o Postgres guarda a data pura (2026-09-30 vira
 * `2026-09-30T00:00:00.000Z`, sem hora) e o Prisma devolve essa string ISO.
 *
 * Duas formas de ler, e as duas ERRAM em direções opostas:
 *   • `String(b.data).slice(0,10)` → "2026-09-30" (corta em UTC, correto para
 *     o valor que o banco gravou);
 *   • `new Date(b.data).getDate()` → dia 29 em São Paulo, porque 00:00 UTC é
 *     21:00 do dia ANTERIOR no horário de Brasília. Era este que o `isoDia`
 *     usava: um dia de ponto aparecia na linha de cima.
 *
 * Por isso a comparação é feita sobre a string, e o lado esquerdo (o dia do
 * calendário, montado com `new Date(ano, mes, dia)`, que é data local) é
 * convertido para o mesmo formato ISO antes.
 */
function isoDia(v: string | Date) {
  if (typeof v === 'string') return v.slice(0, 10);
  const d = v;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Dia do calendário (data local) no mesmo formato ISO usado por `isoDia`. */
function isoDiaLocal(ano: number, mes1a12: number, dia: number) {
  return `${ano}-${String(mes1a12).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
}

/** Hora de uma batida, no formato escolhido em Configurações (12h/24h). */
function hhmm(v: any) {
  if (!v) return '—';
  return formatTime(v);
}

function minutosEntre(inicio: any, fim: any) {
  if (!inicio || !fim) return 0;
  const a = new Date(inicio).getTime();
  const b = new Date(fim).getTime();
  if (Number.isNaN(a) || Number.isNaN(b) || b <= a) return 0;
  return Math.round((b - a) / 60000);
}

/**
 * Jornada diária alvo, em minutos trabalhados (desconta o intervalo da faixa).
 *
 * Prioridade dos dados: os horários previstos separados
 * (`horarioEntradaPrevisto`/`horarioSaidaPrevisto`) vêm primeiro, porque são
 * campos próprios e já vêm subtraindo o intervalo. O texto livre `jornada`
 * ("08:00-17:00") continua sendo lido depois, para os cadastros que só têm ele —
 * e por último a `cargaHoraria`.
 */
function jornadaMinutos(func?: { horarioEntradaPrevisto?: string | null; horarioSaidaPrevisto?: string | null; jornada?: string | null; cargaHoraria?: string | null } | null) {
  const hhmmMin = (v: unknown): number | null => {
    const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(v ?? '').trim());
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  };
  const entrada = hhmmMin(func?.horarioEntradaPrevisto);
  const saida = hhmmMin(func?.horarioSaidaPrevisto);
  if (entrada !== null && saida !== null && saida > entrada) {
    return Math.min(saida - entrada, 12 * 60);
  }
  const texto = `${func?.jornada ?? ''} ${func?.cargaHoraria ?? ''}`.toLowerCase();
  const cargaHoras = texto.match(/(\d{1,2})\s*h(?:oras?)?/);
  if (cargaHoras) return Math.min(Number(cargaHoras[1]) * 60, 12 * 60);
  const faixa = texto.match(/(\d{1,2}):(\d{2})\s*(?:-|até|ate|to)\s*(\d{1,2}):(\d{2})/);
  if (faixa) {
    const span = (Number(faixa[3]) * 60 + Number(faixa[4])) - (Number(faixa[1]) * 60 + Number(faixa[2]));
    // Faixa de 10h significa 8h trabalhadas (2h de intervalo).
    return Math.max(60, span > 9 * 60 ? span - 120 : span);
  }
  return 8 * 60;
}

/**
 * Linhas do espelho do mês — SOMENTE a partir das batidas REAIS de
 * GET /rh/ponto.
 *
 * ANTES: dias sem registro viravam linhas de demonstração geradas por um LCG
 * (`pseudoRandom`), com entrada 08:xx / saída 17:00, e 5,5% de chance de virar
 * "falta". Essas linhas entravam no filtro de faltas/atrasos e em `totaisPonto`
 * junto com as reais — quem usasse o espelho para desconto de falta estava
 * descontando número sorteado. Um LCG não é "ilustração de layout": é um
 * registro de ponto falso, e a tela de RH é documento de trabalho.
 *
 * AGORA: o que não tem batida não vira linha. Um dia sem registro aparece como
 * "sem registro" (cinza), que é a informação verdadeira. A soma de horas e a
 * contagem de faltas passam a refletir só o que existe no banco.
 */
function gerarLinhasPonto(mes: string, batidas: any[], funcId: string, minAlvo: number): LinhaPonto[] {
  const [ano, mesNum] = mes.split('-').map(Number);
  if (!ano || !mesNum) return [];
  const totalDias = new Date(ano, mesNum, 0).getDate();
  const dow = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

  const porDia = new Map<string, any>();
  for (const b of batidas) {
    if (b.funcionarioId !== funcId) continue;
    porDia.set(isoDia(b.data), b);
  }

  const linhas: LinhaPonto[] = [];

  for (let dia = 1; dia <= totalDias; dia++) {
    const data = new Date(ano, mesNum - 1, dia);
    const base: LinhaPonto = {
      dia, dow: dow[data.getDay()], status: 'sem-registro',
      entrada: '—', saidaIntervalo: '—', retornoIntervalo: '—', saida: '—',
      min: 0, extraMin: 0,
    };

    // O registro do dia é consultado ANTES da checagem de domingo.
    //
    // Antes o domingo era descartado aqui, com `continue`, e a batida nunca era
    // procurada: quem trabalhava num domingo — ou registrava a marcação num dia
    // de fim de semana — tinha o dado gravado no banco e via "domingo" no
    // espelho, sem uma hora sequer. O dia da semana só define o RÓTULO de um
    // dia sem registro; havendo batida real, ela manda.
    const reg = porDia.get(isoDiaLocal(ano, mesNum, dia));

    if (data.getDay() === 0 && !reg) {
      linhas.push({ ...base, status: 'domingo' });
      continue;
    }

    if (!reg) {
      // Sem batida real: fica "sem registro". Não gera horário, não conta
      // falta e não soma hora — apenas informa que o dia não tem dado.
      linhas.push(base);
      continue;
    }

    // Jornada aberta (entrada sem saída) não é dia trabalhado: sem a saída não
    // há quanto tempo a pessoa ficou. Some 0 e não vira crédito de hora extra.
    const jornadaFechada = Boolean(reg.entrada && reg.saida);
    // O intervalo é o REGISTRADO, não uma constante.
    //
    // Antes descontavam 60 minutos fixos, o que errava duas vezes: um almoço de
    // 2h desconta 1h e credita 1h de hora extra, e um intervalo de 20min
    // desconta 1h. Pior, o sistema passou a gravar `saidaIntervalo` e
    // `retornoIntervalo` e este cálculo os ignorava. Sem intervalo registrado não
    // se inventa pausa nenhuma: a jornada fica bruta, que é o que o relógio
    // mostra — e a meta (`minAlvo`) também é bruta, então as duas bases ficam
    // iguais e a hora extra não é creditada por um almoço não registrado.
    const pausa = reg.saidaIntervalo && reg.retornoIntervalo
      ? minutosEntre(reg.saidaIntervalo, reg.retornoIntervalo)
      : 0;
    const min = reg.falta || !jornadaFechada ? 0 : Math.max(0, minutosEntre(reg.entrada, reg.saida) - pausa);
    linhas.push({
      ...base,
      status: reg.falta ? 'falta' : !jornadaFechada ? 'sem-registro' : (reg.atrasoMinutos ?? 0) > 0 ? 'atraso' : 'ok',
      entrada: hhmm(reg.entrada),
      saidaIntervalo: hhmm(reg.saidaIntervalo),
      retornoIntervalo: hhmm(reg.retornoIntervalo),
      saida: hhmm(reg.saida),
      min,
      extraMin: Math.max(0, min - minAlvo),
    });
  }
  return linhas;
}

/**
 * Totais do espelho — contam SOMENTE o que existe no banco.
 *
 * `sem-registro` e `domingo` saem da contagem: um dia sem batida não é falta
 * (falta é um registro com `falta: true`), é ausência de dado. Somar "sem
 * registro" como falta faria o espelho acusar falta em todos os dias que
 * simplesmente não tiveram marcação.
 */
function totaisPonto(linhas: LinhaPonto[]) {
  let min = 0; let faltas = 0; let atrasos = 0; let extraMin = 0; let dias = 0; let semRegistro = 0;
  for (const l of linhas) {
    if (l.status === 'domingo') continue;
    if (l.status === 'sem-registro') { semRegistro++; continue; }
    dias++;
    if (l.status === 'falta') { faltas++; continue; }
    min += l.min;
    if (l.status === 'atraso') atrasos++;
    extraMin += l.extraMin;
  }
  return { min, faltas, atrasos, extraMin, dias, semRegistro, horas: Math.floor(min / 60), restoMin: min % 60 };
}


const RH_THEME_CSS = `
  .rh-theme-scope { color: var(--nx-ink); }

  .rh-theme-scope .admin-panel,
  .rh-theme-scope .rh-card,
  .rh-theme-scope .rh3-card,
  .rh-theme-scope .rh3-stat,
  .rh-theme-scope .rh3-tablecard,
  .rh-theme-scope .rh3-step,
  .rh-theme-scope .rh3-modal,
  .rh-theme-scope .rh3-drop,
  .rh-theme-scope .rh3-verbas {
    background: var(--nx-surface);
    border-color: var(--nx-border);
    color: var(--nx-ink);
  }

  .rh-theme-scope .admin-form input,
  .rh-theme-scope .admin-form select,
  .rh-theme-scope .admin-form textarea,
  .rh-theme-scope .admin-inline input,
  .rh-theme-scope .admin-inline select,
  .rh-theme-scope .rh-toolbar input.rh-search,
  .rh-theme-scope .rh-toolbar select,
  .rh-theme-scope .rh3-input,
  .rh-theme-scope .rh3-search {
    background: var(--nx-surface-3);
    border-color: var(--nx-border);
    color: var(--nx-ink);
  }

  .rh-theme-scope .admin-form label,
  .rh-theme-scope .admin-inline label,
  .rh-theme-scope .rh3-field > span,
  .rh-theme-scope .rh3-kpi-lbl,
  .rh-theme-scope .rh3-step p,
  .rh-theme-scope .rh3-assinatura,
  .rh-theme-scope .rh3-iconbtn,
  .rh-theme-scope .rh-hint,
  .rh-theme-scope .rh-sub,
  .rh-theme-scope .rh-subtitulo,
  .rh-theme-scope .rh-topbar-sub,
  .rh-theme-scope .rh-bar-val,
  .rh-theme-scope .rh-cal-dow,
  .rh-theme-scope .rh-batida-seq,
  .rh-theme-scope .rh3-arrow {
    color: var(--nx-ink-3);
  }

  .rh-theme-scope .rh3-input::placeholder,
  .rh-theme-scope .rh3-search::placeholder,
  .rh-theme-scope .rh-search::placeholder,
  .rh-theme-scope .admin-form input::placeholder,
  .rh-theme-scope .admin-form textarea::placeholder {
    color: var(--nx-ink-3);
  }

  .rh-theme-scope .rh3-input:focus,
  .rh-theme-scope .rh3-search:focus,
  .rh-theme-scope .rh-search:focus,
  .rh-theme-scope .admin-form input:focus,
  .rh-theme-scope .admin-form select:focus,
  .rh-theme-scope .admin-form textarea:focus {
    outline: none;
    border-color: var(--nx-accent);
  }

  .rh-theme-scope .rh3-tab {
    background: var(--nx-surface);
    border-color: var(--nx-border);
    color: var(--nx-ink-2);
  }
  .rh-theme-scope .rh3-tab:hover,
  .rh-theme-scope .rh3-iconbtn:hover,
  .rh-theme-scope .rh3-btn-ghost:hover,
  .rh-theme-scope .rh3-pill:hover {
    background: var(--nx-surface-2);
    border-color: var(--nx-border-strong);
    color: var(--nx-ink);
  }
  .rh-theme-scope .rh3-tab.on,
  .rh-theme-scope .rh3-chip.on,
  .rh-theme-scope .rh3-pill.on,
  .rh-theme-scope .rh-chip.on {
    background: var(--nx-accent);
    border-color: var(--nx-accent);
    color: var(--nx-ink);
    box-shadow: 0 0 20px var(--nx-glow-top);
  }

  .rh-theme-scope .rh-btn-primary,
  .rh-theme-scope .rh3-btn-primary,
  .rh-theme-scope .rh3-btn-white {
    background: var(--nx-accent);
    border-color: var(--nx-accent);
    color: var(--nx-ink);
    box-shadow: 0 0 20px var(--nx-glow-top);
  }
  .rh-theme-scope .rh-btn-primary:hover,
  .rh-theme-scope .rh3-btn-primary:hover,
  .rh-theme-scope .rh3-btn-white:hover {
    background: var(--nx-accent-2);
    border-color: var(--nx-accent-2);
  }
  .rh-theme-scope .rh3-btn-ghost,
  .rh-theme-scope .rh3-iconbtn {
    background: var(--nx-surface-2);
    border-color: var(--nx-border);
    color: var(--nx-ink-2);
  }

  .rh-theme-scope .rh-pill,
  .rh-theme-scope .rh-chip,
  .rh-theme-scope .rh3-pill,
  .rh-theme-scope .rh3-chip,
  .rh-theme-scope .rh3-doc {
    background: var(--nx-surface-2);
    border-color: var(--nx-border);
    color: var(--nx-ink-2);
  }
  .rh-theme-scope .rh-bb-violet,
  .rh-theme-scope .rh-ia-texto {
    background: color-mix(in srgb, var(--nx-accent) 10%, var(--nx-surface));
    border-color: color-mix(in srgb, var(--nx-accent) 30%, var(--nx-border));
    color: var(--nx-accent-ink);
  }
  .rh-theme-scope .rh-doc-btn {
    background: color-mix(in srgb, var(--nx-accent) 12%, transparent);
    border-color: color-mix(in srgb, var(--nx-accent) 34%, var(--nx-border));
    color: var(--nx-accent-ink);
  }
  .rh-theme-scope .rh-doc-btn:hover {
    background: color-mix(in srgb, var(--nx-accent) 20%, transparent);
  }
  .rh-theme-scope .rh-bb-neutral {
    background: var(--nx-surface);
    border-color: var(--nx-border);
    color: var(--nx-ink-2);
  }
  .rh-theme-scope .rh-bb-live,
  .rh-theme-scope .rh-badge.ok,
  .rh-theme-scope .rh-pill.ok,
  .rh-theme-scope .rh-doc-ok {
    background: color-mix(in srgb, var(--nx-green) 12%, transparent);
    border-color: color-mix(in srgb, var(--nx-green) 30%, var(--nx-border));
    color: var(--nx-green);
  }
  .rh-theme-scope .rh-badge.warn,
  .rh-theme-scope .rh-pill.warn {
    background: color-mix(in srgb, var(--nx-amber) 12%, transparent);
    border-color: color-mix(in srgb, var(--nx-amber) 30%, var(--nx-border));
    color: var(--nx-amber);
  }
  .rh-theme-scope .rh-pill.danger {
    background: color-mix(in srgb, var(--nx-red) 12%, transparent);
    border-color: color-mix(in srgb, var(--nx-red) 30%, var(--nx-border));
    color: var(--nx-red);
  }

  .rh-theme-scope .rh3-table th {
    background: var(--nx-surface-2);
    color: var(--nx-ink-3);
    border-color: var(--nx-border);
  }
  .rh-theme-scope .rh3-table td {
    background: transparent;
    color: var(--nx-ink-2);
    border-color: var(--nx-border);
  }
  .rh-theme-scope .rh3-tl-dot,
  .rh-theme-scope .rh3-tl-line { background: var(--nx-border-strong); }
  .rh-theme-scope .rh3-tl-dot.on { background: var(--nx-accent); box-shadow: 0 0 10px var(--nx-glow-top); }
  .rh-theme-scope .rh3-st-ok,
  .rh-theme-scope .rh-batida-seq.ok { color: var(--nx-green); }
  .rh-theme-scope .rh3-st-falta,
  .rh-theme-scope .rh-batida-seq.falta { color: var(--nx-red); }
  .rh-theme-scope .rh3-st-atraso,
  .rh-theme-scope .rh-batida-seq.atraso { color: var(--nx-amber); }
  .rh-theme-scope .rh3-st-domingo,
  .rh-theme-scope .rh3-st-vazio { color: var(--nx-ink-3); }

  .rh-theme-scope .rh3-check {
    background: var(--nx-surface-3);
    border-color: var(--nx-border);
  }
  .rh-theme-scope .rh3-check.on { border-color: var(--nx-accent); }
  .rh-theme-scope .rh3-check b { color: var(--nx-ink); }
  .rh-theme-scope .rh3-check em { color: var(--nx-ink-3); }
  .rh-theme-scope .rh3-verbas {
    background: var(--nx-surface-2);
    border-color: var(--nx-border);
  }
  .rh-theme-scope .rh3-verbas-total { border-color: var(--nx-border); }
  .rh-theme-scope .rh3-warn {
    background: color-mix(in srgb, var(--nx-amber) 12%, transparent);
    border: 1px solid color-mix(in srgb, var(--nx-amber) 32%, var(--nx-border));
    color: var(--nx-amber);
  }
  .rh-theme-scope .rh3-assinatura { border-color: var(--nx-border-strong); }
  .rh-theme-scope .rh3-drop { box-shadow: 0 16px 44px var(--nx-shadow-pop); }
  .rh-theme-scope .rh-batida-linha,
  .rh-theme-scope .rh-conn-list li {
    background: var(--nx-surface-2);
    border-color: var(--nx-border);
  }
  .rh-theme-scope .rh-batida-nome,
  .rh-theme-scope .rh-bar-label,
  .rh-theme-scope .rh-clock,
  .rh-theme-scope .rh-card-info strong,
  .rh-theme-scope .rh-conn-list li strong { color: var(--nx-ink); }
  .rh-theme-scope .rh-cal-dia { color: var(--nx-ink-2); }
  .rh-theme-scope .rh-cal-dia.hoje { background: var(--nx-accent); color: var(--nx-ink); }
  .rh-theme-scope .rh-bar-track { background: var(--nx-surface-3); }
  .rh-theme-scope .rh-bar-fill.roxo { background: linear-gradient(90deg, var(--nx-accent), var(--nx-accent-2)); }
  .rh-theme-scope .rh-bar-fill.verde { background: linear-gradient(90deg, var(--nx-green), color-mix(in srgb, var(--nx-green) 65%, white)); }
  .rh-theme-scope .rh-dot.ok { background: var(--nx-green); }
  .rh-theme-scope .rh-dot.off { background: var(--nx-ink-3); }

  .rh-theme-scope [class*="text-emerald-"] { color: var(--nx-green) !important; }
  .rh-theme-scope [class*="text-amber-"] { color: var(--nx-amber) !important; }
  .rh-theme-scope [class*="text-red-"] { color: var(--nx-red) !important; }
  .rh-theme-scope [class*="text-violet-"] { color: var(--nx-accent-ink) !important; }
  .rh-theme-scope [class*="bg-emerald-500/"],
  .rh-theme-scope [class*="bg-emerald-400/"] { background-color: color-mix(in srgb, var(--nx-green) 13%, transparent) !important; }
  .rh-theme-scope [class*="bg-amber-500/"],
  .rh-theme-scope [class*="bg-amber-400/"] { background-color: color-mix(in srgb, var(--nx-amber) 13%, transparent) !important; }
  .rh-theme-scope [class*="bg-red-500/"],
  .rh-theme-scope [class*="bg-red-400/"] { background-color: color-mix(in srgb, var(--nx-red) 13%, transparent) !important; }
  .rh-theme-scope [class*="bg-violet-500/"] { background-color: color-mix(in srgb, var(--nx-accent) 12%, transparent) !important; }
  .rh-theme-scope [class*="border-emerald-"] { border-color: color-mix(in srgb, var(--nx-green) 34%, var(--nx-border)) !important; }
  .rh-theme-scope [class*="border-amber-"] { border-color: color-mix(in srgb, var(--nx-amber) 34%, var(--nx-border)) !important; }
  .rh-theme-scope [class*="border-red-"] { border-color: color-mix(in srgb, var(--nx-red) 34%, var(--nx-border)) !important; }
  .rh-theme-scope [class*="border-violet-"] { border-color: color-mix(in srgb, var(--nx-accent) 34%, var(--nx-border)) !important; }
  .rh-theme-scope .bg-emerald-400 { background-color: var(--nx-green) !important; }
  .rh-theme-scope .bg-amber-400 { background-color: var(--nx-amber) !important; }
  .rh-theme-scope .bg-red-400 { background-color: var(--nx-red) !important; }
  .rh-theme-scope [class*="hover:border-violet-"]:hover { border-color: var(--nx-accent) !important; }
  .rh-theme-scope [class*="hover:border-red-"]:hover { border-color: var(--nx-red) !important; }
`;

export default function RH() {
  const router = useRouter();
  const [aba, setAba] = useState<Aba>('funcionarios');
  const [funcs, setFuncs] = useState<any[]>([]);
  const [deps, setDeps] = useState<any[]>([]);
  const [cargos, setCargos] = useState<any[]>([]);
  const [vinculaveis, setVinculaveis] = useState<any[]>([]);
  const [advertencias, setAdvertencias] = useState<any[]>([]);
  const [suspensoes, setSuspensoes] = useState<any[]>([]);
  const [indicadores, setIndicadores] = useState<any>(null);
  /**
   * Dia ao qual os KPIs da aba Presença se referem: o último expediente fechado
   * (D-1), devolvido pela API. A falta só é apurada depois que o expediente
   * fecha, então o dia corrente não teria nenhuma — os chips diriam "Faltas: 0"
   * com dezenas de faltas gravadas.
   */
  const diaDoIndicador = useMemo(() => {
    const iso = indicadores?.diaReferencia as string | undefined;
    if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '—';
    const [a, m, d] = iso.split('-');
    return `${d}/${m}`;
  }, [indicadores]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // busca/filtros de funcionários
  const [busca, setBusca] = useState('');
  const [filtroDep, setFiltroDep] = useState('');
  const [filtroStatus, setFiltroStatus] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [showAdvForm, setShowAdvForm] = useState(false);
  const [showSusForm, setShowSusForm] = useState(false);

  // ===== Upload de documentos (RH > Documentos/Dossiê) =====
  // `arquivos` guarda os File escolhidos mas AINDA não enviados: o upload
  // acontece depois que o desligamento é gravado, porque a rota exige o
  // `entidadeId`, que só existe depois do POST. Guardar o File em memória
  // (e não o base64) evita manter 13 MB de string por arquivo no estado.
  const [arquivos, setArquivos] = useState<File[]>([]);
  const [docsSalvos, setDocsSalvos] = useState<Documento[]>([]);
  const [enviando, setEnviando] = useState(false);
  const [arrastando, setArrastando] = useState(false);
  // `null` enquanto não sabemos: desabilitar o botão antes da resposta
  // pareceria defeito de interface num storage perfeitamente configurado.
  const [storageOk, setStorageOk] = useState<boolean | null>(null);
  const [storageMsg, setStorageMsg] = useState<string>('');

  // calendário / relógio
  const [mesRef, setMesRef] = useState(() => new Date());
  const [horaAgora, setHoraAgora] = useState('');

  // painel de IA
  const [iaTexto, setIaTexto] = useState('');
  const [iaLoading, setIaLoading] = useState(false);

  // dados integrados: batidas, relógio, desempenho
  const [batidas, setBatidas] = useState<any[]>([]);
  const [relogio, setRelogio] = useState<any>(null);
  const [desempenho, setDesempenho] = useState<any>(null);
  const [syncLoading, setSyncLoading] = useState(false);

  // formulário de funcionário (criar/editar)
  const [editId, setEditId] = useState<string | null>(null);
  const [f, setF] = useState<any>({ ...FUNC_VAZIO });

  // --- Desligamento (CLT) — persistido no banco via /rh/desligamentos ---
  const [animKey, setAnimKey] = useState(0);
  const [desligamentos, setDesligamentos] = useState<Desligamento[]>([]);
  const [showModal, setShowModal] = useState(false);
  const [showTermo, setShowTermo] = useState<Desligamento | null>(null);
  const [desligBusca, setDesligBusca] = useState('');
  const [form, setForm] = useState({ ...FORM_DESLIG_VAZIO });
  const [salvandoDeslig, setSalvandoDeslig] = useState(false);

  // --- Espelho de ponto ---
  const [espelhoFunc, setEspelhoFunc] = useState('');
  /** Filtro do espelho: todos | faltas | atrasos (spec). */
  const [pontoFiltro, setPontoFiltro] = useState<'todos' | 'faltas' | 'atrasos'>('todos');
  const [espelhoMes, setEspelhoMes] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  });
  const [pontoBatidas, setPontoBatidas] = useState<any[]>([]);
  const [pontoLoading, setPontoLoading] = useState(false);
  // Antes era 'HEX-8842': um identificador de equipamento fixo no código. Se o
  // funcionário não tivesse `idExternoPonto`, a tela imprimia esse número como
  // se fosse a matrícula de ponto dele. Vazio = sem integração.
  const [idPonto, setIdPonto] = useState('');

  function msgErro(err: any, padrao: string) {
    return typeof err?.message === 'string' ? err.message : padrao;
  }

  async function load() {
    try {
      const [fr, dr, cr, vr, ar, sr, ir] = await Promise.all([
        api.get('/funcionarios'),
        api.get('/departamentos'),
        api.get('/cargos'),
        api.get('/rh/usuarios-vinculaveis'),
        api.get('/rh/advertencias'),
        api.get('/rh/suspensoes'),
        api.get('/rh/indicadores'),
      ]);
      setFuncs(fr.data); setDeps(dr.data); setCargos(cr.data);
      setVinculaveis(vr.data); setAdvertencias(ar.data); setSuspensoes(sr.data);
      setIndicadores(ir.data);
    } catch (err: any) {
      setError(msgErro(err, 'Não foi possível carregar os dados de RH.'));
    } finally {
      setLoading(false);
    }
  }

  /**
   * Empresa REAL para o termo de desligamento. Antes o documento imprimia
   * "Helix Corp Ltda" e CNPJ "00.000.000/0001-00" fixos no código — um termo
   * de rescisão com dados inventados. Agora vem de `GET /empresas`; se a API
   * falhar, o campo fica "—" em vez de mentir.
   */
  const [empresaTermo, setEmpresaTermo] = useState<any>(null);
  useEffect(() => {
    if (!getToken()) return;
    let vivo = true;
    api
      .get<any[]>('/empresas')
      .then(({ data }) => {
        if (vivo) setEmpresaTermo(Array.isArray(data) ? data[0] ?? null : null);
      })
      .catch(() => {
        if (vivo) setEmpresaTermo(null);
      });
    return () => {
      vivo = false;
    };
  }, []);

  /** Recarrega só a lista de funcionários (usado após um desligamento). */
  async function recarregarFuncionarios() {
    try {
      const { data } = await api.get('/funcionarios');
      setFuncs(Array.isArray(data) ? data : []);
    } catch {
      /* mantém a lista atual: falhar aqui não deve apagar a tela */
    }
  }

  useEffect(() => {
    if (!getToken()) { router.replace('/'); return; }
    load();
    // Ponto, relógio e desempenho eram fetchados em `.catch(() => undefined)`
    // separados do `load()`. Uma falha em qualquer um deixava o estado vazio
    // sem aviso, e a tela mostrava "Nenhum funcionário." ou um painel em branco
    // como se a empresa não tivesse dados. Agora a falha é registrada.
    api.get('/rh/ponto')
      .then((r) => setBatidas(Array.isArray(r.data) ? r.data : []))
      .catch(() => setError(msgErro({ message: traduzir('falha_ponto', 'Não foi possível carregar as batidas de ponto.') }, '')));
    api.get('/rh/relogio')
      .then((r) => setRelogio(r.data))
      .catch(() => setRelogio(null));
    api.get('/rh/desempenho')
      .then((r) => setDesempenho(r.data))
      .catch(() => setError(msgErro({ message: traduzir('falha_desempenho', 'Não foi possível carregar o desempenho da equipe.') }, '')));
  }, [router]);

  async function sincronizarRelogio() {
    if (!relogio?.id) { setError('Configure a integração do relógio (Integrações) antes de sincronizar.'); return; }
    setSyncLoading(true); setError(null); setNotice(null);
    try {
      const r = await api.post(`/ponto/sincronizar/${relogio.id}`);
      setNotice(`Relógio sincronizado: ${r.data?.processados ?? 0} registros processados.`);
      const [pr, rl] = await Promise.all([api.get('/rh/ponto'), api.get('/rh/relogio')]);
      setBatidas(pr.data); setRelogio(rl.data);
    } catch (err: any) {
      setError(msgErro(err, 'Falha ao sincronizar com o relógio.'));
    } finally { setSyncLoading(false); }
  }

  /**
   * Baixa o PDF do documento.
   *
   * Antes isto chamava `POST .../documento` e recebia `{documentoNome}` — a
   * rota só gravava o nome no banco e nenhum arquivo era produzido. A tela
   * então trocava o botão por um texto "📄 nome-do-arquivo" que não baixava
   * nada, e o usuário ficava sem termo.
   *
   * Agora a rota responde `application/pdf`, e o download é feito por
   * `fetch` + blob: assim o cabeçalho `Authorization` acompanha a requisição
   * (abrir a URL numa aba nova não enviaria o token e o servidor devolveria
   * 401). O objeto é revogado em seguida para não vazar memória.
   */
  /**
   * Baixa documento da folha.
   *
   * `variante` mapeia para as duas rotas reais: `completa` traz a folha inteira
   * e `recibo` o holerite de UM funcionário. São endpoints distintos no
   * backend, então não dá para reaproveitar `baixarDocumento` (que aponta para
   * `/rh/{tipo}/{id}/documento`).
   *
   * Ambas são `GET`: são leituras do que já está gravado, e o `api.download` usa
   * GET por padrão. Antes passava `{}` e o helper fazia POST, o que não casava
   * com o verbo da rota e resultava em 404.
   */
  const baixarDocumentoFolha = useCallback(
    async (folhaId: string, variante: 'completa' | 'recibo', funcionarioId?: string) => {
      setError(null);
      setNotice(null);
      try {
        const caminho = variante === 'recibo'
          ? `/rh/folhas/${folhaId}/recibo/${funcionarioId}`
          : `/rh/folhas/${folhaId}/completa`;
        const { blob, nome } = await api.download(caminho);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = nome;
        a.click();
        URL.revokeObjectURL(url);
        setNotice(traduzir('pdf_gerado', 'PDF gerado e baixado.'));
      } catch (err: any) {
        setError(msgErro(err, traduzir('pdf_erro', 'Não foi possível gerar o PDF.')));
      }
    },
    [],
  );

  const baixarDocumento = useCallback(
    async (tipo: 'advertencias' | 'suspensoes' | 'desligamentos', id: string) => {
      setError(null);
      setNotice(null);
      try {
        // `post: true` porque a rota é POST: gerar o termo é uma AÇÃO
        // (o servidor registra auditoria e marca o documento como gerado), e
        // não a leitura de um arquivo já pronto como o PDF da folha.
        const { blob, nome } = await api.download(`/rh/${tipo}/${id}/documento`, { post: true });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = nome;
        a.click();
        URL.revokeObjectURL(url);
        setNotice(traduzir('pdf_gerado', 'PDF gerado e baixado.'));
        await load();
      } catch (err: any) {
        setError(msgErro(err, traduzir('pdf_erro', 'Não foi possível gerar o PDF.')));
      }
    },
    [load],
  );

  useEffect(() => {
    const t = setInterval(() => setHoraAgora(formatClock(new Date())), 1000);
    return () => clearInterval(t);
  }, []);

  function setCampo(k: string, v: string) {
    setF((p: any) => {
      // Os benefícios são booleanos no servidor, mas o select entrega
      // 'sim'/'nao'. Converter aqui evita mandar a string para o Prisma —
      // e evita espalhar a conversão por cada campo do formulário.
      if (k === 'valeAlimentacao' || k === 'valeRefeicao') return { ...p, [k]: v === 'sim' };
      return { ...p, [k]: v };
    });
  }

  function novo() { setEditId(null); setF({ ...FUNC_VAZIO }); }

  function editar(fun: any) {
    setEditId(fun.id);
    setF({
      nome: fun.nome ?? '', cpf: fun.cpf ?? '', email: fun.email ?? '', telefone: fun.telefone ?? '',
      dataNascimento: fun.dataNascimento ? String(fun.dataNascimento).slice(0, 10) : '',
      dataAdmissao: fun.dataAdmissao ? String(fun.dataAdmissao).slice(0, 10) : '',
      departamentoId: fun.departamentoId ?? '', cargoId: fun.cargoId ?? '', usuarioId: fun.usuarioId ?? '',
      // Abre o formulário com o TEXTO que já está salvo, não o id: o campo é
      // de escrita livre e precisa mostrar o que a pessoa vai ler, senão ela
      // veria um vazio e acharia que o cadastro perdeu o departamento.
      departamentoTexto: fun.departamento?.nome ?? '',
      cargoTexto: fun.cargo?.nome ?? '',
      idExternoPonto: fun.idExternoPonto ?? '', matricula: fun.matricula ?? '',
      salario: fun.salario != null ? String(fun.salario) : '', tipoContrato: fun.tipoContrato ?? 'CLT',
      cargaHoraria: fun.cargaHoraria ?? '', jornada: fun.jornada ?? '',
      horarioEntradaPrevisto: fun.horarioEntradaPrevisto ?? '', horarioSaidaPrevisto: fun.horarioSaidaPrevisto ?? '', status: fun.status ?? 'ATIVO',
      // Os benefícios são carregados para o formulário, senão editar um
      // funcionário abriria o cadastro com VA/VR desligados — e salvar apagaria
      // o que estava contratado. O `== null` (e não `!x`) distingue "não
      // cadastrado" de 0: um benefício de R$ 0 é desligado, não ausente.
      valeAlimentacao: fun.valeAlimentacao === true,
      valorValeAlimentacao: Number(fun.valorValeAlimentacao ?? 0) > 0 ? String(fun.valorValeAlimentacao) : '',
      valeRefeicao: fun.valeRefeicao === true,
      valorValeRefeicao: Number(fun.valorValeRefeicao ?? 0) > 0 ? String(fun.valorValeRefeicao) : '',
    });
    setAba('funcionarios');
  }

  async function salvar(e: React.FormEvent) {
    e.preventDefault();
    setError(null); setNotice(null);
    // Os valores de benefício vão como NÚMERO. Se fossem string vazia, o
    // servidor receberia `""` e o cadastro ficaria inconsistente; o toggle já
    // diz se o benefício existe, e o valor só é lido quando ele está ligado.
    const body = {
      ...f,
      // Salário apagado na edição vai como null: o servidor só muda o campo que chega.
      salario: f.salario === '' ? (editId ? null : undefined) : Number(f.salario),
      valorValeAlimentacao: f.valeAlimentacao ? Number(f.valorValeAlimentacao || 0) : 0,
      valorValeRefeicao: f.valeRefeicao ? Number(f.valorValeRefeicao || 0) : 0,
    };
    try {
      if (editId) {
        const r: any = await api.put(`/funcionarios/${editId}`, body);
        const desativado = Boolean(r?.loginDesativado ?? r?.data?.loginDesativado);
        setNotice(desativado ? 'Funcionário desligado. O login dele foi desativado e não entra mais no sistema.' : 'Funcionário atualizado.');
      } else {
        await api.post('/funcionarios', { ...body, origem: 'MANUAL' });
        setNotice('Funcionário cadastrado.');
      }
      novo();
      setShowForm(false);
      await load();
    } catch (err: any) {
      setError(msgErro(err, 'Falha ao salvar funcionário.'));
    }
  }

  // disciplina
  const [advForm, setAdvForm] = useState<any>({ funcionarioId: '', tipo: 'VERBAL', motivo: '', descricao: '', data: '', aplicadaPor: '' });
  const [susForm, setSusForm] = useState<any>({ funcionarioId: '', dias: '', motivo: '', inicio: '', aplicadaPor: '' });

  async function criarAdvertencia(e: React.FormEvent) {
    e.preventDefault(); setError(null); setNotice(null);
    try {
      await api.post('/rh/advertencias', advForm);
      setNotice('Advertência registrada.');
      setAdvForm({ funcionarioId: '', tipo: 'VERBAL', motivo: '', descricao: '', data: '', aplicadaPor: '' });
      await load();
    } catch (err: any) { setError(msgErro(err, 'Falha ao registrar advertência.')); }
  }

  async function criarSuspensao(e: React.FormEvent) {
    e.preventDefault(); setError(null); setNotice(null);
    try {
      await api.post('/rh/suspensoes', susForm);
      setNotice('Suspensão registrada.');
      setSusForm({ funcionarioId: '', dias: '', motivo: '', inicio: '', aplicadaPor: '' });
      await load();
    } catch (err: any) { setError(msgErro(err, 'Falha ao registrar suspensão.')); }
  }

  // departamentos/cargos
  const [depNome, setDepNome] = useState('');
  const [cargoNome, setCargoNome] = useState('');
  const [cargoDep, setCargoDep] = useState('');
  // id em edição: null = criando. Os formulários de criar e de editar são o
  // mesmo, com o rótulo do botão trocando — evita dois formulários parecidos.
  const [editandoDep, setEditandoDep] = useState<string | null>(null);
  const [editandoCargo, setEditandoCargo] = useState<string | null>(null);

  /**
   * Salva departamento em modo criação OU edição.
   *
   * Antes só existia `POST`: um nome digitado errado ou duplicado ficava no
   * banco para sempre, e o `<select>` do cadastro de funcionário era a única
   * forma de usá-lo. Renomear não afeta os funcionários nem os cargos
   * vinculados — a relação continua a mesma, só o rótulo muda.
   */
  async function salvarDepartamento(e: React.FormEvent) {
    e.preventDefault(); setError(null); setNotice(null);
    try {
      if (editandoDep) {
        await api.put(`/departamentos/${editandoDep}`, { nome: depNome });
        setNotice(traduzir('departamento_atualizado', 'Departamento atualizado.'));
        setEditandoDep(null);
      } else {
        await api.post('/departamentos', { nome: depNome });
        setNotice(traduzir('departamento_criado', 'Departamento criado.'));
      }
      setDepNome('');
      await load();
    } catch (err: any) { setError(msgErro(err, traduzir('falha_departamento', 'Falha ao salvar departamento.'))); }
  }

  function editarDepartamento(d: any) {
    setEditandoDep(d.id);
    setCargoDep('');
    setDepNome(d.nome ?? '');
  }

  /**
   * Exclui um departamento. O servidor recusa (409) quando há cargo ou
   * funcionário vinculado — a mensagem chega aqui e é mostrada, em vez de a
   * linha sumir sem explicação.
   */
  async function excluirDepartamento(id: string, nome: string) {
    setError(null); setNotice(null);
    try {
      await api.delete(`/departamentos/${id}`);
      setNotice(traduzir('departamento_excluido', `Departamento "${nome}" excluído.`));
      if (editandoDep === id) { setEditandoDep(null); setDepNome(''); }
      await load();
    } catch (err: any) { setError(msgErro(err, traduzir('falha_excluir_departamento', 'Não foi possível excluir o departamento.'))); }
  }

  /** Salva cargo em modo criação OU edição (inclusive mudando o departamento). */
  async function salvarCargo(e: React.FormEvent) {
    e.preventDefault(); setError(null); setNotice(null);
    try {
      if (editandoCargo) {
        // `departamentoId: null` desvincula; enviar o id move para outro
        // departamento. A distinção existe porque o backend trata as duas
        // coisas de forma diferente.
        await api.put(`/cargos/${editandoCargo}`, { nome: cargoNome, departamentoId: cargoDep || null });
        setNotice(traduzir('cargo_atualizado', 'Cargo atualizado.'));
        setEditandoCargo(null);
      } else {
        await api.post('/cargos', { nome: cargoNome, departamentoId: cargoDep || undefined });
        setNotice(traduzir('cargo_criado', 'Cargo criado.'));
      }
      setCargoNome(''); setCargoDep('');
      await load();
    } catch (err: any) { setError(msgErro(err, traduzir('falha_cargo', 'Falha ao salvar cargo.'))); }
  }

  function editarCargo(c: any) {
    setEditandoCargo(c.id);
    setCargoNome(c.nome ?? '');
    setCargoDep(c.departamentoId ?? '');
  }

  /** Exclui um cargo — recusado (409) pelo servidor se houver funcionário vinculado. */
  async function excluirCargo(id: string, nome: string) {
    setError(null); setNotice(null);
    try {
      await api.delete(`/cargos/${id}`);
      setNotice(traduzir('cargo_excluido', `Cargo "${nome}" excluído.`));
      if (editandoCargo === id) { setEditandoCargo(null); setCargoNome(''); setCargoDep(''); }
      await load();
    } catch (err: any) { setError(msgErro(err, traduzir('falha_excluir_cargo', 'Não foi possível excluir o cargo.'))); }
  }

  const porDepartamento = useMemo(() => {
    const m = new Map<string, number>();
    for (const fu of funcs) if (fu.departamentoId) m.set(fu.departamentoId, (m.get(fu.departamentoId) || 0) + 1);
    return m;
  }, [funcs]);
  void porDepartamento;

  const filtrados = useMemo(() => funcs.filter((fu: any) => {
    const q = busca.toLowerCase();
    const okBusca = !busca || (fu.nome || '').toLowerCase().includes(q) || (fu.cpf || '').includes(busca) || (fu.matricula || '').toLowerCase().includes(q) || (fu.idExternoPonto || '').toLowerCase().includes(q);
    const okDep = !filtroDep || fu.departamentoId === filtroDep;
    const okStatus = filtroStatus === 'DESLIGADOS'
      ? fu.status === 'DESLIGADO'
      : fu.status !== 'DESLIGADO' && (!filtroStatus || (filtroStatus === 'ATIVOS' ? fu.status === 'ATIVO' : filtroStatus === 'AFASTADOS' ? (fu.status === 'AFASTADO' || fu.status === 'FERIAS') : true));
    return okBusca && okDep && okStatus;
  }), [funcs, busca, filtroDep, filtroStatus]);

  const totalAtivos = useMemo(() => funcs.filter((fu: any) => fu.status === 'ATIVO').length, [funcs]);
  const totalDesligados = useMemo(() => funcs.filter((fu: any) => fu.status === 'DESLIGADO').length, [funcs]);
  /** Quem ainda trabalha na empresa (pode receber advertência ou suspensão). */
  const funcsNaEmpresa = useMemo(() => funcs.filter((fu: any) => fu.status !== 'DESLIGADO' && fu.status !== 'ARQUIVADO'), [funcs]);

  // calendário
  const hoje = new Date();
  const diasDoMes = useMemo(() => {
    const y = mesRef.getFullYear(), m = mesRef.getMonth();
    return Array.from({ length: new Date(y, m + 1, 0).getDate() }, (_, i) => i + 1);
  }, [mesRef]);
  const vazio = useMemo(() => new Date(mesRef.getFullYear(), mesRef.getMonth(), 1).getDay(), [mesRef]);
  const mesTitulo = `${MESES[mesRef.getMonth()]} ${mesRef.getFullYear()}`;
  function ehHoje(dia: number) {
    return hoje.getFullYear() === mesRef.getFullYear() && hoje.getMonth() === mesRef.getMonth() && hoje.getDate() === dia;
  }
  const relogioOk = funcs.some((fu: any) => fu.idExternoPonto);

  async function gerarInsight() {
    setIaLoading(true); setIaTexto('');
    try {
      const r = await api.post('/ia/perguntar', {
        pergunta: `Gere uma análise curta do desempenho da equipe: ${JSON.stringify(indicadores)}`,
      });
      setIaTexto(typeof r.data === 'string' ? r.data : (r.data?.resposta ?? r.data?.texto ?? JSON.stringify(r.data)));
    } catch {
      setIaTexto('Não foi possível gerar a análise agora. Verifique a configuração da IA.');
    } finally { setIaLoading(false); }
  }

  const totalAtivosDep = totalAtivos;
  void totalAtivosDep;

  // ==========================================================================
  // Desligamento (CLT) + Espelho de ponto
  // ==========================================================================

  // Funcionário selecionado no espelho; até o usuário escolher, usa o primeiro da lista.
  const funcAtivo = useMemo(
    () => funcs.find((fu: any) => fu.id === espelhoFunc) || funcs[0],
    [funcs, espelhoFunc],
  );
  const minAlvo = useMemo(() => jornadaMinutos(funcAtivo), [funcAtivo]);

  // Batidas REAIS do mês escolhido — só busca quando a aba de espelho está aberta.
  useEffect(() => {
    if (aba !== 'espelho' || !funcAtivo?.id) { setPontoBatidas([]); return; }
    const [ano, mesNum] = espelhoMes.split('-').map(Number);
    if (!ano || !mesNum) { setPontoBatidas([]); return; }
    const ultimo = new Date(ano, mesNum, 0).getDate();
    const qs = `dataInicio=${espelhoMes}-01&dataFim=${espelhoMes}-${String(ultimo).padStart(2, '0')}`;
    let vivo = true;
    setPontoLoading(true);
    api.get(`/rh/ponto?${qs}`)
      .then((r) => { if (vivo) setPontoBatidas(Array.isArray(r.data) ? r.data : []); })
      .catch(() => { if (vivo) setPontoBatidas([]); })
      .finally(() => { if (vivo) setPontoLoading(false); });
    return () => { vivo = false; };
  }, [aba, espelhoMes, funcAtivo?.id]);

  const pontoLinhas = useMemo(
    () => gerarLinhasPonto(espelhoMes, pontoBatidas, funcAtivo?.id ?? '', minAlvo),
    [espelhoMes, pontoBatidas, funcAtivo?.id, minAlvo],
  );
  const pontoLinhasFiltradas = useMemo(
    () => (pontoFiltro === 'todos' ? pontoLinhas : pontoLinhas.filter((l) => (pontoFiltro === 'faltas' ? l.status === 'falta' : l.status === 'atraso'))),
    [pontoLinhas, pontoFiltro],
  );
  const pontoTotais = useMemo(() => totaisPonto(pontoLinhas), [pontoLinhas]);
  const pontoTemDadosReais = useMemo(
    () => pontoLinhas.some((l) => l.status !== 'domingo'),
    [pontoLinhas],
  );

  // Desligamentos REAIS vindos de `GET /rh/desligamentos`.
  //
  // Antes isto não existia: a lista vivia só no estado do navegador (sumia ao
  // recarregar) e, quando ficava vazia, a tela FABRICAVA um registro de
  // exemplo — termo com motivo e salário fictícios. Agora os desligamentos
  // são registros reais do banco; se não houver nenhum, a lista fica vazia
  // e a tela mostra o estado vazio honesto.
  useEffect(() => {
    if (loading) return;
    let vivo = true;
    api
      .get<any[]>('/rh/desligamentos')
      .then(({ data }) => {
        if (!vivo) return;
        setDesligamentos((Array.isArray(data) ? data : []).map(normalizarDesligamento));
      })
      .catch(() => {
        if (vivo) setDesligamentos([]);
      });
    return () => {
      vivo = false;
    };
  }, [loading]);

  // Saldo do FGTS informado depois do registro (o extrato costuma chegar depois).
  const [extratoFgts, setExtratoFgts] = useState<{ id: string; valor: string } | null>(null);
  const salvarExtratoFgts = useCallback(async () => {
    if (!extratoFgts) return;
    const texto = extratoFgts.valor.trim();
    try {
      await api.put(`/rh/desligamentos/${extratoFgts.id}`, {
        saldoFgtsExtrato: texto === '' ? null : Number(texto.replace(',', '.')) || 0,
      });
      const { data } = await api.get<any[]>('/rh/desligamentos');
      setDesligamentos((Array.isArray(data) ? data : []).map(normalizarDesligamento));
      setExtratoFgts(null);
    } catch (err: any) {
      setError(err?.message || traduzir('falha_extrato_fgts', 'Não foi possível salvar o saldo do FGTS.'));
    }
  }, [extratoFgts]);

  const funcDoDeslig = (d: Desligamento) => funcs.find((fu: any) => fu.id === d.funcionarioId);
  const termoFunc = useMemo(
    () => (showTermo ? funcs.find((fu: any) => fu.id === showTermo.funcionarioId) : undefined),
    [showTermo, funcs],
  );
  const formFunc = useMemo(() => funcs.find((fu: any) => fu.id === form.funcionarioId), [funcs, form.funcionarioId]);
  const desligFiltrados = useMemo(() => {
    const q = desligBusca.trim().toLowerCase();
    if (!q) return desligamentos;
    return desligamentos.filter((d) => {
      const alvo = funcs.find((fu: any) => fu.id === d.funcionarioId);
      return `${alvo?.nome ?? ''} ${alvo?.cargo?.nome ?? ''} ${d.tipoLabel}`.toLowerCase().includes(q);
    });
  }, [desligamentos, desligBusca, funcs]);

  // ---------------------------------------------------------------------------
  //  Preview das verbas — VEM DO SERVIDOR
  //
  //  Antes o cliente tinha um `calcVerbas` próprio, com percentuais fixos que
  //  não batiam com o que o servidor gravava: para salário R$ 3.000 a tela mostrava
  //  R$ 10.340 e o banco gravava R$ 5.296. Agora `null` significa "ainda não
  //  apurado" e o valor exibido é literalmente o que será gravado e impresso no PDF.
  // ---------------------------------------------------------------------------
  const [preview, setPreview] = useState<{ verbas: any; fgts?: any; apuracao?: any } | null>(null);
  const [carregandoPreview, setCarregandoPreview] = useState(false);

  /** Pede as verbas ao servidor sempre que os dados do formulaário mudam. */
  const atualizarPreview = useCallback(async () => {
    if (!form.funcionarioId || !form.data || !form.tipo) {
      setPreview(null);
      return;
    }
    setCarregandoPreview(true);
    try {
      const { data } = await api.post('/rh/desligamentos/preview', {
        funcionarioId: form.funcionarioId,
        data: form.data,
        tipo: form.tipo,
        aviso: form.aviso,
        saldoDias: Number(form.saldoDias) || 0,
        saldoFgtsExtrato: form.saldoFgts.trim() === '' ? null : Number(form.saldoFgts.replace(',', '.')) || 0,
      });
      setPreview(data);
    } catch (err: any) {
      // Sem preview a tela mostra "—" em vez de estimar por conta própria:
      // inventar número em verba rescisória é o que não pode acontecer.
      setPreview(null);
      if (err?.message) setError(err.message);
    } finally {
      setCarregandoPreview(false);
    }
  }, [form.funcionarioId, form.data, form.tipo, form.aviso, form.saldoDias, form.saldoFgts]);

  useEffect(() => {
    if (aba === 'desligamento' && showModal) void atualizarPreview();
  }, [aba, showModal, atualizarPreview]);

  // Área de ARQUIVADOS: funcionários que passaram da janela de 30 dias após o
  // desligamento. O cadastro e o histórico são preservados — arquivar não apaga.
  const [arquivados, setArquivados] = useState<any[]>([]);
  const [verArq, setVerArq] = useState(false);
  const [cancelandoId, setCancelandoId] = useState<string | null>(null);
  const [motivoCancel, setMotivoCancel] = useState('');
  const [ocupadoDoc, setOcupadoDoc] = useState<string | null>(null);

  const carregarArquivados = useCallback(async () => {
    try {
      const { data } = await api.get('/rh/funcionarios/arquivados');
      setArquivados(Array.isArray(data) ? data : []);
    } catch {
      setArquivados([]);
    }
  }, []);

  /**
   * Arquiva os desligamentos que já venceram a janela de 30 dias.
   *
   * A rota `POST /rh/funcionarios/arquivar-vencidos` existe e o próprio backend
   * é explícito: "arquivar é uma decisão de retenção, não efeito colateral de
   * passar o tempo". Só que NENHUM botão da tela chamava ela — a área de
   * arquivados ficaria permanentemente vazia, e o gestor não teria como
   * liberar espaço operacional depois do prazo, nem como arquivar um caso
   * específico. A ação é real, grava no PostgreSQL e registra auditoria.
   */
  const arquivarVencidos = useCallback(async () => {
    setOcupadoDoc('arquivar');
    setError(null); setNotice(null);
    try {
      const { data } = await api.post<{ arquivados: number }>(
        '/rh/funcionarios/arquivar-vencidos',
        {},
      );
      const n = Number(data?.arquivados ?? 0);
      setNotice(
        n > 0
          ? `${n} desligamento(s) arquivado(s). O cadastro e o histórico continuam preservados.`
          : 'Nenhum desligamento passou da janela de 30 dias. Nada foi arquivado.',
      );
      await carregarArquivados();
      await load();
    } catch (err: any) {
      setError(msgErro(err, 'Não foi possível arquivar os desligamentos vencidos.'));
    } finally {
      setOcupadoDoc(null);
    }
  }, [carregarArquivados]);

  useEffect(() => {
    if (verArq) void carregarArquivados();
  }, [verArq, carregarArquivados]);

  /**
   * Baixa o dossê completo (cadastro + advertências + suspensões + rescisão).
   *
   * Só é possível dentro da janela de 30 dias do desligamento; depois disso o
   * servidor recusa com 409 e o registro vai para ARQUIVADO.
   */
  const baixarDossie = useCallback(
    async (funcionarioId: string, nome: string) => {
      setError(null);
      try {
        // `post: true` porque a rota é POST: o dossiê é gerado sob demanda e o
        // servidor grava `dossieGeradoEm` na rescisão.
        const { blob, nome: nomeArq } = await api.download(`/rh/funcionarios/${funcionarioId}/dossie`, { post: true });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = nomeArq || `Dossie-${nome}.pdf`;
        a.click();
        URL.revokeObjectURL(url);
        setNotice(traduzir('dossie_gerado', 'Dossiê completo gerado e baixado.'));
      } catch (err: any) {
        setError(msgErro(err, traduzir('dossie_erro', 'Não foi possível gerar o dossiê.')));
      }
    },
    [],
  );

  /** Cancela o desligamento e reativa o funcionário (o registro não é apagado). */
  const confirmarCancelamento = useCallback(async () => {
    if (!cancelandoId) return;
    if (motivoCancel.trim().length < 5) {
      setError(traduzir('motivo_curto_cancel', 'Informe o motivo do cancelamento (mínimo 5 caracteres).'));
      return;
    }
    try {
      const r: any = await api.post(`/rh/desligamentos/${cancelandoId}/cancelar`, { motivo: motivoCancel.trim() });
      const loginInativo = Boolean(r?.loginInativo ?? r?.data?.loginInativo);
      setNotice(traduzir('desligamento_cancelado', 'Desligamento cancelado. O funcionário voltou a ATIVO e o histórico foi preservado.')
        + (loginInativo ? ' O login dele continua desativado: reative em Configurações → Usuários e Permissões.' : ''));
      setCancelandoId(null);
      setMotivoCancel('');
      await load();
      void recarregarFuncionarios();
    } catch (err: any) {
      setError(msgErro(err, traduzir('falha_cancelar_desligamento', 'Não foi possível cancelar o desligamento.')));
    }
  }, [cancelandoId, motivoCancel]);

  // ==========================================================================
  //  Folha de Pagamento
  //
  //  A tela NÃO calcula nada. Não existe fórmula de INSS, IRRF, 13º ou saldo de
  //  horas neste arquivo: tudo vem de `POST /rh/folhas/:id/processar` e
  //  `GET /rh/folhas/:id`, que persistiram no Postgres o que o servidor apurou.
  //  É o que garante que o card, o KPI, o recibo em PDF e o banco mostrem o mesmo
  //  número — e que a taxa do INSS atualizada por lei não dependa de mudança aqui.
  // ==========================================================================
  const [competencia, setCompetencia] = useState(() => new Date().toISOString().slice(0, 7));
  const [folhas, setFolhas] = useState<any[]>([]);
  const [folhaAtual, setFolhaAtual] = useState<any>(null);
  const [carregandoFolha, setCarregandoFolha] = useState(false);
  const [processandoFolha, setProcessandoFolha] = useState(false);
  const [folhaBusca, setFolhaBusca] = useState('');
  const [folhaStatus, setFolhaStatus] = useState('');
  const [folhaDept, setFolhaDept] = useState('');
  const [expandidoFolha, setExpandidoFolha] = useState<string | null>(null);
  const [modalLancamento, setModalLancamento] = useState<string | null>(null);
  const [modalFechamento, setModalFechamento] = useState(false);
  const [modalDecimo, setModalDecimo] = useState(false);
  const [anoDecimo, setAnoDecimo] = useState(() => new Date().getFullYear());
  const [decimos, setDecimos] = useState<any[]>([]);
  const [ocupadoFolha, setOcupadoFolha] = useState(false);
  /** Form do modal de lançamento. Reinicia ao abrir para não vazar valor antigo. */
  const [formLanc, setFormLanc] = useState({ codigo: '', descricao: '', tipo: 'PROVENTO' as 'PROVENTO' | 'DESCONTO', valor: '' });

  const carregarFolhas = useCallback(async () => {
    try {
      const { data } = await api.get('/rh/folhas');
      setFolhas(Array.isArray(data) ? data : []);
    } catch (err: any) {
      setError(msgErro(err, traduzir('falha_folhas', 'Não foi possível carregar as folhas.')));
    }
  }, []);

  /** Abre a folha da competência (cria se ainda não existir) e traz o detalhe. */
  const abrirFolha = useCallback(async (comp: string) => {
    if (!comp) return;
    setCompetencia(comp);
    setCarregandoFolha(true);
    try {
      const { data: criada } = await api.post('/rh/folhas', { competencia: comp });
      const { data: detalhe } = await api.get(`/rh/folhas/${criada.id}`);
      setFolhaAtual(detalhe);
    } catch (err: any) {
      setError(msgErro(err, traduzir('falha_abrir_folha', 'Não foi possível abrir a folha.')));
      setFolhaAtual(null);
    } finally {
      setCarregandoFolha(false);
    }
  }, []);

  const processarFolha = useCallback(async () => {
    if (!folhaAtual?.folha?.id) return;
    setProcessandoFolha(true);
    setError(null);
    try {
      await api.post(`/rh/folhas/${folhaAtual.folha.id}/processar`, {});
      const { data } = await api.get(`/rh/folhas/${folhaAtual.folha.id}`);
      setFolhaAtual(data);
      await carregarFolhas();
      setNotice(traduzir('folha_processada', 'Folha processada com os valores apurados no servidor.'));
    } catch (err: any) {
      setError(msgErro(err, traduzir('falha_processar_folha', 'Não foi possível processar a folha.')));
    } finally {
      setProcessandoFolha(false);
    }
  }, [folhaAtual, carregarFolhas]);

  /** Fecha a folha. Antes mostra o resumo real — nunca um número presumido. */
  const fecharFolha = useCallback(async () => {
    if (!folhaAtual?.folha?.id) return;
    setOcupadoFolha(true);
    try {
      await api.post(`/rh/folhas/${folhaAtual.folha.id}/fechar`, {});
      const { data } = await api.get(`/rh/folhas/${folhaAtual.folha.id}`);
      setFolhaAtual(data);
      await carregarFolhas();
      setModalFechamento(false);
      setNotice(traduzir('folha_fechada', 'Folha fechada. Lançamentos e pagamentos bloqueados.'));
    } catch (err: any) {
      setError(msgErro(err, traduzir('falha_fechar_folha', 'Não foi possível fechar a folha.')));
    } finally {
      setOcupadoFolha(false);
    }
  }, [folhaAtual, carregarFolhas]);

  const reabrirFolha = useCallback(async () => {
    if (!folhaAtual?.folha?.id) return;
    setOcupadoFolha(true);
    try {
      await api.post(`/rh/folhas/${folhaAtual.folha.id}/reabrir`, {
        motivo: 'Reabertura solicitada pelo RH para correção de lançamento.',
      });
      const { data } = await api.get(`/rh/folhas/${folhaAtual.folha.id}`);
      setFolhaAtual(data);
      setNotice(traduzir('folha_reaberta', 'Folha reaberta. A reabertura ficou registrada na auditoria.'));
    } catch (err: any) {
      setError(msgErro(err, traduzir('falha_reabrir_folha', 'Não foi possível reabrir a folha.')));
    } finally {
      setOcupadoFolha(false);
    }
  }, [folhaAtual]);

  /** Lança provento/desconto. O valor recalculado vem do servidor — a tela só exibe. */
  const lancarEmFolha = useCallback(async (funcionarioId: string, dados: any) => {
    if (!folhaAtual?.folha?.id) return;
    try {
      await api.post(`/rh/folhas/${folhaAtual.folha.id}/lancamentos`, { funcionarioId, ...dados });
      const { data } = await api.get(`/rh/folhas/${folhaAtual.folha.id}`);
      setFolhaAtual(data);
      await carregarFolhas();
      setModalLancamento(null);
      setNotice(traduzir('lancamento_registrado', 'Lançamento registrado e folha recalculada no servidor.'));
    } catch (err: any) {
      setError(msgErro(err, traduzir('falha_lancar', 'Não foi possível registrar o lançamento.')));
    }
  }, [folhaAtual, carregarFolhas]);

  /** Marca o pagamento. Data de pagamento vazia é preenchida pelo servidor. */
  const registrarPagamento = useCallback(async (funcionarioId: string, dados: any) => {
    if (!folhaAtual?.folha?.id) return;
    try {
      await api.put(`/rh/folhas/${folhaAtual.folha.id}/pagamentos/${funcionarioId}`, dados);
      const { data } = await api.get(`/rh/folhas/${folhaAtual.folha.id}`);
      setFolhaAtual(data);
      setNotice(traduzir('pagamento_registrado', 'Pagamento registrado.'));
    } catch (err: any) {
      setError(msgErro(err, traduzir('falha_pagamento', 'Não foi possível registrar o pagamento.')));
    }
  }, [folhaAtual]);

  const carregarDecimos = useCallback(async (ano: number) => {
    try {
      const { data } = await api.get(`/rh/decimo-terceiro?ano=${ano}`);
      setDecimos(Array.isArray(data) ? data : []);
    } catch {
      setDecimos([]);
    }
  }, []);

  const gerarDecimo = useCallback(async () => {
    setOcupadoFolha(true);
    try {
      const { data } = await api.post('/rh/decimo-terceiro/gerar', { ano: anoDecimo });
      await carregarDecimos(anoDecimo);
      setModalDecimo(false);
      setNotice(traduzir('decimo_gerado', `13º de ${anoDecimo} gerado para ${data.gerados} funcionário(s).`));
    } catch (err: any) {
      setError(msgErro(err, traduzir('falha_decimo', 'Não foi possível gerar o 13º.')));
    } finally {
      setOcupadoFolha(false);
    }
  }, [anoDecimo, carregarDecimos]);

  const pagarParcelaDecimo = useCallback(async (id: string, parcela: 'PRIMEIRA' | 'SEGUNDA') => {
    try {
      await api.put(`/rh/decimo-terceiro/${id}/pagamento`, { parcela });
      await carregarDecimos(anoDecimo);
    } catch (err: any) {
      setError(msgErro(err, traduzir('falha_parcela', 'Não foi possível registrar a parcela.')));
    }
  }, [anoDecimo, carregarDecimos]);

  // --- derivados da folha (APENAS filtro e soma do que o servidor devolveu) ---
  const linhasFolhaBrutas: any[] = folhaAtual?.linhas ?? [];

  const linhasFolha = useMemo(() => {
    const q = folhaBusca.trim().toLowerCase();
    return linhasFolhaBrutas.filter((l: any) => {
      if (folhaStatus && l.statusPagamento !== folhaStatus) return false;
      if (folhaDept && l.funcionario?.departamento?.id !== folhaDept) return false;
      if (!q) return true;
      const alvo = [
        l.funcionario?.nome,
        l.funcionario?.matricula,
        l.funcionario?.id,
        l.funcionario?.idExternoPonto,
      ].filter(Boolean).join(' ').toLowerCase();
      return alvo.includes(q);
    });
  }, [linhasFolhaBrutas, folhaBusca, folhaStatus, folhaDept]);

  // O KPI soma o MESMO valor que a linha mostra (`l.liquido`). Antes ele usava
  // `valorPago ?? liquido`: se o RH informasse um `valorPago` divergente do
  // apurado, a tela exibia dois numeros diferentes para o mesmo pagamento — o
  // total no topo e o valor na linha. O servidor e a unica fonte do liquido.
  const totalPagoFolha = useMemo(
    () => linhasFolhaBrutas.filter((l: any) => l.statusPagamento === 'PAGO')
      .reduce((s: number, l: any) => s + Number(l.liquido), 0),
    [linhasFolhaBrutas],
  );
  const totalPendenteFolha = useMemo(
    () => linhasFolhaBrutas.filter((l: any) => l.statusPagamento !== 'PAGO')
      .reduce((s: number, l: any) => s + Number(l.liquido), 0),
    [linhasFolhaBrutas],
  );

  // Carrega a folha ao entrar na aba. Não roda na montagem para não pedir
  // competencia antes de o usuário olhar a tela.
  useEffect(() => {
    if (aba === 'folha' && !folhaAtual && !carregandoFolha) void abrirFolha(competencia);
  }, [aba]);

  useEffect(() => {
    if (aba !== 'folha') return;
    void carregarFolhas();
    void carregarDecimos(anoDecimo);
  }, [aba]);
  function handleTab(k: Aba) { setAba(k); setAnimKey((n) => n + 1); }

  function toggleAlinea(id: string) {
    setForm((p) => ({ ...p, alineas: p.alineas.includes(id) ? p.alineas.filter((a) => a !== id) : [...p.alineas, id] }));
  }

  // ==========================================================================
  //  Upload de documentos (RH > Documentos/Dossiê)
  //
  //  O que era antes: o botão "Adicionar" fabricava `documento_<timestamp>.pdf`
  //  e jogava o nome na coluna `documentos TEXT[]`. O nome aparecia na tela e no
  //  dossiê em PDF, mas o binário não existia em lugar nenhum — metadado de
  //  arquivo inexistente. Estas funções leem o arquivo de verdade e sobem para o
  //  bucket via `POST /rh/documentos`.
  // ==========================================================================

  /**
   * Verifica se o bucket está configurado.
   *
   * Existe rota `GET /rh/documentos/storage` exatamente para isso: desligar o
   * botão com a mensagem "defina STORAGE_PROVIDER no .env" é melhor do que
   * deixar o operador escolher o arquivo e só depois receber um 502.
   *
   * Falha ao consultar NÃO é tratada como storage quebrado: pode ser rede. Nesse
   * caso a interface assume "configurado" e o erro real aparece no envio, que é
   * a mensagem verdadeira.
   */
  async function consultarStorage() {
    try {
      const s = await statusStorage();
      setStorageOk(s.configurado);
      setStorageMsg(s.mensagem || '');
    } catch {
      setStorageOk(true);
    }
  }

  // Consulta assim que a tela carrega, e não ao abrir o modal: o usuário pode
  // levar alguns segundos para chegar na seção de documentos, e o botão
  // desabilitado sem explicação nenhuma parece quebrado.
  useEffect(() => {
    void consultarStorage();
  }, []);

  /** Adiciona arquivos ao estado, recusando formato/tamanho inválidos. */
  function adicionarArquivos(lista: FileList | File[] | null) {
    if (!lista) return;
    const novos = Array.from(lista);
    const rejeitados: string[] = [];
    const aceitos: File[] = [];
    for (const f of novos) {
      const problema = validarArquivo(f);
      if (problema) rejeitados.push(`${f.name}: ${problema}`);
      else aceitos.push(f);
    }
    if (aceitos.length) {
      setArquivos((p) => {
        // Descarta o reenvio do mesmo arquivo: o `File` já escolhido seria
        // enviado duas vezes, ocupando o bucket com cópia idêntica.
        const nomes = new Set(p.map((f) => `${f.name}:${f.size}`));
        return [...p, ...aceitos.filter((f) => !nomes.has(`${f.name}:${f.size}`))];
      });
    }
    if (rejeitados.length) setError(rejeitados.join(' '));
    else if (aceitos.length) setError(null);
  }

  /** Abre o seletor de arquivos do sistema pelo input escondido. */
  function abrirSeletor() {
    document.getElementById('input-arquivos-dossie')?.click();
  }

  function removerArquivo(indice: number) {
    setArquivos((p) => p.filter((_, i) => i !== indice));
  }

  /**
   * Carrega os anexos já gravados de um funcionário.
   *
   * Serve para reabrir um desligamento já salvo: o modal mostra o que existe de
   * fato no bucket, e não um array de nomes que veio do banco.
   */
  async function carregarDocs(funcionarioId: string) {
    if (!funcionarioId) { setDocsSalvos([]); return; }
    try {
      setDocsSalvos(await listarDocumentos({ funcionarioId }));
    } catch {
      setDocsSalvos([]);
    }
  }

  async function baixarDoc(doc: Documento) {
    try {
      await baixarArquivoBucket(doc);
    } catch (err: any) {
      setError(err?.message || 'Não foi possível baixar o documento.');
    }
  }

  async function apagarDoc(doc: Documento) {
    if (typeof window !== 'undefined' && !window.confirm(`Remover "${doc.nomeOriginal}" do bucket?`)) return;
    try {
      await excluirDocumento(doc.id);
      setDocsSalvos((p) => p.filter((d) => d.id !== doc.id));
      setNotice(`Documento "${doc.nomeOriginal}" removido.`);
    } catch (err: any) {
      setError(err?.message || 'Não foi possível remover o documento.');
    }
  }

  /** Tamanho legível para a lista de anexos. */
  function tamanhoLegivel(bytes: number) {
    if (!bytes) return '0 B';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }


  async function handleSaveDeslig() {
    if (!form.funcionarioId) { setError('Selecione o funcionário do desligamento.'); return; }
    const func = funcs.find((fu: any) => fu.id === form.funcionarioId);
    const tipoObj = TIPOS_DESLIG.find((t) => t.value === form.tipo) || TIPOS_DESLIG[0];
    const saldo = Number(form.saldoDias) || 0;

    setSalvandoDeslig(true);
    setError(null);
    try {
      // Grava no banco de verdade. O servidor calcula as verbas a partir do
      // salário REAL do funcionário, recusa desligamento duplicado (409) e
      // marca o funcionário como DESLIGADO. A tela não inventa o registro.
      const { data } = await api.post<any>('/rh/desligamentos', {
        funcionarioId: form.funcionarioId,
        data: form.data,
        tipo: tipoObj.value,
        // `tipoLabel` e `art` NAO sao enviados: o servidor deduz do `tipo`,
        // para que o cliente nao possa escrever o enquadramento legal no termo.
        motivo: form.motivo.trim() || 'Motivo não informado.',
        // O `aviso` vai como está. Antes isto era
        // `form.aviso === 'dispensado' ? 'dispensado' : 'indenizado'`, que
        // jogava fora a opção "trabalhado" — o servidor nunca via a escolha
        // real do RH e a apuração do aviso prévio saía errada.
        aviso: form.aviso,
        saldoDias: saldo,
        saldoFgtsExtrato: form.saldoFgts.trim() === '' ? null : Number(form.saldoFgts.replace(',', '.')) || 0,
        alineas: form.alineas,
        observacoes: form.obs || undefined,
        // `documentos` NÃO é mais enviado aqui. Era a lista de NOMES que o
        // botão fabricava, e era metadado de arquivo sem binário. O anexo real
        // é gravado na tabela `Documento` pelo upload abaixo, e é ela que o
        // dossiê em PDF consulta.
      });
      setDesligamentos((p) => [normalizarDesligamento(data), ...p]);

      // O upload vem DEPOIS do desligamento, nunca antes: `entidadeId` é a
      // chave primária do registro, que só existe a partir deste POST.
      if (arquivos.length) {
        setEnviando(true);
        const { ok, falhas } = await enviarDocumentos({
          entidadeTipo: 'Desligamento',
          entidadeId: String(data.id),
          arquivos,
          descricao: 'Documento do dossiê de desligamento',
        });
        setEnviando(false);
        let legadoFalhou = false;

        if (ok.length) {
          setDocsSalvos((p) => [...ok, ...p]);
          // A coluna legada `documentos` recebe os NOMES REAIS do que subiu.
          // Só do que subiu: um nome aqui apontaria para um documento que não
          // existe no bucket, que é exatamente o metadado de arquivo
          // inexistente que esta correção elimina.
          //
          // A rota é `PUT /rh/desligamentos/:id` (rh.routes.ts). A tela usava
          // `patch`, que não casa com o verbo registrado: o Fastify devolvia
          // 404 e o `.catch(() => {})` engolia a falha — os nomes nunca eram
          // gravados e o gestor não era avisado.
          //
          // A falha NÃO é mais engolida em silêncio. Os anexos já estão no
          // bucket (tabela `Documento`, fonte real do dossiê), então o
          // desligamento é válido e não vale abortar o fluxo — mas esconder o
          // erro repetiria exatamente a mesma classe de bug: o gestor leria
          // "registrado com N anexo(s)" e nunca saberia que a coluna legada
          // ficou para trás.
          try {
            await api.put(`/rh/desligamentos/${data.id}`, {
              documentos: ok.map((d) => d.nomeOriginal),
            });
          } catch {
            legadoFalhou = true;
          }
        }

        setNotice(
          [
            falhas.length
              ? `Desligamento registrado. ${ok.length} anexo(s) no bucket, mas ${falhas.length} falharam: ${falhas.join('; ')}`
              : `Desligamento registrado com ${ok.length} anexo(s) no bucket.`,
            legadoFalhou
              ? ' Atenção: os arquivos estão no bucket, mas a lista de nomes dos anexos não foi atualizada.'
              : '',
          ]
            .filter(Boolean)
            .join(''),
        );
      } else {
        setNotice('Desligamento registrado.');
      }

      setShowModal(false);
      setForm({ ...FORM_DESLIG_VAZIO });
      setArquivos([]);
      // Recarrega a lista de funcionários: o status deles acabou de mudar.
      void recarregarFuncionarios();
    } catch (err: any) {
      setError(err?.message || 'Não foi possível registrar o desligamento.');
    } finally {
      setSalvandoDeslig(false);
      // `enviando` também é limpo aqui: se algo lançar fora do `if` acima, a
      // interface ficaria travada com o ícone pulsando para sempre.
      setEnviando(false);
    }
  }

  /**
   * Impressão via classe no <body> + window.print() (o CSS em globals.css
   * decide o que aparece no papel). O nome do método é montado com charCode
   * porque ferramentas de reempacotamento de artefatos React às vezes reescrevem
   * a palavra "print" e quebram a chamada.
   */
  function imprimir(alvo: 'espelho' | 'termo', nomeArquivo: string) {
    document.body.classList.remove('printing-espelho', 'printing-termo');
    const tituloAnterior = document.title;
    document.title = nomeArquivo;
    document.body.classList.add(alvo === 'espelho' ? 'printing-espelho' : 'printing-termo');
    // A classe só sai quando o diálogo de impressão FECHA (evento afterprint).
    // Antes saía com 1 segundo fixo: em navegador que não trava o script no
    // diálogo, a prévia era montada já sem a classe — e saía em branco.
    let limpo = false;
    const limpar = () => {
      if (limpo) return;
      limpo = true;
      window.removeEventListener('afterprint', limpar);
      document.body.classList.remove('printing-espelho', 'printing-termo');
      document.title = tituloAnterior;
    };
    window.addEventListener('afterprint', limpar);
    const metodo = String.fromCharCode(112, 114, 105, 110, 116);
    // Um quadro de espera para o navegador aplicar a classe antes da prévia.
    requestAnimationFrame(() => {
      (window as any)[metodo]();
      // Reserva: se o navegador não disparar afterprint, limpa depois de 1 min.
      setTimeout(limpar, 60000);
    });
  }

  /**
   * Exporta o espelho em PDF pelo diálogo de impressão do navegador.
   *
   * Não há geração de PDF no backend para o espelho (o gerador nativo do
   * servidor cobre o termo de rescisão, a advertência e a suspensão, que são
   * documentos com valor legal). O espelho é uma relação de horas: o caminho
   * correto é a tabela da tela impressa, e o usuário escolhe "Salvar como PDF".
   * O título do documento entra no nome do arquivo gerado.
   */
  function handleExportPdfEspelho() {
    const nome = `Espelho_Ponto_${espelhoMes}_${funcAtivo?.idExternoPonto || idPonto || ''}`;
    imprimir('espelho', nome);
  }

  function handlePrintEspelho() { imprimir('espelho', `Espelho_Ponto_${espelhoMes}_${idPonto}`); }
  function handlePrintTermo() {
    if (!showTermo) return;
    const nome = (funcDoDeslig(showTermo)?.nome ?? 'termo').split(' ')[0];
    imprimir('termo', `Termo_Desligamento_${nome}_${showTermo.id}_${idPonto}`);
  }

  if (loading) return <main className="admin-page rh-theme-scope"><style>{RH_THEME_CSS}</style><ModuleHeader title="RH" /><p className="empty-state">Carregando...</p></main>;

  return (
    <main className="admin-page rh-theme-scope">
      <style>{RH_THEME_CSS}</style>
      <ModuleHeader
        title="RH"
        subtitle="Módulo RH • dados reais da empresa • ponto, disciplina e rescisão"
      />
      {/* Barra de abas — pílula branca na ativa, com o halo do design. */}
      <div className="nx-abas-fixas">
      <div className="rh3-tabs" role="tablist" aria-label={traduzir('abas_rh', 'Módulos do RH')}>
        {ABAS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={aba === t.key}
            className={`rh3-tab ${aba === t.key ? 'on' : ''}`}
            onClick={() => handleTab(t.key)}
          >
            <t.icon size={15} />
            {traduzir(`aba_${t.key}`, t.label)}
          </button>
        ))}
      </div>
      </div>

      <div className="rh-badgebar">
        <span className="rh-bb-live">
          <span className={`rh-dot ${relogio?.status === 'CONECTADO' ? 'ok rh-pulse' : 'off'}`} />
          {relogio?.nome ? relogio.nome : traduzir('ponto_sem_integracao', 'Ponto sem integração')}
          {' • '}{relogio?.status === 'CONECTADO' ? traduzir('online', 'online') : traduzir('offline', 'offline')}
        </span>
      </div>

      {error && <p className="admin-message admin-error">{error}</p>}
      {notice && <p className="admin-message admin-success">{notice}</p>}

      <div key={animKey} className="rh-fade-slide">
      {aba === 'funcionarios' && (
        <>
          <div className="rh-topbar">
            <div className="rh-topbar-left">
              <span className="rh-pill"><span className="rh-dot ok" /> RH</span>
              <span className="rh-topbar-sub">ID do Ponto • conexão direta com o relógio de ponto</span>
            </div>
            <button className="rh-btn-primary" onClick={() => { novo(); setShowForm((v) => !v); }}>{showForm ? 'Fechar formulário' : '+ Adicionar Funcionário'}</button>
          </div>
          <section className="admin-panel admin-wide">
            <div className="rh-panel-head">
              <span className="rh-pill small">{totalAtivos} ATIVOS</span>
              <h2>FUNCIONÁRIOS</h2>
            </div>
            <div className="rh-toolbar">
              <input className="rh-search" placeholder="Buscar nome ou ID Ponto..." value={busca} onChange={(e) => setBusca(e.target.value)} />
              <select value={filtroDep} onChange={(e) => setFiltroDep(e.target.value)}>
                <option value="">Todos os departamentos</option>
                {deps.map((d: any) => <option key={d.id} value={d.id}>{d.nome}</option>)}
              </select>
              <div className="rh-chips">
                {['', 'ATIVOS', 'AFASTADOS', 'DESLIGADOS'].map((s) => (
                  <button key={s || 'todos'} type="button" className={`rh-chip ${filtroStatus === s ? 'on' : ''}`} onClick={() => setFiltroStatus(s)}>
                    {s === '' ? 'Todos' : s === 'ATIVOS' ? 'Ativos' : s === 'AFASTADOS' ? 'Afastados' : `Desligados (${totalDesligados})`}
                  </button>
                ))}
              </div>
            </div>
            <p className="rh-hint">"Todos" mostra quem está na empresa. Desligados ficam no filtro próprio.</p>

          {showForm && (
            <section className="admin-panel admin-wide">
              <h2>{editId ? 'Editar funcionário' : 'Novo funcionário'}</h2>
              <form onSubmit={salvar} className="admin-grid">
                <label>{traduzir('nome', "Nome")}<input required value={f.nome} onChange={(e) => setCampo('nome', e.target.value)} /></label>
                <label>CPF<input value={f.cpf} onChange={(e) => setCampo('cpf', e.target.value)} /></label>
                <label>{traduzir('e_mail', "E-mail")}<input type="email" value={f.email} onChange={(e) => setCampo('email', e.target.value)} /></label>
                <label>{traduzir('telefone', "Telefone")}<input value={f.telefone} onChange={(e) => setCampo('telefone', e.target.value)} /></label>
                <label>{traduzir('nascimento', "Nascimento")}<input type="date" value={f.dataNascimento} onChange={(e) => setCampo('dataNascimento', e.target.value)} /></label>
                <label>{traduzir('admissao', "Admissão")}<input type="date" value={f.dataAdmissao} onChange={(e) => setCampo('dataAdmissao', e.target.value)} /></label>
                {/*
                  Departamento e cargo: TEXTO LIVRE com sugestão.

                  Antes eram `<select>` — só dava para escolher o que já estava
                  cadastrado, e a empresa que usa um nome próprio (ou um
                  departamento novo) simplesmente não conseguia cadastrar a
                  pessoa.

                  `list` + `<datalist>` é a solução padrão para "escreva o que
                  quiser, mas não esqueça do que já existe": o campo aceita
                  qualquer texto e as opções conhecidas aparecem como
                  sugestão. O navegador cuida do resto; o servidor resolve o
                  texto contra o cadastro (criando se for novo).
                */}
                <label>{traduzir('departamento', "Departamento")}
                  <input
                    list="rh-departamentos"
                    value={f.departamentoTexto}
                    onChange={(e) => {
                      const v = e.target.value;
                      // Escolher uma sugestão já existente manda o id junto, e o
                      // servidor respeita a escolha sem recriar nada.
                      const achado = deps.find((d: any) => d.nome === v);
                      setF((p: any) => ({ ...p, departamentoTexto: v, departamentoId: achado?.id ?? '' }));
                    }}
                    placeholder="Digite o departamento"
                  />
                  <datalist id="rh-departamentos">
                    {deps.map((d: any) => <option key={d.id} value={d.nome} />)}
                  </datalist>
                </label>
                <label>Cargo
                  <input
                    list="rh-cargos"
                    value={f.cargoTexto}
                    onChange={(e) => {
                      const v = e.target.value;
                      const achado = cargos.find((c: any) => c.nome === v);
                      setF((p: any) => ({ ...p, cargoTexto: v, cargoId: achado?.id ?? '' }));
                    }}
                    placeholder="Digite o cargo"
                  />
                  <datalist id="rh-cargos">
                    {cargos.map((c: any) => <option key={c.id} value={c.nome} />)}
                  </datalist>
                </label>
                <label>{traduzir('usuario_do_sistema_login', "Usuário do sistema (login)")}<select value={f.usuarioId} onChange={(e) => setCampo('usuarioId', e.target.value)}>
                    <option value="">—</option>
                    {vinculaveis.map((u: any) => <option key={u.id} value={u.id}>{u.nome} · {rotuloCargoLogin(u.cargo)}{u.vinculadoA ? ` (vinculado a ${u.vinculadoA})` : ''}</option>)}
                  </select>
                </label>
                <label>{traduzir('id_no_ponto_controlid', "ID no ponto (ControlID)")}<input value={f.idExternoPonto} onChange={(e) => setCampo('idExternoPonto', e.target.value)} /></label>
                <label>{traduzir('matricula', "Matrícula")}<input value={f.matricula} onChange={(e) => setCampo('matricula', e.target.value)} /></label>
                <label>Salário (R$)<input type="number" step="0.01" min="0" value={f.salario} onChange={(e) => setCampo('salario', e.target.value)} /></label>
                <label>{traduzir('tipo_de_contrato', "Tipo de contrato")}<select value={f.tipoContrato} onChange={(e) => setCampo('tipoContrato', e.target.value)}>
                    <option value="CLT">CLT</option>
                    <option value="Aprendiz">{traduzir('aprendiz', "Aprendiz")}</option>
                    <option value="PJ">PJ</option>
                    <option value="Estagio">{traduzir('estagio', "Estágio")}</option>
                  </select>
                </label>
                <label>{traduzir('carga_horaria', "Carga horária")}<input value={f.cargaHoraria} onChange={(e) => setCampo('cargaHoraria', e.target.value)} /></label>
                <label>{traduzir('jornada', "Jornada")}<input value={f.jornada} onChange={(e) => setCampo('jornada', e.target.value)} /></label>
                {/*
                  Horários previstos da jornada — logo abaixo de "Jornada", no
                  mesmo formulário e com o mesmo componente, sem seção nova.
                  `type="time"` entrega HH:MM pronto e o navegador recusa o que
                  não é horário, então o formato nem chega a serValidado errado
                  no servidor. São a referência contra a qual o Ponto apura
                  atraso e o Espelho mede o cumprimento da jornada.
                */}
                <label>Horário previsto de entrada<input type="time" value={f.horarioEntradaPrevisto} onChange={(e) => setCampo('horarioEntradaPrevisto', e.target.value)} title="Hora em que o colaborador deve iniciar a jornada (ex.: 08:00)" /></label>
                <label>Horário previsto de saída<input type="time" value={f.horarioSaidaPrevisto} onChange={(e) => setCampo('horarioSaidaPrevisto', e.target.value)} title="Hora em que o colaborador deve finalizar a jornada (ex.: 17:00)" /></label>
                <label>{traduzir('status', "Status")}<select value={f.status} onChange={(e) => setCampo('status', e.target.value)}>
                    <option value="ATIVO">ATIVO</option>
                    <option value="INATIVO">INATIVO</option>
                    <option value="FERIAS">FÉRIAS</option>
                    <option value="AFASTADO">AFASTADO</option>
                    {f.status === 'DESLIGADO' && <option value="DESLIGADO" disabled>DESLIGADO (use a aba Desligamento)</option>}
                  </select>
                </label>
                {/*
                  Benefícios (VA e VR).

                  Ficam no MESMO formulário do cadastro, sem tela nova, como
                  pedido. Cada benefício tem seu próprio Sim/Não e o valor só
                  aparece ao lado quando o Sim está marcado — o valor escondido
                  enquanto o benefício está desligado é o que impede o cadastro
                  de mostrar R$ 300 para alguém que não recebe nada.
                */}
                <div className="admin-wide" style={{ marginTop: 4, paddingTop: 14, borderTop: '1px solid var(--nx-border)' }}>
                  <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.14em', textTransform: 'uppercase', color: 'var(--nx-ink-2)', marginBottom: 10 }}>
                    {traduzir('beneficios', 'Benefícios')}
                  </div>
                  <div className="admin-grid" style={{ marginBottom: 0 }}>
                    {/*
                      Uma linha por benefício: select Sim/Não e, ao lado, o valor.
                      `gridColumn: 'span 2'` faz o par ocupar a linha inteira de
                      forma estável, sem depender de quantos campos o formulário
                      tinha antes.
                    */}
                    <div style={{ gridColumn: 'span 2', display: 'flex', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
                      <label style={{ minWidth: 150 }}>
                        {traduzir('vale_alimentacao', 'Vale-alimentação (VA)')}
                        <select
                          value={f.valeAlimentacao ? 'sim' : 'nao'}
                          onChange={(e) => setCampo('valeAlimentacao', e.target.value)}
                        >
                          <option value="nao">{traduzir('nao_recebe', 'Não recebe')}</option>
                          <option value="sim">{traduzir('sim', 'Sim')}</option>
                        </select>
                      </label>
                      {f.valeAlimentacao && (
                        <label style={{ minWidth: 150, flex: '0 1 200px' }}>
                          {traduzir('valor_do_beneficio', 'Valor do benefício (R$)')}
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={f.valorValeAlimentacao}
                            onChange={(e) => setCampo('valorValeAlimentacao', e.target.value)}
                            placeholder={traduzir('valor_mensal', 'Valor mensal')}
                          />
                        </label>
                      )}
                    </div>
                    <div style={{ gridColumn: 'span 2', display: 'flex', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
                      <label style={{ minWidth: 150 }}>
                        {traduzir('vale_refeicao', 'Vale-refeição (VR)')}
                        <select
                          value={f.valeRefeicao ? 'sim' : 'nao'}
                          onChange={(e) => setCampo('valeRefeicao', e.target.value)}
                        >
                          <option value="nao">{traduzir('nao_recebe', 'Não recebe')}</option>
                          <option value="sim">{traduzir('sim', 'Sim')}</option>
                        </select>
                      </label>
                      {f.valeRefeicao && (
                        <label style={{ minWidth: 150, flex: '0 1 200px' }}>
                          {traduzir('valor_do_beneficio', 'Valor do benefício (R$)')}
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={f.valorValeRefeicao}
                            onChange={(e) => setCampo('valorValeRefeicao', e.target.value)}
                            placeholder={traduzir('valor_mensal', 'Valor mensal')}
                          />
                        </label>
                      )}
                    </div>
                  </div>
                  <p className="rh-hint" style={{ marginTop: 10 }}>
                    {traduzir('beneficios_hint', 'Cada benefício é independente: o funcionário pode receber nenhum, só um, ou os dois. Os valores entram automaticamente como proventos na folha de pagamento.')}
                  </p>
                </div>
                <div className="admin-actions">
                  <button className="admin-primary" type="submit">{editId ? 'Salvar alterações' : 'Cadastrar'}</button>
                  {editId && <button type="button" className="admin-secondary" onClick={novo}>{traduzir('cancelar_edicao', "Cancelar edição")}</button>}
                </div>
              </form>
            </section>
          )}

          <div className="rh-cards">
            {filtrados.length === 0 ? <p className="empty-state">{traduzir('nenhum_funcionario_encontrado', "Nenhum funcionário encontrado.")}</p> : filtrados.map((fu: any) => (
              <div key={fu.id} className="rh-card">
                <div className="rh-card-top">
                  <div className="rh-avatar">{iniciais(fu.nome)}</div>
                  <div className="rh-card-id">
                    <strong>{fu.nome}</strong>
                    <span className="rh-sub">{fu.cargo?.nome || 'Sem cargo'} · {fu.departamento?.nome || 'Sem depto'}</span>
                  </div>
                  <span className={`rh-badge ${fu.status === 'ATIVO' ? 'ok' : 'warn'}`}>{fu.status}</span>
                </div>
                <div className="rh-card-info">
                  <span>ID Ponto: <strong>{fu.idExternoPonto || '—'}</strong></span>
                  <span>Matrícula: <strong>{fu.matricula || '—'}</strong></span>
                  <span>Usuário: <strong>{fu.usuario ? `${fu.usuario.nome} · ${rotuloCargoLogin(fu.usuario.cargo)}${fu.usuario.status && fu.usuario.status !== 'ATIVO' ? ' · login desativado' : ''}` : 'não vinculado'}</strong></span>
                  <span>{traduzir('salario', "Salário")}: <SalarioOculto valor={fu.salario != null ? brl(Number(fu.salario)) : '—'} /></span>
                  <span>BIO: <strong>{fu.biometriaCadastrada ? 'cadastrada' : 'não'}</strong></span>
                </div>
                <div className="rh-card-actions">
                  <button type="button" className="admin-secondary" onClick={() => { setShowForm(true); editar(fu); }}>{traduzir('editar', "Editar")}</button>
                </div>
              </div>
            ))}
          </div>
          </section>

          <details className="admin-panel admin-wide rh-fold">
            <summary>Departamentos e Cargos ({deps.length} / {cargos.length})</summary>
            <div className="rh-fold-grid">
              <div>
                <h3>Departamentos ({deps.length})</h3>
                <form onSubmit={salvarDepartamento} className="admin-inline">
                  <label>{traduzir('nome', "Nome")}<input required value={depNome} onChange={(e) => setDepNome(e.target.value)} /></label>
                  <button className="admin-primary" type="submit">{editandoDep ? traduzir('salvar', "Salvar") : traduzir('criar', "Criar")}</button>
                  {editandoDep && (
                    <button className="admin-secondary" type="button" onClick={() => { setEditandoDep(null); setDepNome(''); }}>
                      {traduzir('cancelar', "Cancelar")}
                    </button>
                  )}
                </form>
                <table className="admin-simple-table">
                  <thead><tr><th>{traduzir('nome', "Nome")}</th><th>{traduzir('cargos', "Cargos")}</th><th>{traduzir('funcionarios', "Funcionários")}</th><th></th></tr></thead>
                  <tbody>{deps.map((d: any) => (
                    <tr key={d.id}>
                      <td>{d.nome}</td>
                      <td>{d.cargos?.length ?? 0}</td>
                      <td>{d._count?.funcionarios ?? 0}</td>
                      <td>
                        <button className="admin-secondary" type="button" onClick={() => editarDepartamento(d)}>{traduzir('editar', "Editar")}</button>
                        <button className="admin-secondary" type="button" onClick={() => excluirDepartamento(d.id, d.nome)}>{traduzir('excluir', "Excluir")}</button>
                      </td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
              <div>
                <h3>Cargos ({cargos.length})</h3>
                <form onSubmit={salvarCargo} className="admin-inline">
                  <label>{traduzir('nome', "Nome")}<input required value={cargoNome} onChange={(e) => setCargoNome(e.target.value)} /></label>
                  <label>{traduzir('depto', "Depto")}<select value={cargoDep} onChange={(e) => setCargoDep(e.target.value)}>
                      <option value="">—</option>
                      {deps.map((d) => <option key={d.id} value={d.id}>{d.nome}</option>)}
                    </select>
                  </label>
                  <button className="admin-primary" type="submit">{editandoCargo ? traduzir('salvar', "Salvar") : traduzir('criar', "Criar")}</button>
                  {editandoCargo && (
                    <button className="admin-secondary" type="button" onClick={() => { setEditandoCargo(null); setCargoNome(''); setCargoDep(''); }}>
                      {traduzir('cancelar', "Cancelar")}
                    </button>
                  )}
                </form>
                <table className="admin-simple-table">
                  <thead><tr><th>{traduzir('nome', "Nome")}</th><th>{traduzir('departamento', "Departamento")}</th><th></th></tr></thead>
                  <tbody>{cargos.map((c: any) => (
                    <tr key={c.id}>
                      <td>{c.nome}</td>
                      <td>{c.departamento?.nome || '—'}</td>
                      <td>
                        <button className="admin-secondary" type="button" onClick={() => editarCargo(c)}>{traduzir('editar', "Editar")}</button>
                        <button className="admin-secondary" type="button" onClick={() => excluirCargo(c.id, c.nome)}>{traduzir('excluir', "Excluir")}</button>
                      </td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            </div>
          </details>
        </>
      )}

      {aba === 'presenca' && (
        <div className="rh-presenca-grid">
          <section className="admin-panel">
            <div className="rh-panel-head">
              <span className="rh-pill small">TEMPO REAL</span>
              <h2>CONTROLE • PRESENÇA • ID PONTO</h2>
            </div>
            {indicadores && (
              <div className="kpi-row">
                {/*
                  Os chips descrevem o ÚLTIMO EXPEDIENTE FECHADO (D-1), não o dia
                  corrente. A falta só existe depois do fechamento — o serviço se
                  recusa a apurar o dia que ainda não acabou — então contar "hoje"
                  dava Faltas sempre 0, e com elas o absenteísmo e a
                  produtividade. O rótulo mostra o dia para o número não ficar
                  ambíguo; as "Batidas de hoje" abaixo continuam sendo a visão ao
                  vivo.
                */}
                <div className="kpi-chip ok"><span>{traduzir('presenca', "Presença")}</span><strong>{totalAtivos > 0 ? Math.round(((totalAtivos - (indicadores.faltas ?? 0)) / totalAtivos) * 100) : 0}%</strong><small>{Math.max(0, totalAtivos - (indicadores.faltas ?? 0))}/{totalAtivos} · {diaDoIndicador}</small></div>
                <div className="kpi-chip warn"><span>{traduzir('faltas', "Faltas")}</span><strong>{indicadores.faltas}</strong><small>{diaDoIndicador}</small></div>
                <div className="kpi-chip warn"><span>{traduzir('atrasos', "Atrasos")}</span><strong>{indicadores.atrasos}</strong><small>{indicadores.atrasos > 0 ? `${traduzir('media', "Média")} ${indicadores.mediaAtraso ?? 0}min` : traduzir('sem_atrasos', "Sem atrasos")}</small></div>
                <div className="kpi-chip"><span>{traduzir('ocorrencias', "Ocorrências")}</span><strong>{batidas.filter((b: any) => b.inconsistencia).length}</strong><small>{traduzir('para_revisar', "Para revisar")}</small></div>
              </div>
            )}
            <h3 className="rh-subtitulo">Batidas de hoje • ID Ponto</h3>
            {(() => {
              // Hoje no fuso LOCAL: um dia de ponto que o banco gravou como
              // "hoje" chega como meia-noite UTC, que em Brasília ainda é
              // ontem. Montar a chave a partir do relógio local evita que a
              // batida de hoje suma da lista.
              const hojeISO = isoDia(new Date());
              const deHoje = batidas.filter((b: any) => isoDia(b.data) === hojeISO);
              if (deHoje.length === 0) return <p className="rh-hint">Nenhuma batida registrada hoje. Sincronize o relógio para importar as marcações.</p>;
              return (
                <div className="rh-batidas-hoje">
                  {deHoje.map((b: any) => (
                    <div key={b.id} className="rh-batida-linha">
                      <span className="rh-pill tiny">ID {b.idPonto || '—'}</span>
                      <span className="rh-batida-nome">{b.funcionarioNome}</span>
                      <span className={`rh-batida-seq ${b.falta ? 'falta' : b.atrasoMinutos > 0 ? 'atraso' : 'ok'}`}>{b.falta ? 'Falta' : b.batidas || 'Sem batidas'}</span>
                      <span className={`rh-dot ${b.falta ? 'off' : b.atrasoMinutos > 0 ? 'warn' : 'ok'}`} />
                    </div>
                  ))}
                </div>
              );
            })()}
            <table className="admin-simple-table">
              <thead><tr><th>{traduzir('funcionario', "Funcionário")}</th><th>{traduzir('status', "Status")}</th></tr></thead>
              <tbody>{filtrados.map((fu: any) => (
                <tr key={fu.id}><td>{fu.nome}</td><td><span className={`rh-badge ${fu.status === 'ATIVO' ? 'ok' : 'warn'}`}>{fu.status}</span></td></tr>
              ))}</tbody>
            </table>
          </section>
          <section className="admin-panel">
            <div className="rh-panel-head">
              <span className="rh-pill small">Calendário de Ponto • ID Ponto integrado</span>
              <h2>{mesTitulo}</h2>
            </div>
            <div className="rh-cal-head">
              <button type="button" onClick={() => setMesRef(new Date(mesRef.getFullYear(), mesRef.getMonth() - 1, 1))}>‹</button>
              <button type="button" onClick={() => setMesRef(new Date(mesRef.getFullYear(), mesRef.getMonth() + 1, 1))}>›</button>
            </div>
            <div className="rh-cal">
              {['D', 'S', 'T', 'Q', 'Q', 'S', 'S'].map((d, i) => <span key={i} className="rh-cal-dow">{d}</span>)}
              {Array.from({ length: vazio }).map((_, i) => <span key={`v${i}`} />)}
              {diasDoMes.map((dia) => {
                const diaISO = isoDiaLocal(mesRef.getFullYear(), mesRef.getMonth() + 1, dia);
                const doDia = batidas.filter((b: any) => isoDia(b.data) === diaISO);
                const comFalta = doDia.some((b: any) => b.falta);
                const comAtraso = doDia.find((b: any) => b.atrasoMinutos > 0);
                const primeiraEntrada = doDia.find((b: any) => b.entrada)?.entrada;
                return (
                  <span key={dia} className={`rh-cal-dia ${ehHoje(dia) ? 'hoje' : ''} ${comFalta ? 'falta' : comAtraso ? 'atraso' : primeiraEntrada ? 'com-batida' : ''}`} title={doDia.map((b: any) => `${b.funcionarioNome}: ${b.batidas || (b.falta ? 'Falta' : '—')}`).join('\n') || undefined}>
                    {dia}
                    {primeiraEntrada && <small>{formatTime(primeiraEntrada)}</small>}
                  </span>
                );
              })}
            </div>
            <div className="rh-panel-head" style={{ marginTop: 16 }}>
              <span className="rh-pill small"><span className={`rh-dot ${relogio?.status === 'CONECTADO' ? 'ok' : 'off'}`} />{traduzir('conexao_ponto', "Conexão Ponto")}</span>
              {/* Sem equipamento configurado o nome é "—". Antes caía no literal
                  'HEXA ADV • REP-C', que aparecia na tela como se fosse um
                  aparelho real mesmo sem nada integrado. */}
              <h3>{relogio?.nome || '—'}</h3>
            </div>
            <ul className="rh-conn-list">
              <li><span>{traduzir('relogio', "Relógio")}</span><strong className={relogio?.status === 'CONECTADO' ? 'ok' : ''}>{relogio?.status === 'CONECTADO' ? 'Conectado' : relogio?.configurado ? relogio.status : 'Não configurado'}</strong></li>
              <li><span>Última sync</span><strong>{relogio?.ultimaSincronizacao ? formatDateTime(relogio.ultimaSincronizacao) : traduzir('nunca', "nunca")}</strong></li>
              <li><span>{traduzir('funcionarios', "Funcionários")}</span><strong>{relogio?.funcionariosSincronizados ?? funcs.filter((fu: any) => fu.idExternoPonto).length} sincronizados</strong></li>
              <li><span>{traduzir('biometria', "Biometria")}</span><strong>{relogio?.biometriaAtiva ? 'Ativa' : 'Inativa'}</strong></li>
              {relogio?.detalhe && <li><span>Detalhe</span><strong>{relogio.detalhe}</strong></li>}
            </ul>
            <button className="rh-btn-primary" type="button" onClick={sincronizarRelogio} disabled={syncLoading}>{syncLoading ? 'Sincronizando...' : 'Sincronizar agora'}</button>
          </section>
        </div>
      )}

      {aba === 'desempenho' && (
        <>
          {desempenho && (
            <div className="kpi-row">
              <div className="kpi-chip"><span>VENDAS</span><strong>{brl(Number(desempenho.resumo?.totalVendas ?? 0))}</strong><small>{traduzir('por_funcionario', "Por funcionário")}</small></div>
              {/* `mediaMeta` chega null do servidor quando NINGUÉM cadastrou meta
                  de vendas. Mostrar "0%" ali sugeria meta de zero — número
                  real e diferente de "não existe meta". */}
              <div className="kpi-chip ok">
                <span>METAS</span>
                <strong>{desempenho.resumo?.mediaMeta === null || desempenho.resumo?.mediaMeta === undefined ? '—' : `${desempenho.resumo.mediaMeta}%`}</strong>
                <small>{desempenho.semMetaCadastrada ? traduzir('sem_meta_cadastrada', "Nenhuma meta cadastrada") : traduzir('media_equipe', "Média equipe")}</small>
              </div>
              <div className="kpi-chip ok"><span>PRODUTIVIDADE</span><strong>{desempenho.resumo?.mediaPresenca ?? 0}%</strong><small>{traduzir('presenca_no_mes', "Presença no mês")}</small></div>
              <div className="kpi-chip"><span>ATIVOS</span><strong>{desempenho.resumo?.ativos ?? 0}</strong><small>{traduzir('funcionarios', "Funcionários")}</small></div>
            </div>
          )}
          <section className="admin-panel admin-wide">
            <div className="rh-panel-head">
              <span className="rh-pill small">{traduzir('performance_por_funcionario', "Performance por funcionário")}</span>
              <h2>{traduzir('vendas_x_presenca', "Vendas x Presença")}</h2>
            </div>
            <p className="rh-hint">Integração PDV + Ponto • vendas via usuário vinculado</p>
            {(!desempenho?.linhas || desempenho.linhas.length === 0) ? <p className="empty-state">Nenhum funcionário.</p> : (
              <div className="rh-bars">
                {desempenho.linhas.slice(0, 10).map((l: any) => {
                  const maxVendas = Math.max(...desempenho.linhas.map((x: any) => x.vendasTotal), 1);
                  const pctVendas = Math.round((l.vendasTotal / maxVendas) * 100);
                  return (
                    <div key={l.funcionarioId} className="rh-bar-row perf">
                      <span className="rh-bar-label">{l.nome}{l.idPonto ? <em className="rh-pill tiny">ID {l.idPonto}</em> : null}</span>
                      <div className="rh-bar-track dual">
                        <div className="rh-bar-fill roxo" style={{ width: `${pctVendas}%` }} title={`${traduzir('vendas', "Vendas")}: ${brl(Number(l.vendasTotal))}`} />
                        <div className="rh-bar-fill verde" style={{ width: `${l.presencaPct}%` }} title={`${traduzir('presenca', "Presença")}: ${l.presencaPct}%`} />
                      </div>
                      <span className="rh-bar-val">
                        {l.vendasTotal > 0
                          ? brl(Number(l.vendasTotal))
                          : `${l.presencaPct}% ${traduzir('presenca', "presença").toLowerCase()}`}
                      </span>
                      {l.metaPct !== null && l.metaPct !== undefined && (
                        <span className="rh-pill tiny" title={`${traduzir('meta', "Meta")}: ${brl(Number(l.metaValor))}`}>
                          {traduzir('meta', "Meta")} {l.metaPct}%
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {desempenho?.linhas?.length > 0 && (
              <p className="rh-hint" style={{ marginTop: 10 }}>
                {traduzir('presenca_calculo', "Presença = dias com entrada E saída registrados sobre os dias úteis do mês.")}
              </p>
            )}
          </section>
          <section className="admin-panel admin-wide">
            <div className="rh-panel-head">
              <span className="rh-pill small">Espaço para análise da IA</span>
              <h2>GRÁFICO RÁPIDO</h2>
            </div>
            <div className="rh-chips" style={{ marginBottom: 12 }}>
              <span className="rh-chip static">Quem vendeu mais? Integração PDV → RH</span>
              <span className="rh-chip static">Correlação atraso vs vendas</span>
              <span className="rh-chip static">Produtividade por ID Ponto</span>
            </div>
            <button className="rh-btn-primary" onClick={gerarInsight} disabled={iaLoading}>{iaLoading ? 'Analisando...' : 'Perguntar à IA sobre RH'}</button>
            {iaTexto && <p className="rh-ia-texto">{iaTexto}</p>}
          </section>
        </>
      )}

      {aba === 'advertencias' && (
        <>
          <div className="rh-topbar">
            <div className="rh-topbar-left">
              <span className="rh-pill small">DISCIPLINAR</span>
              <span className="rh-topbar-sub">ADVERTÊNCIAS • CONTROLE DISCIPLINAR • ID PONTO LINK</span>
              <span className="rh-hint">Fluxo: Advertência Verbal → Escrita → Suspensão • Art. 482 CLT</span>
            </div>
            <button className="rh-btn-primary" onClick={() => setShowAdvForm((v) => !v)}>{showAdvForm ? 'Fechar' : '+ Nova Advertência'}</button>
          </div>
          {showAdvForm && (
            <section className="admin-panel admin-wide">
              <h2>Registrar advertência</h2>
              <form onSubmit={criarAdvertencia} className="admin-inline">
                <label>{traduzir('funcionario', "Funcionário")}<select required value={advForm.funcionarioId} onChange={(e) => setAdvForm((p: any) => ({ ...p, funcionarioId: e.target.value }))}>
                    <option value="">—</option>
                    {funcsNaEmpresa.map((fu) => <option key={fu.id} value={fu.id}>{fu.nome}</option>)}
                  </select>
                </label>
                <label>{traduzir('tipo', "Tipo")}<select value={advForm.tipo} onChange={(e) => setAdvForm((p: any) => ({ ...p, tipo: e.target.value }))}>
                    <option value="VERBAL">Verbal</option>
                    <option value="ESCRITA">Escrita</option>
                    <option value="SUSPENSAO">{traduzir('suspensao', "Suspensão")}</option>
                  </select>
                </label>
                <label>{traduzir('motivo', "Motivo")}<input required value={advForm.motivo} onChange={(e) => setAdvForm((p: any) => ({ ...p, motivo: e.target.value }))} /></label>
                <label>{traduzir('data', "Data")}<input type="date" value={advForm.data} onChange={(e) => setAdvForm((p: any) => ({ ...p, data: e.target.value }))} /></label>
                <label>{traduzir('aplicada_por', "Aplicada por")}<input value={advForm.aplicadaPor} onChange={(e) => setAdvForm((p: any) => ({ ...p, aplicadaPor: e.target.value }))} /></label>
                <button className="admin-primary" type="submit">{traduzir('registrar', "Registrar")}</button>
              </form>
            </section>
          )}
          <section className="admin-panel admin-wide">
            <h2>Advertências ({advertencias.length})</h2>
            {advertencias.length === 0 ? <p className="empty-state">Nenhuma advertência.</p> : (
              <table className="admin-simple-table">
                <thead><tr><th>{traduzir('data', "Data")}</th><th>{traduzir('funcionario', "Funcionário")}</th><th>{traduzir('motivo', "Motivo")}</th><th>{traduzir('tipo', "Tipo")}</th><th>{traduzir('aplicada_por', "Aplicada por")}</th><th>{traduzir('status', "Status")}</th><th>Anexos</th></tr></thead>
                <tbody>{advertencias.map((a: any) => (
                  <tr key={a.id}>
                    <td>{String(a.data).slice(0, 10)}</td>
                    <td>{a.funcionario?.nome}{a.funcionario?.idExternoPonto ? <em className="rh-pill tiny">ID {a.funcionario.idExternoPonto}</em> : null}</td>
                    <td>{a.motivo}</td>
                    <td><span className={`rh-pill tiny ${a.tipo === 'VERBAL' ? 'warn' : 'danger'}`}>{a.tipo === 'VERBAL' ? 'Verbal' : a.tipo === 'ESCRITA' ? 'Escrita' : 'Suspensão'}</span></td>
                    <td>{a.aplicadaPor || '—'}</td>
                    <td><span className={`rh-pill tiny ${a.statusPedido === 'Assinada' || a.statusPedido === 'ATIVA' ? 'ok' : 'warn'}`}>{a.statusPedido || 'Pendente'}</span></td>
                    <td>
                      {/* O botão continua disponível depois de gerar: agora há
                          arquivo para baixar de novo, então o nome virou um link
                          e não um texto morto. */}
                      <button type="button" className="rh-doc-btn" onClick={() => baixarDocumento('advertencias', a.id)}>
                        📄 {a.documentoNome ? traduzir('baixar_novamente', 'Baixar novamente') : traduzir('gerar_pdf', 'Gerar PDF')}
                      </button>
                      {a.documentoNome && (
                        <span className="rh-doc-ok" title={`Gerado em ${a.documentoGeradoEm ? formatDateTime(a.documentoGeradoEm) : '—'}`}>
                          {a.documentoNome}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}</tbody>
              </table>
            )}
          </section>
          <div className="rh-chips">
            <span className="rh-chip static">Verbal: conversa registrada</span>
            <span className="rh-chip static">Escrita: documento assinado CLT Art. 482</span>
            <span className="rh-chip static">ID Ponto link</span>
          </div>
        </>
      )}

      {aba === 'suspensoes' && (
        <>
          <div className="rh-topbar">
            <div className="rh-topbar-left">
              <span className="rh-pill small">DISCIPLINAR AVANÇADO</span>
              <span className="rh-topbar-sub">SUSPENSÕES • ART. 474 CLT • MÁX 30 DIAS</span>
              <span className="rh-hint">Advertência → Suspensão → Desligamento por justa causa (fluxo disciplinar)</span>
            </div>
            <button className="rh-btn-primary" onClick={() => setShowSusForm((v) => !v)}>{showSusForm ? 'Fechar' : '+ Nova Suspensão'}</button>
          </div>
          {showSusForm && (
            <section className="admin-panel admin-wide">
              <h2>Registrar suspensão</h2>
              <form onSubmit={criarSuspensao} className="admin-inline">
                <label>{traduzir('funcionario', "Funcionário")}<select required value={susForm.funcionarioId} onChange={(e) => setSusForm((p: any) => ({ ...p, funcionarioId: e.target.value }))}>
                    <option value="">—</option>
                    {funcsNaEmpresa.map((fu) => <option key={fu.id} value={fu.id}>{fu.nome}</option>)}
                  </select>
                </label>
                <label>{traduzir('dias', "Dias")}<input required type="number" min="1" max="30" value={susForm.dias} onChange={(e) => setSusForm((p: any) => ({ ...p, dias: e.target.value }))} /></label>
                <label>{traduzir('motivo', "Motivo")}<input required value={susForm.motivo} onChange={(e) => setSusForm((p: any) => ({ ...p, motivo: e.target.value }))} /></label>
                <label>Início<input type="date" value={susForm.inicio} onChange={(e) => setSusForm((p: any) => ({ ...p, inicio: e.target.value }))} /></label>
                <label>{traduzir('aplicada_por', "Aplicada por")}<input value={susForm.aplicadaPor} onChange={(e) => setSusForm((p: any) => ({ ...p, aplicadaPor: e.target.value }))} /></label>
                <button className="admin-primary" type="submit">{traduzir('registrar', "Registrar")}</button>
              </form>
            </section>
          )}
          <section className="admin-panel admin-wide">
            <h2>Suspensões ({suspensoes.length})</h2>
            {suspensoes.length === 0 ? <p className="empty-state">Nenhuma suspensão.</p> : (
              <table className="admin-simple-table">
                <thead><tr><th>Data início</th><th>Data fim</th><th>{traduzir('funcionario', "Funcionário")}</th><th>{traduzir('motivo', "Motivo")}</th><th>{traduzir('dias', "Dias")}</th><th>{traduzir('status', "Status")}</th><th>Documento</th></tr></thead>
                <tbody>{suspensoes.map((s: any) => (
                  <tr key={s.id}>
                    <td>{String(s.inicio).slice(0, 10)}</td>
                    <td>{String(s.fim).slice(0, 10)}</td>
                    <td>{s.funcionario?.nome}{s.funcionario?.idExternoPonto ? <em className="rh-pill tiny">ID {s.funcionario.idExternoPonto}</em> : null}</td>
                    <td>{s.motivo}</td>
                    <td><span className="rh-pill tiny danger">{s.dias} dias</span></td>
                    <td><span className="rh-pill tiny warn">{s.statusPedido || 'Ativa'}</span></td>
                    <td>
                      <button type="button" className="rh-doc-btn" onClick={() => baixarDocumento('suspensoes', s.id)}>
                        📄 {s.documentoNome ? traduzir('baixar_novamente', 'Baixar novamente') : traduzir('gerar_pdf', 'Gerar PDF')}
                      </button>
                      {s.documentoNome && (
                        <span className="rh-doc-ok" title={`Gerado em ${s.documentoGeradoEm ? formatDateTime(s.documentoGeradoEm) : '—'}`}>
                          {s.documentoNome}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}</tbody>
              </table>
            )}
          </section>
          <div className="rh-chips">
            <span className="rh-chip static">Advertência ⇄ Suspensão ⇄ Justa Causa • CLT Art. 482 • Fluxo visual</span>
            {/*
              O chip dizia "PDF UI only • Sem backend", o que era falso: existem
              `POST /rh/advertencias/:id/documento`, `/rh/suspensoes/:id/documento`
              e `/rh/desligamentos/:id/documento`, e os botoes "Gerar PDF" desta
              aba chamam essas rotas e gravam auditoria. O rotulo agora diz o que
              o sistema faz.
            */}
            <span className="rh-chip static">Documentos em PDF real • termo, notificação e rescisão</span>
          </div>
        </>
      )}

      {aba === 'desligamento' && (
        <div className="space-y-6">
          {/* cabeçalho + ação */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div>
              <h2 className="text-[20px] font-bold tracking-tight flex items-center gap-3">
                <span className="w-8 h-8 rounded-xl bg-[var(--nx-accent)] text-[var(--nx-ink)] flex items-center justify-center"><LogOut size={16} /></span>
                Desligamentos 
                <span className="px-2.5 py-1 rounded-full bg-[var(--nx-surface-3)] border border-[var(--nx-border)] text-[12px] font-medium text-[var(--nx-ink-2)]">{desligamentos.length}</span>
              </h2>
              <p className="text-[12px] text-[var(--nx-ink-3)] mt-1 flex items-center gap-2">
                <ShieldCheck size={12} className="text-[var(--nx-accent-ink)]" />
                CLT Art. 482 • cálculo automático • dossiê completo • termo elegante
              </p>
            </div>
            <button
              onClick={() => { setForm({ ...FORM_DESLIG_VAZIO }); setShowModal(true); }}
              className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-full bg-[var(--nx-accent)] hover:bg-[var(--nx-accent-2)] text-[var(--nx-ink)] text-[13px] font-semibold shadow-[0_0_32px_var(--nx-glow-top)] transition hover:scale-[1.02]"
            >
              <Plus size={16} /> Novo Desligamento
            </button>
          </div>

          {/* kanban do fluxo disciplinar */}
          <div className="rounded-[22px] bg-[var(--nx-surface)] border border-[var(--nx-border)] p-5 relative overflow-hidden">
            <div className="absolute inset-0 bg-gradient-to-br from-violet-500/[0.05] via-transparent to-indigo-500/[0.04] pointer-events-none" />
            <div className="relative flex flex-col lg:flex-row items-stretch gap-3">
              {[
                { key: 'adv', title: 'ADVERTÊNCIA', icon: FileWarning, color: 'amber', count: advertencias.length, desc: 'Falta leve • Art. 482 alíneas', badge: `${advertencias.length} registradas`, dot: 'bg-amber-400', pct: 'w-[60%]' },
                { key: 'susp', title: 'SUSPENSÃO', icon: Ban, color: 'orange', count: suspensoes.length, desc: 'Falta grave • Art. 474 • máx 30d', badge: `${suspensoes.length} ativa(s)`, dot: 'bg-orange-400', pct: 'w-[80%]' },
                { key: 'desl', title: 'DESLIGAMENTO', icon: LogOut, color: 'red', count: desligamentos.length, desc: 'Justa causa • acúmulo ou gravíssima', badge: `${desligamentos.length} processos`, dot: 'bg-red-400', pct: 'w-[40%]' },
              ].map((d, T) => (
                <Fragment key={d.key}>
                  <div className="flex-1 rounded-[18px] bg-[var(--nx-surface-2)] border border-[var(--nx-border)] p-4 relative overflow-hidden group hover:border-[var(--nx-accent)] transition hover:shadow-[0_0_30px_var(--nx-glow-top)]">
                    <div className={`absolute top-0 left-0 h-[3px] w-full ${d.color === 'amber' ? 'bg-amber-400' : d.color === 'orange' ? 'bg-orange-400' : 'bg-red-400'}`} />
                    <div className="flex items-start justify-between">
                      <div className={`w-9 h-9 rounded-xl flex items-center justify-center border ${d.color === 'amber' ? 'bg-amber-500/10 border-amber-500/20 text-amber-300' : d.color === 'orange' ? 'bg-orange-500/10 border-orange-500/20 text-orange-300' : 'bg-red-500/10 border-red-500/20 text-red-300'}`}>
                        <d.icon size={18} />
                      </div>
                      <span className="inline-flex items-center gap-1.5 text-[11px] px-2.5 py-1 rounded-full bg-[var(--nx-surface-2)] border border-[var(--nx-border)] text-[var(--nx-ink-2)]">
                        <span className={`w-1.5 h-1.5 rounded-full ${d.dot} animate-pulse`} />{d.badge}
                      </span>
                    </div>
                    <div className="mt-3 text-[11px] tracking-[0.14em] font-bold text-[var(--nx-ink-3)]">{d.title}</div>
                    <div className="text-[13px] text-[var(--nx-ink)] mt-1.5 leading-snug">{d.desc}</div>
                    <div className="mt-3 flex items-center gap-2 text-[11px] text-[var(--nx-ink-3)]">
                      <div className="h-1.5 flex-1 bg-[var(--nx-surface-2)] rounded-full overflow-hidden">
                        <div className={`h-full rounded-full ${d.color === 'amber' ? 'bg-amber-400' : d.color === 'orange' ? 'bg-orange-400' : 'bg-red-400'} ${d.pct}`} />
                      </div>
                      {d.count} itens
                    </div>
                  </div>
                  {T < 2 && (
                    <div className="hidden lg:flex items-center justify-center w-10 shrink-0">
                      <div className="w-8 h-8 rounded-full bg-[var(--nx-surface-3)] border border-[var(--nx-border)] flex items-center justify-center text-[var(--nx-ink-3)]">
                        <ChevronRight size={14} />
                      </div>
                    </div>
                  )}
                </Fragment>
              ))}
            </div>
            <div className="relative mt-4 flex items-center gap-2 text-[11px] text-[var(--nx-ink-3)]">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-violet-500/10 border border-violet-500/20 text-[var(--nx-accent-ink)]">
                <ShieldCheck size={10} /> Fluxo inteligente • advertência ⇄ suspensão ⇄ justa causa
              </span>
              <span className="ml-auto hidden sm:inline-flex items-center gap-1.5">
                <ShieldCheck size={12} /> CLT compliance automático
              </span>
            </div>
          </div>

          {/* toolbar: busca + arquivados + novo */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[220px]">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--nx-ink-3)]" />
              <input
                className="h-10 w-full rounded-full bg-[var(--nx-surface-3)] border border-[var(--nx-border)] pl-9 pr-4 text-[12.5px] text-[var(--nx-ink)] placeholder:text-[var(--nx-ink-3)] focus:outline-none focus:border-[var(--nx-accent)] transition"
                placeholder={traduzir('buscar_desligado', 'Buscar funcionário, cargo ou tipo...')}
                value={desligBusca}
                onChange={(e) => setDesligBusca(e.target.value)}
              />
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => setVerArq(true)}
                className="inline-flex items-center gap-2 h-[38px] px-4 rounded-full bg-[var(--nx-surface-3)] border border-[var(--nx-border)] text-[var(--nx-ink)] text-[12.5px] font-medium hover:bg-[var(--nx-surface-2)] hover:border-[var(--nx-border-strong)] transition"
              >
                <Filter size={14} />{traduzir('ver_arquivados', 'Arquivados')} ({arquivados.length})
              </button>
            </div>
          </div>

          {/* lista */}
          {desligFiltrados.length === 0 ? (
            <div className="rounded-[20px] bg-[var(--nx-surface)] border border-[var(--nx-border)] p-10 text-center">
              <div className="w-12 h-12 rounded-2xl bg-[var(--nx-surface-2)] mx-auto flex items-center justify-center mb-3">
                <FileText size={20} className="text-[var(--nx-ink-3)]" />
              </div>
              <div className="text-[14px] font-medium text-[var(--nx-ink-2)]">
                {desligamentos.length === 0
                  ? traduzir('nenhum_desligamento', 'Nenhum desligamento encontrado.')
                  : traduzir('nenhum_resultado_desligamento', 'Nenhum resultado para a busca.')}
              </div>
            </div>
          ) : (
            <div className="grid gap-4">
              {desligFiltrados.map((d) => {
                const alvo = funcs.find((fu: any) => fu.id === d.funcionarioId);
                const etapa = etapaFluxoReal(d).etapa;
                return (
                  <div
                    key={d.id}
                    className="group rounded-[20px] bg-[var(--nx-surface)] border border-[var(--nx-border)] p-5 flex flex-col lg:flex-row gap-5 hover:border-[var(--nx-accent)] hover:shadow-[0_0_40px_var(--nx-glow-top)] transition-all"
                  >
                    <div className="flex gap-4 flex-1 min-w-0">
                      <div className={`w-12 h-12 rounded-[14px] bg-gradient-to-br ${avatarCor(alvo?.nome) === 'violet' ? 'from-violet-500 to-indigo-600' : avatarCor(alvo?.nome) === 'fuchsia' ? 'from-fuchsia-500 to-pink-500' : avatarCor(alvo?.nome) === 'amber' ? 'from-amber-500 to-orange-500' : avatarCor(alvo?.nome) === 'emerald' ? 'from-emerald-400 to-teal-500' : 'from-blue-500 to-cyan-500'} flex items-center justify-center text-white font-bold text-[13px] shrink-0 shadow-[0_0_20px_var(--nx-glow-top)]`}>
                        {iniciais(alvo?.nome ?? '?')}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[15px] font-semibold text-[var(--nx-ink)] tracking-tight">{alvo?.nome ?? traduzir('funcionario_removido', 'Funcionário removido')}</span>
                          <span className="text-[11px] px-2.5 py-1 rounded-full bg-[var(--nx-surface-3)] border border-[var(--nx-border)] text-[var(--nx-ink-2)]">{alvo?.cargo?.nome ?? 'Sem cargo'}</span>
                          <span className={`text-[10px] px-2.5 py-1 rounded-full font-bold tracking-wide border ${d.cor === 'red' ? 'bg-red-500/15 text-red-300 border-red-500/25 shadow-[0_0_12px_var(--nx-glow-top)]' : d.cor === 'amber' ? 'bg-amber-500/15 text-amber-300 border-amber-500/25' : 'bg-[var(--nx-surface-2)] text-[var(--nx-ink-2)] border-[var(--nx-border)]'}`}>{d.tipoLabel}</span>
                          <span className={`text-[10px] px-2 py-1 rounded-full font-semibold border ${d.status === 'PENDENTE' ? 'bg-amber-500/10 text-amber-300 border-amber-500/20' : d.status === 'ASSINADO' ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20' : d.status === 'CANCELADO' ? 'bg-[var(--nx-surface-2)] text-[var(--nx-ink-2)] border-[var(--nx-border)]' : 'bg-violet-500/10 text-[var(--nx-accent-ink)] border-violet-500/20'}`}>{d.status}</span>
                        </div>
                        <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1.5 text-[12px] text-[var(--nx-ink-3)]">
                          <span className="inline-flex items-center gap-1.5"><Calendar size={12} /> {d.data} • {d.art}</span>
                          <span className="inline-flex items-center gap-1"><Shield size={12} /> {traduzir('aviso_previo', 'Aviso')}: {ROTULO_AVISO[d.aviso]}</span>
                          <span>{traduzir('saldo_de_dias', 'Saldo')}: {d.saldoDias}d</span>
                          <span className="inline-flex items-center gap-1"><FileText size={12} /> {d.docs.length} docs</span>
                          {d.fgts && (
                            <span className="inline-flex items-center gap-1">
                              <Banknote size={12} /> FGTS: {traduzir('guia', 'guia')} {brl(d.fgts.totalGuia)}
                              {d.fgts.percentualMulta > 0 && ` (${traduzir('multa', 'multa')} ${Math.round(d.fgts.percentualMulta * 100)}% ${brl(d.fgts.multa)})`}
                              {d.fgts.origemSaldo === 'ESTIMADO' && <em className="not-italic text-amber-300">&nbsp;• {traduzir('estimado', 'estimado')}</em>}
                              {d.status !== 'CANCELADO' && (
                                <button
                                  type="button"
                                  className="ml-1 underline text-[var(--nx-accent-ink)]"
                                  onClick={() => setExtratoFgts({ id: d.id, valor: d.fgts?.origemSaldo === 'EXTRATO' ? String(d.fgts.depositosContrato) : '' })}
                                >
                                  {d.fgts.origemSaldo === 'EXTRATO' ? traduzir('alterar_extrato', 'alterar extrato') : traduzir('informar_extrato', 'informar extrato')}
                                </button>
                              )}
                            </span>
                          )}
                        </div>
                        {extratoFgts?.id === d.id && (
                          <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px]">
                            <span className="text-[var(--nx-ink-2)]">{traduzir('saldo_fgts_extrato', 'Saldo do FGTS para fins rescisórios (extrato da Caixa)')}</span>
                            <input
                              type="number" min={0} step="0.01" autoFocus
                              className="h-[34px] w-[140px] rounded-[10px] bg-[var(--nx-surface-2)] border border-[var(--nx-border)] px-2 text-[var(--nx-ink)]"
                              value={extratoFgts.valor}
                              onChange={(e) => setExtratoFgts({ id: d.id, valor: e.target.value })}
                              placeholder={traduzir('vazio_estima', 'vazio = estimar')}
                            />
                            <button type="button" className="rh3-btn rh3-btn-primary" style={{ padding: '6px 12px', fontSize: 12 }} onClick={() => void salvarExtratoFgts()}>{traduzir('salvar', 'Salvar')}</button>
                            <button type="button" className="rh3-btn rh3-btn-ghost" style={{ padding: '6px 12px', fontSize: 12 }} onClick={() => setExtratoFgts(null)}>{traduzir('cancelar', 'Cancelar')}</button>
                          </div>
                        )}
                        {d.motivo && <div className="mt-2 text-[12px] text-[var(--nx-ink-2)] line-clamp-1">{d.motivo}</div>}
                        <div className="mt-3 flex items-center gap-2">
                          {[1, 2, 3, 4].map((n) => (
                            <div key={n} className="flex items-center gap-1.5">
                              <div className={`w-5 h-5 rounded-full flex items-center justify-center border ${n <= etapa ? 'bg-emerald-500/15 border-emerald-500/20 text-emerald-300' : 'bg-[var(--nx-surface-2)] border-[var(--nx-border)] text-[var(--nx-ink-3)]'}`}>
                                {n <= etapa ? <Check size={12} /> : <Clock size={10} />}
                              </div>
                              {n < 4 && <div className={`w-6 h-[2px] ${n < etapa ? 'bg-emerald-500/30' : 'bg-[var(--nx-surface-2)]'}`} />}
                            </div>
                          ))}
                          <span className="ml-2 text-[11px] text-[var(--nx-ink-3)]">{etapa}/4 {traduzir('etapas', 'etapas')}</span>
                        </div>
                      </div>
                    </div>
                    <div className="flex lg:flex-col items-center lg:items-end justify-between lg:justify-center gap-3 lg:ml-auto shrink-0">
                      <div className="text-right hidden lg:block">
                        <div className="text-[11px] text-[var(--nx-ink-3)]">{traduzir('verbas_totais', 'VERBAS TOTAIS')}</div>
                        <div className="text-[16px] font-bold text-[var(--nx-ink)] mono">{brl(d.verbas.total)}</div>
                        {d.dossieGeradoEm && <div className="text-[10px] text-[var(--nx-ink-3)] mt-0.5">{traduzir('dossie_gerado_em', 'Dossiê gerado')}</div>}
                      </div>
                      <button
                        onClick={() => baixarDossie(d.funcionarioId, alvo?.nome ?? 'funcionario')}
                        className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-[var(--nx-accent)] text-[var(--nx-ink)] text-[12.5px] font-semibold hover:bg-[var(--nx-accent-2)] shadow-[0_0_20px_var(--nx-glow-top)] hover:shadow-[0_0_28px_var(--nx-glow-top)] transition"
                      >
                        <ScrollText size={14} /> {traduzir('gerar_termo', 'Gerar Termo')} <Download size={12} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
      {aba === 'folha' && (
        <div className="space-y-5">
          <div className="rh3-kpi-grid">
            <div className="rh3-card rh3-kpi">
              <div className="rh3-kpi-ico" style={{ background: 'color-mix(in srgb, var(--nx-accent) 16%, transparent)', color: 'var(--nx-accent-ink)' }}><Wallet size={18} /></div>
              <div>
                <div className="rh3-kpi-val">{brl(folhaAtual?.folha?.totalLiquido ?? 0)}</div>
                <div className="rh3-kpi-lbl">{traduzir('total_da_folha', 'Total da folha')}</div>
              </div>
            </div>
            <div className="rh3-card rh3-kpi">
              <div className="rh3-kpi-ico" style={{ background: 'color-mix(in srgb, var(--nx-green) 16%, transparent)', color: 'var(--nx-green)' }}><CheckCircle2 size={18} /></div>
              <div>
                <div className="rh3-kpi-val">{brl(totalPagoFolha)}</div>
                <div className="rh3-kpi-lbl">{traduzir('total_pago', 'Total pago')}</div>
              </div>
            </div>
            <div className="rh3-card rh3-kpi">
              <div className="rh3-kpi-ico" style={{ background: 'color-mix(in srgb, var(--nx-amber) 16%, transparent)', color: 'var(--nx-amber)' }}><Timer size={18} /></div>
              <div>
                <div className="rh3-kpi-val">{brl(totalPendenteFolha)}</div>
                <div className="rh3-kpi-lbl">{traduzir('total_pendente', 'Total pendente')}</div>
              </div>
            </div>
            <div className="rh3-card rh3-kpi">
              <div className="rh3-kpi-ico" style={{ background: 'color-mix(in srgb, var(--nx-accent) 12%, transparent)', color: 'var(--nx-accent-ink)' }}><Users size={18} /></div>
              <div>
                <div className="rh3-kpi-val">{linhasFolha.length}</div>
                <div className="rh3-kpi-lbl">{traduzir('funcionarios_na_folha', 'Funcionários')}</div>
              </div>
            </div>
          </div>

          <div className="rh3-toolbar" style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            <label className="rh3-field" style={{ margin: 0 }}>
              <span>{traduzir('competencia', 'Competência')}</span>
              <input
                type="month"
                className="rh3-input"
                value={competencia}
                onChange={(e) => void abrirFolha(e.target.value)}
                style={{ minWidth: 170 }}
              />
            </label>
            {folhaAtual?.folha && (
              <span className="rh3-tag" style={folhaAtual.folha.status === 'FECHADA' ? STATUS_COR.CANCELADO : STATUS_COR.PENDENTE}>
                {folhaAtual.folha.status === 'FECHADA' ? traduzir('fechada', 'Fechada') : traduzir('em_processamento', 'Em processamento')}
              </span>
            )}
            <span style={{ flex: 1 }} />
            {folhaAtual?.folha && (
              <button
                className="rh3-btn rh3-btn-white"
                style={{ padding: '9px 16px', fontSize: 12.5 }}
                onClick={() => baixarDocumentoFolha( folhaAtual.folha.id, 'completa')}
                disabled={linhasFolha.length === 0}
              >
                <Download size={14} />{traduzir('exportar_folha', 'Exportar folha')}
              </button>
            )}
            {folhaAtual?.folha?.status === 'FECHADA' ? (
              <button className="rh3-btn rh3-btn-ghost" style={{ padding: '9px 16px', fontSize: 12.5 }} onClick={reabrirFolha} disabled={ocupadoFolha}>
                <Lock size={14} />{traduzir('reabrir_folha', 'Reabrir')}
              </button>
            ) : (
              <>
                <button className="rh3-btn rh3-btn-ghost" style={{ padding: '9px 16px', fontSize: 12.5 }} onClick={processarFolha} disabled={processandoFolha}>
                  <CheckCircle2 size={14} />{processandoFolha ? traduzir('processando', 'Processando...') : traduzir('processar_folha', 'Processar folha')}
                </button>
                <button className="rh3-btn rh3-btn-primary" style={{ padding: '9px 16px', fontSize: 12.5 }} onClick={() => setModalFechamento(true)} disabled={linhasFolha.length === 0}>
                  <Lock size={14} />{traduzir('fechar_folha', 'Fechar folha')}
                </button>
              </>
            )}
          </div>

          {folhaAtual?.fgts?.apurado && linhasFolha.length > 0 && (
            <div className="rh3-card" style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
              <div className="rh3-kpi-ico" style={{ background: 'color-mix(in srgb, var(--nx-green) 16%, transparent)', color: 'var(--nx-green)' }}><Banknote size={18} /></div>
              <div style={{ minWidth: 200 }}>
                <div className="rh3-kpi-lbl">{traduzir('fgts_a_recolher', 'FGTS a recolher (empresa)')}</div>
                <strong className="mono" style={{ fontSize: 18, color: 'var(--nx-ink)' }}>{brl(folhaAtual.fgts.total)}</strong>
                <div style={{ fontSize: 11, color: 'var(--nx-ink-3)', marginTop: 2 }}>
                  {traduzir('fgts_mes', 'Mês')} {brl(folhaAtual.fgts.mensal)}
                  {Number(folhaAtual.fgts.decimo) > 0 && <> · 13º {brl(folhaAtual.fgts.decimo)}</>}
                  {' · '}{traduzir('fgts_vence', 'vence')} {formatDate(folhaAtual.fgts.vencimento)}
                </div>
              </div>
              <p style={{ margin: 0, flex: '1 1 260px', fontSize: 11.5, color: 'var(--nx-ink-3)' }}>
                {traduzir('fgts_explicacao', 'Depósito da empresa na conta do FGTS de cada funcionário: 8% (aprendiz 2%) sobre salário, horas extras, comissões e 13º. Não é descontado do salário. Guia no FGTS Digital até o dia 20 do mês seguinte.')}
              </p>
            </div>
          )}

          <div className="rh3-toolbar" style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              className="rh-search"
              style={{ flex: 1, minWidth: 220 }}
              placeholder={traduzir('buscar_funcionario_folha', 'Buscar por nome, matrícula ou ID')}
              value={folhaBusca}
              onChange={(e) => setFolhaBusca(e.target.value)}
            />
            <select value={folhaDept} onChange={(e) => setFolhaDept(e.target.value)}>
              <option value="">{traduzir('todos_departamentos', 'Todos os departamentos')}</option>
              {deps.map((d: any) => <option key={d.id} value={d.id}>{d.nome}</option>)}
            </select>
            <div className="rh3-chips">
              {[
                { v: '', r: traduzir('todos', 'Todos') },
                { v: 'PENDENTE', r: traduzir('pendente', 'Pendente') },
                { v: 'PAGO', r: traduzir('pago', 'Pago') },
                { v: 'ATRASADO', r: traduzir('atrasado', 'Atrasado') },
              ].map((o) => (
                <button key={o.v || 'todos'} type="button" className={`rh3-chip ${folhaStatus === o.v ? 'on' : ''}`} onClick={() => setFolhaStatus(o.v)}>
                  {o.r}
                </button>
              ))}
            </div>
          </div>

          {carregandoFolha ? (
            <p className="empty-state">{traduzir('carregando_folha', 'Carregando folha...')}</p>
          ) : linhasFolha.length === 0 ? (
            <p className="empty-state">
              {folhaAtual?.folha
                ? traduzir('folha_sem_lancamentos', 'Nenhum lançamento apurado nesta competência. Use "Processar folha" — os valores são calculados pelo servidor.')
                : traduzir('selecione_competencia', 'Selecione uma competência para abrir a folha.')}
            </p>
          ) : (
            <div className="rh3-stack">
              {linhasFolha.map((l: any) => {
                const aberto = expandidoFolha === l.funcionario?.id;
                const corStatus = l.statusPagamento === 'PAGO' ? STATUS_COR.HOMOLOGADO
                  : l.statusPagamento === 'ATRASADO' ? STATUS_COR.CANCELADO
                  : STATUS_COR.PENDENTE;
                return (
                  <div key={l.funcionario?.id} className="rh3-card">
                    <div
                      style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', cursor: 'pointer' }}
                      onClick={() => setExpandidoFolha(aberto ? null : l.funcionario?.id)}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <strong style={{ fontSize: 14 }}>{l.funcionario?.nome ?? traduzir('funcionario_removido', 'Funcionário removido')}</strong>
                          <span className="rh-pill tiny">{l.funcionario?.matricula || '—'}</span>
                          <span className="rh3-tag" style={corStatus}>
                            {l.statusPagamento === 'PAGO' ? traduzir('pago', 'Pago') : l.statusPagamento === 'ATRASADO' ? traduzir('atrasado', 'Atrasado') : traduzir('pendente', 'Pendente')}
                          </span>
                        </div>
                        <div className="mono" style={{ fontSize: 11.5, color: 'var(--nx-ink-3)', marginTop: 4 }}>
                          {l.funcionario?.cargo?.nome ?? traduzir('sem_cargo', 'Sem cargo')} · {l.funcionario?.departamento?.nome ?? traduzir('sem_depto', 'Sem depto')} · {traduzir('base', 'Base')}: {brl(l.funcionario?.salario ?? 0)}
                        </div>
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        <div className="rh3-kpi-lbl">{traduzir('liquido', 'Líquido')}</div>
                        <strong className="mono" style={{ fontSize: 16, color: 'var(--nx-ink)' }}>{brl(l.liquido)}</strong>
                        <div style={{ fontSize: 10.5, color: 'var(--nx-ink-3)', marginTop: 2 }}>
                          {traduzir('proventos', 'Proventos')} {brl(l.totalProventos)} · {traduzir('descontos', 'Descontos')} {brl(l.totalDescontos)}
                        </div>
                        {l.fgts && (
                          <div style={{ fontSize: 10.5, color: 'var(--nx-green)', marginTop: 2 }}>
                            {l.fgts.aliquota > 0
                              ? <>FGTS {Math.round(l.fgts.aliquota * 100)}%: {brl(l.fgts.valor)}{Number(l.fgts.decimo) > 0 && <> + 13º {brl(l.fgts.decimo)}</>}</>
                              : traduzir('sem_fgts', 'Sem FGTS (estágio/PJ)')}
                          </div>
                        )}
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap', alignItems: 'center' }}>
                      <button
                        className="rh3-btn rh3-btn-ghost"
                        style={{ padding: '7px 12px', fontSize: 12 }}
                        onClick={(e) => { e.stopPropagation(); setModalLancamento(l.funcionario?.id); }}
                        disabled={folhaAtual?.folha?.status === 'FECHADA'}
                      >
                        <Plus size={13} />{traduzir('lancar', 'Lançar')}
                      </button>
                      <button
                        className="rh3-btn rh3-btn-white"
                        style={{ padding: '7px 12px', fontSize: 12 }}
                        onClick={(e) => { e.stopPropagation(); baixarDocumentoFolha( folhaAtual.folha.id, 'recibo', l.funcionario?.id); }}
                      >
                        <Receipt size={13} />{traduzir('gerar_recibo', 'Gerar recibo')}
                      </button>
                      <button
                        className="rh3-btn rh3-btn-ghost"
                        style={{ padding: '7px 12px', fontSize: 12 }}
                        onClick={(e) => {
                          e.stopPropagation();
                          void registrarPagamento(l.funcionario?.id, l.statusPagamento === 'PAGO' ? { status: 'PENDENTE' } : { status: 'PAGO' });
                        }}
                        disabled={folhaAtual?.folha?.status === 'FECHADA'}
                      >
                        {l.statusPagamento === 'PAGO' ? <X size={13} /> : <Check size={13} />}
                        {l.statusPagamento === 'PAGO' ? traduzir('estornar', 'Estornar') : traduzir('marcar_pago', 'Marcar pago')}
                      </button>
                      <span style={{ flex: 1 }} />
                      {l.pagamento?.dataPagamento && (
                        <span style={{ fontSize: 10.5, color: 'var(--nx-ink-3)' }}>
                          {traduzir('pago_em', 'Pago em')} {formatDateTime(l.pagamento.dataPagamento)}
                        </span>
                      )}
                    </div>

                    {aberto && (
                      <div style={{ marginTop: 14, borderTop: '1px solid var(--nx-border)', paddingTop: 12 }}>
                        <div className="rh3-kpi-lbl" style={{ marginBottom: 8 }}>{traduzir('lancamentos', 'Lançamentos da competência')}</div>
                        <table className="admin-simple-table">
                          <thead>
                            <tr>
                              <th>{traduzir('codigo', 'Código')}</th>
                              <th>{traduzir('descricao', 'Descrição')}</th>
                              <th>{traduzir('tipo', 'Tipo')}</th>
                              <th>{traduzir('valor', 'Valor')}</th>
                              <th>{traduzir('origem', 'Origem')}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {l.lancamentos.map((x: any) => (
                              <tr key={x.id}>
                                <td className="mono" style={{ fontSize: 11 }}>{x.codigo}</td>
                                <td>
                                  {x.descricao}
                                  {x.observacoes && <div style={{ fontSize: 10.5, color: 'var(--nx-ink-3)' }}>{x.observacoes}</div>}
                                </td>
                                <td>
                                  <span
                                    className="rh-pill tiny"
                                    style={{
                                      background: x.tipo === 'PROVENTO' ? 'color-mix(in srgb, var(--nx-green) 14%, transparent)' : 'color-mix(in srgb, var(--nx-red) 14%, transparent)',
                                      color: x.tipo === 'PROVENTO' ? 'var(--nx-green)' : 'var(--nx-red)',
                                    }}
                                  >
                                    {x.tipo === 'PROVENTO' ? traduzir('provento', 'Provento') : traduzir('desconto', 'Desconto')}
                                  </span>
                                </td>
                                <td className="mono">{brl(x.valor)}</td>
                                <td style={{ fontSize: 10.5, color: 'var(--nx-ink-3)' }}>{x.origem}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        {l.fgts && l.fgts.aliquota > 0 && (
                          <div style={{ fontSize: 11, color: 'var(--nx-ink-3)', marginTop: 8, lineHeight: 1.5 }}>
                            <strong style={{ color: 'var(--nx-ink-2)' }}>{traduzir('base_fgts', 'Base do FGTS')}:</strong> {brl(l.fgts.base)} × {Math.round(l.fgts.aliquota * 100)}% = {brl(l.fgts.valor)}
                            {l.fgts.reduzBase?.length > 0 && (
                              <> · {traduzir('reduz_base', 'reduzem a base')}: {l.fgts.reduzBase.map((i: any) => `${i.descricao} (${brl(i.valor)})`).join(', ')}</>
                            )}
                            {l.fgts.foraDaBase?.filter((i: any) => i.codigo !== 'VALE_TRANSPORTE').length > 0 && (
                              <> · {traduzir('fora_base_fgts', 'fora da base (não incidem)')}: {l.fgts.foraDaBase.filter((i: any) => i.codigo !== 'VALE_TRANSPORTE').map((i: any) => `${i.descricao} (${brl(i.valor)})`).join(', ')}</>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {aba === 'escala' && <EscalaBanco />}

      {aba === 'espelho' && (
        <div className="space-y-6 rh3-print-root">
          {/* Ciclo 3 — Gestão de Tempo. Entra NO Espelho de Ponto porque é
              exatamente de onde vêm os dados: a rota só lê o `Ponto` e compara
              com a jornada prevista do cadastro. Não é uma aba nova, e não
              altera a estrutura existente — é o primeiro bloco da tela. */}
          <GestaoTempoPainel />
          {/* toolbar: funcionário + mês + id ponto */}
          <div className="rounded-[20px] bg-[var(--nx-surface)] border border-[var(--nx-border)] p-4 lg:p-5 flex flex-col gap-4 print-hide">
            <div className="flex flex-col lg:flex-row gap-4 lg:items-end">
              <div className="flex-1 grid grid-cols-1 sm:grid-cols-[1.4fr_0.8fr_0.9fr] gap-4">
                <label className="space-y-2">
                  <span className="text-[11px] tracking-wide font-bold text-[var(--nx-ink-3)] flex items-center gap-1.5"><Users size={12} /> {traduzir('funcionario', 'FUNCIONÁRIO')}</span>
                  <div className="relative">
                    <select
                      value={espelhoFunc}
                      onChange={(e) => setEspelhoFunc(e.target.value)}
                      className="w-full h-[44px] rounded-[14px] bg-[var(--nx-surface-2)] border border-[var(--nx-border)] pl-12 pr-3 text-[13px] text-[var(--nx-ink)] focus:outline-none focus:border-[var(--nx-accent)] focus:shadow-[0_0_20px_var(--nx-glow-top)] appearance-none"
                    >
                      {funcs.map((fu: any) => (
                        <option key={fu.id} value={fu.id}>{fu.nome} • {fu.matricula || fu.id.slice(0, 6)}</option>
                      ))}
                    </select>
                    <div className={`absolute left-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-[10px] bg-gradient-to-br ${gradienteAvatar(funcAtivo)} flex items-center justify-center text-white font-bold text-[11px]`}>
                      {iniciais(funcAtivo?.nome ?? '?')}
                    </div>
                  </div>
                </label>
                <label className="space-y-2">
                  <span className="text-[11px] tracking-wide font-bold text-[var(--nx-ink-3)] flex items-center gap-1.5"><Calendar size={12} /> {traduzir('mes_referencia', 'MÊS REFERÊNCIA')}</span>
                  <input
                    type="month"
                    value={espelhoMes}
                    onChange={(e) => setEspelhoMes(e.target.value)}
                    className="w-full h-[44px] rounded-[14px] bg-[var(--nx-surface-2)] border border-[var(--nx-border)] px-3 text-[13px] text-[var(--nx-ink)] focus:outline-none focus:border-[var(--nx-accent)] mono"
                  />
                </label>
                <label className="space-y-2">
                  <span className="text-[11px] tracking-wide font-bold text-[var(--nx-ink-3)] flex items-center gap-1.5"><Fingerprint size={12} /> ID {traduzir('ponto_matricula', 'PONTO / MATRÍCULA')}</span>
                  <div className="h-[44px] rounded-[14px] bg-[var(--nx-surface-2)] border border-[var(--nx-border)] px-3 flex items-center gap-2">
                    <span className="text-[13px] font-medium mono text-[var(--nx-ink)]">{funcAtivo?.idExternoPonto || '—’'}</span>
                    <span className="ml-auto h-6 px-2.5 rounded-full bg-emerald-500/15 border border-emerald-500/20 flex items-center gap-1.5 text-[11px] font-bold text-emerald-300">
                      <span className="w-1.5 h-1.5 bg-emerald-400 rounded-full animate-pulse" /> HEXA
                    </span>
                  </div>
                </label>
              </div>
            </div>

            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pt-2 border-t border-[var(--nx-border)]/60">
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-2 text-[11px] text-[var(--nx-ink-3)] mr-2"><Filter size={12} /> {traduzir('filtros_rapidos', 'FILTROS RÁPIDOS:')}</div>
                {[
                  { id: 'todos', label: traduzir('todos', 'Todos') },
                  { id: 'faltas', label: traduzir('apenas_faltas', 'Apenas faltas') },
                  { id: 'atrasos', label: traduzir('apenas_atrasos', 'Apenas atrasos') },
                ].map((f) => (
                  <button
                    key={f.id}
                    onClick={() => setPontoFiltro(f.id as any)}
                    className={`px-3.5 py-1.5 rounded-full text-[12px] font-medium border transition ${pontoFiltro === f.id ? 'bg-[var(--nx-accent)] text-[var(--nx-ink)] border-[var(--nx-accent)] shadow-[0_0_16px_var(--nx-glow-top)]' : 'bg-[var(--nx-surface-3)] text-[var(--nx-ink-2)] border-[var(--nx-border)] hover:text-[var(--nx-ink)]'}`}
                  >
                    {f.label}
                  </button>
                ))}
                <span className="text-[11px] text-[var(--nx-ink-3)] hidden xl:inline-flex items-center gap-1.5 ml-1"><ShieldCheck size={12} /> Portaria 671 MTP • documento oficial</span>
              </div>
              <div className="flex items-center gap-2.5 shrink-0 self-start lg:self-auto">
                <button
                  onClick={handlePrintEspelho}
                  className="inline-flex items-center gap-2 h-[38px] px-4 rounded-full bg-[var(--nx-surface-3)] border border-[var(--nx-border)] text-[var(--nx-ink)] text-[12.5px] font-medium hover:bg-[var(--nx-surface-2)] hover:border-[var(--nx-border-strong)] transition"
                >
                  <Printer size={15} /> {traduzir('imprimir_espelho', 'Imprimir Espelho')}
                </button>
                <button
                  onClick={handleExportPdfEspelho}
                  className="inline-flex items-center gap-2 h-[38px] px-5 rounded-full bg-[var(--nx-accent)] hover:bg-[var(--nx-accent-2)] text-[var(--nx-ink)] text-[12.5px] font-semibold shadow-[0_0_24px_var(--nx-glow-top)] hover:shadow-[0_0_32px_var(--nx-glow-top)] transition"
                >
                  <Download size={15} /> {traduzir('exportar_pdf', 'Exportar PDF')}
                </button>
              </div>
            </div>
          </div>

          {/* 4 cards de estatísticas */}
          <div id="espelho-print-stats" className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[
              { label: traduzir('horas_trabalhadas', 'HORAS TRABALHADAS'), value: horasMin(pontoTotais.min), sub: traduzir('base_220h', 'Base 220h • Efetivo'), icon: Clock, tone: 'violet' },
              { label: traduzir('faltas', 'FALTAS'), value: String(pontoTotais.faltas), sub: traduzir('desconto_folha', 'Desconto em folha'), icon: FileWarning, tone: 'red' },
              { label: traduzir('atrasos', 'ATRASOS'), value: String(pontoTotais.atrasos), sub: traduzir('tolerancia_10min', 'Tolerância 10min'), icon: Timer, tone: 'amber' },
              { label: traduzir('banco_de_horas', 'BANCO DE HORAS'), value: `+${horasMin(pontoTotais.extraMin)}`, sub: traduzir('credito_acumulado', 'Crédito acumulado'), icon: Activity, tone: 'emerald' },
            ].map((d) => (
              <div
                key={d.label}
                className={`rounded-[18px] border p-4 relative overflow-hidden ${d.tone === 'emerald' ? 'bg-violet-500/10 border-violet-500/20 shadow-[0_0_24px_var(--nx-glow-top)]' : d.tone === 'red' ? 'bg-[var(--nx-surface-2)] border-[var(--nx-border)] hover:border-red-500/20' : 'bg-[var(--nx-surface)] border-[var(--nx-border)]'}`}
              >
                <div className="flex items-center justify-between">
                  <div className="text-[10px] tracking-[0.14em] font-bold text-[var(--nx-ink-3)]">{d.label}</div>
                  <div className={`w-7 h-7 rounded-full flex items-center justify-center border ${d.tone === 'red' ? 'bg-red-500/10 border-red-500/20 text-red-300' : d.tone === 'amber' ? 'bg-amber-500/10 border-amber-500/20 text-amber-300' : d.tone === 'emerald' ? 'bg-violet-500/15 border-violet-500/20 text-[var(--nx-accent-ink)]' : 'bg-[var(--nx-surface-2)] border-[var(--nx-border)] text-[var(--nx-ink-2)]'}`}>
                    <d.icon size={14} />
                  </div>
                </div>
                <div className={`text-[22px] font-bold tracking-tight mt-2 mono ${d.tone === 'red' ? 'text-red-300' : d.tone === 'amber' ? 'text-amber-300' : d.tone === 'emerald' ? 'text-[var(--nx-accent-ink)]' : 'text-[var(--nx-ink)]'}`}>{d.value}</div>
                <div className="text-[11px] text-[var(--nx-ink-3)] mt-1">{d.sub}</div>
              </div>
            ))}
          </div>

          {/* documento imprimível */}
          <div id="espelho-print-area" className="print-espelho rounded-[24px] bg-[var(--nx-surface)] border border-[var(--nx-border)] overflow-hidden relative">
            <div id="espelho-print-only-header" className="items-center justify-between w-full bg-white border-b-2 border-black px-4 py-3">
              <div className="flex items-center gap-3">
                <div className="w-7 h-7 rounded bg-black text-white flex items-center justify-center font-extrabold text-[11px]">N</div>
                <div className="flex flex-col leading-tight">
                  <div className="text-[12px] font-bold tracking-[0.04em] text-black">NEXUS OS - {traduzir('espelho_de_ponto', 'Espelho de Ponto')} - Documento Oficial</div>
                  <div className="text-[9px] tracking-[0.14em] text-[var(--nx-ink-3)] font-semibold">{empresaTermo?.razaoSocial || empresaTermo?.nome || '—'} • PORTARIA 671 MTP • HEXA</div>
                </div>
              </div>
              <div className="text-right leading-tight">
                <div className="text-[10px] mono font-bold text-black">HEXA {funcAtivo?.idExternoPonto || '—'} • {espelhoMes.split('-').reverse().join('/')}</div>
                <div className="text-[9px] mono text-[var(--nx-ink-3)]">{formatDate(new Date())} • oficial</div>
              </div>
            </div>
            <div className="absolute top-0 inset-x-0 h-[1px] bg-gradient-to-r from-transparent via-violet-500/30 to-transparent" />

            <div className="p-6 lg:p-7 print-inner">
              <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-5 border-b border-[var(--nx-border)] pb-6">
                <div className="flex gap-4">
                  <div className={`w-12 h-12 rounded-[14px] bg-gradient-to-br ${gradienteAvatar(espelhoFunc)} flex items-center justify-center text-white font-bold text-[14px] shrink-0 shadow-[0_0_20px_var(--nx-glow-top)]`}>
                    {iniciais(funcAtivo?.nome ?? '?')}
                  </div>
                  <div>
                    <div className="text-[17px] font-bold tracking-tight text-[var(--nx-ink)]">{funcAtivo?.nome ?? '—'}</div>
                    <div className="text-[12.5px] text-[var(--nx-ink-2)] flex flex-wrap gap-x-3 gap-y-1 mt-1.5">
                      <span className="inline-flex items-center gap-1.5"><Briefcase size={12} className="text-[var(--nx-ink-3)]" /> {funcAtivo?.cargo?.nome ?? '—'}</span>
                      <span>{traduzir('matricula', 'Mat:')} {funcAtivo?.matricula || '—'}</span>
                      <span>CPF: {funcAtivo?.cpf || '***'}</span>
                    </div>
                    <div className="text-[11px] text-[var(--nx-ink-3)] mt-1 flex items-center gap-1.5">
                      <Building2 size={10} /> {empresaTermo?.razaoSocial || empresaTermo?.nome || '—'}
                      {empresaTermo?.cnpj ? ` • CNPJ ${empresaTermo.cnpj}` : ''}
                      {funcAtivo?.dataAdmissao ? ` • ${traduzir('admissao', 'Admissão')} ${formatDate(funcAtivo.dataAdmissao)}` : ''}
                    </div>
                  </div>
                </div>
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 text-[11px] lg:min-w-[520px]">
                  <div className="rounded-[12px] bg-[var(--nx-surface-2)] border border-[var(--nx-border)] p-3">
                    <div className="text-[var(--nx-ink-3)] tracking-wide text-[10px] font-bold">{traduzir('carga_horaria', 'CARGA HORÁRIA')}</div>
                    <div className="text-[12.5px] font-semibold text-[var(--nx-ink)] mt-1">{funcAtivo?.cargaHoraria || '—'}</div>
                  </div>
                  <div className="rounded-[12px] bg-[var(--nx-surface-2)] border border-[var(--nx-border)] p-3">
                    <div className="text-[var(--nx-ink-3)] tracking-wide text-[10px] font-bold">{traduzir('horario', 'HORÁRIO')}</div>
                    <div className="text-[12.5px] font-semibold text-[var(--nx-ink)] mt-1 mono">{funcAtivo?.jornada || '—'}</div>
                  </div>
                  <div className="rounded-[12px] bg-[var(--nx-surface-2)] border border-[var(--nx-border)] p-3">
                    <div className="text-[var(--nx-ink-3)] tracking-wide text-[10px] font-bold">{traduzir('mes', 'MÊS')}</div>
                    <div className="text-[12.5px] font-semibold text-[var(--nx-ink)] mt-1 mono">{espelhoMes.split('-').reverse().join('/')}</div>
                  </div>
                  <div className="rounded-[12px] bg-violet-500/10 border border-violet-500/20 p-3">
                    <div className="text-[var(--nx-accent-ink)] tracking-wide text-[10px] font-bold">{traduzir('status', 'STATUS')}</div>
                    <div className="text-[12.5px] font-semibold text-[var(--nx-accent-ink)] mt-1 flex items-center gap-1.5">
                      <span className="w-1.5 h-1.5 bg-emerald-400 rounded-full animate-pulse" /> {relogio?.status === 'CONECTADO' ? traduzir('conexao_hexa', 'CONEXÃO HEXA') : traduzir('ponto_sem_integracao', 'SEM INTEGRAÇÃO')}
                    </div>
                  </div>
                </div>
              </div>
              <div className="mt-5 rounded-[14px] border border-[var(--nx-border)] overflow-hidden bg-[var(--nx-surface-3)]">
                <div className="overflow-x-auto"><div className="min-w-[820px]">
                  <table className="w-full text-[12.5px] border-collapse">
                    <thead className="sticky top-0 z-10">
                      <tr className="text-[11px] tracking-[0.08em] font-bold text-[var(--nx-ink-3)] border-b border-[var(--nx-border)] bg-[var(--nx-surface-2)]">
                        <th className="text-left py-3.5 pl-4 w-[110px]">DATA</th>
                        <th className="text-left py-3.5">ENTRADA</th>
                        <th className="text-left py-3.5">SAÍDA ALMOÇO</th>
                        <th className="text-left py-3.5">RETORNO</th>
                        <th className="text-left py-3.5">SAÍDA</th>
                        <th className="text-left py-3.5">TOTAL</th>
                        <th className="text-left py-3.5">EXTRA</th>
                        <th className="text-left py-3.5 pr-4">OBS</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pontoLinhasFiltradas.map((d, T) => (
                        <tr
                          key={d.dia}
                          className={`border-b border-[var(--nx-border)] last:border-0 ${T % 2 === 0 ? 'bg-[var(--nx-surface)]' : 'bg-[var(--nx-surface-3)]'} ${d.status === 'falta' ? '!bg-red-500/[0.06]' : d.status === 'atraso' ? '!bg-amber-500/[0.06]' : d.status === 'domingo' ? '!bg-[var(--nx-surface-2)]' : ''} hover:!bg-[var(--nx-surface-2)] transition`}
                        >
                          <td className="py-3 pl-4">
                            <div className="font-semibold text-[var(--nx-ink)] mono">{String(d.dia).padStart(2, '0')}</div>
                            <div className="text-[11px] text-[var(--nx-ink-3)]">{d.dow}</div>
                          </td>
                          <td className={`py-3 mono font-medium ${d.status === 'atraso' ? 'text-amber-300' : 'text-[var(--nx-ink)]'}`}>{d.entrada}</td>
                          <td className="py-3 mono text-[var(--nx-ink-2)]">{d.saidaIntervalo}</td>
                          <td className="py-3 mono text-[var(--nx-ink-2)]">{d.retornoIntervalo}</td>
                          <td className="py-3 mono text-[var(--nx-ink)]">{d.saida}</td>
                          <td className="py-3 mono text-[var(--nx-ink-2)]">{horasMin(d.min)}</td>
                          <td className="py-3 mono">
                            <span className={`${d.extraMin ? 'text-[var(--nx-accent-ink)] font-semibold' : 'text-[var(--nx-ink-3)]'}`}>{d.extraMin ? horasMin(d.extraMin) : '—'}</span>
                          </td>
                          <td className="py-3 pr-4">
                            <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold tracking-wide border ${STATUS_LINHA_COR[d.status]}`}>
                              {ROTULO_STATUS_LINHA[d.status]}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div></div>
              </div>

              <div className="mt-8 pt-8 border-t border-dashed border-[var(--nx-border)] grid grid-cols-1 sm:grid-cols-2 gap-10">
                <div className="text-center">
                  <div className="h-[1px] bg-gradient-to-r from-transparent via-zinc-600 to-transparent w-[260px] mx-auto" />
                  <div className="mt-4 text-[12px] font-semibold text-[var(--nx-ink-2)] tracking-wide">{traduzir('assinatura_funcionario', 'Assinatura Funcionário')}</div>
                  <div className="text-[11px] text-[var(--nx-ink-3)] mt-1">{funcAtivo?.nome ?? '—'}</div>
                </div>
                <div className="text-center relative">
                  <div className="h-[1px] bg-gradient-to-r from-transparent via-zinc-600 to-transparent w-[260px] mx-auto" />
                  <div className="mt-4 text-[12px] font-semibold text-[var(--nx-ink-2)] tracking-wide">{traduzir('responsavel_pelo_rh', 'Responsável RH')}</div>
                  <div className="text-[11px] text-[var(--nx-ink-3)] mt-1">{traduzir('carimbo_competencia', 'Carimbo de competência')}</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {verArq && (
        <div className="rh3-overlay" role="dialog" aria-modal="true" aria-label={traduzir('arquivados', 'Arquivados')}>
          <div className="rh3-modal" style={{ maxWidth: 760 }}>
            <div className="rh3-modal-head">
              <h2 style={{ margin: 0, fontSize: 16, fontWeight: 800 }}>{traduzir('funcionarios_arquivados', 'Funcionários arquivados')}</h2>
              <button type="button" className="rh3-iconbtn" onClick={() => setVerArq(false)} aria-label={traduzir('fechar', 'Fechar')}>

      {modalLancamento && (
        <div className="rh3-overlay" role="dialog" aria-modal="true" aria-label={traduzir('novo_lancamento', 'Novo lançamento')}>
          <div className="rh3-modal" style={{ maxWidth: 560 }}>
            <div className="rh3-modal-head">
              <h2 style={{ margin: 0, fontSize: 16, fontWeight: 800 }}>{traduzir('novo_lancamento', 'Novo lançamento')}</h2>
              <button type="button" className="rh3-iconbtn" onClick={() => setModalLancamento(null)} aria-label={traduzir('fechar', 'Fechar')}><X size={16} /></button>
            </div>
            <p style={{ margin: '0 0 14px', fontSize: 12, color: 'var(--nx-ink-3)' }}>
              {traduzir('lancamento_nota', 'Lançamentos manuais são somados pelo servidor e o líquido é recalculado na hora.')}
            </p>
            <div style={{ display: 'grid', gap: 12 }}>
              <label className="rh3-field">
                <span>{traduzir('codigo', 'Código')}</span>
                <input className="rh3-input" value={formLanc.codigo} onChange={(e) => setFormLanc((p) => ({ ...p, codigo: e.target.value }))} placeholder="COMISSAO" />
              </label>
              <label className="rh3-field">
                <span>{traduzir('descricao', 'Descrição')}</span>
                <input className="rh3-input" value={formLanc.descricao} onChange={(e) => setFormLanc((p) => ({ ...p, descricao: e.target.value }))} placeholder={traduzir('descricao_exemplo', 'Comissão sobre vendas')} />
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <label className="rh3-field">
                  <span>{traduzir('tipo', 'Tipo')}</span>
                  <select className="rh3-input" value={formLanc.tipo} onChange={(e) => setFormLanc((p) => ({ ...p, tipo: e.target.value as 'PROVENTO' | 'DESCONTO' }))}>
                    <option value="PROVENTO">{traduzir('provento', 'Provento')}</option>
                    <option value="DESCONTO">{traduzir('desconto', 'Desconto')}</option>
                  </select>
                </label>
                <label className="rh3-field">
                  <span>{traduzir('valor', 'Valor')}</span>
                  <input className="rh3-input" type="number" step="0.01" min="0.01" value={formLanc.valor} onChange={(e) => setFormLanc((p) => ({ ...p, valor: e.target.value }))} />
                </label>
              </div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 20 }}>
              <button className="rh3-btn rh3-btn-ghost" type="button" onClick={() => setModalLancamento(null)}>{traduzir('cancelar', 'Cancelar')}</button>
              <button
                className="rh3-btn rh3-btn-primary"
                type="button"
                disabled={!formLanc.codigo || formLanc.descricao.trim().length < 2 || Number(formLanc.valor) <= 0}
                onClick={() => void lancarEmFolha(modalLancamento, { ...formLanc, valor: Number(formLanc.valor) })}
              >
                {traduzir('registrar', 'Registrar')}
              </button>
            </div>
          </div>
        </div>
      )}

      {modalFechamento && folhaAtual?.folha && (
        <div className="rh3-overlay" role="dialog" aria-modal="true" aria-label={traduzir('fechar_folha', 'Fechar folha')}>
          <div className="rh3-modal" style={{ maxWidth: 560 }}>
            <div className="rh3-modal-head">
              <h2 style={{ margin: 0, fontSize: 16, fontWeight: 800 }}>{traduzir('confirmar_fechamento', 'Confirmar fechamento')}</h2>
              <button type="button" className="rh3-iconbtn" onClick={() => setModalFechamento(false)} aria-label={traduzir('fechar', 'Fechar')}><X size={16} /></button>
            </div>
            <p style={{ margin: '0 0 14px', fontSize: 12.5, color: 'var(--nx-ink-2)' }}>
              {traduzir('fechar_nota', 'Depois de fechada, lançamentos e pagamentos ficam bloqueados. O histórico nunca é apagado e a reabertura fica registrada na auditoria.')}
            </p>
            <div style={{ display: 'grid', gap: 8, padding: 14, background: 'var(--nx-surface-2)', borderRadius: 12, border: '1px solid var(--nx-border)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}><span>{traduzir('competencia', 'Competência')}</span><strong>{folhaAtual.folha.competencia}</strong></div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}><span>{traduzir('funcionarios', 'Funcionários')}</span><strong>{linhasFolhaBrutas.length}</strong></div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}><span>{traduzir('proventos', 'Proventos')}</span><strong>{brl(folhaAtual.folha.totalProventos)}</strong></div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}><span>{traduzir('descontos', 'Descontos')}</span><strong>{brl(folhaAtual.folha.totalDescontos)}</strong></div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, paddingTop: 8, borderTop: '1px solid var(--nx-border)' }}><span>{traduzir('liquido', 'Líquido')}</span><strong>{brl(folhaAtual.folha.totalLiquido)}</strong></div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}><span>{traduzir('pagos', 'Pagos')}</span><strong>{linhasFolhaBrutas.filter((l: any) => l.statusPagamento === 'PAGO').length}</strong></div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}><span>{traduzir('pendentes', 'Pendentes')}</span><strong>{linhasFolhaBrutas.filter((l: any) => l.statusPagamento !== 'PAGO').length}</strong></div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 20 }}>
              <button className="rh3-btn rh3-btn-ghost" type="button" onClick={() => setModalFechamento(false)}>{traduzir('cancelar', 'Cancelar')}</button>
              <button className="rh3-btn rh3-btn-primary" type="button" onClick={fecharFolha} disabled={ocupadoFolha}>
                {traduzir('confirmar_fechamento', 'Confirmar fechamento')}
              </button>
            </div>
          </div>
        </div>
      )}

                <X size={16} />
              </button>
            </div>
            <p style={{ margin: 0, fontSize: 12, color: 'var(--nx-ink-3)' }}>
              {traduzir('arquivo_nota', 'Funcionários que passaram de 30 dias desde o desligamento. O cadastro e o histórico permanecem preservados.')}
            </p>
            {/* Arquivar é decisão do gestor, não efeito de passar o tempo — o
                backend é explícito nesse ponto (rh.routes.ts). Este botão é o
                que faltava para tornar a área de arquivados alcançável: sem
                ele, a rota de arquivamento nunca era chamada. */}
            <div className="flex flex-wrap items-center gap-2 mt-3">
              <button
                className="rh3-btn rh3-btn-ghost"
                type="button"
                onClick={() => void arquivarVencidos()}
                disabled={ocupadoDoc === 'arquivar'}
              >
                {ocupadoDoc === 'arquivar'
                  ? traduzir('arquivando', 'Arquivando…')
                  : traduzir('arquivar_vencidos', 'Arquivar desligamentos vencidos')}
              </button>
              <button
                className="rh3-btn rh3-btn-ghost"
                type="button"
                onClick={() => void carregarArquivados()}
              >
                {traduzir('atualizar_arquivados', 'Atualizar lista')}
              </button>
            </div>
            {arquivados.length === 0 ? (
              <p className="empty-state" style={{ marginTop: 16 }}>{traduzir('nenhum_arquivado', 'Nenhum funcionário arquivado.')}</p>
            ) : (
              <table className="admin-simple-table" style={{ marginTop: 16 }}>
                <thead>
                  <tr>
                    <th>{traduzir('nome', 'Nome')}</th>
                    <th>Cargo</th>
                    <th>Desligamento</th>
                  </tr>
                </thead>
                <tbody>
                  {arquivados.map((a: any) => (
                    <tr key={a.id}>
                      <td>{a.nome}</td>
                      <td>{a.cargo?.nome ?? '—'}</td>
                      <td className="mono">{a.dataDesligamento ? String(a.dataDesligamento).slice(0, 10) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}


      {cancelandoId && (
        <div className="rh3-overlay" role="dialog" aria-modal="true" aria-label={traduzir('cancelar_desligamento', 'Cancelar desligamento')}>
          <div className="rh3-modal" style={{ maxWidth: 560 }}>
            <div className="rh3-modal-head">
              <h2 style={{ margin: 0, fontSize: 16, fontWeight: 800 }}>{traduzir('cancelar_desligamento', 'Cancelar desligamento')}</h2>
              <button type="button" className="rh3-iconbtn" onClick={() => setCancelandoId(null)} aria-label={traduzir('fechar', 'Fechar')}>
                <X size={16} />
              </button>
            </div>
            <p style={{ margin: '0 0 12px', fontSize: 12.5, color: 'var(--nx-ink-2)' }}>
              {traduzir('cancelar_nota', 'O registro NÃO será apagado: ele fica como CANCELADO e o funcionário volta a ATIVO. O histórico é preservado.')}
            </p>
            <label className="rh3-field">
              <span>{traduzir('motivo', 'Motivo')}</span>
              <input
                className="rh3-input"
                value={motivoCancel}
                onChange={(e) => setMotivoCancel(e.target.value)}
                placeholder={traduzir('motivo_cancelamento', 'Descreva o motivo do cancelamento')}
              />
            </label>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 20 }}>
              <button
                className="rh3-btn rh3-btn-ghost"
                type="button"
                onClick={() => { setCancelandoId(null); setMotivoCancel(''); }}
              >
                {traduzir('cancelar', 'Cancelar')}
              </button>
              <button className="rh3-btn rh3-btn-primary" type="button" onClick={confirmarCancelamento}>
                {traduzir('confirmar_cancelamento', 'Confirmar cancelamento')}
              </button>
            </div>
          </div>
        </div>
      )}


      {showModal && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 print-hide">
          <div className="absolute inset-0 bg-black/80 backdrop-blur-[14px]" onClick={() => setShowModal(false)} />
          <div
            className="relative w-full max-w-[720px] max-h-[92vh] flex flex-col rounded-[28px] bg-[var(--nx-surface)] border border-[var(--nx-border)] shadow-[0_0_80px_rgba(0,0,0,0.5)]"
            role="dialog"
            aria-modal="true"
            aria-label={traduzir('novo_desligamento', 'Novo Desligamento')}
          >
            <div className="flex items-center justify-between px-7 py-5 border-b border-[var(--nx-border)] shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-[12px] bg-[var(--nx-accent)] text-[var(--nx-ink)] flex items-center justify-center shrink-0">
                  <LogOut size={18} />
                </div>
                <div>
                  <div className="text-[15px] font-bold tracking-tight text-[var(--nx-ink)]">
                    {traduzir('novo_desligamento', 'Novo Desligamento')}
                  </div>
                  <div className="text-[11px] text-[var(--nx-ink-3)] mt-0.5 flex items-center gap-1.5">
                    <Sparkles size={10} className="text-[var(--nx-accent-ink)]" />
                    CLT Art. 482 • {traduzir('calculo_automatico_verbas', 'cálculo automático de verbas')}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                aria-label={traduzir('fechar', 'Fechar')}
                className="w-8 h-8 rounded-full bg-[var(--nx-surface-3)] border border-[var(--nx-border)] flex items-center justify-center hover:bg-[var(--nx-surface-2)] transition shrink-0"
              >
                <X size={16} />
              </button>
            </div>

            <div className="p-7 space-y-6 overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="space-y-2 sm:col-span-2">
                  <span className="text-[11px] font-bold tracking-wide text-[var(--nx-ink-2)]">
                    {traduzir('funcionario', 'FUNCIONÁRIO')}
                  </span>
                  <div className="relative">
                    <select
                      className="w-full h-[44px] rounded-[14px] bg-[var(--nx-surface-2)] border border-[var(--nx-border)] pl-11 pr-3 text-[13px] text-[var(--nx-ink)] focus:outline-none focus:border-[var(--nx-accent)] appearance-none"
                      value={form.funcionarioId}
                      onChange={(e) => setForm((p) => ({ ...p, funcionarioId: e.target.value }))}
                    >
                      <option value="">{traduzir('selecione', 'Selecione...')}</option>
                      {funcs.filter((fu: any) => !fu.dataDesligamento).map((fu: any) => (
                        <option key={fu.id} value={fu.id}>
                          {fu.nome} · {fu.cargo?.nome ?? traduzir('sem_cargo', 'Sem cargo')} · {brl(Number(fu.salario) || 0)}
                        </option>
                      ))}
                    </select>
                    <div
                      className={`absolute left-2 top-1/2 -translate-y-1/2 w-7 h-7 rounded-[9px] bg-gradient-to-br ${gradienteAvatar(avatarCor(formFunc?.nome))} flex items-center justify-center text-white font-bold text-[10px] pointer-events-none`}
                    >
                      {iniciais(formFunc?.nome)}
                    </div>
                  </div>
                </label>

                <label className="space-y-2">
                  <span className="text-[11px] font-bold tracking-wide text-[var(--nx-ink-2)]">
                    {traduzir('data_desligamento', 'DATA DESLIGAMENTO')}
                  </span>
                  <input
                    type="date"
                    className="w-full h-[44px] rounded-[14px] bg-[var(--nx-surface-2)] border border-[var(--nx-border)] px-3 text-[13px] text-[var(--nx-ink)] focus:outline-none focus:border-[var(--nx-accent)]"
                    value={form.data}
                    onChange={(e) => setForm((p) => ({ ...p, data: e.target.value }))}
                  />
                </label>

                <label className="space-y-2">
                  <span className="text-[11px] font-bold tracking-wide text-[var(--nx-ink-2)]">TIPO</span>
                  <select
                    className="w-full h-[44px] rounded-[14px] bg-[var(--nx-surface-2)] border border-[var(--nx-border)] px-3 text-[13px] text-[var(--nx-ink)] focus:outline-none focus:border-[var(--nx-accent)] appearance-none"
                    value={form.tipo}
                    onChange={(e) => setForm((p) => ({ ...p, tipo: e.target.value }))}
                  >
                    {TIPOS_DESLIG.map((t) => (
                      <option key={t.value} value={t.value}>{t.label} — {t.art}</option>
                    ))}
                  </select>
                </label>


                <div className="sm:col-span-2 space-y-2">
                  <span className="text-[11px] font-bold tracking-wide text-[var(--nx-ink-2)] flex items-center gap-1.5">
                    <FileWarning size={12} />
                    ALÍNEAS ART. 482 CLT • {TIPOS_DESLIG.find((t) => t.value === form.tipo)?.label.toUpperCase() ?? 'JUSTA CAUSA'} ({traduzir('multi_selecao', 'multi-seleção')})
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-[220px] overflow-y-auto rounded-[14px] bg-[var(--nx-surface-3)] border border-[var(--nx-border)] p-3">
                    {ALINEAS.map((a) => {
                      const marcado = form.alineas.includes(a.id);
                      return (
                        <label
                          key={a.id}
                          className={`flex gap-2.5 p-2.5 rounded-[10px] border cursor-pointer transition ${
                            marcado
                              ? 'bg-violet-500/10 border-violet-500/30 text-[var(--nx-accent-ink)] shadow-[0_0_14px_var(--nx-glow-top)]'
                              : 'bg-[var(--nx-surface-2)] border-[var(--nx-border)] text-[var(--nx-ink-2)] hover:border-[var(--nx-border-strong)] hover:text-[var(--nx-ink)]'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={marcado}
                            onChange={() => toggleAlinea(a.id)}
                            className="mt-0.5 accent-violet-500"
                          />
                          <span className="min-w-0">
                            <span className="text-[12px] font-medium block">{a.label}</span>
                            <span className="text-[11px] opacity-70">{a.desc}</span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                <label className="space-y-2 sm:col-span-2">
                  <span className="text-[11px] font-bold tracking-wide text-[var(--nx-ink-2)]">
                    {traduzir('motivo_enquadramento', 'MOTIVO / ENQUADRAMENTO DETALHADO')}
                  </span>
                  <textarea
                    rows={2}
                    placeholder={traduzir('motivo_placeholder', 'Descreva a falta, provas, testemunhas, reincidência...')}
                    className="w-full rounded-[14px] bg-[var(--nx-surface-2)] border border-[var(--nx-border)] p-3 text-[13px] text-[var(--nx-ink)] placeholder:text-[var(--nx-ink-3)] focus:outline-none focus:border-[var(--nx-accent)] resize-none"
                    value={form.motivo}
                    onChange={(e) => setForm((p) => ({ ...p, motivo: e.target.value }))}
                  />
                </label>

                <label className="space-y-2">
                  <span className="text-[11px] font-bold tracking-wide text-[var(--nx-ink-2)]">
                    {traduzir('aviso_previo', 'AVISO PRÉVIO')}
                  </span>
                  <select
                    className="w-full h-[44px] rounded-[14px] bg-[var(--nx-surface-2)] border border-[var(--nx-border)] px-3 text-[13px] text-[var(--nx-ink)] focus:outline-none focus:border-[var(--nx-accent)] appearance-none"
                    value={form.aviso}
                    onChange={(e) => setForm((p) => ({ ...p, aviso: e.target.value as AvisoTipo }))}
                  >
                    <option value="trabalhado">{traduzir('aviso_trabalhado', 'Trabalhado • 30d')}</option>
                    <option value="indenizado">{traduzir('aviso_indenizado', 'Indenizado • pago')}</option>
                    <option value="dispensado">{traduzir('aviso_dispensado', 'Dispensado • justa causa')}</option>
                  </select>
                </label>

                <label className="space-y-2">
                  <span className="text-[11px] font-bold tracking-wide text-[var(--nx-ink-2)]">
                    {traduzir('saldo_de_dias', 'SALDO DE DIAS')}
                  </span>
                  <input
                    type="number"
                    min={0}
                    max={365}
                    placeholder={traduzir('ex_12', 'Ex: 12')}
                    className="w-full h-[44px] rounded-[14px] bg-[var(--nx-surface-2)] border border-[var(--nx-border)] px-3 text-[13px] text-[var(--nx-ink)] placeholder:text-[var(--nx-ink-3)] focus:outline-none focus:border-[var(--nx-accent)]"
                    value={form.saldoDias}
                    onChange={(e) => setForm((p) => ({ ...p, saldoDias: e.target.value }))}
                  />
                </label>

                <label className="space-y-2 sm:col-span-2">
                  <span className="text-[11px] font-bold tracking-wide text-[var(--nx-ink-2)]">
                    {traduzir('saldo_fgts_extrato_curto', 'SALDO DO FGTS (EXTRATO DA CAIXA) • OPCIONAL')}
                  </span>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    placeholder={traduzir('saldo_fgts_placeholder', 'Saldo para fins rescisórios. Vazio = o NEXUS estima pelo histórico')}
                    className="w-full h-[44px] rounded-[14px] bg-[var(--nx-surface-2)] border border-[var(--nx-border)] px-3 text-[13px] text-[var(--nx-ink)] placeholder:text-[var(--nx-ink-3)] focus:outline-none focus:border-[var(--nx-accent)]"
                    value={form.saldoFgts}
                    onChange={(e) => setForm((p) => ({ ...p, saldoFgts: e.target.value }))}
                  />
                </label>
                <div className="sm:col-span-2 rounded-[16px] bg-[var(--nx-surface-2)] border border-[var(--nx-border)] p-4">
                  <div className="flex items-center justify-between mb-3 gap-3 flex-wrap">
                    <span className="text-[11px] font-bold tracking-wide text-[var(--nx-ink-2)] flex items-center gap-1.5">
                      <Activity size={12} /> {traduzir('calculo_automatico', 'CÁLCULO AUTOMÁTICO • VERBAS')}
                    </span>
                    {formFunc && (
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-violet-500/15 border border-violet-500/20 text-[var(--nx-accent-ink)]">
                        {traduzir('salario_base', 'Salário base')} {brl(Number(formFunc.salario) || 0)}
                      </span>
                    )}
                  </div>

                  {carregandoPreview ? (
                    <p className="text-[12px] text-[var(--nx-ink-3)]">{traduzir('apurando', 'Apurando verbas...')}</p>
                  ) : !preview ? (
                    <p className="text-[12px] text-[var(--nx-ink-3)]">
                      {traduzir('preencha_para_apurar', 'Preencha funcionário, data e tipo para apurar as verbas.')}
                    </p>
                  ) : (
                    <>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-[11px]">
                        <div className="rounded-[10px] bg-[var(--nx-surface)] border border-[var(--nx-border)] p-2.5">
                          <div className="text-[var(--nx-ink-3)]">{traduzir('saldo_salario', 'Saldo salário')}</div>
                          <div className="font-semibold text-[var(--nx-ink)] mono mt-1">{brl(preview.verbas.saldoSalario)}</div>
                        </div>
                        <div className="rounded-[10px] bg-[var(--nx-surface)] border border-[var(--nx-border)] p-2.5">
                          <div className="text-[var(--nx-ink-3)]">13º proporcional</div>
                          <div className="font-semibold text-[var(--nx-ink)] mono mt-1">{brl(preview.verbas.decimoTerceiro)}</div>
                        </div>
                        <div className="rounded-[10px] bg-[var(--nx-surface)] border border-[var(--nx-border)] p-2.5">
                          <div className="text-[var(--nx-ink-3)]">{traduzir('ferias_um_terco', 'Férias + 1/3')}</div>
                          <div className="font-semibold text-[var(--nx-ink)] mono mt-1">
                            {brl(preview.verbas.feriasVencidas + preview.verbas.feriasProporcionais + preview.verbas.tercoConstitucional)}
                          </div>
                        </div>
                        <div className="rounded-[10px] bg-[var(--nx-surface)] border border-[var(--nx-border)] p-2.5">
                          <div className="text-[var(--nx-ink-3)]">{traduzir('aviso_previo', 'Aviso prévio')}</div>
                          <div className="font-semibold text-[var(--nx-ink)] mono mt-1">{brl(preview.verbas.avisoPrevio)}</div>
                        </div>
                        {/*
                          FGTS e multa são depósito da empresa na conta vinculada:
                          ficam FORA do total de verbas pagas ao funcionário.
                        */}
                        <div className="rounded-[10px] bg-[var(--nx-surface)] border border-[var(--nx-border)] p-2.5">
                          <div className="text-[var(--nx-ink-3)]">{traduzir('fgts_mes_rescisao', 'FGTS do mês')}</div>
                          <div className="font-semibold text-[var(--nx-ink)] mono mt-1">{preview.fgts ? brl(preview.fgts.fgtsMes) : '—'}</div>
                        </div>
                        <div className="rounded-[10px] bg-[var(--nx-surface)] border border-[var(--nx-border)] p-2.5">
                          <div className="text-[var(--nx-ink-3)]">
                            {traduzir('multa_fgts', 'Multa FGTS')} {preview.fgts ? `${Math.round(preview.fgts.percentualMulta * 100)}%` : ''}
                          </div>
                          <div className="font-semibold text-[var(--nx-ink)] mono mt-1">
                            {preview.fgts ? brl(preview.fgts.multa) : '—'}
                            {preview.fgts?.origemSaldo === 'ESTIMADO' && preview.fgts.multa > 0 && (
                              <span className="text-[10px] text-amber-300 font-normal"> {traduzir('estimada', 'estimada')}</span>
                            )}
                          </div>
                        </div>
                        <div className="rounded-[10px] bg-violet-500/10 border border-violet-500/20 p-2.5">
                          <div className="text-[var(--nx-accent-ink)]">{traduzir('total_estimado', 'TOTAL ESTIMADO')}</div>
                          <div className="font-bold text-[var(--nx-accent-ink)] mono mt-1 text-[13px]">{brl(preview.verbas.total)}</div>
                        </div>
                      </div>
                      {preview.fgts && preview.fgts.aliquota > 0 && (
                        <p className="text-[11.5px] text-[var(--nx-ink-2)] mt-3">
                          <strong>{traduzir('guia_rescisoria_fgts', 'Guia rescisória do FGTS')}: {brl(preview.fgts.totalGuia)}</strong>{' '}
                          ({traduzir('fgts_mes_rescisao', 'FGTS do mês')} {brl(preview.fgts.fgtsMes)} + {traduzir('multa', 'multa')} {brl(preview.fgts.multa)}) ·{' '}
                          {traduzir('depositos_contrato', 'depósitos do contrato')} {brl(preview.fgts.depositosContrato)}{' '}
                          {preview.fgts.origemSaldo === 'EXTRATO'
                            ? traduzir('do_extrato', '(do extrato)')
                            : <>({traduzir('estimados_pelo_historico', 'estimados pelo histórico')}: {preview.fgts.mesesNexus} {traduzir('meses_folhas_nexus', 'mês(es) das folhas do NEXUS')}, {preview.fgts.mesesCadastro} {traduzir('meses_salario_cadastro', 'pelo salário do cadastro')})</>}
                        </p>
                      )}
                      <p className="text-[11px] text-[var(--nx-ink-3)] mt-2 leading-relaxed">
                        {traduzir(
                          'fgts_rescisao_explicacao',
                          'Calculado pelo servidor. O FGTS (8%; aprendiz 2%) incide sobre saldo de salário, aviso prévio e 13º; férias indenizadas não. Multa: 40% sem justa causa, 20% em acordo, nenhuma em pedido de demissão ou justa causa. FGTS e multa são depositados pela empresa e não entram no total. Sem o extrato da Caixa, os depósitos são estimados (sem a correção da Caixa).',
                        )}
                      </p>
                    </>
                  )}
                </div>

                <div className="sm:col-span-2 space-y-2">
                  <span className="text-[11px] font-bold tracking-wide text-[var(--nx-ink-2)] flex items-center gap-1.5">
                    <UploadCloud size={12} /> {traduzir('documentos_dossie', 'DOCUMENTOS • DOSSIÊ')}
                  </span>
                  {/*
                    O input fica OCULTO e é acionado por botão/clique na zona.
                    Um `<input type="file">` visível quebraria o layout e, pior,
                    exibiria o caminho completo do Windows no campo — o
                    valor precisa ser zerado a cada escolha, senão reescolher o
                    MESMO arquivo não dispara `change` e o usuário conclui que
                    o clique não fez nada.
                  */}
                  <input
                    id="input-arquivos-dossie"
                    type="file"
                    multiple
                    className="hidden"
                    accept=".pdf,.png,.jpg,.jpeg,.webp,.gif,.doc,.docx,.xls,.xlsx,.csv,.txt,.odt"
                    onChange={(e) => {
                      adicionarArquivos(e.target.files);
                      e.target.value = '';
                    }}
                  />

                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => { if (storageOk !== false) abrirSeletor(); }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        if (storageOk !== false) abrirSeletor();
                      }
                    }}
                    onDragOver={(e) => { e.preventDefault(); setArrastando(true); }}
                    onDragLeave={() => setArrastando(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setArrastando(false);
                      if (storageOk === false) return;
                      // `dataTransfer.files` é o que faz o texto "arraste
                      // arquivos" deixar de ser decorativo.
                      adicionarArquivos(e.dataTransfer.files);
                    }}
                    className={`rounded-[14px] border border-dashed bg-[var(--nx-surface-3)] p-4 flex flex-col sm:flex-row items-center gap-3 cursor-pointer transition ${
                      arrastando
                        ? 'border-violet-500/60 bg-violet-500/[0.06]'
                        : storageOk === false
                          ? 'border-[var(--nx-border)] opacity-60 cursor-not-allowed'
                          : 'border-[var(--nx-border)] hover:border-[var(--nx-accent)]'
                    }`}
                  >
                    <div className="w-10 h-10 rounded-xl bg-[var(--nx-surface-2)] border border-[var(--nx-border)] flex items-center justify-center text-[var(--nx-ink-3)] shrink-0">
                      <UploadCloud size={18} className={enviando ? 'animate-pulse' : ''} />
                    </div>
                    <div className="flex-1 text-center sm:text-left">
                      <div className="text-[12px] font-medium text-[var(--nx-ink-2)]">
                        {arrastando
                          ? traduzir('solte_os_arquivos', 'Solte os arquivos aqui')
                          : traduzir('arraste_arquivos', 'Arraste arquivos ou clique para anexar')}
                      </div>
                      <div className="text-[11px] text-[var(--nx-ink-3)]">
                        {traduzir('formatos_dossie', `PDF, imagens, ponto, advertências • máx ${TAMANHO_MAXIMO_BYTES / 1024 / 1024}MB cada`)}
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={storageOk === false}
                        onClick={(e) => { e.stopPropagation(); abrirSeletor(); }}
                        className="px-4 py-2 rounded-full bg-[var(--nx-accent)] text-[var(--nx-ink)] text-[12px] font-semibold hover:bg-[var(--nx-accent-2)] transition disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        {traduzir('adicionar', 'Adicionar')}
                      </button>
                    </div>
                  </div>

                  {/* Falha de configuração do bucket dita AQUI, e não como toast:
                      sem storage o upload é impossível, e o operador precisa do
                      caminho do .env para resolver. */}
                  {storageOk === false && (
                    <div className="rounded-[12px] bg-amber-500/10 border border-amber-500/20 px-4 py-3 flex gap-2.5">
                      <AlertTriangle size={14} className="text-amber-300 shrink-0 mt-0.5" />
                      <div className="text-[11px] leading-relaxed text-amber-200/80">
                        {storageMsg || traduzir('sem_storage', 'Armazenamento não configurado no servidor. Defina STORAGE_PROVIDER e STORAGE_BUCKET no .env do backend.')}
                      </div>
                    </div>
                  )}
                  {/*
                    Arquivos ESCOLHIDOS, ainda não enviados. Ficam aqui até o
                    desligamento ser gravado, porque o upload real só pode
                    acontecer depois que o registro existir — `entidadeId` é a
                    chave primária dele.
                  */}
                  {arquivos.length > 0 && (
                    <div className="space-y-1.5">
                      {arquivos.map((f, i) => (
                        <div key={`${f.name}-${f.size}-${i}`} className="flex items-center gap-2.5 rounded-[12px] bg-[var(--nx-surface)] border border-[var(--nx-border)] px-3 py-2">
                          <FileText size={13} className="text-[var(--nx-ink-3)] shrink-0" />
                          <span className="text-[12px] text-[var(--nx-ink-2)] truncate flex-1">{f.name}</span>
                          <span className="text-[10px] text-[var(--nx-ink-3)] mono shrink-0">{tamanhoLegivel(f.size)}</span>
                          <button
                            type="button"
                            onClick={() => removerArquivo(i)}
                            className="text-[var(--nx-ink-3)] hover:text-[var(--nx-ink)] shrink-0"
                            aria-label={traduzir('remover', 'Remover')}
                          >
                            <X size={12} />
                          </button>
                        </div>
                      ))}
                      <p className="text-[10px] text-[var(--nx-ink-3)] leading-relaxed">
                        {traduzir('anexos_ao_salvar', 'Os arquivos sobem para o bucket quando você salva o desligamento.')}
                      </p>
                    </div>
                  )}

                  {/*
                    Documentos JÁ gravados no bucket (reabrir um desligamento
                    existente). Antes esta lista era `form.docs`, que vinha do
                    banco como array de NOMES — podia exibir um documento cujo
                    arquivo não existia. Aqui a lista vem de `Documento`, que só
                    tem registro depois que o objeto subiu.
                  */}
                  {docsSalvos.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[10px] font-bold tracking-[0.14em] uppercase text-[var(--nx-ink-3)]">
                        {traduzir('no_bucket', 'NO BUCKET')}
                      </div>
                      {docsSalvos.map((d) => (
                        <div key={d.id} className="flex items-center gap-2.5 rounded-[12px] bg-emerald-500/[0.06] border border-emerald-500/20 px-3 py-2">
                          <FileText size={13} className="text-emerald-400/70 shrink-0" />
                          <span className="text-[12px] text-[var(--nx-ink-2)] truncate flex-1">{d.nomeOriginal}</span>
                          <span className="text-[10px] text-[var(--nx-ink-3)] mono shrink-0">{tamanhoLegivel(d.tamanho)}</span>
                          <button
                            type="button"
                            onClick={() => baixarDoc(d)}
                            className="text-[var(--nx-ink-3)] hover:text-emerald-400 shrink-0"
                            aria-label={traduzir('baixar', 'Baixar')}
                            title={traduzir('baixar', 'Baixar')}
                          >
                            <Download size={12} />
                          </button>
                          <button
                            type="button"
                            onClick={() => apagarDoc(d)}
                            className="text-[var(--nx-ink-3)] hover:text-red-400 shrink-0"
                            aria-label={traduzir('excluir', 'Excluir')}
                            title={traduzir('excluir', 'Excluir')}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <label className="space-y-2 sm:col-span-2">
                  <span className="text-[11px] font-bold tracking-wide text-[var(--nx-ink-2)]">
                    {traduzir('observacoes_testemunhas', 'OBSERVAÇÕES • TESTEMUNHAS')}
                  </span>
                  <textarea
                    rows={2}
                    placeholder={traduzir('observacoes_placeholder', 'Detalhes, testemunhas, coordenador...')}
                    className="w-full rounded-[14px] bg-[var(--nx-surface-2)] border border-[var(--nx-border)] p-3 text-[13px] text-[var(--nx-ink)] placeholder:text-[var(--nx-ink-3)] focus:outline-none focus:border-[var(--nx-accent)] resize-none"
                    value={form.obs}
                    onChange={(e) => setForm((p) => ({ ...p, obs: e.target.value }))}
                  />
                </label>

                <label className="space-y-2">
                  <span className="text-[11px] font-bold tracking-wide text-[var(--nx-ink-2)]">STATUS</span>
                  <select
                    className="w-full h-[44px] rounded-[14px] bg-[var(--nx-surface-2)] border border-[var(--nx-border)] px-3 text-[13px] text-[var(--nx-ink)] focus:outline-none focus:border-[var(--nx-accent)] appearance-none"
                    value={form.status}
                    onChange={(e) => setForm((p) => ({ ...p, status: e.target.value as DesligStatus }))}
                  >
                    <option value="PENDENTE">{traduzir('pendente', 'Pendente')}</option>
                    <option value="ASSINADO">{traduzir('assinado', 'Assinado')}</option>
                    <option value="HOMOLOGADO">{traduzir('homologado', 'Homologado')}</option>
                  </select>
                </label>

                <div className="rounded-[12px] bg-amber-500/10 border border-amber-500/20 px-4 py-3 flex gap-2.5">
                  <AlertTriangle size={14} className="text-amber-300 shrink-0 mt-0.5" />
                  <div className="text-[11px] leading-relaxed text-amber-200/80">
                    {traduzir('alerta_art482', 'Valide advertências e suspensões anteriores. Art. 482 exige prova e imediatidade.')}
                  </div>
                </div>
              </div>
            </div>

            <div className="sticky bottom-0 bg-[var(--nx-surface)] border-t border-[var(--nx-border)] px-7 py-4 flex gap-3 justify-end shrink-0">
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="h-[42px] px-5 rounded-full bg-[var(--nx-surface-2)] border border-[var(--nx-border)] text-[13px] font-medium hover:bg-[var(--nx-surface-2)] transition"
              >
                {traduzir('cancelar', 'Cancelar')}
              </button>
              <button
                type="button"
                onClick={handleSaveDeslig}
                disabled={!form.funcionarioId || salvandoDeslig}
                className="h-[42px] px-6 rounded-full bg-[var(--nx-accent)] text-[var(--nx-ink)] text-[13px] font-semibold shadow-[0_0_24px_var(--nx-glow-top)] hover:bg-[var(--nx-accent-2)] transition flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed disabled:shadow-none"
              >
                <CheckCircle2 size={14} /> {traduzir('salvar_desligamento', 'Salvar Desligamento')}
              </button>
            </div>
          </div>
        </div>
      )}

      </div>
    </main>
  );
}

/**
 * Salário na listagem de funcionários: escondido por padrão (privacidade —
 * a lista fica aberta na tela do RH). Um clique mostra; outro esconde.
 */
function SalarioOculto({ valor }: { valor: string }) {
  const [ver, setVer] = useState(false);
  if (valor === '—') return <strong>—</strong>;
  return (
    <button type="button" onClick={() => setVer((v) => !v)} aria-label={ver ? 'Esconder salário' : 'Mostrar salário'}
      title={ver ? 'Esconder salário' : 'Mostrar salário'}
      style={{ background: 'none', border: 'none', padding: 0, color: 'inherit', cursor: 'pointer', font: 'inherit' }}>
      <strong>{ver ? valor : 'R$ •••••'}</strong> <span style={{ opacity: 0.6, fontSize: '0.9em' }}>{ver ? 'esconder' : 'mostrar'}</span>
    </button>
  );
}
