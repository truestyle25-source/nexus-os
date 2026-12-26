'use client';

import Link from 'next/link';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Boxes,
  ChevronDown,
  Clock3,
  Filter,
  MoreHorizontal,
  RefreshCw,
  Search,
  Printer,
  TrendingDown,
  X,
} from 'lucide-react';
import api from '@/lib/api';
import TransferenciasEmTransito from '@/components/estoque/TransferenciasEmTransito';
import HistoricoTransferencias from '@/components/estoque/HistoricoTransferencias';
import MovimentacoesView from '@/components/estoque/MovimentacoesView';
import CurvaAbcView from '@/components/estoque/CurvaAbcView';
import FiltrosEstoque, { useOpcoesFiltro, filtroInicial, type FiltroValor } from '@/components/estoque/FiltrosEstoque';
import { formatBRL, formatDate } from '@/lib/format';
import { pode, usePermissoes } from '@/lib/permissoes';
import { t as traduzir, tMenu } from '@/lib/i18n';


type EstoqueItem = {
  id: string;
  filialId: string;
  produtoId: string;
  quantidade: number;
  valorTotal: number | string;
  lote?: string | null;
  local?: string | null;
  updatedAt?: string;
  filial?: { id: string; nome: string };
  produto?: {
    id: string;
    nome: string;
    sku?: string | null;
    codigoBarras?: string | null;
    unidade?: string;
    custo?: number | string;
    estoqueMinimo?: number;
    status?: string;
    controlaEstoque?: boolean;
    validade?: string | null;
    categoria?: CategoriaComPai | null;
    tipoProduto?: { id: string; nome: string } | null;
    fornecedor?: { id: string; nome: string } | null;
  };
};
type CategoriaComPai = { id: string; nome: string; categoriaPai?: CategoriaComPai | null };

/** O grupo (categoria de nível 0) do produto. O produto aponta para o subgrupo. */
function grupoDe(item: EstoqueItem): { id: string; nome: string } {
  let c = item.produto?.categoria ?? null;
  if (!c) return { id: 'SEM_GRUPO', nome: 'Sem grupo' };
  while (c.categoriaPai) c = c.categoriaPai;
  return { id: c.id, nome: c.nome };
}

type Movimento = {
  id: string;
  quantidade: number;
  tipo: string;
  motivo?: string | null;
  documento?: string | null;
  origem?: string;
  createdAt: string;
  produto?: { nome: string; sku?: string | null };
  usuario?: { nome: string } | null;
  filial?: { nome: string };
};

/** Linha da folha de inventario, como o servidor a devolve. */
type ContagemSessao = {
  id: string; estoqueId: string | null; produtoId: string; produtoNome: string;
  unidade: string | null; local: string | null;
  quantidadeSistema: number; quantidadeContada: number | null;
  contadoPor: string | null; contadoEm: string | null;
  observacoes: string | null;
  grupo?: string | null;
  tipo?: string | null;
  codigoBarras?: string | null;
  sku?: string | null;
  divergencia: 'BATEU' | 'SOBROU' | 'FALTOU' | null;
};
type SessaoInventario = {
  id: string; nome: string; status: 'ABERTA' | 'CONCLUIDA' | 'CANCELADA';
  cegas: boolean; filial: { id: string; nome: string } | null;
  criadoPor: string | null; criadoEm: string;
  concluidoPor: string | null; concluidoEm: string | null;
  observacoes: string | null;
  grupoIds: string[]; grupoNomes: string[];
  tipoIds?: string[]; tipoNomes?: string[];
  estoqueAjustado?: boolean;
  contagens: ContagemSessao[];
  resumo: { total: number; contados: number; pendentes: number; bateram: number; sobraram: number; faltaram: number; fechavel: boolean };
};
type ResumoSessao = {
  id: string; nome: string; status: string; cegas: boolean;
  filial: { id: string; nome: string } | null;
  criadoPor: string | null; criadoEm: string; concluidoPor: string | null; concluidoEm: string | null;
  grupoNomes?: string[];
  tipoNomes?: string[];
  estoqueAjustado?: boolean;
  resumo: SessaoInventario['resumo'];
};
type EstoqueResponse = {
  estoques: EstoqueItem[];
  // Filiais do cadastro da empresa, NAO derivadas das linhas de estoque:
  // uma filial sem lancamento sumiria do filtro e do destino da transferencia.
  filiais?: Array<{ id: string; nome: string }>;
  indicadores?: {
    // Vem do servidor porque o gate e' de permissao: sem `custos:visualizar`
    // os campos de dinheiro NEM chegam no payload (custo/precoVenda/valorTotal
    // saem zerados pelo select). O front nao pode recalcular nada a partir
    // das linhas  era exatamente assim que o gate era contornado.
    podeVerCusto?: boolean;
    valorTotal?: number;
    qtdBaixo: number;
    qtdSemEstoque: number;
    produtosParados?: Array<any>;
    giro?: { porProduto?: Array<any> };
  };
};

// Moeda e data seguem a preferência "Moeda" / "Formato data" da aba
// Configurações. Antes fixavam pt-BR/BRL aqui, então escolher USD/EUR na
// Configurações não mudava nada no Estoque.
// Janela usada no KPI "Parados". Antes o título dizia "+90 dias", o chip ao lado
// dizia "30 dias" e a requisição mandava 90: três números para a mesma medida.
const DIAS_PARADO = 90;

const money = (value: number | string | undefined) => formatBRL(value ?? 0);

// IMPRESSÃO DA FOLHA DE INVENTÁRIO
// ----------------------------------
// POR QUE ISTO É DIFERENTE DO PADRÃO DE /vendas
//
// A regra antiga escondia a tela com `display: none` em `.estoque-noprint`.
// Só que `.estoque-noprint` era a classe do INVÓLUCRO DA PÁGINA e do <main> —
// e a folha de inventário é renderizada DENTRO dos dois (via <FolhaInventario>).
//
// Isso não tem como funcionar: `display: none` num ancestral remove a
// subárvore INTEIRA da árvore de renderização, e nenhum descendente consegue
// trazê-la de volta. Nem `visibility: visible` — que é justamente o truque
// usado nas linhas seguintes. A folha morria ali dentro e a impressão saía
// em branco. Foi por isso que o `visibility` já estava no CSS e nunca fez
// diferença: ele nunca chegou a ser avaliado.
//
// A ordem correta (a mesma de /vendas) é esconder a folha com `display: none`
// e mantê-la FORA de qualquer ancestral escondido. Como aqui a folha é um
// bloco normal da página, a solução é inverter a estratégia:
//
//   1. Só o "chrome" de tela — topo, KPIs e barra de abas — recebe
//      `.estoque-print-hide` e some de verdade. Nenhum deles é ancestral da
//      folha, então nada de ancestral morre.
//   2. O invólucro e o <main> ficam no fluxo e apenas são invisíveis pelo
//      `visibility: hidden` do `body *`, que os descendentes CONSEGUEM
//      reverter. É essa a diferença que importa: `visibility` é herdável e
//      sobrescrevível; `display` não é.
//   3. Como o chrome do item 1 sai do fluxo, a folha já começa no topo do
//      papel, sem `position: absolute` (que deslocaria a folha e quebraria a
//      quebra de página).
const ESTOQUE_PRINT = `
@media print {
  aside, header, .estoque-print-hide { display: none !important; }

  /* A tela inteira some MAS CONTINUA OCUPANDO ESPAÇO. */
  body * { visibility: hidden !important; }

  /* A folha e tudo dentro dela volta a existir. */
  .estoque-print-area, .estoque-print-area * { visibility: visible !important; }

  .estoque-print-area {
    position: static !important;
    width: 100% !important; max-width: none !important;
    height: auto !important; overflow: visible !important;
    padding: 0 !important; margin: 0 !important;
    border: 0 !important; border-radius: 0 !important; box-shadow: none !important;
    background: #fff !important; color: #000 !important;
    -webkit-print-color-adjust: exact; print-color-adjust: exact;
  }

  /* Fundo escuro e texto claro em qualquer elemento interno deixariam a
     folha ilegível no papel: o "color: #000" do container não vence uma
     classe utilitária do Tailwind no filho. Aqui a regra ganha. */
  .estoque-print-area *, .estoque-print-area *::before, .estoque-print-area *::after {
    background: transparent !important;
    color: #000 !important;
    border-color: #999 !important;
    box-shadow: none !important;
    text-shadow: none !important;
  }

  /* A coluna da contagem física é o que a pessoa preenche no depósito:
     no papel precisa ser um campo em branco, com linha para escrever. */
  .estoque-print-area input {
    border: 0 !important;
    border-bottom: 1px solid #666 !important;
    background: transparent !important;
    color: #000 !important;
    -webkit-appearance: none; appearance: none;
  }

  /* Tabela: sem barra de rolagem horizontal e sem largura mínima, senão a
     coluna de contagem cai fora da folha. E o cabeçalho se repete em cada
     página — a folha de um depósito grande passa de uma página só. */
  .estoque-print-area .overflow-x-auto { overflow: visible !important; }
  .estoque-print-area table { min-width: 0 !important; width: 100% !important; font-size: 10pt; border-collapse: collapse; }
  .estoque-print-area thead { display: table-header-group !important; }
  .estoque-print-area tr { page-break-inside: avoid; break-inside: avoid; }
  .estoque-print-area th, .estoque-print-area td { padding: 4pt 6pt !important; }

  @page { margin: 12mm; }
}
`;

const date = (value?: string | null) => formatDate(value);

function statusOf(item: EstoqueItem) {
  const qtd = Number(item.quantidade || 0);
  const min = Number(item.produto?.estoqueMinimo || 0);
  // Serviço e produto inativo não entram em falta (a mesma regra da contagem do servidor).
  if (item.produto?.controlaEstoque === false || (item.produto?.status && item.produto.status !== 'ATIVO')) return { label: 'OK', cls: 'green' };
  if (qtd <= 0) return { label: 'RUPTURA', cls: 'red' };
  if (qtd <= min) return { label: 'BAIXO', cls: 'amber' };
  return { label: 'OK', cls: 'green' };
}


// O dropdown oferece sete tipos, e eles NAO querem a mesma coisa no campo
// quantidade: AJUSTE e INVENTARIO gravam o SALDO FINAL (o numero digitado
// substitui o atual), enquanto os outros somam ou subtraem.
//
// Antes o campo se chamava só "Quantidade" nos sete casos. Quem selecionasse
// PERDA e digitasse 50 — querendo "deixar 50 no estoque" — gravaria uma
// subtração de 50 do saldo que já existisse, e a perda real seria outra. O
// backend está certo (estoque.service.ts separa entradas de saídas); o que
// faltava era a tela dizer qual número ela quer.
const TIPOS_ABSOLUTOS = new Set(['AJUSTE', 'INVENTARIO']);
const tipoEhAbsoluto = (t: string) => TIPOS_ABSOLUTOS.has(t);

/** Quanto o saldo ficaria depois do movimento - usado no antes/depois. */
function saldoApos(tipo: string, atual: number, quantidade: number): number {
  if (tipoEhAbsoluto(tipo)) return quantidade;
  if (tipo === 'ENTRADA' || tipo === 'DEVOLUCAO') return atual + quantidade;
  if (tipo === 'SAIDA' || tipo === 'PERDA' || tipo === 'AVARIA') return atual - quantidade;
  return atual;
}
/**
 * Prévia do saldo antes de gravar: mostra onde o número vai parar.
 *
 * Existe porque "Quantidade" e "Saldo final" produzem resultados bem diferentes
 * a partir do mesmo campo. Sem a prévia, um PERDA de 50 sobre um saldo de 120
 * parece correto na tela e só é percebido depois, quando o estoque caiu duas
 * vezes. O saldo negativo é destacado em vermelho pelo mesmo motivo.
 */
function PreviaSaldo({ tipo, atual, quantidade, unidade }: { tipo: string; atual: number; quantidade: string; unidade: string }) {
  const q = Number(quantidade);
  if (quantidade === '' || !Number.isFinite(q)) return null;
  const depois = saldoApos(tipo, atual, q);
  const negativo = depois < 0;
  return (
    <div className={'rounded-[12px] border px-3 py-2 text-[11px] ' + (negativo ? 'bg-red-500/10 border-red-500/20 text-red-200' : 'bg-[var(--nexus-panel-2)] border-[var(--nexus-border)] text-[var(--nexus-muted)]')}>
      Saldo: {atual} {unidade} <span className="text-[var(--nexus-muted)]">→</span>{' '}
      <strong className={negativo ? 'text-red-200' : 'text-white'}>{depois}</strong>
      {negativo && ' — o saldo ficaria negativo. Confira a quantidade.'}
    </div>
  );
}

/**
 * Folha de inventário — a contagem de uma sessão salva.
 *
 * A folha NÃO guarda a contagem no navegador: quem conta fecha a loja às 18h
 * com metade do depósito contado e volta no dia seguinte. O que aparece aqui
 * veio do servidor, e o saldo do sistema é o que estava gravado quando a
 * sessão foi aberta — não o de agora.
 *
 * POR GRUPO
 * ---------
 * A folha pode ser aberta só para alguns grupos de produto (Bebidas, Limpeza…):
 * quem conta recebe só o que vai contar, e duas pessoas podem contar grupos
 * diferentes da mesma filial ao mesmo tempo. Uma folha da filial inteira
 * também pode ser filtrada por grupo na tela e na impressão.
 *
 * A VISÃO CEGA
 * -------------
 * Com a sessão em modo cego, a coluna de saldo e a de divergência saem. Quem
 * conta precisa escrever a contagem antes de saber o número esperado, senão
 * conta o que o sistema quer e o inventário não descobre desvio nenhum.
 */
type NovaContagem = { nome: string; filialId: string; cegas: boolean; porGrupo: boolean; grupoIds: string[]; tipoIds: string[] };
type GrupoInventario = { id: string; nome: string; itens: number; emContagem: number };

const SEM_GRUPO_NOME = 'Sem grupo';
const SEM_TIPO_NOME = 'Sem tipo';

function FolhaInventario({
  sessao, abertas, filiais, nova, setNova, abrir, setAbrir, salvando, erro, aviso,
  onAbrir, onContar, onFechar, onRetomar, onNova,
}: {
  sessao: SessaoInventario | null;
  abertas: ResumoSessao[];
  filiais: Array<[string, string]>;
  nova: NovaContagem;
  setNova: (v: NovaContagem) => void;
  abrir: boolean;
  setAbrir: (v: boolean) => void;
  salvando: boolean;
  erro: string | null;
  aviso: string | null;
  onAbrir: () => void;
  onContar: (alterados: Array<{ estoqueId: string; quantidade: number | null }>) => void;
  onFechar: (status: 'CONCLUIDA' | 'CANCELADA') => void;
  onRetomar: (id: string) => void;
  onNova: () => void;
}) {
  const cegas = sessao?.cegas ?? true;
  const r = sessao?.resumo;

  // Grupos da filial escolhida no formulário de abertura, com quantos itens
  // cada um tem e quantos já estão em outra contagem aberta.
  const [grupos, setGrupos] = useState<GrupoInventario[]>([]);
  const [tiposInv, setTiposInv] = useState<GrupoInventario[]>([]);
  const [carregandoGrupos, setCarregandoGrupos] = useState(false);
  useEffect(() => {
    if (!abrir || !nova.filialId) { setGrupos([]); setTiposInv([]); return; }
    let vivo = true;
    setCarregandoGrupos(true);
    api.get<any>('/estoque/inventarios/grupos', { params: { filialId: nova.filialId } })
      .then((resp) => { if (vivo) { const d = (resp as any).data ?? resp; setGrupos(d?.grupos ?? []); setTiposInv(d?.tipos ?? []); } })
      .catch(() => { if (vivo) { setGrupos([]); setTiposInv([]); } })
      .finally(() => { if (vivo) setCarregandoGrupos(false); });
    return () => { vivo = false; };
  }, [abrir, nova.filialId]);

  // Filtro de grupo DENTRO da folha (tela e impressão). Não muda a folha no
  // servidor: só mostra a parte que a pessoa vai contar agora.
  const [filtroGrupo, setFiltroGrupo] = useState<string>('TODOS');
  const [busca, setBusca] = useState('');
  // Separar a folha por grupo ou por tipo de produto.
  const [separarPor, setSepararPor] = useState<'grupo' | 'tipo'>('grupo');
  useEffect(() => { setFiltroGrupo('TODOS'); setBusca(''); }, [sessao?.id, separarPor]);
  const chaveDe = useCallback((c: ContagemSessao) => separarPor === 'tipo' ? (c.tipo || SEM_TIPO_NOME) : (c.grupo || SEM_GRUPO_NOME), [separarPor]);
  const SEM_NOME = separarPor === 'tipo' ? SEM_TIPO_NOME : SEM_GRUPO_NOME;

  // REVELAÇÃO DO SALDO DO SISTEMA
  // ------------------------------
  //   1. folha COM saldo — sempre mostra;
  //   2. folha CONCLUÍDA — mostra (o contador já saiu do depósito);
  //   3. folha ABERTA às cegas — esconde, SALVO se o gestor marcar o
  //      checkbox "mostrar saldo" (papel de conciliação).
  const [verSaldo, setVerSaldo] = useState(false);
  const concluida = sessao?.status === 'CONCLUIDA';
  const cegaAberta = cegas && !concluida;
  const revelarSaldo = !cegas || concluida || verSaldo;
  const mostrarDivergencia = !!r && r.contados > 0 && revelarSaldo;

  const gruposDaFolha = useMemo(() => {
    const mapa = new Map<string, { total: number; contados: number }>();
    for (const c of sessao?.contagens ?? []) {
      const g = chaveDe(c);
      const atual = mapa.get(g) ?? { total: 0, contados: 0 };
      atual.total++;
      if (c.quantidadeContada !== null) atual.contados++;
      mapa.set(g, atual);
    }
    return Array.from(mapa.entries()).sort(([a], [b]) =>
      a === SEM_NOME ? 1 : b === SEM_NOME ? -1 : a.localeCompare(b, 'pt-BR'));
  }, [sessao?.contagens, chaveDe, SEM_NOME]);

  const linhas = useMemo(() => {
    const termo = busca.trim().toLowerCase();
    return (sessao?.contagens ?? [])
      .filter((c) => filtroGrupo === 'TODOS' || chaveDe(c) === filtroGrupo)
      .filter((c) => !termo || [c.produtoNome, c.local, c.codigoBarras, c.sku].some((v) => (v || '').toLowerCase().includes(termo)));
  }, [sessao?.contagens, filtroGrupo, busca, chaveDe]);

  // Seções por grupo, na ordem dos chips.
  const secoes = useMemo(() => {
    const ordem = gruposDaFolha.map(([g]) => g);
    const porGrupo = new Map<string, ContagemSessao[]>();
    for (const c of linhas) {
      const g = chaveDe(c);
      const l = porGrupo.get(g) ?? [];
      l.push(c);
      porGrupo.set(g, l);
    }
    return ordem.filter((g) => porGrupo.has(g)).map((g) => [g, porGrupo.get(g)!] as const);
  }, [linhas, gruposDaFolha, chaveDe]);

  const outrasAbertas = abertas.filter((a) => a.id !== sessao?.id);
  const pillsAbertas = outrasAbertas.length > 0 && (
    <div className="estoque-print-hide mb-4 flex flex-wrap items-center gap-2">
      <span className="text-[10px] uppercase tracking-[0.12em] text-[var(--nexus-muted)] mr-1">Contagens em andamento</span>
      {abertas.map((a) => (
        <button key={a.id} type="button" onClick={() => onRetomar(a.id)}
          className={`h-8 px-3 rounded-full border text-[11.5px] ${a.id === sessao?.id ? 'border-violet-500/50 bg-violet-500/15 text-violet-100' : 'border-[var(--nexus-border)] bg-[var(--nexus-panel-2)] text-[var(--nexus-text)] hover:border-violet-500/40'}`}>
          {a.nome} · {a.filial?.nome ?? '—'} · {a.resumo.contados}/{a.resumo.total}
        </button>
      ))}
    </div>
  );

  //  Sem sessão: a porta de entrada
  if (!sessao) {
    const selecionaveis = grupos.filter((g) => g.itens - g.emContagem > 0);
    // Estimativa só quando um dos dois filtros está em uso: com grupo E tipo
    // a folha é a interseção, e o servidor é quem sabe o número.
    const soma = (lista: GrupoInventario[], ids: string[]) => lista.filter((g) => ids.includes(g.id)).reduce((s, g) => s + g.itens, 0);
    const itensEscolhidos: number | null = !nova.porGrupo
      ? grupos.reduce((s, g) => s + g.itens, 0)
      : nova.grupoIds.length && nova.tipoIds.length ? null
        : nova.grupoIds.length ? soma(grupos, nova.grupoIds) : soma(tiposInv, nova.tipoIds);
    const algoEscolhido = nova.grupoIds.length > 0 || nova.tipoIds.length > 0;
    const podeAbrir = !!nova.nome.trim() && !!nova.filialId && (!nova.porGrupo || algoEscolhido);
    const alternarGrupo = (id: string) => setNova({
      ...nova,
      grupoIds: nova.grupoIds.includes(id) ? nova.grupoIds.filter((g) => g !== id) : [...nova.grupoIds, id],
    });
    const alternarTipo = (id: string) => setNova({
      ...nova,
      tipoIds: nova.tipoIds.includes(id) ? nova.tipoIds.filter((g) => g !== id) : [...nova.tipoIds, id],
    });
    const chip = (g: GrupoInventario, marcado: boolean, alternar: (id: string) => void) => {
      const livre = g.itens - g.emContagem > 0;
      return (
        <button key={g.id} type="button" disabled={!livre} onClick={() => alternar(g.id)}
          aria-pressed={marcado}
          title={livre ? '' : 'Já está em uma contagem aberta'}
          className={`h-10 pl-3 pr-4 rounded-full border text-[12.5px] inline-flex items-center gap-2 transition disabled:opacity-40 disabled:cursor-not-allowed ${marcado ? 'border-violet-500/60 bg-violet-500/15 text-white' : 'border-[var(--nexus-border)] bg-[var(--nexus-panel-2)] text-[var(--nexus-text)] hover:border-violet-500/40'}`}>
          <span className={`w-4 h-4 rounded-[5px] border grid place-items-center text-[10px] ${marcado ? 'bg-violet-500 border-violet-500 text-white' : 'border-[var(--nexus-border)]'}`}>{marcado ? '✓' : ''}</span>
          {g.nome}
          <span className="text-[10.5px] text-[var(--nexus-muted)]">{livre ? `${g.itens} ${g.itens === 1 ? 'item' : 'itens'}` : 'em contagem'}</span>
        </button>
      );
    };
    return (
      <div className="rounded-[18px] border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-5">
        {pillsAbertas}
        <h2 className="text-[15px] font-medium">Nova contagem</h2>
        <p className="text-[11.5px] text-[var(--nexus-muted)] mt-1 mb-4">
          Conte a filial inteira ou só os grupos e tipos de produto que você quer. O saldo do sistema é congelado
          no instante da abertura, então a divergência compara o que estava lá com o que realmente existe.
        </p>
        {erro && <p className="mb-3 rounded-[12px] bg-red-500/10 border border-red-500/20 p-3 text-[11px] text-red-200">{erro}</p>}
        {aviso && <p className="mb-3 rounded-[12px] bg-emerald-500/10 border border-emerald-500/20 p-3 text-[11px] text-emerald-200">{aviso}</p>}
        {!abrir ? (
          <button type="button" onClick={() => setAbrir(true)}
            className="h-11 px-5 rounded-full bg-[#8b5cf6] hover:bg-[#7c4ff0] text-[13px] font-medium text-white">
            Abrir contagem
          </button>
        ) : (
          <div className="space-y-4 max-w-3xl">
            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[10px] uppercase tracking-[0.12em] text-[var(--nexus-muted)] mb-1">Nome da contagem</label>
                <input value={nova.nome} onChange={(e) => setNova({ ...nova, nome: e.target.value })}
                  placeholder="Inventário Bebidas — dezembro" className="w-full h-11 rounded-full bg-[var(--nexus-panel-2)] border border-[var(--nexus-border)] px-4 text-[13px] outline-none focus:border-violet-500/40" />
              </div>
              <div>
                <label className="block text-[10px] uppercase tracking-[0.12em] text-[var(--nexus-muted)] mb-1">Filial</label>
                <select value={nova.filialId} onChange={(e) => setNova({ ...nova, filialId: e.target.value, grupoIds: [] })}
                  className="w-full h-11 rounded-full bg-[var(--nexus-panel-2)] border border-[var(--nexus-border)] px-4 text-[13px] outline-none focus:border-violet-500/40">
                  <option value="">Escolha a filial…</option>
                  {filiais.map(([id, n]) => <option key={id} value={id}>{n}</option>)}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-[10px] uppercase tracking-[0.12em] text-[var(--nexus-muted)] mb-2">O que contar</label>
              <div className="inline-flex p-1 rounded-full bg-[var(--nexus-panel-2)] border border-[var(--nexus-border)]">
                {([[false, 'Estoque inteiro'], [true, 'Escolher grupos e tipos']] as const).map(([v, rot]) => (
                  <button key={rot} type="button" onClick={() => setNova({ ...nova, porGrupo: v, grupoIds: v ? nova.grupoIds : [], tipoIds: v ? nova.tipoIds : [] })}
                    className={`h-9 px-4 rounded-full text-[12.5px] ${nova.porGrupo === v ? 'bg-[var(--nexus-accent)] text-white font-medium' : 'text-[var(--nexus-muted)] hover:text-[var(--nexus-text)]'}`}>
                    {rot}
                  </button>
                ))}
              </div>
              {nova.porGrupo && (
                <div className="mt-3">
                  {!nova.filialId ? (
                    <p className="text-[11.5px] text-[var(--nexus-muted)]">Escolha a filial para ver os grupos.</p>
                  ) : carregandoGrupos ? (
                    <p className="text-[11.5px] text-[var(--nexus-muted)]">Carregando grupos…</p>
                  ) : !grupos.length ? (
                    <p className="text-[11.5px] text-[var(--nexus-muted)]">Esta filial não tem itens em estoque.</p>
                  ) : (
                    <div className="space-y-3">
                      <div>
                        <div className="flex items-center gap-3 mb-1.5">
                          <span className="text-[11px] font-medium text-[var(--nexus-text)]">Grupos</span>
                          {selecionaveis.length > 1 && (
                            <button type="button" onClick={() => setNova({ ...nova, grupoIds: nova.grupoIds.length === selecionaveis.length ? [] : selecionaveis.map((g) => g.id) })}
                              className="text-[11px] text-violet-300 hover:text-violet-200">
                              {nova.grupoIds.length === selecionaveis.length ? 'Desmarcar todos' : 'Marcar todos'}
                            </button>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-2">{grupos.map((g) => chip(g, nova.grupoIds.includes(g.id), alternarGrupo))}</div>
                      </div>
                      {tiposInv.length > 0 && (
                        <div>
                          <div className="text-[11px] font-medium text-[var(--nexus-text)] mb-1.5">Tipos de produto</div>
                          <div className="flex flex-wrap gap-2">{tiposInv.map((t) => chip(t, nova.tipoIds.includes(t.id), alternarTipo))}</div>
                        </div>
                      )}
                      <p className="text-[11px] text-[var(--nexus-muted)]">Marcando grupo e tipo juntos, entram só os produtos que são dos dois (ex.: Bebidas que são Mercadoria).</p>
                    </div>
                  )}
                </div>
              )}
            </div>

            <label className="flex items-center gap-2 text-[12px] text-[var(--nexus-text)]">
              <input type="checkbox" checked={nova.cegas} onChange={(e) => setNova({ ...nova, cegas: e.target.checked })}
                className="w-4 h-4 accent-amber-400" />
              Contagem às cegas (esconder o saldo do sistema)
            </label>
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" onClick={onAbrir} disabled={salvando || !podeAbrir}
                className="h-11 px-5 rounded-full bg-[#8b5cf6] hover:bg-[#7c4ff0] text-[13px] font-medium text-white disabled:opacity-40">
                {salvando ? 'Abrindo…' : 'Abrir contagem'}
              </button>
              <button type="button" onClick={() => setAbrir(false)}
                className="h-11 px-5 rounded-full border border-[var(--nexus-border)] text-[13px] text-[var(--nexus-text)]">Cancelar</button>
              {nova.filialId && grupos.length > 0 && (!nova.porGrupo || algoEscolhido) && itensEscolhidos !== null && (
                <span className="text-[11.5px] text-[var(--nexus-muted)]">{itensEscolhidos} {itensEscolhidos === 1 ? 'item' : 'itens'} na folha</span>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  const fmtData = (iso: string) => new Date(iso).toLocaleString('pt-BR');
  let numero = 0;
  return (
    <div className="estoque-print-area rounded-[18px] border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-5">
      {pillsAbertas}
      <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
        <div>
          <h2 className="text-[15px] font-medium flex flex-wrap items-center gap-2">
            {sessao.nome}
            {sessao.status === 'CONCLUIDA' && <span className="text-[10px] font-bold text-emerald-300">CONCLUÍDA</span>}
            {sessao.status === 'CANCELADA' && <span className="text-[10px] font-bold text-[var(--nexus-muted)]">CANCELADA</span>}
            {(sessao.grupoNomes ?? []).length > 0 && (
              <span className="inline-flex items-center rounded-full border border-violet-500/30 bg-violet-500/10 px-2.5 py-0.5 text-[10.5px] text-violet-200">
                {sessao.grupoNomes.length === 1 ? 'Grupo' : 'Grupos'}: {sessao.grupoNomes.join(', ')}
              </span>
            )}
            {(sessao.tipoNomes ?? []).length > 0 && (
              <span className="inline-flex items-center rounded-full border border-sky-500/30 bg-sky-500/10 px-2.5 py-0.5 text-[10.5px] text-sky-200">
                {sessao.tipoNomes!.length === 1 ? 'Tipo' : 'Tipos'}: {sessao.tipoNomes!.join(', ')}
              </span>
            )}
            {sessao.estoqueAjustado && (
              <span className="inline-flex items-center rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[10.5px] text-emerald-200">Estoque ajustado</span>
            )}
          </h2>
          <p className="text-[11px] text-[var(--nexus-muted)] mt-1">
            {sessao.filial?.nome} · aberta por {sessao.criadoPor ?? '—'} em {fmtData(sessao.criadoEm)}
            {sessao.concluidoEm ? <> · fechada por {sessao.concluidoPor ?? '—'} em {fmtData(sessao.concluidoEm)}</> : null}
          </p>
          <p className="text-[11.5px] text-[var(--nexus-muted)] mt-1">
            {r?.contados} de {r?.total} contados
            {r && r.pendentes > 0 && <span className="text-amber-300"> · {r.pendentes} pendente(s)</span>}
            {mostrarDivergencia && r ? <> · <span className="text-emerald-300">{r.bateram} bateram</span>, <span className="text-amber-300">{r.sobraram} sobraram</span>, <span className="text-red-300">{r.faltaram} faltaram</span></> : null}
          </p>
        </div>
        {/* Imprimir/Cancelar/Concluir e o checkbox são controles de tela: no
            papel viram um campo com linha embaixo e botões inúteis. */}
        <div className="estoque-print-hide flex flex-wrap items-center gap-2">
          {cegaAberta && (
            <label className="flex items-center gap-2 text-[11.5px] text-amber-200/90 cursor-pointer select-none">
              <input type="checkbox" checked={verSaldo} onChange={(e) => setVerSaldo(e.target.checked)}
                className="w-4 h-4 accent-amber-400" />
              Mostrar o saldo do sistema na folha
            </label>
          )}
          <button type="button" onClick={() => typeof window !== 'undefined' && window.print()}
            className="h-11 px-4 rounded-full bg-[#8b5cf6] hover:bg-[#7c4ff0] text-[13px] font-medium text-white inline-flex items-center gap-2">
            <Printer className="w-4 h-4" />Imprimir{filtroGrupo !== 'TODOS' ? ' este grupo' : ''}
          </button>
          {sessao.status === 'ABERTA' && (
            <>
              <button type="button" disabled={salvando} onClick={() => onFechar('CANCELADA')}
                className="h-11 px-4 rounded-full border border-[var(--nexus-border)] text-[13px] text-[var(--nexus-text)] disabled:opacity-40">Cancelar contagem</button>
              <button type="button" disabled={salvando || !r?.fechavel} onClick={() => onFechar('CONCLUIDA')}
                title={r?.fechavel ? 'Fecha a folha e ajusta o estoque dos itens que não bateram' : 'Faltam itens sem contar'}
                className="h-11 px-4 rounded-full border border-emerald-500/40 bg-emerald-500/10 text-[13px] text-emerald-200 disabled:opacity-40 disabled:border-[var(--nexus-border)] disabled:bg-[var(--nexus-panel-2)] disabled:text-[var(--nexus-muted)]">
                Concluir e ajustar estoque
              </button>
            </>
          )}
          <button type="button" onClick={onNova}
            className="h-11 px-4 rounded-full border border-[var(--nexus-border)] text-[13px] text-[var(--nexus-text)] hover:border-violet-500/40">
            Nova contagem
          </button>
        </div>
      </div>

      {cegas && (
        <p className="mb-4 rounded-[12px] border border-amber-500/20 bg-amber-500/10 p-3 text-[11px] text-amber-200">
          {concluida
            ? 'Contagem às cegas concluída: o saldo do sistema foi revelado para conferência. Ninguém pode mais lançar itens nesta folha.'
            : revelarSaldo
              ? 'O saldo do sistema está sendo exibido nesta folha. A contagem às cegas serve para o papel que vai ao depósito — imprima sem o saldo para manter a contagem independente.'
              : 'Contagem às cegas: o saldo do sistema está escondido. Conte o que está no depósito — a comparação aparece quando a folha for concluída, ou antes disso marcando "Mostrar o saldo do sistema na folha".'}
        </p>
      )}
      {erro && <p className="mb-3 rounded-[12px] bg-red-500/10 border border-red-500/20 p-3 text-[11px] text-red-200">{erro}</p>}
      {aviso && <p className="mb-3 rounded-[12px] bg-emerald-500/10 border border-emerald-500/20 p-3 text-[11px] text-emerald-200">{aviso}</p>}

      {/* Filtro por grupo dentro da folha: conta e imprime só um grupo. */}
      {sessao.contagens.length > 0 && (
        <div className="estoque-print-hide mb-3 flex flex-col lg:flex-row lg:items-center gap-3">
          <div className="inline-flex p-1 rounded-full bg-[var(--nexus-panel-2)] border border-[var(--nexus-border)] w-fit">
            {([['grupo', 'Por grupo'], ['tipo', 'Por tipo']] as const).map(([v, rot]) => (
              <button key={v} type="button" onClick={() => setSepararPor(v)}
                className={`h-8 px-3 rounded-full text-[11.5px] ${separarPor === v ? 'bg-[var(--nexus-accent)] text-white font-medium' : 'text-[var(--nexus-muted)] hover:text-[var(--nexus-text)]'}`}>{rot}</button>
            ))}
          </div>
          {gruposDaFolha.length > 1 && (
            <div className="flex flex-wrap gap-1.5">
              {([['TODOS', { total: sessao.contagens.length, contados: r?.contados ?? 0 }] as const, ...gruposDaFolha]).map(([g, info]) => (
                <button key={g} type="button" onClick={() => setFiltroGrupo(g)}
                  className={`h-8 px-3 rounded-full border text-[11.5px] ${filtroGrupo === g ? 'border-violet-500/60 bg-violet-500/15 text-white' : 'border-[var(--nexus-border)] bg-[var(--nexus-panel-2)] text-[var(--nexus-muted)] hover:text-[var(--nexus-text)]'}`}>
                  {g === 'TODOS' ? (separarPor === 'tipo' ? 'Todos os tipos' : 'Todos os grupos') : g} <span className="font-mono text-[10.5px] opacity-80">{info.contados}/{info.total}</span>
                </button>
              ))}
            </div>
          )}
          <div className="relative lg:ml-auto lg:w-72">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--nexus-muted)]" />
            <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Produto, código de barras ou local"
              onKeyDown={(e) => {
                // Leitor de código de barras digita o código e manda Enter:
                // se sobrou um item só, o cursor pula para a contagem dele.
                if (e.key !== 'Enter' || linhas.length !== 1) return;
                e.preventDefault();
                const alvo = document.querySelector<HTMLInputElement>(`input[data-contagem="${linhas[0].id}"]`);
                alvo?.focus(); alvo?.select();
              }}
              className="w-full h-9 rounded-full bg-[var(--nexus-panel-2)] border border-[var(--nexus-border)] pl-9 pr-3 text-[12px] outline-none focus:border-violet-500/40" />
          </div>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full min-w-[820px] text-left">
          <thead>
            <tr className="border-b border-[var(--nexus-border)] text-[10px] uppercase tracking-[0.12em] text-[var(--nexus-muted)]">
              <th className="px-4 py-3 w-10 font-medium">#</th>
              <th className="px-4 py-3 font-medium">Produto</th>
              <th className="px-4 py-3 font-medium">Local</th>
              {revelarSaldo && <th className="px-4 py-3 font-medium">Saldo na abertura</th>}
              <th className="px-4 py-3 font-medium">Contagem física</th>
              {mostrarDivergencia && <th className="px-4 py-3 font-medium">Divergência</th>}
              {mostrarDivergencia && <th className="px-4 py-3 font-medium">Contado por</th>}
            </tr>
          </thead>
          <tbody>
            {secoes.map(([grupo, itens]) => (
              <Fragment key={grupo}>
                {gruposDaFolha.length > 1 && (
                  <tr className="bg-[var(--nexus-panel-2)]">
                    <td colSpan={7} className="px-4 py-2 text-[11px] font-semibold uppercase tracking-[0.1em] text-violet-200">
                      {grupo} <span className="ml-2 font-normal normal-case tracking-normal text-[var(--nexus-muted)]">{itens.filter((c) => c.quantidadeContada !== null).length} de {itens.length} contados</span>
                    </td>
                  </tr>
                )}
                {itens.map((c) => {
                  numero++;
                  const editavel = sessao.status === 'ABERTA' && !salvando;
                  return (
                    <tr key={c.id} className="border-b border-[var(--nexus-border)]">
                      <td className="px-4 py-2.5 text-[11px] text-[var(--nexus-muted)] font-mono">{numero}</td>
                      <td className="px-4 py-2.5">
                        <div className="text-[12px] font-medium">{c.produtoNome}</div>
                        {(c.codigoBarras || c.sku) && (
                          <div className="text-[10.5px] font-mono text-[var(--nexus-muted)] mt-0.5">
                            {c.codigoBarras ? <>EAN {c.codigoBarras}</> : null}{c.codigoBarras && c.sku ? ' · ' : ''}{c.sku ? <>SKU {c.sku}</> : null}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-[11px] text-[var(--nexus-muted)]">{c.local || '—'}</td>
                      {revelarSaldo && <td className="px-4 py-2.5 font-mono text-[12px]">{qtdBr(c.quantidadeSistema)}</td>}
                      <td className="px-4 py-2.5">
                        <input
                          type="number" min="0" step="0.001"
                          defaultValue={c.quantidadeContada === null ? '' : String(c.quantidadeContada)}
                          disabled={!editavel}
                          data-contagem={c.id}
                          onBlur={(e) => {
                            const bruto = e.target.value;
                            const n = bruto === '' ? null : Number(bruto);
                            if (n === c.quantidadeContada) return;
                            if (c.estoqueId) onContar([{ estoqueId: c.estoqueId, quantidade: n }]);
                          }}
                          className="w-24 h-9 rounded-[8px] bg-[var(--nexus-panel-2)] border border-[var(--nexus-border)] px-2 text-[12px] font-mono outline-none focus:border-violet-500/40 disabled:opacity-50"
                          aria-label={'Contagem física de ' + c.produtoNome}
                        />
                        <span className="ml-2 text-[10px] text-[var(--nexus-muted)]">{c.unidade || 'UN'}</span>
                      </td>
                      {mostrarDivergencia && (
                        <td className="px-4 py-2.5 font-mono text-[12px]">
                          {c.divergencia === null ? <span className="text-[var(--nexus-muted)]">—</span>
                            : c.divergencia === 'BATEU' ? <span className="text-emerald-300">0</span>
                            : c.divergencia === 'SOBROU' ? <span className="text-amber-300">+{qtdBr((c.quantidadeContada! - c.quantidadeSistema).toFixed(3))}</span>
                            : <span className="text-red-300">{qtdBr((c.quantidadeContada! - c.quantidadeSistema).toFixed(3))}</span>}
                        </td>
                      )}
                      {mostrarDivergencia && (
                        <td className="px-4 py-2.5 text-[10.5px] text-[var(--nexus-muted)]">
                          {c.contadoPor ?? '—'}{c.contadoEm ? ' · ' + fmtData(c.contadoEm) : ''}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      {!sessao.contagens.length && (
        <div className="p-10 text-center text-[13px] text-[var(--nexus-muted)]">Esta filial não tinha item em estoque na hora em que a contagem foi aberta.</div>
      )}
      {sessao.contagens.length > 0 && !linhas.length && (
        <div className="p-8 text-center text-[13px] text-[var(--nexus-muted)]">Nenhum item com esse filtro.</div>
      )}
      <p className="mt-4 text-[10.5px] text-[var(--nexus-muted)]">
        A contagem é salva: pode fechar o navegador e voltar. O saldo exibido é o que estava
        gravado quando a folha abriu. Ao concluir, o estoque dos itens que não bateram é ajustado
        sozinho (movimento de inventário, visível em Movimentações). Vendas feitas durante a
        contagem são respeitadas: o ajuste aplica só a diferença encontrada.
      </p>
    </div>
  );
}

/** Quantidade no padrão brasileiro (17,5 e não 17.5). */
const qtdBr = (n: unknown) => Number(n ?? 0).toLocaleString('pt-BR', { maximumFractionDigits: 3 });

export default function EstoquePage() {

  const [tab, setTab] = useState<'overview' | 'mov' | 'inventory' | 'transfer' | 'abc'>('overview');
  const permissoes = usePermissoes();
  const [data, setData] = useState<EstoqueResponse | null>(null);
  const opcoesFiltro = useOpcoesFiltro();
  const [tipoFiltro, setTipoFiltro] = useState('ALL');
  // Filtro de grupo/tipo da lista de saldos para transferir.
  const [filtroTransf, setFiltroTransf] = useState<FiltroValor>(() => filtroInicial('tudo'));
  const [modoTransf, setModoTransf] = useState<'nova' | 'historico'>('nova');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [filial, setFilial] = useState('ALL');
  const [categoria, setCategoria] = useState('ALL');
  const [status, setStatus] = useState('ALL');
  // Atalhos vindos de Alertas (Pendências da operação): /estoque?status=RUPTURA|BAIXO e ?aba=inventario.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const st = q.get('status');
    if (st === 'RUPTURA' || st === 'BAIXO') setStatus(st);
    if (q.get('aba') === 'inventario') setTab('inventory');
  }, []);
  const [selected, setSelected] = useState<EstoqueItem | null>(null);
  const [saving, setSaving] = useState(false);
  // Erro separado por formulrio. Com um estado nico, uma falha do ajuste
  // continuaria aparecendo embaixo do formulrio de transferncia  o usurio
  // leria "estoque insuficiente" no lugar errado, achando que a transferncia
  // tinha sido recusada quando na verdade nem foi tentada.
  const [ajusteError, setAjusteError] = useState<string | null>(null);
  const [transferError, setTransferError] = useState<string | null>(null);
  const [versaoTransito, setVersaoTransito] = useState(0);
  const [adjust, setAdjust] = useState({ tipo: 'ENTRADA', quantidade: '1', motivo: 'Correção de estoque', documento: '' });
  const [transfer, setTransfer] = useState({ destino: '', quantidade: '1', motivo: '' });

  // FILTROS DA ABA TRANSFER`NCIAS
  // ------------------------------
  // Estado prprio, separado do filtro `filial` da Viso Geral. No 
  // descuido: os dois filtros significam coisas diferentes. Na Viso Geral,
  // `filial`  "mostrar os itens desta filial". Aqui a transferncia  um
  // movimento entre DOIS lugares, ento a tela precisa de origem E destino 
  // um select s no d conta do caso.
  //
  // Alm disso, os filtros da Viso Geral vivem dentro de `tab === 'overview'`
  // (o <select> de filial  renderizado ali e s ali), ento antes no havia
  // como restringir a transferncia a uma filial de origem: a aba mostrava
  // as linhas de todas as filiais misturadas, sem nenhuma forma de separar.
  const [tOrigem, setTOigem] = useState('ALL');
  const [tDestino, setTDestino] = useState('ALL');
  const [tBusca, setTBusca] = useState('');

  /**
   * Trocar a origem invalida um destino que acabou de virar a prpria origem.
   *
   * Sem isso o usurio escolhe "Matriz" como destino, depois troca a origem
   * para "Matriz"  e a tela fica mostrando "Matriz   Matriz", que o backend
   * recusa. Pior: o select do drawer esconde a filial de origem das opes,
   * ento um destino j selecionado sumiria da lista e o `<select>` cairia
   * de volta no placeholder sem explicao.
   */
  function trocarOrigem(nova: string): void {
    setTOigem(nova);
    if (nova !== 'ALL' && tDestino === nova) setTDestino('ALL');
  }

  /**
   * Abre a transferncia j com o destino escolhido na aba.
   *
   * O destino escolhido aqui  pr-preenchido no drawer  mas nunca quando
   * ele coincide com a origem do item que est sendo aberto, pelo mesmo
   * motivo do comentrio acima: o `<select>` do drawer no lista a filial de
   * origem, ento receber um valor que no est entre as opes deixaria o
   * campo exibindo o placeholder com `transfer.destino` ainda preenchido, e o
   * boto "Transferir estoque" apareceria habilitado sem destino real.
   */
  const abrirTransferencia = useCallback((item: EstoqueItem) => {
    setSelected(item);
    setAjusteError(null);
    setTransferError(null);
    setTransfer((v) => ({
      ...v,
      destino: tDestino !== 'ALL' && tDestino !== item.filialId ? tDestino : '',
      quantidade: '1',
      motivo: '',
    }));
  }, [tDestino]);

  // `nomeFilial`  declarado logo abaixo de `filiais` (que vem do useMemo),
  // porque depende dele.
  // Sessao de inventario. A folha nao vive mais no estado da tela: quem conta
  // fecha o navegador no meio do deposito e volta amanha, e a contagem tem de
  // estar la. O saldo do sistema vem CONGELADO do servidor, no instante em que
  // a sessao foi aberta.
  const [sessao, setSessao] = useState<SessaoInventario | null>(null);
  const [historico, setHistorico] = useState<ResumoSessao[]>([]);
  const [nova, setNova] = useState<NovaContagem>({ nome: '', filialId: '', cegas: true, porGrupo: false, grupoIds: [], tipoIds: [] });
  // Folha escolhida pelo gestor. Com contagem por grupo pode haver várias
  // abertas ao mesmo tempo; `null` = a primeira aberta, 'NOVA' = formulário.
  const [sessaoEscolhida, setSessaoEscolhida] = useState<string | null>(null);
  const [abrir, setAbrir] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [erroInv, setErroInv] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  // Carrega a folha aberta (se houver) e o historico.
  const carregarInventario = useCallback(async (escolha: string | null = sessaoEscolhida) => {
    try {
      const r = await api.get<any>("/estoque/inventarios");
      const d = (r as any).data ?? r;
      const lista: ResumoSessao[] = d.sessoes ?? [];
      setHistorico(lista);
      // Retoma a folha escolhida ou a primeira ABERTA. 'NOVA' fica no formulário.
      const abertasAgora = lista.filter((s) => s.status === "ABERTA");
      const aberta = escolha === 'NOVA' ? undefined
        : abertasAgora.find((s) => s.id === escolha) ?? lista.find((s) => s.id === escolha) ?? abertasAgora[0];
      if (aberta) {
        const detalhe = await api.get<any>("/estoque/inventarios/" + aberta.id);
        setSessao(((detalhe as any).data ?? detalhe)?.sessao ?? null);
        setNova((n) => ({ ...n, cegas: aberta.cegas }));
      } else {
        setSessao(null);
      }
    } catch (e: any) {
      setErroInv(e?.message ?? "Não foi possível ler as contagens.");
    }
  }, [sessaoEscolhida]);

  useEffect(() => { void carregarInventario(); }, [carregarInventario]);

  const retomarSessao = useCallback((id: string) => {
    setAviso(null); setErroInv(null); setAbrir(false);
    setSessaoEscolhida(id);
  }, []);
  const novaSessao = useCallback(() => {
    setAviso(null); setErroInv(null); setAbrir(true);
    setSessaoEscolhida('NOVA');
  }, []);

  const abrirSessao = useCallback(async () => {
    if (!nova.nome.trim() || !nova.filialId) return;
    if (nova.porGrupo && !nova.grupoIds.length && !nova.tipoIds.length) return;
    setSalvando(true); setErroInv(null); setAviso(null);
    try {
      const r = await api.post<any>("/estoque/inventarios", {
        nome: nova.nome.trim(), filialId: nova.filialId, cegas: nova.cegas,
        ...(nova.porGrupo && nova.grupoIds.length ? { grupoIds: nova.grupoIds } : {}),
        ...(nova.porGrupo && nova.tipoIds.length ? { tipoIds: nova.tipoIds } : {}),
      });
      const s = ((r as any).data ?? r)?.sessao;
      setSessao(s);
      setAbrir(false);
      setNova({ nome: "", filialId: "", cegas: true, porGrupo: false, grupoIds: [], tipoIds: [] });
      setSessaoEscolhida(s?.id ?? null);
      await carregarInventario(s?.id ?? null);
    } catch (e: any) {
      setErroInv(e?.message ?? "Não foi possível abrir a contagem.");
    } finally { setSalvando(false); }
  }, [nova, carregarInventario]);

  /** Grava as contagens alteradas e recarrega a folha. */
  const gravarContagem = useCallback(async (contagensAlteradas: Array<{ estoqueId: string; quantidade: number | null }>) => {
    if (!sessao) return;
    setSalvando(true); setErroInv(null);
    try {
      const r = await api.put<any>("/estoque/inventarios/" + sessao.id + "/contagens", { contagens: contagensAlteradas });
      setSessao(((r as any).data ?? r)?.sessao ?? null);
    } catch (e: any) {
      setErroInv(e?.message ?? "Não foi possível salvar a contagem.");
    } finally { setSalvando(false); }
  }, [sessao]);

  const fecharSessao = useCallback(async (status: "CONCLUIDA" | "CANCELADA") => {
    if (!sessao) return;
    if (status === "CANCELADA" && typeof window !== "undefined" && !window.confirm(
      "Cancelar a contagem?\n\nA folha continua no histórico, mas não aceita mais lançamentos. O estoque não muda.",
    )) return;
    if (status === "CONCLUIDA" && typeof window !== "undefined") {
      const diferentes = sessao.contagens.filter((c) => c.divergencia === 'SOBROU' || c.divergencia === 'FALTOU').length;
      if (!window.confirm(diferentes
        ? `Concluir a contagem e ajustar o estoque?\n\n${diferentes} item(ns) não bateram e terão o saldo corrigido para o que foi contado. Depois de concluída, a folha não aceita mais lançamentos.`
        : "Concluir a contagem?\n\nTodos os itens bateram: o estoque não muda.")) return;
    }
    setSalvando(true); setErroInv(null);
    try {
      const r = await api.post<any>("/estoque/inventarios/" + sessao.id + "/fechar", { status });
      setSessao(((r as any).data ?? r)?.sessao ?? null);
      const ajustados = Number(((r as any).data ?? r)?.ajustados ?? 0);
      setAviso(status === "CONCLUIDA"
        ? (ajustados ? `Contagem concluída. Estoque ajustado em ${ajustados} item(ns); os movimentos aparecem na aba Movimentações.` : "Contagem concluída. Todos os itens bateram, o estoque não mudou.")
        : "Contagem cancelada. O estoque não mudou.");
      await load();
      await carregarInventario();
    } catch (e: any) {
      setErroInv(e?.message ?? "Não foi possível fechar a contagem.");
    } finally { setSalvando(false); }
  }, [sessao, carregarInventario]);


  async function load() {
    setLoading(true);
    setError(null);
    try {
      const response = await api.get<EstoqueResponse>('/estoque', { params: { diasParado: DIAS_PARADO, diasGiro: 30 } });
      setData(response.data);
    } catch (e: any) {
      setError(e?.message || 'Não foi possível carregar o estoque.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  const items = data?.estoques || [];
  // Filiais do cadastro, com as do estoque como reserva: uma filial recem-criada
  // precisa aparecer antes do primeiro lancamento, senao nao ha como transferir
  // estoque para ela.
  const filiais = useMemo(() => {
    const mapa = new Map<string, string>();
    for (const f of data?.filiais ?? []) mapa.set(f.id, f.nome);
    for (const i of items) if (!mapa.has(i.filialId)) mapa.set(i.filialId, i.filial?.nome || i.filialId);
    return Array.from(mapa.entries());
  }, [data?.filiais, items]);

  /** Nome legvel de uma filial, com queda para o id quando ela no est no cadastro. */
  const nomeFilial = useCallback((id: string): string => filiais.find(([fid]) => fid === id)?.[1] ?? id, [filiais]);

  // Grupos (categoria de nível 0) com quantas linhas cada um tem, para os
  // chips de filtro. Contam as linhas da filial escolhida.
  const gruposEstoque = useMemo(() => {
    const mapa = new Map<string, { id: string; nome: string; n: number }>();
    for (const i of items) {
      if (filial !== 'ALL' && i.filialId !== filial) continue;
      const g = grupoDe(i);
      const atual = mapa.get(g.id) ?? { ...g, n: 0 };
      atual.n++;
      mapa.set(g.id, atual);
    }
    return Array.from(mapa.values()).sort((a, b) =>
      a.id === 'SEM_GRUPO' ? 1 : b.id === 'SEM_GRUPO' ? -1 : a.nome.localeCompare(b.nome, 'pt-BR'));
  }, [items, filial]);

  const filtered = useMemo(() => items.filter(item => {
    const text = query.trim().toLowerCase();
    const matchesText = !text || [item.produto?.nome, item.produto?.sku, item.produto?.codigoBarras, item.lote, item.local].some(v => String(v || '').toLowerCase().includes(text));
    const matchesFilial = filial === 'ALL' || item.filialId === filial;
    const matchesCategoria = categoria === 'ALL' || grupoDe(item).id === categoria;
    const matchesTipo = tipoFiltro === 'ALL' || (item.produto?.tipoProduto?.id ?? 'SEM_TIPO') === tipoFiltro;
    const matchesStatus = status === 'ALL' || statusOf(item).label === status;
    return matchesText && matchesFilial && matchesCategoria && matchesTipo && matchesStatus;
  }), [items, query, filial, categoria, tipoFiltro, status]);

  // Desenho em lotes: a tabela continua igual, mas só as primeiras linhas
  // entram na página; as próximas entram quando a rolagem chega perto do fim.
  // Filtros, totais das faixas e indicadores seguem usando a lista inteira.
  const LOTE_LISTA = 200;
  const [limiteLista, setLimiteLista] = useState(LOTE_LISTA);
  useEffect(() => { setLimiteLista(LOTE_LISTA); }, [filtered]);
  const observadorLista = useRef<IntersectionObserver | null>(null);
  const sentinelaLista = useCallback((el: Element | null) => {
    observadorLista.current?.disconnect(); observadorLista.current = null;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const obs = new IntersectionObserver((entradas) => { if (entradas.some((e) => e.isIntersecting)) setLimiteLista((n) => n + LOTE_LISTA); }, { rootMargin: '800px 0px' });
    obs.observe(el); observadorLista.current = obs;
  }, []);

  // O gate de custos  do servidor. O total NO pode ser recalculado aqui a
  // partir das linhas: antes essa era a linha `?? items.reduce(...)`, que
  // refazia a mesma conta do backend e exibia o valor para quem no tem
  // `custos:visualizar`. Sem permisso, o KPI mostra "" em vez de R$ 0,00,
  // porque zero aqui significaria "vale zero", no "no pode ver".
  const podeVerCusto = data?.indicadores?.podeVerCusto ?? false;
  const totalValue = data?.indicadores?.valorTotal ?? 0;
  // Ruptura e "abaixo do mnimo" saem do SERVIDOR, nao de um segundo calculo
  // no cliente. A tela recalculava os dois com `items.filter(...)` enquanto o
  // backend j mandava `qtdBaixo`/`qtdSemEstoque`: duas fontes de verdade
  // para o mesmo numero. Se a regra mudar no servidor (ex.: tratar
  // estoqueMinimo = 0 como "sem minimo"), a tela continuaria mentindo.
  const ruptures = data?.indicadores?.qtdSemEstoque ?? 0;
  const low = data?.indicadores?.qtdBaixo ?? 0;
  const stopped = data?.indicadores?.produtosParados?.length ?? 0;
  // Giro mdio: s entra no clculo quem tem giro REALMENTE calculado.
  //
  // O `filter(Boolean)` antigo tambm removia os `giro: 0` (produto que no
  // vendeu no perodo  o de maior valor parado), ento a mdia era enviesada
  // para baixo  e o flag `aproximado` do backend, que existe justamente para
  // separar giro real de aproximao, era ignorado aqui.
  const giro = (() => {
    const itens = data?.indicadores?.giro?.porProduto || [];
    const reais = itens.filter((g: any) => !g.aproximado && g.giro != null && Number(g.giro) > 0).map((g: any) => Number(g.giro));
    if (!reais.length) return '';
    return `${(reais.reduce((a: number, b: number) => a + b, 0) / reais.length).toFixed(1)}x`;
  })();


  async function submitAdjustment() {
    if (!selected) return;
    // Quantidade tem de ser um inteiro de verdade. Antes o cdigo fazia
    // `Math.max(1, Number(...))`, e digitar 0 ou -5 registrava 1 sem aviso: o
    // gestor acreditava ter lanado a quantidade que digitou.
    const qtd = Number(adjust.quantidade);
    if (!Number.isInteger(qtd) || qtd < 0) {
      setAjusteError('Informe um número inteiro maior ou igual a zero.');
      return;
    }
    setSaving(true); setAjusteError(null);
    try {
      await api.post('/estoque/movimentar', {
        produtoId: selected.produtoId,
        filialId: selected.filialId,
        quantidade: qtd,
        tipo: adjust.tipo,
        motivo: adjust.motivo || undefined,
        documento: adjust.documento || undefined,
        origem: 'MANUAL',
      });
      setSelected(null);
      await load();
    } catch (e: any) {
      setAjusteError(e?.message || 'Não foi possível registrar o movimento.');
    } finally { setSaving(false); }
  }

  async function submitTransfer() {
    if (!selected || !transfer.destino) return;
    const qtd = Number(transfer.quantidade);
    if (!Number.isInteger(qtd) || qtd < 1) {
      setTransferError('Informe um número inteiro maior que zero.');
      return;
    }
    if (qtd > Number(selected.quantidade || 0)) {
      setTransferError(`A filial de origem tem ${qtdBr(selected.quantidade)} ${selected.produto?.unidade || 'UN'}. Não é possível transferir ${qtd}.`);
      return;
    }
    setSaving(true); setTransferError(null);
    try {
      await api.post('/estoque/transferir', {
        produtoId: selected.produtoId,
        filialOrigemId: selected.filialId,
        filialDestinoId: transfer.destino,
        quantidade: qtd,
        motivo: transfer.motivo || undefined,
        origem: 'MANUAL',
      });
      // Fase 4 · 7.4: a transferência fica "em trânsito" até o destino confirmar o recebimento.
      setSelected(null);
      setVersaoTransito((v) => v + 1);
      setTab('transfer');
      await load();
    } catch (e: any) {
      setTransferError(e?.message || 'Não foi possível transferir o estoque.');
    } finally { setSaving(false); }
  }

  // Fase 5 (C-10): a Curva ABC lê vendas; cargo sem vendas:visualizar não vê a aba.
  const veCurvaAbc = pode(permissoes, 'vendas:visualizar');
  const tabs = ([
    ['overview', 'Visão Geral'], ['mov', 'Movimentações'], ['inventory', 'Inventário'], ['transfer', 'Transferências'], ['abc', 'Curva ABC'],
  ] as const).filter(([k]) => k !== 'abc' || veCurvaAbc);

  return (
    <>
      <style>{ESTOQUE_PRINT}</style>
      {/* Sem `display: none` na impresso: este invlucro  ANCESTRAL da folha
          de inventrio, e esconder um ancestral apaga a folha junto. */}
      <div className="min-h-full bg-[var(--nexus-panel-2)] text-white lg:-mx-6 -mb-6">
      <main className="px-5 sm:px-8 pt-2 pb-6 max-w-[1700px] mx-auto">
        <div className="estoque-print-hide grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3 mb-5">
          {/* Sem chip de variação: o endpoint não devolve histórico de valor,
          então "+2,4%" seria um número inventado que não se move com os dados. */}
          <Kpi title="Valor total em estoque" value={podeVerCusto ? money(totalValue) : ''} icon={<Boxes />} trend={podeVerCusto ? String(items.length) + ' SKUs' : 'sem permissão de custos'} />
          <Kpi title="Produtos em ruptura" value={String(ruptures)} icon={<AlertTriangle />} trend="sem saldo" tone="red" onClick={() => { setTab('overview'); setStatus('RUPTURA'); }} />
          <Kpi title="Abaixo do mínimo" value={String(low)} icon={<TrendingDown />} trend="reposição" tone="amber" onClick={() => { setTab('overview'); setStatus('BAIXO'); }} />
          <Kpi title={"Parados há " + DIAS_PARADO + " dias"} value={String(stopped)} icon={<Clock3 />} trend={DIAS_PARADO + " dias"} tone="amber" />
          <Kpi title="Giro médio" value={giro || '—'} icon={<RefreshCw />} trend={giro ? '30 dias' : 'precisa de 15 dias de histórico'} />
        </div>

        <div className="nx-abas-fixas estoque-print-hide flex flex-wrap items-center gap-3 mb-5">
          <div className="flex items-center gap-1 p-1.5 rounded-[18px] bg-[var(--nexus-panel)] border border-[var(--nexus-border)] w-fit max-w-full overflow-x-auto">
            {tabs.map(([key, label]) => <button key={key} type="button" onClick={() => setTab(key)} className={`h-9 px-5 rounded-full text-[13px] whitespace-nowrap transition ${tab === key ? 'bg-[var(--nexus-accent)] text-white font-medium' : 'text-[var(--nexus-muted)] hover:text-[var(--nexus-text)] hover:bg-[var(--nexus-panel-2)]'}`}>{label}</button>)}
          </div>
          {/* O selo dizia "PDV baixa automática", mas quem baixa é o módulo de Vendas. */}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <span className="hidden 2xl:inline-flex items-center gap-2 rounded-full border border-emerald-500/20 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-300"><span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />Venda reduz o estoque</span>
            <span className="hidden 2xl:inline-flex items-center gap-2 rounded-full border border-violet-500/20 bg-violet-500/10 px-3 py-2 text-[11px] text-violet-300"><span className="w-1.5 h-1.5 rounded-full bg-violet-400" />NF-e com entrada automática</span>
            <Link href="/compras" className="h-10 px-4 rounded-full border border-[var(--nexus-border)] bg-[var(--nexus-panel)] hover:border-violet-500/40 grid place-items-center text-[13px]">Ir para Compras</Link>
            <Link href="/pdv" className="h-10 px-4 rounded-full bg-[#8b5cf6] hover:bg-[#7c4ff0] grid place-items-center text-[13px] font-medium">Ir para PDV</Link>
          </div>
        </div>

        {error && <div className="estoque-print-hide mb-4 rounded-[14px] border border-red-500/20 bg-red-500/10 p-4 text-[12px] text-red-200">{error}</div>}
        {loading ? <div className="estoque-print-hide rounded-[18px] border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-10 text-center text-[13px] text-[var(--nexus-muted)]">Carregando estoque real…</div> : (
          <>
            {tab === 'overview' && <>
              {/* FILTROS: busca e filial numa linha; grupo e situação como
                  chips com contagem, para enxergar o estoque por grupo sem abrir
                  um menu. */}
              <div className="rounded-[18px] border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4 mb-4 space-y-3">
                <div className="flex flex-col lg:flex-row gap-3">
                  <div className="relative flex-1"><Search className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--nexus-muted)]" /><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Buscar por nome, SKU, EAN, lote ou local" className="w-full h-11 rounded-full bg-[var(--nexus-panel-2)] border border-[var(--nexus-border)] pl-11 pr-4 text-[13px] outline-none focus:border-violet-500/40" /></div>
                  <Select value={filial} onChange={setFilial} options={[["ALL", "Todas as filiais"], ...filiais.map(([id, name]) => [id, name] as [string, string])]} />
                  <Select value={tipoFiltro} onChange={setTipoFiltro} options={[["ALL", "Todos os tipos"], ...opcoesFiltro.tipos.map((t) => [t.id, t.nome] as [string, string]), ["SEM_TIPO", "Sem tipo"]]} />
                  <div className="flex items-center gap-1 p-1 rounded-full bg-[var(--nexus-panel-2)] border border-[var(--nexus-border)] w-fit">
                    {([['ALL', 'Todos'], ['OK', 'OK'], ['BAIXO', 'Baixo'], ['RUPTURA', 'Ruptura']] as const).map(([v, rot]) => (
                      <button key={v} type="button" onClick={() => setStatus(v)}
                        className={`h-9 px-3.5 rounded-full text-[12px] whitespace-nowrap ${status === v ? (v === 'RUPTURA' ? 'bg-red-500/20 text-red-200' : v === 'BAIXO' ? 'bg-amber-500/20 text-amber-200' : 'bg-[var(--nexus-accent)] text-white') + ' font-medium' : 'text-[var(--nexus-muted)] hover:text-[var(--nexus-text)]'}`}>
                        {rot}
                      </button>
                    ))}
                  </div>
                </div>
                {gruposEstoque.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[10px] uppercase tracking-[0.12em] text-[var(--nexus-muted)] mr-1">Grupo</span>
                    {[{ id: 'ALL', nome: 'Todos', n: gruposEstoque.reduce((t, g) => t + g.n, 0) }, ...gruposEstoque].map((g) => (
                      <button key={g.id} type="button" onClick={() => setCategoria(g.id)}
                        className={`h-8 px-3 rounded-full border text-[12px] ${categoria === g.id ? 'border-violet-500/60 bg-violet-500/15 text-white' : 'border-[var(--nexus-border)] bg-[var(--nexus-panel-2)] text-[var(--nexus-muted)] hover:text-[var(--nexus-text)]'}`}>
                        {g.nome} <span className="font-mono text-[10.5px] opacity-70">{g.n}</span>
                      </button>
                    ))}
                    <span className="ml-auto flex items-center gap-2 text-[11px] text-[var(--nexus-muted)]"><Filter className="w-3.5 h-3.5" />{filtered.length} {filtered.length === 1 ? 'linha' : 'linhas'}{podeVerCusto ? ' · valorizado a custo atual' : ''}</span>
                  </div>
                )}
              </div>

              {/* TABELA AGRUPADA: uma faixa por grupo com quantos itens e quanto
                  vale; linhas mais baixas, saldo com a barra até o mínimo. */}
              <div className="rounded-[18px] border border-[var(--nexus-border)] bg-[var(--nexus-panel)] overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[980px] text-left">
                    <thead><tr className="border-b border-[var(--nexus-border)] text-[10px] uppercase tracking-[0.12em] text-[var(--nexus-muted)]"><Th>{traduzir('produto', "Produto")}</Th><Th>SKU / EAN</Th><Th>Filial / Local</Th><Th>Saldo</Th><Th>Mínimo{podeVerCusto ? ' · Custo' : ''}</Th>{podeVerCusto && <Th>Valor</Th>}<Th>{traduzir('status', "Status")}</Th><Th>Validade / Lote</Th><Th>{''}</Th></tr></thead>
                    <tbody>{(() => {
                      const secoes = new Map<string, { nome: string; linhas: EstoqueItem[]; valor: number; alerta: number }>();
                      for (const item of filtered) {
                        const g = grupoDe(item);
                        const sec = secoes.get(g.id) ?? { nome: g.nome, linhas: [], valor: 0, alerta: 0 };
                        sec.linhas.push(item); sec.valor += Number(item.valorTotal || 0);
                        if (statusOf(item).label !== 'OK') sec.alerta++;
                        secoes.set(g.id, sec);
                      }
                      const ordem = Array.from(secoes.entries()).sort(([ia, a], [ib, b]) => ia === 'SEM_GRUPO' ? 1 : ib === 'SEM_GRUPO' ? -1 : a.nome.localeCompare(b.nome, 'pt-BR'));
                      const colunas = podeVerCusto ? 9 : 8;
                      let restante = limiteLista;
                      const visiveis = [] as Array<[string, typeof ordem[number][1], EstoqueItem[]]>;
                      for (const [gid, sec] of ordem) {
                        if (restante <= 0) break;
                        const linhas = sec.linhas.length > restante ? sec.linhas.slice(0, restante) : sec.linhas;
                        restante -= linhas.length;
                        visiveis.push([gid, sec, linhas]);
                      }
                      const faltam = filtered.length > limiteLista;
                      return [...visiveis.map(([gid, sec, linhasVisiveis]) => (
                        <Fragment key={gid}>
                          <tr className="bg-[var(--nexus-panel-2)] border-b border-[var(--nexus-border)]">
                            <td colSpan={colunas} className="px-4 py-2.5">
                              <div className="flex flex-wrap items-center gap-3 text-[11px]">
                                <span className="font-semibold uppercase tracking-[0.1em] text-violet-200">{sec.nome}</span>
                                <span className="text-[var(--nexus-muted)]">{sec.linhas.length} {sec.linhas.length === 1 ? 'item' : 'itens'}</span>
                                {sec.alerta > 0 && <span className="text-amber-300">{sec.alerta} em alerta</span>}
                                {podeVerCusto && <span className="ml-auto font-mono text-[var(--nexus-text)]">{money(sec.valor)}</span>}
                              </div>
                            </td>
                          </tr>
                          {linhasVisiveis.map(item => {
                            const s = statusOf(item); const qty = Number(item.quantidade); const min = Number(item.produto?.estoqueMinimo || 0);
                            // A barra mede o saldo contra 2× o mínimo: cheia = folgado.
                            // Antes era contra max(min, saldo), e qualquer saldo
                            // acima do mínimo enchia a barra inteira.
                            const ref = Math.max(min * 2, 1); const pct = qty <= 0 ? 0 : Math.min(100, Math.max(4, qty / ref * 100));
                            return <tr key={item.id} className="border-b border-[var(--nexus-border)] hover:bg-[var(--nexus-panel-2)] transition-colors">
                              <td className="px-4 py-3 min-w-[200px]"><div className="text-[13px] font-semibold">{item.produto?.nome || 'Produto'}</div><div className="text-[11px] text-[var(--nexus-muted)] mt-0.5">{item.produto?.categoria?.nome && item.produto.categoria.nome !== sec.nome ? item.produto.categoria.nome + ' · ' : ''}{item.produto?.fornecedor?.nome || 'Sem fornecedor'}</div></td>
                              <td className="px-4 py-3"><div className="font-mono text-[12px] text-[var(--nexus-text)]">{item.produto?.sku || '—'}</div>{item.produto?.codigoBarras && <div className="font-mono text-[11px] text-[var(--nexus-muted)] mt-0.5">{item.produto.codigoBarras}</div>}</td>
                              <td className="px-4 py-3 whitespace-nowrap"><div className="text-[12px] font-medium">{item.filial?.nome || '—'}</div><div className="text-[11px] text-[var(--nexus-muted)] mt-0.5">{item.local || 'Sem local'}</div></td>
                              <td className="px-4 py-3 min-w-[120px]"><div className="font-mono text-[14px] font-bold">{qtdBr(qty)} <span className="text-[11px] font-normal text-[var(--nexus-muted)]">{item.produto?.unidade || 'UN'}</span></div><div className="h-1.5 w-24 bg-[var(--nexus-panel-2)] rounded-full overflow-hidden mt-1.5"><div className={`h-full rounded-full ${s.cls === 'red' ? 'bg-red-500' : s.cls === 'amber' ? 'bg-amber-400' : 'bg-violet-500'}`} style={{ width: `${pct}%` }} /></div></td>
                              <td className="px-4 py-3"><div className="text-[12px]">{qtdBr(min)}</div>{podeVerCusto && <div className="font-mono text-[11px] text-[var(--nexus-muted)] mt-0.5">{money(Number(item.produto?.custo || 0))}</div>}</td>
                              {podeVerCusto && <td className="px-4 py-3 font-mono text-[13px] font-semibold">{money(Number(item.valorTotal || 0))}</td>}
                              <td className="px-4 py-3"><span className={`inline-flex px-2.5 py-1 rounded-full border text-[10px] font-bold ${s.cls === 'red' ? 'bg-red-500/10 text-red-300 border-red-500/20' : s.cls === 'amber' ? 'bg-amber-500/10 text-amber-300 border-amber-500/20' : 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20'}`}>{s.label}</span></td>
                              <td className="px-4 py-3"><div className={`text-[11px] font-medium ${item.produto?.validade && new Date(item.produto.validade) < new Date() ? 'text-red-300' : 'text-[var(--nexus-text)]'}`}>{item.produto?.validade ? (new Date(item.produto.validade) < new Date() ? 'VENCIDO' : date(item.produto.validade)) : <span className="text-[var(--nexus-muted)]">—</span>}</div>{item.lote && <div className="font-mono text-[11px] text-[var(--nexus-muted)] mt-0.5">{item.lote}</div>}</td>
                              <td className="px-4 py-3 text-right"><button type="button" onClick={() => { setSelected(item); setAjusteError(null); setTransferError(null); }} className="w-9 h-9 rounded-full bg-[var(--nexus-panel-2)] hover:bg-violet-500/20 grid place-items-center ml-auto" aria-label={`Ações para ${item.produto?.nome}`}><MoreHorizontal className="w-4 h-4" /></button></td>
                            </tr>;
                          })}
                        </Fragment>
                      )), ...(faltam ? [<tr key="__sentinela" ref={sentinelaLista} aria-hidden="true"><td colSpan={colunas} style={{ padding: 0, border: 'none' }} /></tr>] : [])];
                    })()}</tbody>
                  </table>
                </div>
                {!filtered.length && <div className="p-10 text-center text-[13px] text-[var(--nexus-muted)]">Nenhum produto encontrado com os filtros atuais.</div>}
              </div>
            </>}

            {tab === 'mov' && <MovimentacoesView grupos={opcoesFiltro.grupos} tipos={opcoesFiltro.tipos} />}

            {tab === 'inventory' && (
              <FolhaInventario
                sessao={sessao}
                abertas={historico.filter((h) => h.status === 'ABERTA')}
                onRetomar={retomarSessao}
                onNova={novaSessao}
                filiais={filiais}
                nova={nova}
                setNova={setNova}
                abrir={abrir}
                setAbrir={setAbrir}
                salvando={salvando}
                erro={erroInv}
                aviso={aviso}
                onAbrir={abrirSessao}
                onContar={gravarContagem}
                onFechar={fecharSessao}
              />
            )}

            {/* Histórico: quem contou, quando, e se a folha foi cega. A aba
                vira o registro do que a empresa já inventariou — sem ele,
                "inventário" é só um número que ninguém consegue reconstituir. */}
            {tab === 'inventory' && historico.length > 0 && (
              <div className="mt-4 rounded-[18px] border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-5">
                <h3 className="text-[14px] font-medium mb-3">Histórico de inventários</h3>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[720px] text-left text-[11.5px]">
                    <thead className="text-[10px] uppercase tracking-wide text-[var(--nexus-muted)]">
                      <tr>
                        <th className="py-2 pr-3 font-bold">Contagem</th>
                        <th className="py-2 pr-3 font-bold">Filial</th>
                        <th className="py-2 pr-3 font-bold">Grupos / tipos</th>
                        <th className="py-2 pr-3 font-bold">Tipo</th>
                        <th className="py-2 pr-3 font-bold">Aberta por</th>
                        <th className="py-2 pr-3 font-bold">Fechada por</th>
                        <th className="py-2 pr-3 font-bold">Resultado</th>
                        <th className="py-2 font-bold">Status</th>
                      </tr>
                    </thead>
                    <tbody className="text-[var(--nexus-text)]">
                      {historico.map((h) => (
                        <tr key={h.id} onClick={() => retomarSessao(h.id)} title="Abrir esta folha"
                          className={`border-t border-[var(--nexus-border)] cursor-pointer hover:bg-[var(--nexus-panel-2)] ${h.id === sessao?.id ? 'bg-violet-500/5' : ''}`}>
                          <td className="py-2 pr-3">{h.nome}</td>
                          <td className="py-2 pr-3">{h.filial?.nome ?? "—"}</td>
                          <td className="py-2 pr-3 text-[var(--nexus-muted)]">{[...(h.grupoNomes ?? []), ...(h.tipoNomes ?? [])].join(', ') || 'Estoque inteiro'}</td>
                          <td className="py-2 pr-3">
                            <span className={h.cegas ? "text-amber-300" : "text-[var(--nexus-muted)]"}>{h.cegas ? "Às cegas" : "Com saldo"}</span>
                          </td>
                          <td className="py-2 pr-3 text-[var(--nexus-muted)]">
                            {h.criadoPor ?? "—"}{h.criadoEm ? ' · ' + new Date(h.criadoEm).toLocaleString('pt-BR') : ''}
                          </td>
                          <td className="py-2 pr-3 text-[var(--nexus-muted)]">
                            {h.concluidoPor ?? "—"}{h.concluidoEm ? ' · ' + new Date(h.concluidoEm).toLocaleString('pt-BR') : ''}
                          </td>
                          <td className="py-2 pr-3 font-mono text-[11px]">
                            {h.resumo.contados}/{h.resumo.total}
                            {h.resumo.faltaram > 0 && <span className="text-red-300"> · {h.resumo.faltaram} faltando</span>}
                            {h.estoqueAjustado && <span className="text-emerald-300"> · estoque ajustado</span>}
                          </td>
                          <td className="py-2">
                            <span className={h.status === "CONCLUIDA" ? "text-emerald-300" : h.status === "CANCELADA" ? "text-[var(--nexus-muted)]" : "text-amber-300"}>
                              {h.status === "CONCLUIDA" ? "Concluída" : h.status === "CANCELADA" ? "Cancelada" : "Aberta"}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {tab === 'transfer' && (
              <TransferenciasEmTransito versao={versaoTransito} onMudou={load} />
            )}
            {tab === 'transfer' && (
              <div className="estoque-print-hide inline-flex p-1 rounded-full bg-[var(--nexus-panel)] border border-[var(--nexus-border)] mb-4">
                {([['nova', 'Transferir saldo'], ['historico', 'Histórico de transferências']] as const).map(([v, rot]) => (
                  <button key={v} type="button" onClick={() => setModoTransf(v)}
                    className={`h-9 px-4 rounded-full text-[12.5px] ${modoTransf === v ? 'bg-[var(--nexus-accent)] text-white font-medium' : 'text-[var(--nexus-muted)] hover:text-[var(--nexus-text)]'}`}>{rot}</button>
                ))}
              </div>
            )}
            {tab === 'transfer' && modoTransf === 'nova' && (
              <FiltrosEstoque valor={filtroTransf} onChange={setFiltroTransf} grupos={opcoesFiltro.grupos} tipos={opcoesFiltro.tipos} periodo={false} />
            )}
            {tab === 'transfer' && modoTransf === 'nova' && (
              <TransferView
                items={items.filter((i) => (!filtroTransf.grupoId || grupoDe(i).id === filtroTransf.grupoId) && (!filtroTransf.tipoProdutoId || i.produto?.tipoProduto?.id === filtroTransf.tipoProdutoId))}
                filiais={filiais}
                origem={tOrigem}
                destino={tDestino}
                busca={tBusca}
                nomeFilial={nomeFilial}
                onOrigem={trocarOrigem}
                onDestino={setTDestino}
                onBusca={setTBusca}
                onSelect={abrirTransferencia}
              />
            )}
            {tab === 'transfer' && modoTransf === 'historico' && (
              <HistoricoTransferencias grupos={opcoesFiltro.grupos} tipos={opcoesFiltro.tipos} versao={versaoTransito} />
            )}

            {tab === 'abc' && veCurvaAbc && (
              <CurvaAbcView
                podeVerCusto={podeVerCusto}
                grupos={opcoesFiltro.grupos}
                tipos={opcoesFiltro.tipos}
                itensEstoque={items.map((i) => ({ produtoId: i.produtoId, valor: Number(i.valorTotal || 0), grupoId: grupoDe(i).id, tipoProdutoId: i.produto?.tipoProduto?.id ?? null, produto: i.produto }))}
              />
            )}
          </>
        )}
      </main>

      {selected && <div className="fixed inset-0 z-[80] flex justify-end"><button className="absolute inset-0 bg-black/65 backdrop-blur-sm cursor-default" aria-label={traduzir('fechar', "Fechar")} onClick={() => setSelected(null)} /><aside className="relative w-full max-w-[430px] h-full bg-[var(--nexus-panel)] border-l border-[var(--nexus-border)] p-6 overflow-auto shadow-2xl"><div className="flex items-start justify-between"><div><h2 className="text-[16px] font-semibold">Ações do estoque</h2><p className="text-[12px] text-[var(--nexus-muted)] mt-1">{selected.produto?.nome} · {selected.filial?.nome}</p></div><button onClick={() => setSelected(null)} className="w-9 h-9 rounded-full bg-[var(--nexus-panel-2)] grid place-items-center"><X className="w-4 h-4" /></button></div>
        <div className="mt-6 rounded-[16px] bg-[var(--nexus-panel-2)] border border-[var(--nexus-border)] p-4"><div className="text-[11px] uppercase tracking-[0.12em] text-[var(--nexus-muted)]">Saldo atual</div><div className="text-3xl font-bold mt-1">{qtdBr(selected.quantidade)} <span className="text-sm text-[var(--nexus-muted)] font-normal">{selected.produto?.unidade || 'UN'}</span></div><div className="text-[11px] text-[var(--nexus-muted)] mt-1">Mínimo: {qtdBr(selected.produto?.estoqueMinimo)}{podeVerCusto ? ' · Custo: ' + money(Number(selected.produto?.custo || 0)) : ''}</div></div>
        <div className="mt-6 space-y-4"><div><label className="text-[10px] uppercase tracking-[0.12em] text-[var(--nexus-muted)]">Tipo do movimento</label><select value={adjust.tipo} onChange={e => setAdjust(v => ({...v, tipo: e.target.value}))} className="mt-1.5 w-full h-10 rounded-full bg-[var(--nexus-panel-2)] border border-[var(--nexus-border)] px-4 text-[13px]"><option value="ENTRADA">{traduzir('entrada', "Entrada")}</option><option value="SAIDA">{traduzir('saida', "Saída")}</option><option value="AJUSTE">Ajuste (saldo final)</option><option value="INVENTARIO">Inventário (saldo final)</option><option value="PERDA">Perda</option><option value="AVARIA">Avaria</option><option value="DEVOLUCAO">Devolução</option></select></div><div className="grid grid-cols-2 gap-3"><div><label className="text-[10px] uppercase tracking-[0.12em] text-[var(--nexus-muted)]">{tipoEhAbsoluto(adjust.tipo) ? 'Saldo final' : 'Quantidade a movimentar'}</label><input type="number" min="0" step="0.001" value={adjust.quantidade} onChange={e => setAdjust(v => ({...v, quantidade: e.target.value}))} className="mt-1.5 w-full h-10 rounded-full bg-[var(--nexus-panel-2)] border border-[var(--nexus-border)] px-4 text-[13px] font-mono" /></div><div><label className="text-[10px] uppercase tracking-[0.12em] text-[var(--nexus-muted)]">Documento</label><input value={adjust.documento} onChange={e => setAdjust(v => ({...v, documento: e.target.value}))} placeholder="NF / pedido" className="mt-1.5 w-full h-10 rounded-full bg-[var(--nexus-panel-2)] border border-[var(--nexus-border)] px-4 text-[13px]" /></div></div>{<PreviaSaldo tipo={adjust.tipo} atual={Number(selected.quantidade || 0)} quantidade={adjust.quantidade} unidade={selected.produto?.unidade || 'UN'} />}<div><label className="text-[10px] uppercase tracking-[0.12em] text-[var(--nexus-muted)]">{traduzir('motivo', "Motivo")}</label><textarea value={adjust.motivo} onChange={e => setAdjust(v => ({...v, motivo: e.target.value}))} className="mt-1.5 w-full min-h-20 rounded-[14px] bg-[var(--nexus-panel-2)] border border-[var(--nexus-border)] p-3 text-[13px] resize-none" /></div>{ajusteError && <div className="rounded-[12px] bg-red-500/10 border border-red-500/20 p-3 text-[11px] text-red-200">{ajusteError}</div>}<button disabled={saving} onClick={submitAdjustment} className="w-full h-11 rounded-full bg-[#8b5cf6] hover:bg-[#7c4ff0] disabled:opacity-50 font-medium text-[13px]">{saving ? 'Salvando...' : 'Confirmar movimento'}</button></div>
        <div className="mt-8 pt-5 border-t border-[var(--nexus-border)]"><h3 className="text-[12px] font-medium mb-1">Transferir para outra filial</h3>
        {/* A origem é o próprio item aberto: uma transferência sai de uma
            posição de estoque específica (produto x filial). Dizer isso
            evita que o gestor procure um seletor de origem que não existe. */}
        <p className="text-[11px] text-[var(--nexus-muted)] mb-3">Origem: <strong className="text-[var(--nexus-muted)]">{selected.filial?.nome ?? ''}</strong></p>
        <div className="space-y-3">
        {filiais.filter(([id]) => id !== selected.filialId).length === 0 ? (
          /* Empresa com uma filial só: sem destino, o <select> ficava vazio e
             o botão cinza e morto. A mensagem diz o motivo e onde resolver. */
          <div className="rounded-[12px] bg-amber-500/10 border border-amber-500/20 p-3 text-[11px] text-amber-200">
            Não há outra filial para receber. A transferência exige pelo menos duas filiais; cadastre a segunda em <strong>Empresa · Filiais</strong>.
          </div>
        ) : (
          <select value={transfer.destino} onChange={e => setTransfer(v => ({...v, destino: e.target.value}))} className="w-full h-10 rounded-full bg-[var(--nexus-panel-2)] border border-[var(--nexus-border)] px-4 text-[13px]"><option value="">Selecione a filial de destino</option>{filiais.filter(([id]) => id !== selected.filialId).map(([id,name]) => <option key={id} value={id}>{name}</option>)}</select>
        )}
        <input type="number" min="1" value={transfer.quantidade} onChange={e => setTransfer(v => ({...v, quantidade: e.target.value}))} className="w-full h-10 rounded-full bg-[var(--nexus-panel-2)] border border-[var(--nexus-border)] px-4 text-[13px] font-mono" placeholder={'Máx. ' + selected.quantidade} /><input value={transfer.motivo} onChange={e => setTransfer(v => ({...v, motivo: e.target.value}))} className="w-full h-10 rounded-full bg-[var(--nexus-panel-2)] border border-[var(--nexus-border)] px-4 text-[13px]" placeholder="Motivo opcional" />
        {/* Erro da transferncia aparece AQUI, dentro do bloco de transferncia.
            Antes ele era mostrado s no formulrio de ajuste, l no topo: uma
            transferncia recusada pelo servidor (estoque insuficiente, filiais
            iguais) deixava o boto voltando ao normal sem nenhuma mensagem, e o
            usurio no sabia se tinha dado certo. */}
        {transferError && <div className="rounded-[12px] bg-red-500/10 border border-red-500/20 p-3 text-[11px] text-red-200">{transferError}</div>}
        <button disabled={saving || !transfer.destino} onClick={submitTransfer} className="w-full h-10 rounded-full bg-[var(--nexus-panel-2)] hover:bg-[var(--nexus-panel-2)] disabled:opacity-40 text-[13px]">{saving ? 'Enviando…' : 'Enviar para a filial'}</button></div></div>
      </aside></div>}
    </div>
    </>
  );
}

function Kpi({ title, value, trend, icon, tone = 'neutral', onClick }: { title: string; value: string; trend: string; icon: React.ReactNode; tone?: 'neutral' | 'red' | 'amber'; onClick?: () => void }) {
  const cor = tone === 'red' ? 'text-red-300' : tone === 'amber' ? 'text-amber-300' : 'text-[var(--nexus-muted)]';
  const corpo = <>
    <div className="flex items-center gap-2 text-[11.5px] text-[var(--nexus-muted)]"><span className={`w-4 h-4 [&>svg]:w-4 [&>svg]:h-4 ${cor}`}>{icon}</span>{title}</div>
    <div className="mt-2 flex items-baseline justify-between gap-2"><span className="text-[22px] font-semibold leading-none">{value}</span><span className={`text-[10.5px] font-mono ${cor}`}>{trend}</span></div>
  </>;
  const cls = 'rounded-[16px] border border-[var(--nexus-border)] bg-[var(--nexus-panel)] px-4 py-3.5 text-left';
  return onClick
    ? <button type="button" onClick={onClick} className={`${cls} hover:border-violet-500/40 transition`} title="Ver na lista">{corpo}</button>
    : <div className={cls}>{corpo}</div>;
}

function Th({ children }: { children: React.ReactNode }) { return <th className="px-4 py-3.5 font-medium whitespace-nowrap">{children}</th>; }
function Select({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: [string,string][] }) { return <div className="relative"><select value={value} onChange={e => onChange(e.target.value)} className="h-11 min-w-[145px] appearance-none rounded-full bg-[var(--nexus-panel-2)] border border-[var(--nexus-border)] px-4 pr-9 text-[13px] outline-none focus:border-violet-500/40">{options.map(([v,l]) => <option key={v} value={v}>{l}</option>)}</select><ChevronDown className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--nexus-muted)]" /></div>; }


/** Quantos cartes a grade mostra antes de resumir. Ver o rodap. */
const LIMITE_CARDS = 60;

/**
 * TRANSFER`NCIAS ENTRE FILIAIS
 * ============================
 *
 * A tela pedida aqui  "transferir de A para B". Antes ela no tinha NENHUM
 * controle de filial: o componente recebia s `items` e `onSelect`, ento a
 * aba listava as linhas de TODAS as filiais misturadas sem forma de separar a
 * origem, e o nico seletor de destino ficava escondido dentro do drawer 
 * dois cliques mais tarde. O sintoma era "no tem boto pra escolher a filial".
 *
 * O que mudou:
 *   1. `origem` filtra a grade  o filtro que faltava;
 *   2. `destino` aparece no topo e J VAI PREENCHIDO no drawer;
 *   3. a lista no  mais truncada em silncio: o rodap diz o total;
 *   4. empresa com uma filial s explica o motivo, em vez de mostrar um
 *      boto "Transferir estoque" cinza e morto.
 */
function TransferView({
  items, filiais, origem, destino, busca, nomeFilial, onOrigem, onDestino, onBusca, onSelect,
}: {
  items: EstoqueItem[];
  filiais: Array<[string, string]>;
  origem: string;
  destino: string;
  busca: string;
  nomeFilial: (id: string) => string;
  onOrigem: (v: string) => void;
  onDestino: (v: string) => void;
  onBusca: (v: string) => void;
  onSelect: (item: EstoqueItem) => void;
}) {
  // S existe transferncia onde existem DUAS filiais. `filiais` vem do
  // cadastro da empresa (com as linhas de estoque como reserva), ento este
  //  o nmero real de destinos possveis  no uma estimativa da tela.
  const semDestinoPossivel = filiais.length < 2;

  const texto = busca.trim().toLowerCase();
  const transferiveis = useMemo(() => items.filter((i) => {
    if (Number(i.quantidade) <= 0) return false;
    if (origem !== 'ALL' && i.filialId !== origem) return false;
    if (!texto) return true;
    return [i.produto?.nome, i.produto?.sku, i.produto?.codigoBarras, i.local, i.lote]
      .some((v) => String(v || '').toLowerCase().includes(texto));
  }), [items, origem, texto]);

  // Quanto o produto j vale no destino: o carto mostra, porque "transferir
  // 10 un. para uma filial que tinha 0" e "para uma que tinha 8" d em
  // resultados diferentes, e quem decide precisa saber antes de confirmar.
  const saldoNoDestino = useMemo(() => {
    if (destino === 'ALL') return null;
    const mapa = new Map<string, number>();
    for (const i of items) {
      if (i.filialId !== destino) continue;
      mapa.set(i.produtoId, (mapa.get(i.produtoId) ?? 0) + Number(i.quantidade));
    }
    return mapa;
  }, [items, destino]);

  const visiveis = transferiveis.slice(0, LIMITE_CARDS);
  const ocultos = transferiveis.length - visiveis.length;
  const rota = origem !== 'ALL' && destino !== 'ALL' && origem !== destino
    ? `${nomeFilial(origem)}   ${nomeFilial(destino)}`
    : null;
if (semDestinoPossivel) {
    return (
      <div className="rounded-[18px] border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-5">
        <h2 className="text-[15px] font-medium flex items-center gap-2">
          <ArrowLeftRight className="w-4 h-4 text-violet-300" />Transferências entre filiais
        </h2>
        <p className="text-[11px] text-[var(--nexus-muted)] mt-1">Selecione um saldo para abrir a transferência real.</p>
        <div className="mt-5 rounded-[14px] border border-amber-500/20 bg-amber-500/10 p-4 text-[12px] text-amber-200">
          A transferência exige <strong>pelo menos duas filiais</strong>.
          {filiais.length === 1
            ? ` Hoje a empresa tem uma filial (${filiais[0][1]}), então não existe para onde transferir.`
            : ' Nenhuma filial ativa foi encontrada.'}
          {' '}Cadastre a segunda filial em <strong>Empresa · Filiais</strong> para liberar esta aba.
        </div>
      </div>
    );
  }
return (
    <div className="rounded-[18px] border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-5">
      <div className="flex flex-wrap items-start justify-between gap-4 mb-5">
        <div>
          <h2 className="text-[15px] font-medium flex items-center gap-2">
            <ArrowLeftRight className="w-4 h-4 text-violet-300" />Transferências entre filiais
          </h2>
          <p className="text-[11px] text-[var(--nexus-muted)] mt-1">
            Escolha a filial de <strong className="text-[var(--nexus-muted)]">origem</strong> e a de
            <strong className="text-[var(--nexus-muted)]"> destino</strong>, e depois o saldo que vai mudar de lugar.
          </p>
        </div>
        {rota && (
          <span className="inline-flex items-center gap-2 rounded-full border border-violet-500/20 bg-violet-500/10 px-3 py-2 text-[11px] font-medium text-violet-200">
            <ArrowLeftRight className="w-3.5 h-3.5" />{rota}
          </span>
        )}
      </div>

      {/* Os dois selects de filial: origem FILTRA a lista, destino define o
          preenchimento do drawer. É a peça que faltava. */}
      <div className="flex flex-col xl:flex-row gap-3 mb-4">
        <div className="relative flex-1">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--nexus-muted)]" />
          <input
            value={busca}
            onChange={(e) => onBusca(e.target.value)}
            placeholder="Buscar produto, SKU ou EAN"
            className="w-full h-11 rounded-full bg-[var(--nexus-panel-2)] border border-[var(--nexus-border)] pl-11 pr-4 text-[13px] outline-none focus:border-violet-500/40"
          />
        </div>
        <label className="flex items-center gap-2">
          <span className="text-[10px] uppercase tracking-[0.12em] text-[var(--nexus-muted)] shrink-0">Origem</span>
          <Select
            value={origem}
            onChange={onOrigem}
            options={[['ALL', 'Todas as filiais'], ...filiais.map(([id, n]): [string, string] => [id, n])]}
          />
        </label>
        <label className="flex items-center gap-2">
          <span className="text-[10px] uppercase tracking-[0.12em] text-[var(--nexus-muted)] shrink-0">Destino</span>
          <Select
            value={destino}
            onChange={onDestino}
            options={[
              ['ALL', 'Escolher depois'],
              // A filial de origem não entra na lista: o backend recusa
              // origem == destino, e oferecer a opção seria um beco sem saída.
              ...filiais.filter(([id]) => id !== origem).map(([id, n]): [string, string] => [id, n]),
            ]}
          />
        </label>
      </div>
<p className="text-[11px] text-[var(--nexus-muted)] mb-4">
        {transferiveis.length === 0
          ? 'Nenhum saldo disponível com os filtros atuais.'
          : <>
              <strong className="text-[var(--nexus-muted)]">{transferiveis.length}</strong>{' '}
              {transferiveis.length === 1 ? 'saldo pode' : 'saldos podem'} ser transferido
              {transferiveis.length === 1 ? '' : 's'}
              {rota ? <> de <strong className="text-[var(--nexus-muted)]">{rota}</strong></> : ' entre as filiais'}.
            </>}
      </p>

      <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-3">
        {visiveis.map((i) => (
          <button
            key={i.id}
            type="button"
            onClick={() => onSelect(i)}
            className="text-left rounded-[15px] bg-[var(--nexus-panel-2)] border border-[var(--nexus-border)] p-4 hover:border-violet-500/30 transition"
          >
            <div className="flex justify-between gap-3">
              <span className="text-[13px] font-medium truncate">{i.produto?.nome}</span>
              <span className="font-mono text-[11px] text-violet-300 shrink-0">
                {qtdBr(i.quantidade)} {i.produto?.unidade || 'UN'}
              </span>
            </div>
            <div className="text-[11px] text-[var(--nexus-muted)] mt-2">{i.filial?.nome} · {i.local || 'Sem local'}</div>
            {saldoNoDestino && (
              <div className="text-[10.5px] text-[var(--nexus-muted)] mt-1 font-mono">
                destino tem {saldoNoDestino.get(i.produtoId) ?? 0} {i.produto?.unidade || 'UN'}
              </div>
            )}
            <div className="mt-3 text-[11px] text-[var(--nexus-muted)]">
              {destino !== 'ALL' && destino !== i.filialId
                ? `Transferir para ${nomeFilial(destino)}`
                : 'Escolher destino'}
            </div>
          </button>
        ))}
      </div>

      {/* O corte de 30 sem aviso escondia saldos transferíveis: a mensagem de
          vazio só aparecia com zero itens, então quem tinha 47 saldos via 30 e
          nenhuma pista de que faltavam 17. */}
      {ocultos > 0 && (
        <p className="mt-4 rounded-[12px] border border-[var(--nexus-border)] bg-[var(--nexus-panel-2)] p-3 text-[11px] text-[var(--nexus-muted)]">
          Mostrando {LIMITE_CARDS} de {transferiveis.length} saldos. Use a busca ou escolha uma
          filial de origem para chegar aos outros {ocultos}.
        </p>
      )}

      {!visiveis.length && (
        <div className="p-10 text-center text-[13px] text-[var(--nexus-muted)]">
          {origem !== 'ALL'
            ? `A filial ${nomeFilial(origem)} não tem saldo disponível para transferir${texto ? ' com essa busca' : ''}.`
            : texto
              ? 'Nenhum produto encontrado com essa busca.'
              : 'Não há saldos disponíveis para transferência.'}
        </div>
      )}
    </div>
  );
}


