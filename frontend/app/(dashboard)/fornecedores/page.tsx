'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Chart from 'chart.js/auto';
import { Search, Plus, Sparkles, X, Download } from 'lucide-react';
import api, { getToken } from '@/lib/api';
// Respeita Moeda / Idioma / Formato de hora da aba Configuracoes.
import { formatBRL } from '@/lib/format';
import { maskCnpj } from '@/lib/cnpj';
import { t as traduzir, tMenu } from '@/lib/i18n';

/**
 * Aba /fornecedores — clone fiel do HTML "nexus-fornecedores-add-v2".
 * Design system gravado: body #0a0a14, sidebar 260px #0f0f1e, main #0e0e1f,
 * cards #15152b, roxo #7c3aed → #4f46e5, sem novas cores.
 * Conteúdo interno da aba. Sidebar e topbar são renderizados uma única vez
 * pelo layout compartilhado de app/(dashboard)/layout.tsx.
 */

type StatusFornecedor = 'Ativo' | 'Crítico' | 'Inativo' | 'Bloqueado';

interface Fornecedor {
  id: string;
  codigoExibido?: string | null;
  nomeFantasia?: string | null;
  cidade?: string | null;
  uf?: string | null;
  nome: string;
  cnpj: string | null;
  categoria: string;
  status: string;
  contato: string | null;
  whatsapp: string | null;
  telefone: string | null;
  email: string | null;
  produtos: string | null;
  condicaoPagamento: string | null;
  observacoes: string | null;
  totalComprado: number | string;
  totalPedidos: number;
  ultimoPedidoAt: string | null;
  _count?: { compras: number };
}

interface Kpis {
  totalFornecedores: number;
  porStatus?: { ativos: number; inativos: number; bloqueados: number; criticos: number };
  gastoMes: number;
  pedidosPendentes: number;
  ticketMedio: number;
  criadosNoMes: number;
  gastoMesAnterior: number;
  pedidosAtrasados: number;
  ticketGeral: number;
  historico: Array<{ mes: string; valor: number }>;
}

interface Insights {
  melhorNegociacao: string;
  atrasoCritico: string;
  oportunidade: string;
}

const CATEGORIAS = ['Malharia', 'Jeans', 'Bonés', 'Acessórios', 'Calçados', 'Outros'] as const;
const CONDICOES = ['À vista', '30 dias', '30/60', '30/60/90'] as const;
const TABS: Array<'todos' | StatusFornecedor> = ['todos', 'Ativo', 'Inativo', 'Bloqueado', 'Crítico'];
const UFS = ['AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO'];

const FORM_VAZIO = {
  nome: '', cnpj: '', categoria: '', status: 'Ativo' as StatusFornecedor,
  contato: '', whatsapp: '', email: '', cond: '', produtos: '', obs: '',
};

const brl = (v: number) => formatBRL(v);

/** Máscara WhatsApp (00) 00000-0000 */
function maskWhats(valor: string): string {
  const d = valor.replace(/\D/g, '').slice(0, 11);
  if (d.length <= 2) return d ? `(${d}` : '';
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}

const iniciais = (nome: string) =>
  nome.trim().split(/\s+/).slice(0, 2).map((p) => p[0]?.toUpperCase() ?? '').join('') || '?';

/** base64 (do backend) → Blob → download nativo. */
function baixarBase64(base64: string, nome: string): void {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const blob = new Blob([bytes], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nome;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export default function FornecedoresPage() {
  const router = useRouter();

  const [lista, setLista] = useState<Fornecedor[]>([]);
  const [kpis, setKpis] = useState<Kpis | null>(null);
  const [insights, setInsights] = useState<Insights | null>(null);
  const [loading, setLoading] = useState(true);
  const [busca, setBusca] = useState('');
  const [tab, setTab] = useState<'todos' | StatusFornecedor>('todos');
  const [ufFiltro, setUfFiltro] = useState('');
  const [modalAberto, setModalAberto] = useState(false);
  const [form, setForm] = useState(FORM_VAZIO);
  // null = cadastro; preenchido = edição. Sem isto, um fornecedor criado com
  // status "Crítico"/"Inativo" ficava SEM REMÉDIO: o módulo Compras só aceita
  // fornecedor com status 'Ativo' (POST /compras), e esta aba não tinha como
  // mudar o status — nem corrigir um CNPJ digitado errado, já que
  // PUT /api/v1/fornecedores/:id existia no backend e nunca era chamado.
  const [editId, setEditId] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [toast, setToast] = useState<{ msg: string; show: boolean }>({ msg: '', show: false });
  const [iaQ, setIaQ] = useState('');
  const [iaAnalisando, setIaAnalisando] = useState(false);

  const doughnutRef = useRef<HTMLCanvasElement | null>(null);
  const barRef = useRef<HTMLCanvasElement | null>(null);
  const doughnutChart = useRef<Chart | null>(null);
  const barChart = useRef<Chart | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const setCampo = (k: keyof typeof FORM_VAZIO, v: string) =>
    setForm((f) => ({ ...f, [k]: v }));

  function mostrarToast(msg: string) {
    setToast({ msg, show: false });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    // dobro de setTimeout: primeiro aplica o estado fechado, depois .show (transição .3s)
    setTimeout(() => setToast({ msg, show: true }), 30);
    toastTimer.current = setTimeout(() => setToast((t) => ({ ...t, show: false })), 4000);
  }

  const carregar = async () => {
    try {
      const [{ data: forn }, { data: k }, { data: ins }] = await Promise.all([
        api.get<Fornecedor[]>('/api/v1/fornecedores'),
        api.get<Kpis>('/api/v1/fornecedores/kpis'),
        api.get<Insights>('/api/v1/fornecedores/insights'),
      ]);
      setLista(Array.isArray(forn) ? forn : []);
      setKpis(k);
      setInsights(ins);
    } catch (err: any) {
      mostrarToast(err?.message || 'Não foi possível carregar os fornecedores.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!getToken()) { router.replace('/'); return; }
    void carregar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router]);

  // Esc fecha o modal (comportamento do HTML).
  useEffect(() => {
    function aoTeclar(e: KeyboardEvent) {
      if (e.key === 'Escape') setModalAberto(false);
    }
    window.addEventListener('keydown', aoTeclar);
    return () => window.removeEventListener('keydown', aoTeclar);
  }, []);

  // Chart.js: doughnut "gasto por fornecedor" + bar "histórico" (6 meses).
  useEffect(() => {
    if (loading) return;
    const labelsDoughnut = lista.slice(0, 6).map((f) => f.nome.length > 16 ? `${f.nome.slice(0, 16)}…` : f.nome);
    const valoresDoughnut = lista.slice(0, 6).map((f) => Number(f.totalComprado) || 0);
    const estiloTema = getComputedStyle(document.documentElement);
    const corAcento = estiloTema.getPropertyValue('--nx-accent').trim() || '#7c3aed';
    const corAcentoSecundario = estiloTema.getPropertyValue('--nx-accent-2').trim() || '#4f46e5';
    const corVerde = estiloTema.getPropertyValue('--nx-green').trim() || '#22c55e';
    const corAmber = estiloTema.getPropertyValue('--nx-amber').trim() || '#f59e0b';
    const corRed = estiloTema.getPropertyValue('--nx-red').trim() || '#ef4444';
    const corNeutra = estiloTema.getPropertyValue('--nx-ink-2').trim() || '#7a7a9a';
    const corSuperficie = estiloTema.getPropertyValue('--nx-surface').trim() || '#15152b';
    const corSuperficie2 = estiloTema.getPropertyValue('--nx-surface-2').trim() || '#1f1f35';
    const corBorda = estiloTema.getPropertyValue('--nx-border').trim() || '#23233f';
    const cores = [corAcento, corAcentoSecundario, corVerde, corAmber, corRed, corNeutra];

    doughnutChart.current?.destroy();
    if (doughnutRef.current) {
      doughnutChart.current = new Chart(doughnutRef.current, {
        type: 'doughnut',
        data: {
          labels: labelsDoughnut.length > 0 ? labelsDoughnut : ['Sem dados'],
          datasets: [{
            data: valoresDoughnut.length > 0 ? valoresDoughnut : [1],
            backgroundColor: valoresDoughnut.length > 0 ? cores : [corSuperficie2],
            borderColor: corSuperficie,
            borderWidth: 2,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: '68%',
          plugins: {
            legend: { position: 'bottom', labels: { color: corNeutra, font: { size: 10 }, boxWidth: 10, padding: 8 } },
          },
        },
      });
    }

    barChart.current?.destroy();
    if (barRef.current) {
      barChart.current = new Chart(barRef.current, {
        type: 'bar',
        data: {
          labels: kpis?.historico.map((h) => h.mes) ?? [],
          datasets: [{
            label: 'Gasto/mês',
            data: kpis?.historico.map((h) => h.valor) ?? [],
            backgroundColor: corAcento,
            hoverBackgroundColor: corAcentoSecundario,
            borderRadius: 6,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: {
            x: { ticks: { color: corNeutra, font: { size: 10 } }, grid: { display: false }, border: { color: '#23233f' } },
            y: { ticks: { color: corNeutra, font: { size: 10 } }, grid: { color: corBorda }, border: { display: false } },
          },
        },
      });
    }
    return () => {
      doughnutChart.current?.destroy();
      barChart.current?.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, lista, kpis]);
  useEffect(() => {
    const atualizarCoresGraficos = () => {
      const estilo = getComputedStyle(document.documentElement);

      const acento = estilo.getPropertyValue('--nx-accent').trim() || '#7c3aed';
      const acentoSecundario = estilo.getPropertyValue('--nx-accent-2').trim() || '#4f46e5';
      const verde = estilo.getPropertyValue('--nx-green').trim() || '#22c55e';
      const amber = estilo.getPropertyValue('--nx-amber').trim() || '#f59e0b';
      const vermelho = estilo.getPropertyValue('--nx-red').trim() || '#ef4444';
      const neutra = estilo.getPropertyValue('--nx-ink-2').trim() || '#7a7a9a';
      const superficie = estilo.getPropertyValue('--nx-surface').trim() || '#15152b';
      const superficie2 = estilo.getPropertyValue('--nx-surface-2').trim() || '#1f1f35';
      const borda = estilo.getPropertyValue('--nx-border').trim() || '#23233f';

      const paleta = [acento, acentoSecundario, verde, amber, vermelho, neutra];

      const doughnut = doughnutChart.current;

      if (doughnut) {
        const dataset = doughnut.data.datasets[0];

        if (dataset) {
          const semDados = (doughnut.data.labels ?? []).some(
            (label) => label === 'Sem dados'
          );

          dataset.backgroundColor = semDados ? [superficie2] : paleta;
          dataset.borderColor = superficie;
        }

        const legenda = doughnut.options.plugins?.legend?.labels;

        if (legenda) {
          legenda.color = neutra;
        }

        if (doughnut.canvas) doughnut.update('none');
      }

      const barra = barChart.current;

      if (barra) {
        const dataset = barra.data.datasets[0];

        if (dataset) {
          dataset.backgroundColor = acento;
          dataset.hoverBackgroundColor = acentoSecundario;
        }

        const escalas = barra.options.scales;

        if (escalas?.x?.ticks) {
          escalas.x.ticks.color = neutra;
        }


        if (escalas?.y?.ticks) {
          escalas.y.ticks.color = neutra;
        }

        if (escalas?.y?.grid) {
          escalas.y.grid.color = borda;
        }

        if (barra.canvas) barra.update('none');
      }
    };

    const observador = new MutationObserver(() => {
      requestAnimationFrame(atualizarCoresGraficos);
    });

    const opcoes: MutationObserverInit = {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'style']
    };

    observador.observe(document.documentElement, opcoes);

    if (document.body) {
      observador.observe(document.body, opcoes);
    }

    atualizarCoresGraficos();

    return () => observador.disconnect();
  }, []);

  /** Normaliza status vindo do banco para os 3 valores que o <select> oferece.
 *  Registros legados podem ter 'ATIVO'/'INATIVO'/'ARQUIVADO' gravados pela rota
 *  antiga; sem isso o select ficaria em branco e o salvar enviaria um valor
 *  fora do enum (400), travando a edição justamente do registro que precisa
 *  ser corrigido. */
function statusParaForm(valor?: string): StatusFornecedor {
  const s = (valor ?? '').trim().toLowerCase();
  if (s === 'crítico' || s === 'critico') return 'Crítico';
  if (s === 'inativo' || s === 'arquivado') return 'Inativo';
  return 'Ativo';
}

/** Categoria fora da lista vigente (padrão antigo do schema) entra como
 *  opção extra, senão o select fica vazio e o campo obrigatório trava o
 *  salvamento de um registro que o usuário só queria editar. */
function listaCategorias(valor?: string) {
  return valor && !CATEGORIAS.includes(valor as any) ? [...CATEGORIAS, valor] : CATEGORIAS;
}

function listaCondicoes(valor?: string) {
  return valor && !CONDICOES.includes(valor as any) ? [...CONDICOES, valor] : CONDICOES;
}

  /**
   * openModal(): cadastro, com prefill opcional do nome (usado pela IA).
   * openModal(f): EDIÇÃO — reaproveita exatamente o mesmo formulário, sem
   * modal novo, para que o usuário consiga corrigir status/CNPJ.
   */
  function openModal(alvo?: Fornecedor | string) {
    if (alvo && typeof alvo !== 'string') {
      setEditId(alvo.id);
      setForm({
        nome: alvo.nome ?? '',
        cnpj: alvo.cnpj ?? '',
        categoria: alvo.categoria ?? '',
        status: statusParaForm(alvo.status),
        contato: alvo.contato ?? '',
        whatsapp: alvo.whatsapp ?? '',
        email: alvo.email ?? '',
        cond: alvo.condicaoPagamento ?? '',
        produtos: alvo.produtos ?? '',
        obs: alvo.observacoes ?? '',
      });
    } else {
      setEditId(null);
      setForm({ ...FORM_VAZIO, nome: typeof alvo === 'string' ? alvo : '' });
    }
    setModalAberto(true);
    setTimeout(() => document.getElementById('fNome')?.focus(), 60);
  }

  function closeModal() {
    setModalAberto(false);
    setEditId(null);
    setForm(FORM_VAZIO);
  }

  /** POST (cadastro) ou PUT (edição) /api/v1/fornecedores — persiste e realinha a tela. */
  async function salvarFornecedor(e: React.FormEvent) {
    e.preventDefault();
    if (!form.nome.trim() || !form.categoria) {
      mostrarToast('Preencha nome e categoria (obrigatórios).');
      return;
    }
    setSalvando(true);
    try {
      const corpo = {
        nome: form.nome.trim(),
        cnpj: form.cnpj || undefined,
        categoria: form.categoria,
        status: form.status,
        contato: form.contato || undefined,
        whatsapp: form.whatsapp || undefined,
        email: form.email || undefined,
        produtos: form.produtos || undefined,
        condicaoPagamento: form.cond || undefined,
        observacoes: form.obs || undefined,
      };
      // `empresaId` NÃO vai no corpo: o escopo vem do JWT no backend. O
      // campo era ignorado pelo schema, mas sugeria falsamente que o
      // tenancy vinha do cliente.
      const { data: salvo } = editId
        ? await api.put<Fornecedor>(`/api/v1/fornecedores/${editId}`, corpo)
        : await api.post<Fornecedor>('/api/v1/fornecedores', corpo);

      if (editId) {
        // O PUT devolve a linha completa já com os totais calculados pelo servidor;
        // ainda assim a linha é mesclada sobre a anterior para não piscar os
        // campos que a tela não conhece, e a substituição é feita no lugar —
        // sem reordenar a tabela enquanto o usuário está lendo.
        setLista((atual) =>
          atual.map((f) =>
            f.id === editId
              ? { ...f, ...salvo, status: salvo.status ?? f.status, categoria: salvo.categoria || f.categoria }
              : f,
          ),
        );
        closeModal();
        mostrarToast(`Fornecedor ${salvo.nome} atualizado!`);
      } else {
        setLista((atual) => [salvo, ...atual]);
        setKpis((k) => (k ? { ...k, totalFornecedores: k.totalFornecedores + 1, criadosNoMes: k.criadosNoMes + 1 } : k));
        closeModal();
        mostrarToast(`Fornecedor ${salvo.nome} adicionado!`);
      }
      void carregar(); // realinha lista/KPIs/insights com o banco
    } catch (err: any) {
      mostrarToast(err?.message || 'Não foi possível salvar o fornecedor.');
    } finally {
      setSalvando(false);
    }
  }

  /**
   * analisarIA(): "adicionar fornecedor X" → openModal(X);
   * "atraso/crítico" → tab Crítico; demais → POST /ia/analisar + toast.
   */
  async function analisarIA() {
    const q = iaQ.trim();
    // Fase 5: com o campo vazio o botão não fazia nada; agora diz o que falta.
    if (!q) { mostrarToast('Escreva uma pergunta ou um pedido para a IA analisar.'); return; }
    const p = q.toLowerCase();

    if (p.includes('adicionar fornecedor') || p.includes('criar fornecedor') || p.includes('cadastrar fornecedor')) {
      const nome = q.replace(/.*fornecedor\s*/i, '').trim().replace(/[.!?]+$/, '');
      setIaQ('');
      router.push(nome ? `/fornecedores/novo?nome=${encodeURIComponent(nome)}` : '/fornecedores/novo');
      mostrarToast(nome ? `Abrindo cadastro de "${nome}"…` : 'Abrindo cadastro de fornecedor…');
      return;
    }
    if (p.includes('atraso') || p.includes('atrasa') || p.includes('atrasad') || p.includes('crític') || p.includes('critic')) {
      setTab('Crítico');
      setIaQ('');
      mostrarToast('Filtro Crítico aplicado na lista.');
      return;
    }

    setIaAnalisando(true);
    try {
      const { data } = await api.post<{ resposta: string; filtroSugerido?: string; fornecedorSugerido?: string }>(
        '/ia/analisar',
        { pergunta: q },
      );
      mostrarToast(data.resposta);
      if (data.filtroSugerido && (TABS as string[]).includes(data.filtroSugerido)) {
        setTab(data.filtroSugerido as StatusFornecedor);
      }
      setIaQ('');
    } catch (err: any) {
      mostrarToast(err?.message || 'Não foi possível analisar agora.');
    } finally {
      setIaAnalisando(false);
    }
  }

  /** Filtra a tbody por tab (data-filter) + busca id="busca". */
  const filtrados = lista.filter((f) => {
    const okTab = tab === 'todos' || f.status === tab;
    const okUf = !ufFiltro || (f.uf ?? '').toUpperCase() === ufFiltro;
    const t = busca.trim().toLowerCase();
    const okBusca =
      !t ||
      f.nome.toLowerCase().includes(t) ||
      (f.codigoExibido ?? '').toLowerCase().includes(t) ||
      (f.nomeFantasia ?? '').toLowerCase().includes(t) ||
      (f.cidade ?? '').toLowerCase().includes(t) ||
      (f.cnpj ?? '').toLowerCase().includes(t) ||
      (f.contato ?? '').toLowerCase().includes(t) ||
      f.categoria.toLowerCase().includes(t);
    return okTab && okUf && okBusca;
  });

  /** Bloqueia/desbloqueia (Bloqueado não recebe novos pedidos de compra). */
  async function alternarBloqueio(f: Fornecedor) {
    const novo = f.status === 'Bloqueado' ? 'Ativo' : 'Bloqueado';
    if (novo === 'Bloqueado' && !window.confirm(`Bloquear ${f.nome}? Ele deixa de receber novos pedidos de compra.`)) return;
    try {
      await api.patch(`/fornecedores/${f.id}/status`, { status: novo });
      setLista((l) => l.map((x) => (x.id === f.id ? { ...x, status: novo } : x)));
      mostrarToast(novo === 'Bloqueado' ? 'Fornecedor bloqueado.' : 'Fornecedor desbloqueado.');
    } catch (err: any) {
      mostrarToast(err?.message || 'Não foi possível alterar o status.');
    }
  }

  /** CSV em blob local (mesmo recorte visível da tabela). */
  function exportCSV() {
    const cabecalho = ['Nome', 'CNPJ', 'Categoria', 'Status', 'Contato', 'WhatsApp', 'Email', 'Condição', 'Produtos', 'Total Comprado', 'Pedidos'];
    const linhas = filtrados.map((f) => [
      f.nome, f.cnpj ?? '', f.categoria, f.status, f.contato ?? '', f.whatsapp ?? '',
      f.email ?? '', f.condicaoPagamento ?? '', f.produtos ?? '', String(Number(f.totalComprado) || 0), String(f.totalPedidos),
    ]);
    const csv = [cabecalho, ...linhas]
      .map((l) => l.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(';'))
      .join('\n');
    const blob = new Blob([`\ufeff${csv}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `fornecedores_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    mostrarToast('CSV exportado!');
  }

  /** Excel real via POST /fornecedores/export (exceljs → base64). */
  async function exportExcel() {
    try {
      const { data } = await api.post<{ base64: string; nome: string }>('/api/v1/fornecedores/export', { formato: 'excel' });
      baixarBase64(data.base64, data.nome);
      mostrarToast('Excel exportado!');
    } catch (err: any) {
      mostrarToast(err?.message || 'Falha ao exportar Excel.');
    }
  }

  const badgeStatus = (s: string) => {
    if (s === 'Ativo') return { background: 'var(--nx-green)', color: 'var(--nx-green-contrast)', border: '1px solid var(--nx-green-border)' };
    if (s === 'Crítico') return { background: 'var(--nx-red)', color: 'var(--nx-red-contrast)', border: '1px solid var(--nx-red-border)' };
    if (s === 'Bloqueado') return { background: 'var(--nx-surface)', color: 'var(--nx-red)', border: '1px solid var(--nx-red-border)' };
    return { background: 'var(--nx-surface)', color: 'var(--nx-ink-2)', border: '1px solid var(--nx-border)' };
  };

  const kpiCards = [
    {
      id: 'kpiTotal',
      label: 'FORNECEDORES',
      valor: String(kpis?.totalFornecedores ?? 0),
      delta: `${kpis?.criadosNoMes ?? 0} novo(s) no mês`,
      subiu: (kpis?.criadosNoMes ?? 0) > 0,
    },
    {
      id: 'kpiGasto',
      label: 'GASTO NO MÊS',
      valor: brl(kpis?.gastoMes ?? 0),
      delta: kpis && kpis.gastoMesAnterior > 0
        ? `${(((kpis.gastoMes - kpis.gastoMesAnterior) / kpis.gastoMesAnterior) * 100).toFixed(0)}% vs mês ant.`
        : 'base anterior zerada',
      subiu: (kpis?.gastoMes ?? 0) >= (kpis?.gastoMesAnterior ?? 0),
    },
    {
      id: 'kpiPendentes',
      label: 'PEDIDOS PENDENTES',
      valor: String(kpis?.pedidosPendentes ?? 0),
      delta: `${kpis?.pedidosAtrasados ?? 0} atrasado(s)`,
      subiu: (kpis?.pedidosAtrasados ?? 0) === 0,
    },
    {
      id: 'kpiTicket',
      label: 'TICKET MÉDIO',
      valor: brl(kpis?.ticketMedio ?? 0),
      delta: kpis && kpis.ticketGeral > 0 ? 'no mês vs geral' : 'média por pedido',
      subiu: (kpis?.ticketMedio ?? 0) >= (kpis?.ticketGeral ?? 0),
    },
  ];

  return (
    <div
      className="p-[24px_28px] max-lg:p-[16px_14px]"
      style={{ minHeight: '100%', background: 'var(--nx-surface)', fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif' }}
    >
      <style>{`
        /* Design system "nexus-fornecedores-add-v2" — cores exatas do artefato. */
        @keyframes pulse { 0%,100% { opacity: 1; transform: scale(1); } 50% { opacity: .72; transform: scale(1.05); } }
        .nx-card { background: var(--nx-surface); border: 1px solid var(--nx-border); border-radius: 14px; padding: 14px; }
        .nx-input { background: var(--nx-surface-3); border: 1px solid var(--nx-border); border-radius: 8px; height: 42px; color: var(--nx-ink); font-size: 13px; padding: 0 12px; outline: none; width: 100%; transition: border-color .15s; box-sizing: border-box; }
        .nx-input:focus { border-color: var(--nx-accent); }
        .nx-back { background: var(--nx-surface-2); border: 1px solid var(--nx-border); border-radius: 20px; padding: 6px 14px; font-size: 12px; color: var(--nx-ink-2); margin-bottom: 16px; cursor: pointer; }
        .nx-back:hover { color: var(--nx-ink); }
        .nx-ia { position: relative; background: var(--nx-surface-2); border: 1px solid var(--nx-border); border-radius: 14px; padding: 10px 14px; display: flex; align-items: center; gap: 12px; margin-bottom: 14px; overflow: hidden; }
        .nx-ia::before { content: ''; position: absolute; top: 0; left: 0; right: 0; height: 1px; background: linear-gradient(90deg, transparent, var(--nx-accent), transparent); }
        .nx-ia-icon { width: 34px; height: 34px; border-radius: 12px; background: var(--nx-accent); display: flex; align-items: center; justify-content: center; animation: pulse 2s ease-in-out infinite; flex-shrink: 0; }
        .nx-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-bottom: 14px; }
        .nx-kpi { background: var(--nx-surface); border: 1px solid var(--nx-border); border-radius: 12px; padding: 12px 14px; }
        .nx-tab { background: var(--nx-surface); border: 1px solid var(--nx-border); color: var(--nx-ink-2); font-size: 12px; padding: 8px 16px; border-radius: 20px; cursor: pointer; font-family: inherit; }
        .nx-tab.ativa { background: var(--nx-surface-2); color: var(--nx-ink); border-color: var(--nx-accent); }
        /* 16/12/2026: a tela não passa mais da largura (minmax(0,…) deixa a tabela rolar dentro do card). */
        .nx-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 300px); gap: 14px; }
        .nx-grid > * { min-width: 0; }
        .nx-th { font-size: 10px; color: var(--nx-ink-2); text-transform: uppercase; letter-spacing: .5px; padding: 10px 8px; border-bottom: 1px solid var(--nx-border); text-align: left; }
        .nx-td { font-size: 12px; color: var(--nx-ink-2); padding: 9px 8px; border-bottom: 1px solid var(--nx-border); vertical-align: middle; }
        .nx-avatar { width: 32px; height: 32px; background: var(--nx-surface-2); border-radius: 8px; font-weight: bold; font-size: 12px; color: var(--nx-ink); display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
        .nx-tag { background: var(--nx-surface-2); border: 1px solid var(--nx-border); border-radius: 6px; padding: 3px 8px; font-size: 10px; color: var(--nx-ink-2); display: inline-block; }
        .nx-badge { border-radius: 12px; padding: 4px 10px; font-size: 10px; display: inline-block; }
        .nx-btn { border-radius: 8px; font-size: 12px; cursor: pointer; border: 1px solid transparent; display: inline-flex; align-items: center; gap: 6px; font-family: inherit; }
        .nx-btn-ghost { background: var(--nx-surface-2); border-color: var(--nx-border); color: var(--nx-ink-2); padding: 8px 14px; }
        .nx-btn-ghost:hover { color: var(--nx-ink); }
        .nx-btn-roxo { background: var(--nx-accent); color: #fff; padding: 8px 16px; font-weight: 600; }
        .nx-btn-roxo:hover { background: var(--nx-accent-2); }
        .nx-label { font-size: 10px; color: var(--nx-ink-2); text-transform: uppercase; letter-spacing: 1.5px; }
        .nx-overlay { position: fixed; inset: 0; background: rgba(var(--nx-ink-rgb), .75); backdrop-filter: blur(8px); z-index: 999; display: none; align-items: center; justify-content: center; }
        .nx-overlay.active { display: flex; }
        .nx-modal { width: 580px; max-width: 92vw; background: var(--nx-surface); border: 1px solid var(--nx-border); border-radius: 16px; padding: 24px; box-shadow: 0 20px 60px rgba(0,0,0,.6); max-height: 90vh; overflow: auto; }
        .nx-form { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-top: 18px; }
        .nx-flabel { font-size: 10px; color: var(--nx-ink-2); text-transform: uppercase; margin-bottom: 6px; display: block; letter-spacing: .5px; }
        .nx-close { width: 28px; height: 28px; background: var(--nx-surface-2); border-radius: 8px; border: none; color: var(--nx-ink-2); cursor: pointer; display: flex; align-items: center; justify-content: center; }
        .nx-close:hover { color: var(--nx-ink); }
        .nx-toast { position: fixed; bottom: 24px; right: 24px; background: var(--nx-surface); border: 1px solid var(--nx-border); border-radius: 12px; padding: 14px 18px; color: var(--nx-ink); font-size: 12px; z-index: 1200; transform: translateY(100px); opacity: 0; transition: .3s; max-width: 380px; }
        .nx-toast.show { transform: translateY(0); opacity: 1; }
        textarea.nx-input { height: 80px; padding: 10px 12px; resize: vertical; font-family: inherit; }
        select.nx-input { appearance: none; cursor: pointer; }
        @media (max-width: 1500px) { .nx-grid { grid-template-columns: minmax(0, 1fr); } }
        @media (max-width: 1100px) { .nx-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); } .nx-grid { grid-template-columns: minmax(0, 1fr); } }
        @media (max-width: 760px) { .nx-form { grid-template-columns: 1fr; } }
        @media (max-width: 1023px) { .nx-grid { grid-template-columns: minmax(0, 1fr); } }
      `}</style>

      {/* Back pill ← Dashboard */}
      <button type="button" className="nx-back" onClick={() => router.push('/')}>← Dashboard</button>

      {/* Identidade e busca da página — não constituem uma segunda topbar */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap', marginBottom: 14 }}>
        <div>
          <div className="nx-label" style={{ marginBottom: 6 }}>GESTÃO</div>
          <h1 style={{ fontSize: 20, fontWeight: 700, color: 'var(--nx-ink)', lineHeight: 1.2, margin: 0 }}>{traduzir('fornecedores', "Fornecedores")}</h1>
          <p style={{ fontSize: 13, color: 'var(--nx-ink-2)', margin: '5px 0 0' }}>Parceiros, categorias e desempenho de compra</p>
        </div>
        <div style={{ position: 'relative', width: 280, maxWidth: '100%' }}>
          <Search size={15} color="var(--nx-ink-2)" style={{ position: 'absolute', left: 12, top: 13 }} />
          <input
            id="busca"
            className="nx-input"
            style={{ paddingLeft: 34 }}
            placeholder="Buscar fornecedor, CNPJ, contato…"
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
          />
        </div>
      </div>

      {/* IA BAR */}
          <div className="nx-ia">
            <div className="nx-ia-icon"><Sparkles size={20} color="#fff" /></div>
            <div style={{ flex: 1, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <input
                id="iaQ"
                className="nx-input"
                style={{ flex: 1, minWidth: 220 }}
                placeholder='Ex.: "adicionar fornecedor Tecidos Brasil" ou "quem está atrasando?"'
                value={iaQ}
                onChange={(e) => setIaQ(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void analisarIA(); }}
              />
              <button type="button" className="nx-btn nx-btn-roxo" onClick={() => void analisarIA()} disabled={iaAnalisando}>
                {iaAnalisando ? 'ANALISANDO…' : 'ANALISAR'}
              </button>
            </div>
          </div>

          {/* KPIs — grid 4 col */}
          <div className="nx-kpis">
            {kpiCards.map((k) => (
              <div className="nx-kpi" key={k.id} id={k.id}>
                <div style={{ fontSize: 19, fontWeight: 700, color: 'var(--nx-ink)' }}>{k.valor}</div>
                <div className="nx-label" style={{ color: 'var(--nx-ink-2)', marginTop: 6 }}>{k.label}</div>
                <div style={{ fontSize: 11, marginTop: 6, color: k.subiu ? 'var(--nx-green)' : 'var(--nx-red)' }}>
                  {k.subiu ? '▲' : '▼'} {k.delta}
                </div>
              </div>
            ))}
          </div>

          {/* Contadores por status */}
          {kpis?.porStatus && (
            <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', margin: '-6px 0 16px', fontSize: 12, color: 'var(--nx-ink-2)' }}>
              <span>Total <strong style={{ color: 'var(--nx-ink)' }}>{kpis.totalFornecedores}</strong></span>
              <span>Ativos <strong style={{ color: 'var(--nx-green)' }}>{kpis.porStatus.ativos}</strong></span>
              <span>Inativos <strong style={{ color: 'var(--nx-ink)' }}>{kpis.porStatus.inativos}</strong></span>
              <span>Bloqueados <strong style={{ color: 'var(--nx-red)' }}>{kpis.porStatus.bloqueados}</strong></span>
              <span>Críticos <strong style={{ color: 'var(--nx-amber)' }}>{kpis.porStatus.criticos}</strong></span>
            </div>
          )}

          {/* Tabs (data-filter) */}
          <div style={{ display: 'flex', gap: 8, marginBottom: 20, flexWrap: 'wrap' }}>
            {TABS.map((t) => (
              <button
                key={t}
                type="button"
                data-filter={t}
                className={`nx-tab ${tab === t ? 'ativa' : ''}`}
                onClick={() => setTab(t)}
              >
                {t === 'todos' ? 'Todos' : t}
              </button>
            ))}
            <select className="nx-input" style={{ width: 120, height: 34 }} value={ufFiltro} onChange={(e) => setUfFiltro(e.target.value)} aria-label="Filtrar por UF">
              <option value="">Todas as UF</option>
              {UFS.map((u) => <option key={u} value={u}>{u}</option>)}
            </select>
          </div>

          {/* Grid principal 1.6fr + 1fr */}
          <div className="nx-grid">
            {/* Card Lista */}
            <section className="nx-card">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--nx-ink)' }}>Lista de Fornecedores</div>
                  <div style={{ fontSize: 12, color: 'var(--nx-ink-2)' }}>{filtrados.length} de {lista.length} exibidos</div>
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="nx-btn nx-btn-ghost" onClick={exportCSV}><Download size={13} /> CSV</button>
                  <button type="button" className="nx-btn nx-btn-ghost" onClick={() => void exportExcel()}><Download size={13} /> Excel</button>
                  <button type="button" className="nx-btn nx-btn-roxo" id="btnNovo" onClick={() => router.push('/fornecedores/novo')}><Plus size={14} /> Novo Fornecedor</button>
                </div>
              </div>

              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr>
                      <th className="nx-th">Código</th>
                      <th className="nx-th">{traduzir('fornecedor', "Fornecedor")}</th>
                      <th className="nx-th">Cidade/UF</th>
                      <th className="nx-th">{traduzir('categoria', "Categoria")}</th>
                      <th className="nx-th">Contato</th>
                      <th className="nx-th">{traduzir('status', "Status")}</th>
                      <th className="nx-th">Última compra</th>
                      <th className="nx-th" style={{ textAlign: 'right' }}>Total Comprado</th>
                      <th className="nx-th" style={{ textAlign: 'right' }}>Pedidos</th>
                      <th className="nx-th">Ações</th>
                    </tr>
                  </thead>
                  <tbody id="tabelaFornecedores">
                    {loading && (
                      <tr><td className="nx-td" colSpan={10} style={{ textAlign: 'center', color: 'var(--nx-ink-2)' }}>Carregando fornecedores…</td></tr>
                    )}
                    {!loading && filtrados.length === 0 && (
                      <tr><td className="nx-td" colSpan={10} style={{ textAlign: 'center', color: 'var(--nx-ink-2)' }}>Nenhum fornecedor encontrado.</td></tr>
                    )}
                    {!loading && filtrados.map((f) => (
                      <tr key={f.id}>
                        <td className="nx-td" style={{ whiteSpace: 'nowrap' }}>{f.codigoExibido ?? '—'}</td>
                        <td className="nx-td">
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <div className="nx-avatar">{iniciais(f.nome)}</div>
                            <div>
                              {/* Nome vira o gatilho de edição. Mantém a mesma
                                  cor/fonte do texto anterior (nada muda no
                                  layout) e resolve o impasse: fornecedor criado
                                  como "Crítico"/"Inativo" é rejeitado por
                                  POST /compras e, sem isto, nunca voltava a
                                  "Ativo" — nem corrigia um CNPJ com erro. */}
                              <button
                                type="button"
                                onClick={() => router.push(`/fornecedores/${f.id}`)}
                                title="Abrir cadastro do fornecedor"
                                style={{ background: 'none', border: 'none', padding: 0, color: 'var(--nx-ink)', fontWeight: 600, fontSize: 'inherit', fontFamily: 'inherit', cursor: 'pointer', textAlign: 'left' }}
                              >
                                {f.nome}
                              </button>
                              <div style={{ fontSize: 10, color: 'var(--nx-ink-2)' }}>{[f.nomeFantasia, f.cnpj || 'CNPJ não informado'].filter(Boolean).join(' · ')}</div>
                            </div>
                          </div>
                        </td>
                        <td className="nx-td" style={{ whiteSpace: 'nowrap' }}>{f.cidade ? `${f.cidade}/${f.uf ?? ''}` : '—'}</td>
                        <td className="nx-td"><span className="nx-tag">{f.categoria}</span></td>
                        <td className="nx-td">{f.contato || f.whatsapp || f.email || '—'}</td>
                        <td className="nx-td"><span className="nx-badge" style={badgeStatus(f.status)}>{f.status}</span></td>
                        <td className="nx-td" style={{ whiteSpace: 'nowrap' }}>{f.ultimoPedidoAt ? new Date(f.ultimoPedidoAt).toLocaleDateString('pt-BR') : '—'}</td>
                        <td className="nx-td" style={{ textAlign: 'right', color: 'var(--nx-ink)', fontWeight: 600 }}>{brl(Number(f.totalComprado))}</td>
                        <td className="nx-td" style={{ textAlign: 'right' }}>{f.totalPedidos}</td>
                        <td className="nx-td">
                          <div style={{ display: 'flex', gap: 6 }}>
                            <button type="button" className="nx-btn nx-btn-ghost" style={{ padding: '4px 8px' }} title="Visualizar" onClick={() => router.push(`/fornecedores/${f.id}`)}>Ver</button>
                            <button type="button" className="nx-btn nx-btn-ghost" style={{ padding: '4px 8px' }} title="Editar" onClick={() => router.push(`/fornecedores/${f.id}?editar=1`)}>Editar</button>
                            <button type="button" className="nx-btn nx-btn-ghost" style={{ padding: '4px 8px', color: f.status === 'Bloqueado' ? 'var(--nx-green)' : 'var(--nx-red)' }} title={f.status === 'Bloqueado' ? 'Desbloquear' : 'Bloquear'} onClick={() => void alternarBloqueio(f)}>{f.status === 'Bloqueado' ? 'Desbloquear' : 'Bloquear'}</button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Card Insights + gráficos */}
            <section className="nx-card">
              <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--nx-ink)', marginBottom: 4 }}>Insights</div>
              <div style={{ fontSize: 12, color: 'var(--nx-ink-2)', marginBottom: 14 }}>Análise automática dos seus fornecedores</div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ background: 'var(--nx-surface-2)', border: '1px solid var(--nx-border)', borderRadius: 10, padding: '10px 12px' }}>
                  <div className="nx-label" style={{ color: 'var(--nx-accent)', marginBottom: 4 }}>MELHOR NEGOCIAÇÃO</div>
                  <div style={{ fontSize: 12, color: 'var(--nx-ink)' }}>{insights?.melhorNegociacao ?? 'Carregando…'}</div>
                </div>
                <div style={{ background: 'var(--nx-surface-2)', border: '1px solid var(--nx-border)', borderRadius: 10, padding: '10px 12px' }}>
                  <div className="nx-label" style={{ color: 'var(--nx-amber)', marginBottom: 4 }}>ATRASO CRÍTICO</div>
                  <div style={{ fontSize: 12, color: 'var(--nx-ink)' }}>{insights?.atrasoCritico ?? 'Carregando…'}</div>
                </div>
                <div style={{ background: 'var(--nx-surface-2)', border: '1px solid var(--nx-border)', borderRadius: 10, padding: '10px 12px' }}>
                  <div className="nx-label" style={{ color: 'var(--nx-green)', marginBottom: 4 }}>OPORTUNIDADE</div>
                  <div style={{ fontSize: 12, color: 'var(--nx-ink)' }}>{insights?.oportunidade ?? 'Carregando…'}</div>
                </div>
              </div>

              <div style={{ marginTop: 16 }}>
                <div className="nx-label" style={{ marginBottom: 8 }}>GASTO POR FORNECEDOR</div>
                <div style={{ height: 200 }}><canvas id="chartFornecedores" ref={doughnutRef} /></div>
              </div>
              <div style={{ marginTop: 16 }}>
                <div className="nx-label" style={{ marginBottom: 8 }}>HISTÓRICO (6 MESES)</div>
                <div style={{ height: 180 }}><canvas id="chart2" ref={barRef} /></div>
              </div>
            </section>
          </div>

      {/* ===== Modal ADD FORNECEDOR (overlay id="modalOverlay") ===== */}
      <div
        id="modalOverlay"
        className={`nx-overlay ${modalAberto ? 'active' : ''}`}
        onClick={(e) => { if (e.target === e.currentTarget) closeModal(); }}
      >
        <div className="nx-modal" role="dialog" aria-modal="true" aria-label={editId ? 'Editar Fornecedor' : 'Novo Fornecedor'}>
          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between' }}>
            <div>
              <b style={{ fontSize: 18, color: 'var(--nx-ink)' }}>{editId ? 'Editar Fornecedor' : 'Novo Fornecedor'}</b>
              <span style={{ display: 'block', fontSize: 12, color: 'var(--nx-ink-2)', marginTop: 2 }}>Cadastre um novo parceiro</span>
            </div>
            <button type="button" className="nx-close" id="closeModal" aria-label={traduzir('fechar', "Fechar")} onClick={closeModal}>
              <X size={15} />
            </button>
          </div>

          <form id="formFornecedor" className="nx-form" onSubmit={(e) => void salvarFornecedor(e)}>
            <div>
              <label className="nx-flabel" htmlFor="fNome">Nome / Razão Social *</label>
              <input id="fNome" className="nx-input" required value={form.nome} onChange={(e) => setCampo('nome', e.target.value)} />
            </div>
            <div>
              <label className="nx-flabel" htmlFor="fCnpj">CNPJ</label>
              <input id="fCnpj" className="nx-input" placeholder="00.000.000/0000-00" value={form.cnpj} onChange={(e) => setCampo('cnpj', maskCnpj(e.target.value))} />
            </div>
            <div>
              <label className="nx-flabel" htmlFor="fCategoria">Categoria *</label>
              <select id="fCategoria" className="nx-input" required value={form.categoria} onChange={(e) => setCampo('categoria', e.target.value)}>
                <option value="">{traduzir('selecione', "Selecione…")}</option>
                {listaCategorias(form.categoria).map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <div>
              <label className="nx-flabel" htmlFor="fStatus">{traduzir('status', "Status")}</label>
              <select id="fStatus" className="nx-input" value={form.status} onChange={(e) => setCampo('status', e.target.value)}>
                <option value="Ativo">{traduzir('ativo', "Ativo")}</option>
                <option value="Crítico">Crítico</option>
                <option value="Inativo">{traduzir('inativo', "Inativo")}</option>
              </select>
            </div>
            <div>
              <label className="nx-flabel" htmlFor="fContato">Contato</label>
              <input id="fContato" className="nx-input" value={form.contato} onChange={(e) => setCampo('contato', e.target.value)} />
            </div>
            <div>
              <label className="nx-flabel" htmlFor="fWhatsapp">WhatsApp</label>
              <input id="fWhatsapp" className="nx-input" placeholder="(00) 00000-0000" value={form.whatsapp} onChange={(e) => setCampo('whatsapp', maskWhats(e.target.value))} />
            </div>
            <div>
              <label className="nx-flabel" htmlFor="fEmail">Email</label>
              <input id="fEmail" type="email" className="nx-input" value={form.email} onChange={(e) => setCampo('email', e.target.value)} />
            </div>
            <div>
              <label className="nx-flabel" htmlFor="fCond">Condição de Pagamento</label>
              <select id="fCond" className="nx-input" value={form.cond} onChange={(e) => setCampo('cond', e.target.value)}>
                <option value="">{traduzir('selecione', "Selecione…")}</option>
                {listaCondicoes(form.cond).map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <div style={{ gridColumn: '1 / -1' }}>
              <label className="nx-flabel" htmlFor="fProdutos">Produtos Fornecidos</label>
              <input id="fProdutos" className="nx-input" placeholder="Camisa, Boné, Calça" value={form.produtos} onChange={(e) => setCampo('produtos', e.target.value)} />
            </div>
            <div style={{ gridColumn: '1 / -1' }}>
              <label className="nx-flabel" htmlFor="fObs">{traduzir('observacoes', "Observações")}</label>
              <textarea id="fObs" className="nx-input" value={form.obs} onChange={(e) => setCampo('obs', e.target.value)} />
            </div>
            <div style={{ gridColumn: '1 / -1', display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 4 }}>
              <button type="button" id="btnCancel" onClick={closeModal}
                style={{ background: 'var(--nx-surface-2)', border: '1px solid var(--nx-border)', color: 'var(--nx-ink-2)', padding: '10px 18px', borderRadius: 8, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit' }}>{traduzir('cancelar', "Cancelar")}</button>
              <button type="submit" disabled={salvando}
                style={{ background: 'var(--nx-accent)', border: 'none', color: '#fff', padding: '10px 22px', borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', opacity: salvando ? 0.7 : 1 }}>
                {salvando ? 'Salvando…' : 'Salvar'}
              </button>
            </div>
          </form>
        </div>
      </div>

      {/* ===== Toast ===== */}
      <div className={`nx-toast ${toast.show ? 'show' : ''}`} role="status">{toast.msg}</div>
    </div>
  );
}










