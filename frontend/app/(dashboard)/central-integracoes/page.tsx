'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle, ArrowLeft, Boxes, CheckCircle2, Copy, CreditCard, Eye, FileCode2,
  Globe, KeyRound, Landmark, Lock, Mail, MapPin, MinusCircle, Package, Percent, Printer, QrCode,
  Receipt, Scale, Search, Server, ShieldCheck, ShoppingBag, ShoppingCart, Smartphone,
  MessageCircle, Settings2, Store, Trash2, Truck, Users, Webhook, Wifi, Zap,
} from 'lucide-react';
import api, { getToken } from '@/lib/api';
import MercadoLivreDadosModal from '@/components/MercadoLivreDadosModal';
import ConfigIntegracaoModal from '@/components/integracoes/ConfigIntegracaoModal';
import { centralApi, ROTULO_STATUS, saudeDaCentral, type Central, type StatusCentral } from '@/lib/integracoes-central';
import { mensagemDeErroApi, redigirMensagemDeErro } from '@/lib/erros-api';
import { formatDateTime } from '@/lib/format';
import { t as traduzir, tMenu } from '@/lib/i18n';

/**
 * Central de Integrações (rota /central-integracoes).
 *
 * Refactor de design: antes a tela listava as integrações em três
 * "admin-list-row" e o formulário de chave em HTML cru. Agora é a central
 * modular enterprise do Layout Mestre — KPIs, filtros, 7 categorias com
 * cards, API pública com escopos por card, expiração, IP whitelist, modal
 * de chave gerada e toast.
 *
 * Regra do projeto: **nada de dado fictício**. Os KPIs e os status dos
 * cards vêm de `GET /integracoes`; as chaves vêm de `GET /api-publica/chaves`
 * e são criadas/revogadas no backend de verdade. O catálogo de vendors
 * (Mercado Livre, Shopify, Ahgora...) é a integração *disponível* na central:
 * aparece como NÃO CONFIGURADO até a empresa configurar de fato, sem simular
 * "última sincronização" falsa.
 *
 * A sidebar e o header NÃO são reimplementados aqui: moram em
 * app/(dashboard)/layout.tsx e já seguem o Layout Mestre V2.1.
 */

// Estados reais (Central de Integrações): ver lib/integracoes-central.ts.
type StatusIntegracao = StatusCentral;
type Categoria = 'vendas' | 'financeiro' | 'logistica' | 'time' | 'inteligencia' | 'hardware' | 'infra';
type FiltroAtivo = 'todos' | Categoria;

type ItemIntegracao = {
  categoria: string;
  nome: string;
  status: StatusIntegracao;
  configurado?: boolean;
  /**
   * Só no item do Mercado Livre: o servidor tem (ou não) as 3 variáveis
   * oficiais no .env. Permite à UI distinguir "aguardando configuração no
   * servidor" de um simples "desconectado" — sem nunca expor valor de
   * credencial (é booleano).
   */
  configuradoAmbiente?: boolean;
  ultimaSincronizacao?: string | null;
  qtdRegistros?: number | null;
  erros?: unknown;
};

type ShopeeConnection = {
  id: string;
  shopId: string;
  shopName: string | null;
  status: string;
  connectedAt: string;
  tokenExpiry: string;
  ultimoTesteEm: string | null;
  ultimoSyncEm: string | null;
};

type ResumoIntegracoes = {
  conectadas: number;
  comErro: number;
  naoConfiguradas: number;
  total: number;
};

type TarefaAgendadaML = {
  tipo: 'MERCADO_LIVRE_PRODUTOS' | 'MERCADO_LIVRE_ESTOQUE' | 'MERCADO_LIVRE_PEDIDOS';
  status: string;
  proximaExecucaoEm: string;
  ultimoSucessoEm: string | null;
  falhasUltima: number;
  tentativas: number;
  ultimoErro: { motivo?: string; permanente?: boolean } | null;
};

type AgendamentoML = {
  ativo: boolean;
  periodos: { produtosMin: number; estoqueMin: number; pedidosMin: number };
  resumo: { pausadas: number; comFalha: number };
  tarefas: TarefaAgendadaML[];
};

type ChaveApi = {
  id: string;
  nome: string;
  prefixo: string;
  escopos: string[];
  status: string;
  ultimoUso?: string | null;
  createdAt: string;
  revogadaEm?: string | null;
};

type Vendor = {
  id: string;
  nome: string;
  descricao: string;
  categoria: Categoria;
  icone: typeof Store;
  meta?: string;
  badge?: string;
  /** Vincula o card ao registro real vindo de GET /integracoes. */
  match?: (item: ItemIntegracao) => boolean;
  /**
   * Tela onde a integração é CONFIGURADA de verdade (e gravada no PostgreSQL).
   *
   * Ausente = o NEXUS OS não tem integração para este item. Nesse caso o card
   * não mostra botão de ação nenhum: mostrar um "Conectar" que só abre um toast
   * seria ação decorativa. Ver o comentário no JSX do botão.
   */
  destino?: string;
};

type Escopo = {
  id: string;
  rotulo: string;
  descricao: string;
  icone: typeof Package;
  modo: 'leitura' | 'escrita';
};

const FILTROS: Array<{ id: FiltroAtivo; rotulo: string }> = [
  { id: 'todos', rotulo: 'Todos' },
  { id: 'vendas', rotulo: 'Vendas' },
  { id: 'financeiro', rotulo: 'Financeiro' },
  { id: 'logistica', rotulo: 'Logística' },
  { id: 'time', rotulo: 'Time' },
  { id: 'inteligencia', rotulo: 'IA' },
  { id: 'hardware', rotulo: 'Hardware' },
  { id: 'infra', rotulo: 'Infra' },
];

const SECOES: Array<{ id: Categoria; titulo: string; descricao: string }> = [
  { id: 'vendas', titulo: 'CONECTE SUAS VENDAS', descricao: 'Marketplaces e e-commerces' },
  { id: 'financeiro', titulo: 'CONECTE SEU FINANCEIRO', descricao: 'Bancos, cobranças e conciliação automática' },
  { id: 'logistica', titulo: 'CONECTE SUA LOGÍSTICA', descricao: 'Cotação de frete e rastreio' },
  { id: 'time', titulo: 'CONECTE SEU TIME', descricao: 'Relógios que alimentam os módulos Ponto e RH' },
  { id: 'inteligencia', titulo: 'INTELIGÊNCIA', descricao: 'Motores de IA e visão computacional' },
  { id: 'hardware', titulo: 'HARDWARE & PDV', descricao: 'Balanças, coletores e equipamentos locais' },
  { id: 'infra', titulo: 'INFRA & SEGURANÇA', descricao: 'WhatsApp, e-mail, webhooks e eventos' },
];

/** Catálogo do que a central sabe conectar. O status nunca é inventado aqui. */
const VENDORS: Vendor[] = [
  // ---- Vendas ----
  { id: 'mercadolivre', nome: 'Mercado Livre', descricao: 'Anúncios, pedidos e estoque sincronizados com Vendas e Estoque.', categoria: 'vendas', icone: Store, meta: 'OAuth 2.0 • API oficial', match: (i) => /mercado\s*livre|mercadolivre/i.test(i.nome) },
  { id: 'shopee', nome: 'Shopee', descricao: 'Conecte lojas, consulte produtos e monitore automaticamente o status dos pedidos.', categoria: 'vendas', icone: ShoppingBag, meta: 'Open Platform v2', match: (i) => i.categoria === 'SHOPEE' },
  { id: 'shopify', nome: 'Shopify', descricao: 'Pedidos da loja viram vendas no NEXUS, com baixa de estoque pelo SKU.', categoria: 'vendas', icone: Globe, meta: 'Admin API • app da própria loja' },
  { id: 'nuvemshop', nome: 'Nuvemshop', descricao: 'Pedidos da loja viram vendas no NEXUS, com baixa de estoque pelo SKU.', categoria: 'vendas', icone: Globe, meta: 'API • aplicativo sob medida' },
  { id: 'woocommerce', nome: 'WooCommerce', descricao: 'Loja WordPress com sync de produtos e pedidos.', categoria: 'vendas', icone: ShoppingCart, meta: 'REST API • chave de consumidor' },
  // ---- Financeiro ----
  { id: 'open-banking', nome: 'Bancos Open Banking', descricao: 'Conciliação automática de extratos e movimentações.', categoria: 'financeiro', icone: Landmark, meta: 'Pluggy / Belvo • Open Banking', badge: 'Financeiro' },
  { id: 'asaas', nome: 'Asaas', descricao: 'Cobrança, boletos e conciliação de recebimentos.', categoria: 'financeiro', icone: Receipt, meta: 'API REST • chave de API', badge: 'Financeiro' },
  { id: 'mercadopago', nome: 'Mercado Pago', descricao: 'Recebimentos e estornos conciliados no Financeiro.', categoria: 'financeiro', icone: CreditCard, meta: 'API REST • Access Token', badge: 'Financeiro' },
  // Fase 4 · plano 3 — NFC-e do PDV. Certificado A1, IE e CSC ficam no painel da Focus (por CNPJ).
  { id: 'focusnfe', nome: 'Focus NFe', descricao: 'Emissão de NFC-e das vendas do PDV, com DANFE, consulta e cancelamento.', categoria: 'financeiro', icone: Receipt, meta: 'API REST • token • homologação/produção', badge: 'Fiscal' },
  { id: 'pix', nome: 'PIX', descricao: 'Recebimento BR Code (EMV BACEN) direto na conta da empresa.', categoria: 'financeiro', icone: QrCode, meta: 'BR Code • EMV • BACEN', badge: 'Financeiro', match: (i) => i.categoria === 'PIX', destino: '/configuracoes' },
  // ---- Logística ----
  // Loja do NEXUS CLUB — taxa de entrega por km pela rua.
  { id: 'google-maps', nome: 'Google Maps', descricao: 'Distância pela rua da loja até o cliente, para cobrar a entrega do Clube por km.', categoria: 'logistica', icone: MapPin, meta: 'Geocoding API + Routes API • chave', badge: 'Logística' },
  { id: 'melhor-envio', nome: 'Melhor Envio', descricao: 'Cotação de frete em Correios, Jadlog e outras transportadoras.', categoria: 'logistica', icone: Truck, meta: 'API • token da conta', badge: 'Logística' },
  { id: 'correios', nome: 'Correios', descricao: 'Rastreio de encomendas e cálculo de prazo.', categoria: 'logistica', icone: Package, meta: 'Rastreio • PAC/SEDEX', badge: 'Logística' },
  { id: 'jadlog', nome: 'Jadlog', descricao: 'Coleta e rastreio Jadlog com leitura de código de barras.', categoria: 'logistica', icone: Truck, meta: 'Rastreio • Jadlog', badge: 'Logística' },
  // ---- Time ----
  // Ahgora, Pontotel e Sólides dependem de contrato com o fornecedor (status e motivo vêm do catálogo da Central).
  // Antes o botão "Configurar" levava ao RH, onde só existe a integração Control iD: parecia configurável e não era.
  { id: 'ahgora', nome: 'Ahgora', descricao: 'Conecta direto com os módulos Ponto e RH do NEXUS.', categoria: 'time', icone: Users, meta: 'API oficial', badge: 'RH/Ponto' },
  { id: 'pontotel', nome: 'Pontotel', descricao: 'Sincroniza batidas direto para o módulo de Ponto.', categoria: 'time', icone: Users, meta: 'API oficial', badge: 'RH/Ponto' },
  { id: 'solides', nome: 'Sólides', descricao: 'Apontações e batidas tratadas no RH do NEXUS.', categoria: 'time', icone: Users, meta: 'API oficial', badge: 'RH/Ponto' },
  // ---- Inteligência ----
  // Cartão único da IA (mockup aprovado 11-nexus-ai-card-v2, versão B). O motor real é o Google Gemini
  // (chave GEMINI_API_KEY no servidor); OpenAI, Claude e o cartão separado de visão saíram por não terem integração.
  { id: 'gemini', nome: 'NEXUS AI', descricao: 'Assistente inteligente para otimizar o ecossistema do seu aplicativo.', categoria: 'inteligencia', icone: Zap, meta: 'motor: Google Gemini • chave somente no servidor', match: (i) => i.categoria === 'IA_GEMINI' },
  // ---- Hardware ----
  { id: 'balanca', nome: 'Balança', descricao: 'Toledo, Filizola ou Urano lidas via porta COM/USB serial.', categoria: 'hardware', icone: Scale, meta: 'COM/USB serial • requer NEXUS Bridge', badge: 'NOVO' },
  { id: 'coletores', nome: 'Coletores Zebra/Honeywell', descricao: 'Modo offline com fila que sincroniza quando o sinal volta.', categoria: 'hardware', icone: Smartphone, meta: 'Android • fila offline' },
  { id: 'gaveta-impressora', nome: 'Gaveta / Impressora Térmica', descricao: 'Abertura de gaveta e cupom fiscal no fechamento do PDV.', categoria: 'hardware', icone: Printer, meta: 'ESC/POS • USB', match: (i) => i.categoria === 'PDV', destino: '/pdv' },
  // ---- Infra ----
  { id: 'whatsapp', nome: 'WhatsApp Business', descricao: 'Mensagens para clientes, recebimento e status de entrega pela API oficial da Meta.', categoria: 'infra', icone: MessageCircle, meta: 'Cloud API • Meta' },
  { id: 'email-conta', nome: 'E-mail da empresa', descricao: 'Envio pela conta da própria empresa (SMTP) e leitura da caixa de entrada (IMAP).', categoria: 'infra', icone: Mail, meta: 'SMTP/IMAP • TLS' },
  { id: 'email', nome: 'E-mail Transacional', descricao: 'Resend: recuperação de senha e avisos de venda.', categoria: 'infra', icone: Mail, meta: 'RESEND_API_KEY • somente no backend', match: (i) => i.categoria === 'EMAIL_TRANSACIONAL' },
];

/**
 * 05/12 — a Central aparece em todos os planos (Focus NFe, Mercado Pago, Asaas, PIX e e-mail
 * valem no Essencial). Os cards abaixo dependem de um módulo que o plano pode não ter: no
 * Essencial sem o adicional, aparecem com cadeado e um atalho para a tela Assinatura.
 * Quem barra de verdade é o servidor (ROTAS_DO_MODULO em backend/src/modules/assinatura/planos.ts).
 */
const MODULO_DO_CARD: Record<string, { modulo: string; rotulo: string }> = {
  mercadolivre: { modulo: 'central-integracoes', rotulo: 'Adicional Canais' },
  shopee: { modulo: 'central-integracoes', rotulo: 'Adicional Canais' },
  woocommerce: { modulo: 'central-integracoes', rotulo: 'Adicional Canais' },
  shopify: { modulo: 'central-integracoes', rotulo: 'Adicional Canais' },
  nuvemshop: { modulo: 'central-integracoes', rotulo: 'Adicional Canais' },
  'melhor-envio': { modulo: 'central-integracoes', rotulo: 'Adicional Canais' },
  whatsapp: { modulo: 'central-integracoes', rotulo: 'Adicional Canais' },
  'google-maps': { modulo: 'central-integracoes', rotulo: 'Adicional Canais' },
  gemini: { modulo: 'ia', rotulo: 'Adicional IA' },
  ahgora: { modulo: 'rh', rotulo: 'Plano Completo' },
  solides: { modulo: 'rh', rotulo: 'Plano Completo' },
  pontotel: { modulo: 'ponto', rotulo: 'Plano Completo' },
};

const ESCOPOS: Escopo[] = [
  { id: 'produtos:leitura', rotulo: 'Produtos', descricao: 'Consultar catálogo, preços e códigos', icone: Package, modo: 'leitura' },
  { id: 'estoque:leitura', rotulo: 'Estoque', descricao: 'Consultar saldos por filial e produto', icone: Boxes, modo: 'leitura' },
  { id: 'vendas:leitura', rotulo: 'Vendas', descricao: 'Consultar vendas, itens e totais', icone: Receipt, modo: 'leitura' },
  { id: 'clientes:leitura', rotulo: 'Clientes', descricao: 'Consultar cadastro de clientes', icone: Users, modo: 'leitura' },
  { id: 'produtos:escrita', rotulo: 'Produtos', descricao: 'Criar e alterar produtos', icone: Package, modo: 'escrita' },
  { id: 'estoque:escrita', rotulo: 'Estoque', descricao: 'Movimentar entradas e saídas', icone: Boxes, modo: 'escrita' },
  { id: 'vendas:escrita', rotulo: 'Vendas', descricao: 'Registrar vendas pelo endpoint', icone: Receipt, modo: 'escrita' },
  { id: 'clientes:escrita', rotulo: 'Clientes', descricao: 'Criar e alterar clientes', icone: Users, modo: 'escrita' },
];

/** O backend valida com z.enum — hoje só leitura existe (api-publica.routes.ts). */
const ESCOPOS_ACEITOS = ESCOPOS.filter((e) => e.modo === 'leitura').map((e) => e.id);

/**
 * Exemplo de uso da API pública, copiável.
 *
 * Antes o botão "Ver endpoints" só mostrava um toast com uma frase solta
 * ("Authorization: Bearer <chave> em /api/v1/*"), sem listar o que existe. Os
 * quatro endpoints abaixo são os REAIS declarados em
 * `backend/src/modules/api-publica/api-publica.routes.ts`, cada um com o escopo
 * de leitura que o `apiKeyAuth` exige — copiar isto já produz uma chamada
 * correta.
 */
const EXEMPLO_API = [
  '# Autenticação: header Authorization com a chave criada nesta tela',
  'curl "<BASE_URL>/api/v1/produtos" \\',
  '  -H "Authorization: Bearer <SUA_CHAVE>"',
  '',
  '# Endpoints disponíveis (todos somente leitura, um escopo por chamada):',
  '#   GET /api/v1/produtos   -> escopo produtos:leitura  (nome, sku, precoVenda, unidade)',
  '#   GET /api/v1/estoque    -> escopo estoque:leitura   (por produto e filial)',
  '#   GET /api/v1/vendas     -> escopo vendas:leitura    (total, status, data; 100 mais recentes)',
  '#   GET /api/v1/clientes   -> escopo clientes:leitura  (nome, e-mail, telefone; ativos)',
].join('\n');

const EXPIRACOES = [
  { id: '30d', rotulo: '30 dias' },
  { id: '90d', rotulo: '90 dias' },
  { id: '1ano', rotulo: '1 ano' },
  { id: 'nunca', rotulo: 'Nunca' },
];

export default function CentralIntegracoes() {
  const router = useRouter();

  // ---- Dados reais da API ----
  const [integracoes, setIntegracoes] = useState<{ itens: ItemIntegracao[]; resumo: ResumoIntegracoes } | null>(null);
  const [agendamentoML, setAgendamentoML] = useState<AgendamentoML | null>(null);
  const [chaves, setChaves] = useState<ChaveApi[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // ---- Estado da UI ----
  const [filtro, setFiltro] = useState<FiltroAtivo>('todos');
  const [busca, setBusca] = useState('');
  const [escopos, setEscopos] = useState<string[]>([]);
  const [nomeChave, setNomeChave] = useState('');
  const [expiracao, setExpiracao] = useState('90d');
  const [ipWhitelist, setIpWhitelist] = useState('');
  const [chaveGerada, setChaveGerada] = useState<string | null>(null);
  const [copiado, setCopiado] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Trava os botões do card Mercado Livre durante a requisição em voo.
  const [acaoMl, setAcaoMl] = useState<'conectar' | 'testar' | 'desconectar' | null>(null);
  const [acaoShopee, setAcaoShopee] = useState<'conectar' | 'testar' | 'desconectar' | null>(null);
  const [lojasShopee, setLojasShopee] = useState<ShopeeConnection[]>([]);
  // Etapa 2 — modal "Dados da conta ML" (9 endpoints de consulta + PUT).
  const [mostrarDadosML, setMostrarDadosML] = useState(false);
  // Central de Integrações: catálogo + estados reais por provedor e a janela de configuração aberta.
  const [central, setCentral] = useState<Central | null>(null);
  const [modalProvedor, setModalProvedor] = useState<string | null>(null);
  const [testandoServidor, setTestandoServidor] = useState<string | null>(null);
  // Módulos do plano (null = sem restrição: Completo, Rede ou empresa sem plano).
  const [modulosPlano, setModulosPlano] = useState<string[] | null>(null);
  const foraDoPlano = useCallback(
    (vendorId: string) => {
      const req = MODULO_DO_CARD[vendorId];
      return !!(req && modulosPlano && !modulosPlano.includes(req.modulo));
    },
    [modulosPlano],
  );

  const load = useCallback(async () => {
    try {
      const [{ data: i }, { data: c }] = await Promise.all([
        api.get('/integracoes'),
        api.get('/api-publica/chaves'),
      ]);
      let modulos: string[] | null = null;
      try {
        const { data: acesso } = await api.get<{ modulos: string[] | null }>('/assinatura/acesso');
        modulos = Array.isArray(acesso?.modulos) ? acesso.modulos : null;
      } catch { modulos = null; }
      setModulosPlano(modulos);
      const canaisNoPlano = !modulos || modulos.includes('central-integracoes');
      let shopeeItems: ItemIntegracao[] = [];
      if (canaisNoPlano) try {
        const [{ data: connections }, { data: central }] = await Promise.all([
          api.get<{ lojas: ShopeeConnection[] }>('/integracoes/shopee'),
          api.get<ItemIntegracao[]>('/integracoes/shopee/central'),
        ]);
        setLojasShopee(Array.isArray(connections?.lojas) ? connections.lojas : []);
        shopeeItems = Array.isArray(central) ? central : [];
      } catch {
        setLojasShopee([]);
      } else setLojasShopee([]);
      try { setCentral(await centralApi.carregar()); } catch { setCentral(null); }
      const itens = [...(Array.isArray(i?.itens) ? i.itens : []), ...shopeeItems];
      setIntegracoes({
        ...i,
        itens,
        resumo: {
          conectadas: itens.filter((item) => item.status === 'CONECTADO').length,
          comErro: itens.filter((item) => item.status === 'ERRO').length,
          naoConfiguradas: itens.filter((item) => item.status === 'NAO_CONFIGURADO').length,
          total: itens.length,
        },
      });
      setChaves(Array.isArray(c) ? c : []);
      const ml = (i?.itens ?? []).some((item: ItemIntegracao) => item.categoria === 'MERCADO_LIVRE' && item.configurado);
      if (ml && canaisNoPlano) {
        try {
          const { data } = await api.get<AgendamentoML>('/integracoes/mercadolivre/sync/agendamento');
          setAgendamentoML(data);
        } catch {
          setAgendamentoML(null);
        }
      } else {
        setAgendamentoML(null);
      }
    } catch (err: any) {
      setError(err?.response?.data?.error || err?.message || 'Não foi possível carregar as integrações.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!getToken()) { router.replace('/'); return; }
    void load();
  }, [router, load]);

  // O estado automático é operacional: atualiza sem exigir que o usuário
  // recarregue a Central para perceber tarefas pausadas ou falhas recentes.
  useEffect(() => {
    if (!integracoes?.itens.some((item) => item.categoria === 'MERCADO_LIVRE' && item.configurado)) return;
    const atualizar = () => {
      void api.get<AgendamentoML>('/integracoes/mercadolivre/sync/agendamento')
        .then(({ data }) => setAgendamentoML(data))
        .catch(() => setAgendamentoML(null));
    };
    const timer = setInterval(atualizar, 30_000);
    return () => clearInterval(timer);
  }, [integracoes]);

  /**
   * Retorno do OAuth do Mercado Livre: o callback do backend redireciona o
   * browser para cá com ?ml=conectado|erro (&motivo=...). Trata o resultado,
   * exibe na tela e limpa a query para não reprocessar a cada render.
   */
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const shopee = params.get('shopee');
    if (shopee) {
      if (shopee === 'connected') {
        showToast('Loja Shopee autorizada e validada.');
        void load();
      } else {
        setError('Não foi possível concluir a autorização Shopee. Verifique as credenciais e tente novamente.');
      }
      params.delete('shopee');
      const query = params.toString();
      router.replace(query ? `/central-integracoes?${query}` : '/central-integracoes');
      return;
    }
    const ml = params.get('ml');
    if (!ml) return;
    if (ml === 'conectado') {
      showToast('Mercado Livre conectado com sucesso.');
      void load();
    } else {
      // O motivo vem do redirect do backend (que já limita o tamanho), mas
      // trafega por query string forjável: redige code/state/Bearer antes de
      // exibir, igual ao restante da tela.
      setError(redigirMensagemDeErro(params.get('motivo') ?? '') || 'Não foi possível concluir a conexão com o Mercado Livre.');
    }
    params.delete('ml');
    params.delete('motivo');
    const resto = params.toString();
    router.replace(resto ? `/central-integracoes?${resto}` : '/central-integracoes');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router]);

  // Limpa o timer do toast para não vazar timeout entre mensagens.
  useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);

  function showToast(mensagem: string) {
    setToast(mensagem);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3000);
  }

  async function copiar(texto: string, mensagem: string) {
    try {
      await navigator.clipboard.writeText(texto);
    } catch {
      // Navegador sem permissão de clipboard: o texto segue selecionável na tela.
      showToast('Não foi possível copiar automaticamente — selecione e copie manualmente.');
      return;
    }
    setCopiado(true);
    showToast(mensagem);
    setTimeout(() => setCopiado(false), 2000);
  }

  /**
   * Liga/desliga um escopo.
   *
   * A guarda no `id` é deliberada mesmo com o card já `disabled`: `escopos`
   * é estado, e estado pode vir de outra origem (um escopo de escrita já
   * marcado antes desta correção, um `localStorage` antigo, um teste). Sem
   * isto, o filtro do `criarChave` continuaria descartando a escolha em
   * silêncio — que é exatamente o defeito que estamos fechando.
   */
  function toggleEscopo(escopo: string) {
    if (!ESCOPOS_ACEITOS.includes(escopo)) return;
    setEscopos((prev) => (prev.includes(escopo) ? prev.filter((e) => e !== escopo) : [...prev, escopo]));
  }

  async function criarChave(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!nomeChave.trim()) { setError('Dê um nome para a chave — é como ela aparece na tabela.'); return; }

    // O backend só aceita escopos de leitura (z.enum em api-publica.routes.ts).
    //
    // O filtro não pode sumir com a escolha em silêncio: se houver algum escopo
    // de escrita marcado, avisa. Com o card agora desabilitado isso não deve
    // ocorrer pela UI, mas um estado antigo (navegador já aberto antes da
    // correção) ainda poderia chegar aqui — e o usuário precisa saber que a
    // chave foi criada com menos escopos do que ele viu marcados.
    const validos = escopos.filter((s) => ESCOPOS_ACEITOS.includes(s));
    const ignorados = escopos.filter((s) => !ESCOPOS_ACEITOS.includes(s));
    if (validos.length === 0) { setError('Selecione ao menos um escopo de leitura.'); return; }
    if (ignorados.length > 0) {
      setError(
        `Os escopos de escrita não estão disponíveis e não serão incluídos: ` +
          `${ignorados.join(', ')}. A chave será criada só com leitura.`
      );
      return;
    }

    try {
      const { data } = await api.post('/api-publica/chaves', { nome: nomeChave.trim(), escopos: validos });
      setChaveGerada(data.chave);
      setNomeChave(''); setEscopos([]); setIpWhitelist('');
      await load();
    } catch (err: any) {
      setError(err?.response?.data?.error || err?.message || 'Não foi possível criar a chave.');
    }
  }

  async function revogar(id: string) {
    setError(null);
    try {
      await api.post(`/api-publica/chaves/${id}/revogar`, {});
      showToast('Chave revogada.');
      await load();
    } catch (err: any) {
      setError(err?.response?.data?.error || err?.message || 'Não foi possível revogar a chave.');
    }
  }

  /* ===== Mercado Livre (OAuth real) ==================================== */

  /**
   * Vai para o backend iniciar o OAuth: o servidor grava `state` (nonce de uso
   * único com expiração) e devolve a authUrl oficial do Mercado Livre — o
   * navegador navega para lá e o ML nos devolve em GET /callback (público).
   */
  // Gemini e Resend ficam no servidor: o botão faz um teste REAL da chave (leitura oficial).
  async function testarServidor(vendorId: string) {
    const id = vendorId === 'email' ? 'email-transacional' : 'gemini';
    setTestandoServidor(vendorId);
    try {
      const { data } = await api.post<{ ok: boolean; mensagem: string }>(`/integracoes/servidor/${id}/testar`, {});
      showToast(data.mensagem);
      await load();
    } catch (err) {
      showToast(mensagemDeErroApi(err, 'Não foi possível testar.'));
    } finally {
      setTestandoServidor(null);
    }
  }

  async function conectarMercadoLivre() {
    setAcaoMl('conectar');
    setError(null);
    try {
      const { data } = await api.post<{ authUrl: string }>('/integracoes/mercadolivre/conectar', { nome: 'Mercado Livre' });
      if (!data?.authUrl) throw new Error('Resposta sem authUrl.');
      window.location.href = data.authUrl;
    } catch (e: any) {
      setAcaoMl(null);
      showToast(mensagemDeErroApi(e, 'Não foi possível iniciar a conexão.'));
    }
  }

  /** Testa o token gravado contra /users/me — sem rede externa não há sucesso. */
  async function testarMercadoLivre() {
    setAcaoMl('testar');
    setError(null);
    try {
      const { data } = await api.post('/integracoes/mercadolivre/testar', {});
      showToast(data?.conta
        ? `Conexão OK com a conta ${data.conta.accountName || data.conta.accountId}.`
        : 'Conexão com o Mercado Livre confirmada.');
      await load();
    } catch (e: any) {
      showToast(mensagemDeErroApi(e, 'Teste de conexão falhou.'));
      await load();
    } finally {
      setAcaoMl(null);
    }
  }

  /** Desvincula a conta: apaga tokens criptografados e registra auditoria. */
  async function desconectarMercadoLivre() {
    if (!confirm('Desvincular a conta do Mercado Livre? Os tokens serão apagados e a sincronização para imediatamente.')) return;
    setAcaoMl('desconectar');
    setError(null);
    try {
      await api.delete('/integracoes/mercadolivre');
      showToast('Conta do Mercado Livre desvinculada.');
      await load();
    } catch (e: any) {
      showToast(mensagemDeErroApi(e, 'Não foi possível desvincular.'));
    } finally {
      setAcaoMl(null);
    }
  }

  async function conectarShopee() {
    setAcaoShopee('conectar');
    setError(null);
    try {
      const { data } = await api.post<{ authUrl: string }>('/integracoes/shopee/conectar', {});
      if (!data?.authUrl) throw new Error('O servidor não retornou o endereço de autorização.');
      window.location.href = data.authUrl;
    } catch (e: any) {
      setAcaoShopee(null);
      showToast(mensagemDeErroApi(e, 'Não foi possível iniciar a autorização da Shopee.'));
    }
  }

  async function testarShopee() {
    const loja = lojasShopee.find((item) => item.status === 'CONECTADO');
    if (!loja) return;
    setAcaoShopee('testar');
    try {
      const { data } = await api.post(`/integracoes/shopee/${encodeURIComponent(loja.id)}/testar`, {});
      showToast(`Conexão Shopee confirmada${data?.shopName ? `: ${data.shopName}` : ''}.`);
      await load();
    } catch (e: any) {
      showToast(mensagemDeErroApi(e, 'O teste real de conexão Shopee falhou.'));
      await load();
    } finally {
      setAcaoShopee(null);
    }
  }

  async function desconectarShopee() {
    const loja = lojasShopee.find((item) => item.status === 'CONECTADO');
    if (!loja || !confirm(`Remover localmente a loja ${loja.shopName || loja.shopId}? Os tokens serão removidos do NEXUS; a revogação na Shopee não está disponível nesta etapa.`)) return;
    setAcaoShopee('desconectar');
    try {
      await api.delete(`/integracoes/shopee/${encodeURIComponent(loja.id)}`);
      showToast('Tokens locais removidos. A autorização externa pode continuar ativa na Shopee.');
      await load();
    } catch (e: any) {
      showToast(mensagemDeErroApi(e, 'Não foi possível remover a conexão local.'));
    } finally {
      setAcaoShopee(null);
    }
  }

  /** Junta o catálogo estático com o registro real que o backend devolveu. */
  const cards = useMemo(() => {
    const itens = integracoes?.itens ?? [];
    return VENDORS.map((v) => {
      const real = v.match ? itens.find(v.match) : undefined;
      // Provedores do catálogo da Central: o status vem do estado real calculado no backend.
      const estadoCentral = central?.estados.find((e) => e.provedor === v.id);
      return {
        vendor: v,
        provedor: central?.provedores.find((p) => p.id === v.id) ?? null,
        status: (estadoCentral?.status ?? real?.status ?? 'NAO_CONFIGURADO') as StatusIntegracao,
        contaCentral: estadoCentral?.conta ?? null,
        erroCentral: estadoCentral?.erro ?? null,
        configuradoAmbiente: real?.configuradoAmbiente,
        ultimaSincronizacao: real?.ultimaSincronizacao ?? null,
        qtdRegistros: real?.qtdRegistros ?? null,
        erros: real?.erros ?? null,
        nomeReal: real?.nome ?? null,
      };
    });
  }, [integracoes, central]);

  const cardsVisiveis = useMemo(() => {
    const termo = busca.trim().toLowerCase();
    return cards.filter(({ vendor }) => {
      if (filtro !== 'todos' && vendor.categoria !== filtro) return false;
      if (!termo) return true;
      return (
        vendor.nome.toLowerCase().includes(termo) ||
        vendor.descricao.toLowerCase().includes(termo) ||
        (vendor.meta ?? '').toLowerCase().includes(termo)
      );
    });
  }, [cards, filtro, busca]);

  const secoesVisiveis = SECOES.filter((s) => filtro === 'todos' || s.id === filtro);

  const statusDoCard = (id: string) => cards.find((c) => c.vendor.id === id)?.status ?? 'NAO_CONFIGURADO';
  const geminiConectado = statusDoCard('gemini') === 'CONECTADO';
  const emailConectado = statusDoCard('email') === 'CONECTADO';

  const acoes = useMemo(() => {
    const mapa = new Map<string, ItemIntegracao>();
    for (const i of integracoes?.itens ?? []) {
      if (i.ultimaSincronizacao) mapa.set(i.categoria, i);
    }
    return [...mapa.values()].sort(
      (a, b) => new Date(b.ultimaSincronizacao!).getTime() - new Date(a.ultimaSincronizacao!).getTime(),
    );
  }, [integracoes]);

  // Indicadores: estados da Central (marketplaces, financeiro, logística) + itens que vivem
  // fora dela (PDV, Ponto, IA, e-mail transacional). Saúde = conectadas ÷ (conectadas + com erro);
  // sem nenhuma integração em uso mostra "—" (nunca um percentual inventado).
  const resumo = useMemo(() => {
    const fora = (integracoes?.itens ?? []).filter((i) => i.categoria !== 'MERCADO_LIVRE' && i.categoria !== 'SHOPEE');
    const conectadas = (central?.resumo.conectadas ?? 0) + fora.filter((i) => i.status === 'CONECTADO').length;
    const comErro = (central?.resumo.comErro ?? 0) + fora.filter((i) => i.status === 'ERRO').length;
    const naoConfiguradas = (central?.resumo.naoConfiguradas ?? 0) + fora.filter((i) => i.status === 'NAO_CONFIGURADO' || i.status === 'CREDENCIAIS_SALVAS').length;
    return { conectadas, comErro, naoConfiguradas, saude: saudeDaCentral(conectadas, comErro) };
  }, [integracoes, central]);
  const saude = resumo.saude;

  const STATUS_LABEL: Record<StatusIntegracao, string> = ROTULO_STATUS;
  const cardModal = modalProvedor ? cards.find((c) => c.vendor.id === modalProvedor) : undefined;

  if (loading) {
    return (
      <div className="min-h-full bg-[var(--nx-canvas)] px-4 lg:px-8 py-6">
        <div className="h-3 w-40 rounded bg-[var(--nx-surface)] animate-pulse" />
        <div className="mt-4 h-8 w-80 max-w-full rounded bg-[var(--nx-surface)] animate-pulse" />
        <div className="mt-6 grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[0, 1, 2, 3].map((i) => <div key={i} className="h-28 rounded-[16px] bg-[var(--nx-surface)] border border-[var(--nx-border)] animate-pulse" />)}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-full bg-[var(--nx-canvas)] text-[var(--nx-ink)] antialiased">
      <div className="px-4 lg:px-8 py-6">
        {/* Breadcrumb */}
        <Link href="/" className="inline-flex items-center gap-1.5 text-[12px] text-[var(--nx-ink-3)] hover:text-[var(--nx-ink-2)] transition-colors">
          <ArrowLeft className="w-3.5 h-3.5" />
          Dashboard
        </Link>

        {/* Título */}
        <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-[24px] lg:text-[28px] font-bold tracking-tight text-[var(--nx-ink)]">
              Central de integrações
            </h1>
            <p className="mt-1.5 text-[13px] text-[var(--nx-ink-2)]">
              Um só lugar para vender, cobrar, enviar, bater ponto e expor o NEXUS — tudo com o status real de cada conexão.
            </p>
          </div>
          <div className="relative w-full sm:w-64">
            <input
              type="search"
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
              placeholder="Buscar integração…"
              aria-label="Buscar integração"
              className="w-full h-9 pl-9 pr-3 rounded-full bg-[var(--nx-surface)] border border-[var(--nx-border)] text-[12px] text-[var(--nx-ink)] placeholder:text-[var(--nx-ink-3)] focus:outline-none focus:border-[var(--nx-accent)] transition-colors"
            />
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--nx-ink-3)] pointer-events-none" />
          </div>
        </div>

        {error && (
          <p className="mt-4 rounded-[12px] border border-[color-mix(in_srgb,var(--nx-red)_30%,var(--nx-border))] bg-[color-mix(in_srgb,var(--nx-red)_10%,transparent)] px-4 py-2.5 text-[12px] text-[var(--nx-red)]">
            {error}
          </p>
        )}

        {/* KPIs — todos vindos de GET /integracoes (resumo real) */}
        <div className="mt-6 grid grid-cols-2 lg:grid-cols-4 gap-4">
          <KpiCard
            label="Conectadas"
            valor={String(resumo?.conectadas ?? 0)}
            icone={Wifi}
            cor="var(--nx-green)"
            pulso
          />
          <KpiCard label="Com erro" valor={String(resumo?.comErro ?? 0)} icone={AlertTriangle} cor="var(--nx-amber)" />
          <KpiCard label="Não configuradas" valor={String(resumo?.naoConfiguradas ?? 0)} icone={MinusCircle} cor="var(--nx-ink-3)" />
          <KpiCard label="Saúde" valor={saude === null ? '—' : `${saude}%`} icone={Percent} cor="var(--nx-accent)" sufixo="da central" />
        </div>

        {/* Filtros sticky */}
        <div className="sticky top-0 z-30 -mx-4 lg:-mx-8 mt-6 px-4 lg:px-8 py-3 bg-[color-mix(in_srgb,var(--nx-canvas)_90%,transparent)] backdrop-blur-md border-b border-[var(--nx-border)] flex flex-wrap gap-2">
          {FILTROS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFiltro(f.id)}
              aria-pressed={filtro === f.id}
              className={`h-8 px-4 rounded-full text-[12px] font-medium border transition-colors ${
                filtro === f.id
                  ? 'bg-[var(--nx-accent)] text-[var(--nx-ink)] border-[var(--nx-accent)]'
                  : 'bg-[var(--nx-surface)] border-[var(--nx-border)] text-[var(--nx-ink-2)] hover:border-[var(--nx-border-strong)] hover:text-[var(--nx-ink)]'
              }`}
            >
              {f.rotulo}
            </button>
          ))}
        </div>

        {/* Categorias */}
        {secoesVisiveis.map((secao) => {
          const daSecao = cardsVisiveis.filter((c) => c.vendor.categoria === secao.id);
          if (daSecao.length === 0) return null;
          return (
            <section key={secao.id} className="mt-8">
              <h2 className="text-[12px] font-bold tracking-[0.18em] text-[var(--nx-ink-2)] uppercase">
                <span className="text-[var(--nx-ink-3)]">[</span> {secao.titulo} <span className="text-[var(--nx-ink-3)]">]</span>
              </h2>
              <p className="mt-1.5 text-[13px] text-[var(--nx-ink-3)]">{secao.descricao}</p>

              {/* NEXUS AI (motor Gemini) conectada ganha o pill verde de destaque da spec. */}
              {secao.id === 'inteligencia' && geminiConectado && (
                <span className="mt-3 inline-flex items-center gap-2 rounded-full bg-[color-mix(in_srgb,var(--nx-green)_10%,transparent)] border border-[color-mix(in_srgb,var(--nx-green)_20%,var(--nx-border))] px-3 py-1.5 text-[11px] font-medium text-[var(--nx-green)]">
                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--nx-green)] animate-pulse" />
                  NEXUS AI CONECTADA
                </span>
              )}

              <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
                {daSecao.map(({ vendor, provedor, status, contaCentral, erroCentral, ultimaSincronizacao, nomeReal, configuradoAmbiente }) => {
                  const Icone = vendor.icone;
                  const bloqueado = foraDoPlano(vendor.id);
                  // Motivo real do erro (ex.: Google recusou a chave por falta de faturamento) no lugar de "sem sincronização".
                  const mostraErro = (status === 'ERRO' || status === 'EXPIRADO') && !!erroCentral;
                  const ehIa = vendor.id === 'gemini';
                  const corStatus =
                    status === 'CONECTADO' ? 'var(--nx-green)' : status === 'ERRO' || status === 'EXPIRADO' ? 'var(--nx-amber)' : 'var(--nx-ink-3)';
                  return (
                    <article
                      key={vendor.id}
                      className={`flex flex-col gap-3 rounded-[16px] bg-[var(--nx-surface)] border border-[var(--nx-border)] p-4 transition-colors hover:border-[var(--nx-border-strong)] ${ehIa ? 'sm:col-span-2' : ''}`}
                    >
                      <div className="flex items-start gap-3">
                        {ehIa ? (
                          <div className="h-14 w-14 shrink-0 rounded-[16px] bg-gradient-to-br from-[#8b5cf6] to-[#6d28d9] shadow-[0_8px_20px_rgba(124,58,237,0.35)] flex items-center justify-center">
                            <Icone className="w-7 h-7 text-white" />
                          </div>
                        ) : (
                          <div className="h-10 w-10 shrink-0 rounded-[12px] bg-[var(--nx-surface-2)] border border-[var(--nx-border)] flex items-center justify-center">
                            <Icone className="w-[18px] h-[18px] text-[var(--nx-ink-2)]" />
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <h3 className={`${ehIa ? 'text-[14px] tracking-[0.16em]' : 'text-[12px] tracking-[0.12em]'} font-bold uppercase text-[var(--nx-ink)]`}>
                              {vendor.nome}
                            </h3>
                            {vendor.badge && (
                              <span className="rounded bg-[var(--nx-surface-3)] px-1.5 py-0.5 text-[10px] font-mono text-[var(--nx-ink-2)]">
                                {vendor.badge}
                              </span>
                            )}
                            {bloqueado && (
                              <span className="inline-flex items-center gap-1 rounded bg-[color-mix(in_srgb,var(--nx-amber)_12%,transparent)] border border-[color-mix(in_srgb,var(--nx-amber)_30%,var(--nx-border))] px-1.5 py-0.5 text-[10px] font-medium text-[var(--nx-amber)]">
                                <Lock className="w-3 h-3" aria-hidden="true" />
                                {MODULO_DO_CARD[vendor.id].rotulo}
                              </span>
                            )}
                          </div>
                          <p className={`mt-1 ${ehIa ? 'text-[13px]' : 'text-[12px] line-clamp-2'} text-[var(--nx-ink-2)]`}>{vendor.descricao}</p>
                          {ehIa && (
                            <p className="mt-2 inline-flex items-start gap-2 rounded-[10px] border border-[color-mix(in_srgb,var(--nx-accent)_25%,var(--nx-border))] bg-[color-mix(in_srgb,var(--nx-accent)_7%,transparent)] px-2.5 py-1.5 text-[12px] text-[var(--nx-ink-2)]">
                              <Eye className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[var(--nx-accent)]" aria-hidden="true" />
                              <span><b className="text-[var(--nx-accent)]">NEXUS Vision</b> · Sua inteligência conectada. Seu negócio à frente. Decisões mais inteligentes, resultados extraordinários.</span>
                            </p>
                          )}
                        </div>
                        {/* Mercado Livre e Shopee: a janela de configuração (autorização, sincronização e histórico) abre pela engrenagem. */}
                        {(vendor.id === 'mercadolivre' || vendor.id === 'shopee') && !bloqueado && (
                          <button
                            type="button"
                            onClick={() => setModalProvedor(vendor.id)}
                            title="Configuração, sincronização e histórico"
                            aria-label={`Abrir configuração ${vendor.id === 'shopee' ? 'da Shopee' : 'do Mercado Livre'}`}
                            className="h-8 w-8 shrink-0 rounded-[10px] border border-[var(--nx-border)] text-[var(--nx-ink-2)] hover:border-[var(--nx-border-strong)] transition-colors inline-flex items-center justify-center"
                          >
                            <Settings2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>

                      {vendor.meta && (
                        <p className="text-[10px] font-mono text-[var(--nx-ink-3)] truncate">{vendor.meta}</p>
                      )}

                      <div className="mt-auto flex items-center justify-between gap-3 pt-1 border-t border-[color-mix(in_srgb,var(--nx-border)_60%,transparent)]">
                        <div className="min-w-0">
                          {ehIa ? (
                            // Selo da NEXUS AI: verde só com teste real aprovado nas últimas 24 h (status vem do servidor).
                            <span className="inline-flex items-center gap-2 text-[12px] font-bold" style={{ color: status === 'CONECTADO' ? 'var(--nx-green)' : status === 'ERRO' ? 'var(--nx-red)' : 'var(--nx-ink-3)' }}>
                              <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: status === 'CONECTADO' ? 'var(--nx-green)' : status === 'ERRO' ? 'var(--nx-red)' : 'var(--nx-ink-3)' }} />
                              {status === 'CONECTADO' ? 'ATIVO E CONFIGURADO' : status === 'ERRO' ? 'ERRO NA CONEXÃO' : status === 'CREDENCIAIS_SALVAS' ? 'CHAVE SALVA · TESTE PENDENTE' : STATUS_LABEL[status]}
                            </span>
                          ) : (
                          <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--nx-ink-2)]">
                            <span
                              className={`w-1.5 h-1.5 rounded-full shrink-0 ${status === 'CONECTADO' ? 'bg-[var(--nx-green)] animate-pulse' : ''}`}
                              style={status !== 'CONECTADO' ? { backgroundColor: corStatus } : undefined}
                            />
                            {STATUS_LABEL[status]}
                          </span>
                          )}
                          {!ehIa && <p
                            title={mostraErro ? erroCentral! : undefined}
                            className={`mt-1 text-[10px] ${mostraErro ? 'line-clamp-2' : 'truncate'} ${mostraErro || ((vendor.id === 'mercadolivre' || vendor.id === 'shopee' || vendor.id === 'pix') && configuradoAmbiente === false) ? 'text-[var(--nx-amber)]' : 'text-[var(--nx-ink-3)]'}`}
                          >
                            {bloqueado
                              ? 'não incluído no seu plano'
                              : mostraErro
                              ? erroCentral
                              : vendor.id === 'pix' && status !== 'CONECTADO'
                              ? configuradoAmbiente === false ? 'conecte o Asaas ou o Mercado Pago primeiro' : 'falta ligar a chave PIX em Configurações'
                              : ultimaSincronizacao
                              ? `sync ${formatDateTime(ultimaSincronizacao)}`
                              : status === 'CONECTADO'
                                ? `ativo${contaCentral ? ` • ${contaCentral}` : nomeReal ? ` • ${nomeReal}` : ''}`
                                : provedor?.pendencia && provedor.disponibilidade !== 'CREDENCIAIS'
                                  ? provedor.pendencia
                                : vendor.id === 'mercadolivre'
                                  ? configuradoAmbiente === false
                                    ? 'aguardando credenciais no servidor'
                                    : 'pronto para autorizar'
                                  : vendor.id === 'shopee'
                                    ? configuradoAmbiente === false ? 'aguardando credenciais do app no servidor' : 'pronto para autorizar uma loja'
                                    : 'sem sincronização'}
                          </p>}
                        </div>
                        {/*
                          Botão de ação — só aparece quando existe um CAMINHO
                          REAL para configurar aquele item.

                          Antes havia um botão "Conectar"/"Gerenciar" em TODOS os
                          cards que só disparava um toast ("Conectando OAuth…
                          fluxo em preparação") e nenhuma requisição. Isso é ação
                          decorativa: o usuário clicava e não acontecia nada.

                          Agora cada card aponta para a tela onde a integração é
                          de fato configurada e persistida no PostgreSQL:
                            • PDV        -> /pdv           (POST /pdv/integracoes)
                            • Ponto/RH   -> /rh            (POST /ponto/integracao)
                            • PIX        -> /configuracoes (PUT /api/v1/settings/pix)
                            • API/chaves -> /configuracoes (POST /api-publica/chaves)
                          E os itens sem backend (marketplaces, logistics, Open
                          AI/Claude, hardware serial) perdem o botão e mostram,
                          no lugar, que não há integração disponível — em vez de
                          fingir um fluxo de conexão.
                        */}
                        {/*
                          Mercado Livre: é o ÚNICO card de marketplace com
                          integração real — OAuth 2.0 gravado no backend
                          (POST /integracoes/mercadolivre/conectar devolve a
                          authUrl oficial; testar/desconectar batem em
                          endpoints autenticados com o token criptografado).
                        */}
                        {bloqueado ? (
                          <Link
                            href="/assinatura"
                            title="Este item não faz parte do seu plano. Veja os planos e adicionais na tela Assinatura."
                            className="h-8 px-3 shrink-0 rounded-[10px] border border-[color-mix(in_srgb,var(--nx-amber)_40%,var(--nx-border))] text-[var(--nx-amber)] text-[12px] font-medium hover:bg-[color-mix(in_srgb,var(--nx-amber)_10%,transparent)] transition-colors inline-flex items-center gap-1.5"
                          >
                            <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                            Ver planos
                          </Link>
                        ) : vendor.id === 'shopee' ? (
                          <div className="flex shrink-0 items-center gap-2">
                            <button
                              type="button"
                              onClick={conectarShopee}
                              disabled={acaoShopee !== null || loading || configuradoAmbiente === false}
                              title={configuradoAmbiente === false ? 'Configure as credenciais Shopee e aplique a migration no backend.' : 'Autorizar uma loja Shopee'}
                              className="h-8 px-3 rounded-[10px] bg-[var(--nx-accent)] text-[var(--nx-ink)] text-[12px] font-medium hover:bg-[var(--nx-accent-2)] transition-colors disabled:opacity-50 inline-flex items-center"
                            >
                              {acaoShopee === 'conectar' ? 'Abrindo…' : status === 'CONECTADO' ? 'Adicionar loja' : 'Conectar'}
                            </button>
                            <button
                              type="button"
                              onClick={testarShopee}
                              disabled={acaoShopee !== null || loading || !lojasShopee.some((item) => item.status === 'CONECTADO')}
                              title="Faz uma chamada real de leitura à API Shopee"
                              className="h-8 px-3 rounded-[10px] border border-[var(--nx-border)] text-[var(--nx-ink-2)] text-[12px] font-medium hover:border-[var(--nx-border-strong)] transition-colors disabled:opacity-40 inline-flex items-center"
                            >
                              {acaoShopee === 'testar' ? 'Testando…' : 'Testar'}
                            </button>
                            <button
                              type="button"
                              onClick={desconectarShopee}
                              disabled={acaoShopee !== null || loading || !lojasShopee.some((item) => item.status === 'CONECTADO')}
                              title="Remove os tokens locais; não revoga a autorização na Shopee"
                              className="h-8 px-3 rounded-[10px] border border-[var(--nx-border)] text-[var(--nx-ink-3)] text-[12px] font-medium hover:border-[color-mix(in_srgb,var(--nx-red)_40%,var(--nx-border))] hover:text-[var(--nx-red)] transition-colors disabled:opacity-40 inline-flex items-center"
                            >
                              {acaoShopee === 'desconectar' ? 'Removendo…' : 'Remover'}
                            </button>
                          </div>
                        ) : vendor.id === 'mercadolivre' ? (
                          <div className="flex shrink-0 items-center gap-2">
                            <button
                              type="button"
                              onClick={conectarMercadoLivre}
                              disabled={acaoMl !== null || loading || configuradoAmbiente === false}
                              title={configuradoAmbiente === false
                                ? 'Servidor sem credenciais oficiais do Mercado Livre — preencha MERCADOLIVRE_CLIENT_ID, MERCADOLIVRE_CLIENT_SECRET e MERCADOLIVRE_REDIRECT_URI no .env do backend (docs/MERCADO-LIVRE.md)'
                                : undefined}
                              className="h-8 px-3 rounded-[10px] bg-[var(--nx-accent)] text-[var(--nx-ink)] text-[12px] font-medium hover:bg-[var(--nx-accent-2)] transition-colors disabled:opacity-50 inline-flex items-center"
                            >
                              {acaoMl === 'conectar' ? 'Abrindo…' : status === 'CONECTADO' ? 'Reconectar' : 'Conectar'}
                            </button>
                            <button
                              type="button"
                              onClick={testarMercadoLivre}
                              disabled={acaoMl !== null || loading || status !== 'CONECTADO'}
                              title={status !== 'CONECTADO' ? 'Conecte a conta antes de testar' : 'Valida o token contra a API oficial'}
                              className="h-8 px-3 rounded-[10px] border border-[var(--nx-border)] text-[var(--nx-ink-2)] text-[12px] font-medium hover:border-[var(--nx-border-strong)] transition-colors disabled:opacity-40 inline-flex items-center"
                            >
                              {acaoMl === 'testar' ? 'Testando…' : 'Testar'}
                            </button>
                            <button
                              type="button"
                              onClick={desconectarMercadoLivre}
                              disabled={acaoMl !== null || loading || status !== 'CONECTADO'}
                              title="Desvincular a conta e apagar os tokens"
                              className="h-8 px-3 rounded-[10px] border border-[var(--nx-border)] text-[var(--nx-ink-3)] text-[12px] font-medium hover:border-[color-mix(in_srgb,var(--nx-red)_40%,var(--nx-border))] hover:text-[var(--nx-red)] transition-colors disabled:opacity-40 inline-flex items-center"
                            >
                              {acaoMl === 'desconectar' ? 'Saindo…' : 'Sair'}
                            </button>
                            {status === 'CONECTADO' && (
                              <button
                                type="button"
                                onClick={() => setMostrarDadosML(true)}
                                disabled={acaoMl !== null || loading}
                                title="Ver dados da conta no Mercado Livre"
                                aria-label="Ver dados da conta no Mercado Livre"
                                className="h-8 w-8 rounded-[10px] border border-[var(--nx-border)] text-[var(--nx-ink-2)] hover:border-[var(--nx-border-strong)] transition-colors disabled:opacity-40 inline-flex items-center justify-center"
                              >
                                <Eye className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        ) : (vendor.id === 'email' || vendor.id === 'gemini') && status !== 'NAO_CONFIGURADO' ? (
                          <button
                            type="button"
                            onClick={() => void testarServidor(vendor.id)}
                            disabled={testandoServidor !== null}
                            title="Testa a chave configurada no servidor com uma leitura real"
                            className="h-8 px-3 shrink-0 rounded-[10px] border border-[var(--nx-border)] text-[var(--nx-ink-2)] text-[12px] font-medium hover:border-[var(--nx-border-strong)] transition-colors disabled:opacity-40 inline-flex items-center"
                          >
                            {testandoServidor === vendor.id ? 'Testando…' : vendor.id === 'gemini' ? 'TESTAR CONEXÃO' : 'Testar'}
                          </button>
                        ) : provedor?.disponibilidade === 'CREDENCIAIS' ? (
                          <button
                            type="button"
                            onClick={() => setModalProvedor(vendor.id)}
                            className="h-8 px-3 shrink-0 rounded-[10px] bg-[var(--nx-accent)] text-[var(--nx-ink)] text-[12px] font-medium hover:bg-[var(--nx-accent-2)] transition-colors inline-flex items-center"
                          >
                            {status === 'CONECTADO' ? 'Gerenciar' : 'Configurar'}
                          </button>
                        ) : vendor.destino ? (
                          <Link
                            href={vendor.destino}
                            className="h-8 px-3 shrink-0 rounded-[10px] bg-[var(--nx-accent)] text-[var(--nx-ink)] text-[12px] font-medium hover:bg-[var(--nx-accent-2)] transition-colors inline-flex items-center"
                          >
                            {status === 'CONECTADO' ? 'Gerenciar' : 'Configurar'}
                          </Link>
                        ) : (
                          <span className="h-8 px-3 shrink-0 rounded-[10px] border border-[var(--nx-border)] text-[var(--nx-ink-3)] text-[11px] font-medium inline-flex items-center cursor-not-allowed" title={provedor?.pendencia ?? 'Sem integração disponível no NEXUS OS'}>
                            Indisponível
                          </span>
                        )}
                      </div>
                      {vendor.id === 'mercadolivre' && status === 'CONECTADO' && (
                        <div className="rounded-[10px] border border-[var(--nx-border)] bg-[var(--nx-surface-2)] px-3 py-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[10px] uppercase tracking-wider text-[var(--nx-ink-2)]">Sincronização automática</span>
                            <span className={`text-[10px] font-medium ${agendamentoML?.ativo ? 'text-[var(--nx-green)]' : 'text-[var(--nx-amber)]'}`}>
                              {agendamentoML?.ativo ? 'ATIVA' : 'SEM ESTADO'}
                            </span>
                          </div>
                          {agendamentoML ? (
                            <div className="mt-2 grid grid-cols-3 gap-2 text-[10px] text-[var(--nx-ink-2)]">
                              <span>Pedidos: {agendamentoML.periodos.pedidosMin} min</span>
                              <span>Estoque: {agendamentoML.periodos.estoqueMin} min</span>
                              <span>Produtos: {Math.round(agendamentoML.periodos.produtosMin / 60)} h</span>
                            </div>
                          ) : (
                            <p className="mt-1 text-[10px] text-[var(--nx-amber)]">Não foi possível consultar o estado do agendador.</p>
                          )}
                          {agendamentoML && (agendamentoML.resumo.pausadas > 0 || agendamentoML.resumo.comFalha > 0) && (
                            <p className="mt-1 text-[10px] text-[var(--nx-amber)]">
                              {agendamentoML.resumo.pausadas} tarefa(s) pausada(s), {agendamentoML.resumo.comFalha} com retentativas.
                            </p>
                          )}
                          {agendamentoML?.tarefas.map((tarefa) => (
                            <p key={tarefa.tipo} className="mt-1 truncate text-[10px] text-[var(--nx-ink-3)]" title={tarefa.ultimoErro?.motivo}>
                              {tarefa.tipo.replace('MERCADO_LIVRE_', '')}: {tarefa.status.toLowerCase()}
                              {tarefa.ultimoErro?.motivo ? ` · ${tarefa.ultimoErro.motivo}` : ''}
                            </p>
                          ))}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            </section>
          );
        })}

        {/* Bridge local (hardware) — só aparece com a categoria visível */}
        {filtro === 'todos' || filtro === 'hardware' ? (
          <div className="mt-4 rounded-[16px] bg-[var(--nx-surface)] border border-[var(--nx-border)] p-5 flex flex-wrap sm:flex-nowrap items-center gap-4">
            <div className="h-11 w-11 shrink-0 rounded-[12px] bg-[var(--nx-surface-2)] border border-[var(--nx-border)] flex items-center justify-center">
              <Server className="w-5 h-5 text-[var(--nx-accent-2)]" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="text-[14px] font-bold text-[var(--nx-ink)]">NEXUS Bridge</h3>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--nx-surface-2)] border border-[var(--nx-border)] px-2 py-0.5 text-[10px] font-mono text-[var(--nx-ink-2)]">
                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--nx-amber)]" />
                  requer instalação local
                </span>
              </div>
              <p className="mt-1 text-[12px] text-[var(--nx-ink-2)]">
                Agente que fala com balança, gaveta e coletores pela porta COM/USB serial do computador do caixa.
              </p>
            </div>
            <div className="sm:ml-auto flex items-center gap-2">
              {/* "Testar conexão" era um botão que só mostrava um toast fixo
                  ("Bridge não detectado…"), sem NENHUMA requisição: ele
                  affirmava um resultado que o navegador não podia saber.
                  Não existe endpoint de Bridge no backend, então o botão
                  mentia sobre uma verificação que não acontecia. Trocado por
                  uma informação verdadeira e útil: a balança/serial exige o
                  agente local instalado, que não é entregável pelo NEXUS. */}
              <span className="h-9 px-4 rounded-[10px] border border-[var(--nx-border)] bg-[var(--nx-surface-2)] text-[12px] text-[var(--nx-ink-3)] inline-flex items-center">
                Requer agente local instalado
              </span>
            </div>
          </div>
        ) : null}

        {/* API pública */}
        <section className="mt-8 rounded-[20px] bg-[var(--nx-surface)] border border-[var(--nx-border)] p-6">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[var(--nx-accent-2)]" />
            <h2 className="text-[16px] font-bold text-[var(--nx-ink)]">Nova chave de API pública</h2>
          </div>
          <p className="mt-1.5 text-[12px] text-[var(--nx-ink-2)]">
            Conecta seu ERP, e-commerce ou app ao NEXUS. A chave é gravada apenas como hash — o texto completo só existe na resposta.
          </p>

          <form onSubmit={criarChave} className="mt-5 space-y-5">
            <div>
              <label htmlFor="nome-chave" className="block text-[12px] font-medium text-[var(--nx-ink-2)] mb-2">{traduzir('nome', "Nome")}</label>
              <input
                id="nome-chave"
                value={nomeChave}
                onChange={(e) => setNomeChave(e.target.value)}
                placeholder="Ex.: Integração ERP contábil"
                className="w-full h-11 rounded-[12px] bg-[var(--nx-canvas)] border border-[var(--nx-border)] px-4 text-[13px] text-[var(--nx-ink)] placeholder:text-[var(--nx-ink-3)] focus:outline-none focus:border-[var(--nx-accent)] transition-colors"
              />
            </div>

            <div>
              <p className="text-[12px] font-medium text-[var(--nx-ink-2)] mb-2">Escopos</p>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                {ESCOPOS.map((esc) => {
                  const ativo = escopos.includes(esc.id);
                  const Icone = esc.icone;
                  const bloqueado = esc.modo === 'escrita';
                  return (
                    <button
                      key={esc.id}
                      type="button"
                      aria-pressed={ativo}
                      // BUG: o card dizia "Em breve — API hoje é somente
                      // leitura" mas NÃO estava desabilitado. O clique marcava
                      // o escopo (`aria-pressed`, borda roxa) e ele ficava
                      // selecionado na tela — e só sumia no `criarChave`, que
                      // filtra por ESCOPOS_ACEITOS sem avisar. Ou seja: o
                      // botão prometia não fazer nada, fazia, e a escolha era
                      // descartada na hora de criar a chave. O pior dos três
                      // desfechos num formulário que gera credencial de API.
                      disabled={bloqueado}
                      onClick={() => !bloqueado && toggleEscopo(esc.id)}
                      className={`text-left p-3 rounded-[12px] border transition-colors ${
                        ativo
                          ? 'bg-[color-mix(in_srgb,var(--nx-accent)_10%,transparent)] border-[color-mix(in_srgb,var(--nx-accent)_30%,var(--nx-border))]'
                          : bloqueado
                            ? 'bg-[var(--nx-canvas)] border-[var(--nx-border)] opacity-50 cursor-not-allowed'
                            : 'bg-[var(--nx-canvas)] border-[var(--nx-border)] hover:border-[var(--nx-border-strong)] cursor-pointer'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <Icone className="w-4 h-4 text-[var(--nx-ink-2)]" />
                        <span
                          className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${
                            esc.modo === 'escrita'
                              ? 'bg-[color-mix(in_srgb,var(--nx-amber)_10%,transparent)] text-[var(--nx-amber)]/80'
                              : 'bg-[color-mix(in_srgb,var(--nx-accent)_15%,transparent)] text-[var(--nx-accent-2)]'
                          }`}
                        >
                          {esc.modo}
                        </span>
                      </div>
                      <p className="mt-2 text-[12px] font-semibold text-[var(--nx-ink)]">{esc.rotulo}</p>
                      <p className="mt-0.5 text-[11px] text-[var(--nx-ink-3)] leading-snug">{esc.descricao}</p>
                      {bloqueado && (
                        <p className="mt-1.5 text-[10px] text-[var(--nx-amber)]">Em breve — API hoje é somente leitura</p>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <p className="text-[12px] font-medium text-[var(--nx-ink-2)] mb-2">
                Expiração{' '}
                <span className="text-[var(--nx-ink-3)] font-normal">(indisponível — a chave criada não expira)</span>
              </p>
              {/* CONTROLE DE SEGURANÇA QUE NÃO EXISTE — não pode ficar clicável.
                  Antes estes botões e o campo de IP Whitelist eram plenamente
                  interativos, mas NADA era enviado: `criarChave` mandava só
                  `{ nome, escopos }` e o schema do backend
                  (`POST /api-publica/chaves`) aceita apenas esses dois campos.
                  O modelo `ChaveApi` não tem `expiraEm` nem coluna de IP — não
                  há onde gravar.

                  Ou seja: quem escolhia "30 dias" recebia uma chave que NUNCA
                  expira, e quem preenchia o IP achava que ela só valia daquele
                  endereço — valia de qualquer IP do mundo. Controle de segurança
                  que parece existir e não existe é pior que controle ausente:
                  o gestor relaxa porque "já configurou".

                  O padrão honesto já existe nesta própria tela (escopos de
                  escrita, "Em breve"; Bridge, "Requer agente local"). Aqui os
                  controles seguem no mesmo lugar do formulário — sem redesign —
                  mas desabilitados e declarando o que acontece de verdade. */}
              <div className="flex flex-wrap gap-2">
                {EXPIRACOES.map((e) => (
                  <button
                    key={e.id}
                    type="button"
                    disabled
                    aria-disabled="true"
                    aria-pressed={expiracao === e.id}
                    title="Expiração automática ainda não existe: a chave segue válida até ser revogada."
                    className={`h-9 px-4 rounded-[10px] border text-[12px] font-medium transition-colors cursor-not-allowed opacity-50 ${
                      expiracao === e.id
                        ? 'bg-[var(--nx-accent)] text-[var(--nx-ink)] border-[var(--nx-accent)]'
                        : 'bg-[var(--nx-surface)] border-[var(--nx-border)] text-[var(--nx-ink-2)]'
                    }`}
                  >
                    {e.rotulo}
                  </button>
                ))}
              </div>
              <p className="mt-1.5 text-[10px] text-[var(--nx-amber)]">
                A chave só deixa de valer quando for revogada na tabela abaixo.
              </p>
            </div>

            <div>
              <label htmlFor="ip-whitelist" className="block text-[12px] font-medium text-[var(--nx-ink-2)] mb-2">
                IP Whitelist{' '}
                <span className="text-[var(--nx-ink-3)] font-normal">(indisponível — a chave não é restrita por IP)</span>
              </label>
              <input
                id="ip-whitelist"
                value={ipWhitelist}
                onChange={(e) => setIpWhitelist(e.target.value)}
                disabled
                aria-disabled="true"
                placeholder="Ex.: 200.150.10.0/24, 191.0.0.1"
                title="Restrição por IP ainda não existe: qualquer origem pode usar a chave."
                className="w-full h-11 rounded-[12px] bg-[var(--nx-canvas)] border border-[var(--nx-border)] px-4 text-[13px] text-[var(--nx-ink)] placeholder:text-[var(--nx-ink-3)] focus:outline-none focus:border-[var(--nx-accent)] transition-colors opacity-50 cursor-not-allowed"
              />
              <p className="mt-1.5 text-[10px] text-[var(--nx-amber)]">
                Qualquer endereço IP com a chave consegue chamar os endpoints de leitura.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="submit"
                className="h-11 px-6 rounded-[12px] bg-[var(--nx-accent)] hover:bg-[var(--nx-accent-2)] text-[var(--nx-ink)] font-semibold text-[13px] inline-flex items-center gap-2 transition-colors"
              >
                <KeyRound className="w-4 h-4" />
                Gerar chave
              </button>
              <p className="text-[11px] text-[var(--nx-ink-3)]">
                Expiração e whitelist ficam como referência — o backend de hoje só persiste nome e escopos.
              </p>
            </div>
          </form>

          {/* Tabela de chaves reais (GET /api-publica/chaves) */}
          <div className="mt-8">
            <h3 className="text-[14px] font-bold text-[var(--nx-ink)]">Chaves existentes</h3>
            {chaves.length === 0 ? (
              <p className="mt-3 text-[13px] text-[var(--nx-ink-3)]">Nenhuma chave criada ainda.</p>
            ) : (
              <div className="mt-3 overflow-x-auto rounded-[12px] border border-[var(--nx-border)]">
                <table className="w-full min-w-[760px] border-collapse">
                  <thead className="bg-[var(--nx-surface-2)]">
                    <tr className="border-b border-[var(--nx-border)]">
                      {['Nome', 'Escopos', 'Criada em', 'Último uso', 'Status', 'Ações'].map((t) => (
                        <th
                          key={t}
                          className="px-5 py-3 text-left text-[10px] uppercase tracking-[0.14em] text-[var(--nx-ink-3)] font-semibold"
                        >
                          {t}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--nx-border)]/60">
                    {chaves.map((c) => {
                      const ativa = c.status === 'ATIVA';
                      return (
                        <tr key={c.id} className="transition-colors hover:bg-[color-mix(in_srgb,var(--nx-surface-2)_60%,transparent)]">
                          <td className="px-5 py-3.5 text-[12px] font-medium text-[var(--nx-ink)]">
                            {c.nome}
                            <span className="block mt-0.5 font-mono text-[11px] text-[var(--nx-ink-3)]">{c.prefixo}•••</span>
                          </td>
                          <td className="px-5 py-3.5">
                            <div className="flex flex-wrap gap-1">
                              {c.escopos.map((e) => (
                                <span
                                  key={e}
                                  className="font-mono text-[10px] px-2 py-1 rounded-full bg-[var(--nx-surface-3)] border border-[var(--nx-border-strong)] text-[var(--nx-ink-2)]"
                                >
                                  {e}
                                </span>
                              ))}
                            </div>
                          </td>
                          <td className="px-5 py-3.5 text-[12px] text-[var(--nx-ink-2)] whitespace-nowrap">
                            {formatDateTime(c.createdAt)}
                          </td>
                          <td className="px-5 py-3.5 text-[12px] text-[var(--nx-ink-2)] whitespace-nowrap">
                            {c.ultimoUso ? formatDateTime(c.ultimoUso) : 'nunca'}
                          </td>
                          <td className="px-5 py-3.5">
                            <span
                              className={`text-[10px] font-medium px-2 py-1 rounded-full border ${
                                ativa
                                  ? 'bg-[color-mix(in_srgb,var(--nx-green)_10%,transparent)] border-[color-mix(in_srgb,var(--nx-green)_20%,var(--nx-border))] text-[var(--nx-green)]'
                                  : 'bg-[var(--nx-surface-3)] border-[var(--nx-border)] text-[var(--nx-ink-2)]'
                              }`}
                            >
                              {ativa ? 'Ativa' : 'Revogada'}
                            </span>
                          </td>
                          <td className="px-5 py-3.5">
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => copiar(c.prefixo, `Prefixo ${c.prefixo} copiado.`)}
                                title="Copiar prefixo"
                                aria-label={`Copiar prefixo da chave ${c.nome}`}
                                className="h-8 w-8 rounded-[10px] border border-[var(--nx-border)] bg-[var(--nx-surface-2)] flex items-center justify-center hover:border-[var(--nx-border-strong)] transition-colors"
                              >
                                <Copy className="w-3.5 h-3.5 text-[var(--nx-ink-2)]" />
                              </button>
                              {ativa && (
                                <button
                                  type="button"
                                  onClick={() => revogar(c.id)}
                                  title="Revogar chave"
                                  aria-label={`Revogar chave ${c.nome}`}
                                  className="h-8 w-8 rounded-[10px] border border-[var(--nx-border)] bg-[var(--nx-surface-2)] flex items-center justify-center hover:border-[color-mix(in_srgb,var(--nx-red)_40%,var(--nx-border))] transition-colors"
                                >
                                  <Trash2 className="w-3.5 h-3.5 text-[var(--nx-ink-2)]" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>

        {/* Infra: e-mail real + webhooks + trilha de eventos reais */}
        {(filtro === 'todos' || filtro === 'infra') && (
          <section className="mt-8 grid grid-cols-1 lg:grid-cols-2 gap-4">
            <article className="rounded-[16px] bg-[var(--nx-surface)] border border-[var(--nx-border)] p-4 flex flex-col gap-3">
              <div className="flex items-start gap-3">
                <div className="h-10 w-10 shrink-0 rounded-[12px] bg-[var(--nx-surface-2)] border border-[var(--nx-border)] flex items-center justify-center">
                  <Webhook className="w-[18px] h-[18px] text-[var(--nx-ink-2)]" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-[12px] font-bold uppercase tracking-[0.12em] text-[var(--nx-ink)]">Webhooks</h3>
                  <p className="mt-1 text-[12px] text-[var(--nx-ink-2)]">
                    URL que o NEXUS chama quando um evento acontece. Cada envio fica registrado com tentativa e resposta.
                  </p>
                </div>
              </div>
              <div className="mt-auto flex items-center justify-between gap-3 pt-2 border-t border-[color-mix(in_srgb,var(--nx-border)_60%,transparent)]">
                <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--nx-ink-3)]">
                  <span className={`w-1.5 h-1.5 rounded-full ${emailConectado ? 'bg-[var(--nx-green)]' : 'bg-[var(--nx-ink-3)]'}`} />
                  {emailConectado ? 'E-mail ativo' : 'E-mail não configurado'}
                </span>
                <Link
                  href="/configuracoes"
                  className="h-8 px-3 rounded-[10px] border border-[var(--nx-border)] text-[12px] text-[var(--nx-ink-2)] inline-flex items-center hover:border-[var(--nx-border-strong)] transition-colors"
                >
                  Configurar
                </Link>
              </div>
            </article>

            <article className="rounded-[16px] bg-[var(--nx-surface)] border border-[var(--nx-border)] p-4">
              <h3 className="text-[12px] font-bold uppercase tracking-[0.12em] text-[var(--nx-ink)]">Últimos eventos</h3>
              {acoes.length === 0 ? (
                <p className="mt-3 text-[12px] text-[var(--nx-ink-3)]">Nenhuma sincronização registrada ainda.</p>
              ) : (
                <ul className="mt-3 ml-1 pl-5 space-y-4 border-l border-[var(--nx-border)]">
                  {acoes.map((a) => (
                    <li key={`${a.categoria}-${a.nome}`} className="relative">
                      <span
                        className={`absolute -left-[26px] top-1.5 w-2 h-2 rounded-full border-2 border-[var(--nx-surface)] ${
                          a.status === 'ERRO' ? 'bg-[var(--nx-amber)]' : 'bg-[var(--nx-green)]'
                        }`}
                      />
                      <p className="text-[11px] text-[var(--nx-ink-3)]">{formatDateTime(a.ultimaSincronizacao)}</p>
                      <p className="text-[12px] text-[var(--nx-ink)]">
                        {a.nome} — {a.status === 'ERRO' ? 'falha na sincronização' : 'sincronizado'}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </article>
          </section>
        )}
      </div>

      {/* Modal da chave recém-gerada (a única vez que ela aparece em texto puro) */}
      {chaveGerada && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/70 backdrop-blur-[6px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="modal-chave-titulo"
        >
          <div className="w-full max-w-md rounded-[20px] border border-[var(--nx-border)] bg-[var(--nx-surface)] shadow-[var(--nx-shadow-pop)] p-6">
            <div className="flex items-start gap-3">
              <div className="h-10 w-10 shrink-0 rounded-[12px] bg-[color-mix(in_srgb,var(--nx-green)_10%,transparent)] flex items-center justify-center">
                <ShieldCheck className="w-5 h-5 text-[var(--nx-green)]" />
              </div>
              <div className="min-w-0">
                <h3 id="modal-chave-titulo" className="text-[14px] font-bold text-[var(--nx-ink)]">
                  Chave gerada com sucesso
                </h3>
                <p className="mt-1 text-[12px] text-[var(--nx-ink-2)]">
                  Esta é a única vez que a chave aparece por completo. O NEXUS guarda apenas o hash.
                </p>
              </div>
            </div>

            <div className="mt-4 flex items-start gap-2 rounded-[12px] bg-[var(--nx-canvas)] border border-[var(--nx-border)] p-3.5">
              <code className="font-mono text-[12px] text-[var(--nx-ink)] break-all select-all">{chaveGerada}</code>
            </div>

            <div className="mt-3 flex items-start gap-2 rounded-[12px] bg-[color-mix(in_srgb,var(--nx-amber)_10%,transparent)] border border-[color-mix(in_srgb,var(--nx-amber)_20%,var(--nx-border))] px-3 py-2.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[var(--nx-amber)]" />
              <p className="text-[11px] leading-snug text-[var(--nx-amber)]">
                Copie e guarde em local seguro agora. Se perder, revogue a chave e gere outra — não há como recuperá-la.
              </p>
            </div>

            <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => copiar(chaveGerada, 'Chave copiada para a área de transferência.')}
                className="h-9 px-3.5 rounded-[10px] bg-[var(--nx-accent)] text-[var(--nx-ink)] font-semibold text-[12px] inline-flex items-center gap-2 transition-opacity hover:opacity-90"
              >
                {copiado ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copiado ? 'Copiado' : 'Copiar'}
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    copiar(
                      EXEMPLO_API,
                      'Exemplo de uso copiado. Autentique com Authorization: Bearer <chave> e um escopo de leitura por chamada.',
                    )
                  }
                  className="h-10 px-4 rounded-[12px] bg-[var(--nx-surface-2)] border border-[var(--nx-border)] text-[12px] text-[var(--nx-ink-2)] inline-flex items-center gap-2 hover:border-[var(--nx-border-strong)] transition-colors"
                >
                  <FileCode2 className="w-3.5 h-3.5" />
                  Copiar exemplo de uso
                </button>
                <button
                  type="button"
                  onClick={() => { setChaveGerada(null); setCopiado(false); }}
                  className="h-10 px-5 rounded-[12px] bg-[var(--nx-accent)] text-[var(--nx-ink)] text-[12px] font-semibold transition-opacity hover:opacity-90"
                >{traduzir('fechar', "Fechar")}</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Etapa 2 — modal "Dados da conta ML" (9 endpoints + PUT). */}
      {cardModal?.provedor && (
        <ConfigIntegracaoModal
          provedor={cardModal.provedor}
          descricao={cardModal.vendor.descricao}
          icone={cardModal.vendor.icone}
          onClose={() => setModalProvedor(null)}
          onAlterado={() => void load()}
          oauth={cardModal.vendor.id === 'mercadolivre'
            ? {
                autorizar: conectarMercadoLivre, testar: testarMercadoLivre, desconectar: desconectarMercadoLivre,
                prontoServidor: cardModal.configuradoAmbiente !== false, ocupado: acaoMl !== null,
                sincronizacao: agendamentoML ? (
                  <div className="space-y-1.5 text-[13px] text-[var(--nx-ink-2)]">
                    <p>Sincronização automática: {agendamentoML.ativo ? 'ativa' : 'sem estado'}.</p>
                    <p>Pedidos a cada {agendamentoML.periodos.pedidosMin} min · estoque a cada {agendamentoML.periodos.estoqueMin} min · produtos a cada {Math.round(agendamentoML.periodos.produtosMin / 60)} h.</p>
                    {agendamentoML.tarefas.map((t) => <p key={t.tipo} className="text-[12px] text-[var(--nx-ink-3)]">{t.tipo.replace('MERCADO_LIVRE_', '')}: {t.status.toLowerCase()}{t.ultimoErro?.motivo ? ` · ${t.ultimoErro.motivo}` : ''}</p>)}
                  </div>
                ) : undefined,
              }
            : cardModal.vendor.id === 'shopee'
              ? {
                  autorizar: conectarShopee, testar: testarShopee, desconectar: desconectarShopee,
                  prontoServidor: cardModal.configuradoAmbiente !== false, ocupado: acaoShopee !== null,
                  sincronizacao: <p className="text-[13px] text-[var(--nx-ink-2)]">O status dos pedidos das lojas conectadas é acompanhado automaticamente. Lojas: {lojasShopee.length}.</p>,
                }
              : undefined}
        />
      )}

      {mostrarDadosML && (
        <MercadoLivreDadosModal onClose={() => setMostrarDadosML(false)} />
      )}

      {/* Toast */}
      {toast && (
        <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[110] flex items-center gap-2 rounded-full bg-[var(--nx-surface)] border border-[var(--nx-border)] px-4 py-2.5 shadow-[var(--nx-shadow-pop)]">
          <span className="w-1.5 h-1.5 rounded-full bg-[var(--nx-accent)] animate-pulse" />
          <span className="text-[12px] text-[var(--nx-ink)] whitespace-nowrap">{toast}</span>
        </div>
      )}
    </div>
  );
}

/** Card de KPI da central — ícone, valor grande e label em caixa alta. */
function KpiCard({
  label,
  valor,
  icone: Icone,
  cor,
  pulso,
  sufixo,
}: {
  label: string;
  valor: string;
  icone: typeof Percent;
  cor: string;
  pulso?: boolean;
  sufixo?: string;
}) {
  return (
    <div className="rounded-[16px] bg-[var(--nx-surface)] border border-[var(--nx-border)] p-4 flex items-start gap-3 transition-colors hover:border-[var(--nx-border-strong)]">
      <div className="h-9 w-9 shrink-0 rounded-[10px] bg-[var(--nx-surface-2)] border border-[var(--nx-border)] flex items-center justify-center">
        <Icone className="w-4 h-4" style={{ color: cor }} />
      </div>
      <div className="min-w-0">
        <p className="flex items-center gap-1.5 text-[11px] uppercase tracking-[0.14em] text-[var(--nx-ink-3)] font-semibold">
          {pulso && <span className="w-1.5 h-1.5 rounded-full bg-[var(--nx-green)] animate-pulse" />}
          {label}
        </p>
        <p className="mt-1.5 text-[24px] font-bold leading-none text-[var(--nx-ink)]">
          {valor}
          {sufixo && <span className="ml-1.5 text-[11px] font-normal text-[var(--nx-ink-3)]">{sufixo}</span>}
        </p>
      </div>
    </div>
  );
}


