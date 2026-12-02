/**
 * NEXUS CLUB — cliente HTTP do consumidor.
 *
 * Sessão SEPARADA da sessão de funcionário: o crachá do cliente fica em `nexus_club_token`
 * (nunca em `nexus_token`) e não cria o cookie `nexus_auth` do painel. Assim o painel da
 * empresa nunca enxerga o cliente como logado, e o servidor recusa o crachá de um lado no outro.
 */
import { getApiBaseUrl } from '@/lib/api';

const CHAVE_TOKEN = 'nexus_club_token';
const CHAVE_CONTA = 'nexus_club_conta';

export interface TermoResumo { id: string; tipo: 'TERMOS_USO' | 'POLITICA_PRIVACIDADE' | string; versao: number; publicadoEm?: string }
export interface Termo extends TermoResumo { texto: string }
export interface ContaResumo { id: string; nome: string; email: string }
export interface Eu {
  id: string; nome: string; email: string; cpf: string | null; celular: string | null; whatsapp: string | null;
  nascimento: string | null; status: string; criadaEm: string; termosPendentes: TermoResumo[];
}

export class ErroClube extends Error {
  constructor(public status: number, mensagem: string, public dados: any = {}) { super(mensagem); }
  get codigo(): string | undefined { return this.dados?.codigo; }
}

function lerLocal(chave: string): string | null {
  if (typeof window === 'undefined') return null;
  try { return localStorage.getItem(chave); } catch { return null; }
}

export function tokenClube(): string | null {
  const t = lerLocal(CHAVE_TOKEN);
  return t && t !== 'undefined' && t !== 'null' ? t : null;
}

export function contaClube(): ContaResumo | null {
  try { return JSON.parse(lerLocal(CHAVE_CONTA) || 'null'); } catch { return null; }
}

export function salvarSessaoClube(token: string, conta?: ContaResumo) {
  try {
    localStorage.setItem(CHAVE_TOKEN, token);
    if (conta) localStorage.setItem(CHAVE_CONTA, JSON.stringify(conta));
  } catch { /* navegador sem armazenamento: a sessão dura só esta página */ }
}

export function limparSessaoClube() {
  try { localStorage.removeItem(CHAVE_TOKEN); localStorage.removeItem(CHAVE_CONTA); localStorage.removeItem('nexus_club_clube_atual'); } catch { /* sem armazenamento */ }
}

async function pedir<T>(metodo: string, caminho: string, corpo?: unknown, autenticado = false): Promise<T> {
  const token = autenticado ? tokenClube() : null;
  if (autenticado && !token) throw new ErroClube(401, 'Entre na sua conta do NEXUS CLUB.');
  const res = await fetch(`${getApiBaseUrl()}${caminho}`, {
    method: metodo,
    headers: { ...(corpo !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: corpo !== undefined ? JSON.stringify(corpo) : undefined,
    cache: 'no-store',
  });
  const texto = await res.text();
  let dados: any = {};
  try { dados = texto ? JSON.parse(texto) : {}; } catch { dados = { error: texto }; }
  if (!res.ok) {
    if (res.status === 401 && autenticado) limparSessaoClube();
    throw new ErroClube(res.status, dados?.error || dados?.message || `Erro ${res.status}`, dados);
  }
  return dados as T;
}

export const clubApi = {
  status: () => pedir<{ habilitado: boolean }>('GET', '/club/status'),
  termosVigentes: () => pedir<{ termos: Termo[]; completos: boolean }>('GET', '/club/termos/vigentes'),
  cadastro: (d: { nome: string; email: string; cpf: string; senha: string; celular?: string; whatsapp?: string; aceites: string[] }) =>
    pedir<{ message: string }>('POST', '/club/auth/cadastro', d),
  verificarEmail: (token: string) => pedir<{ ok: true }>('POST', '/club/auth/verificar-email', { token }),
  reenviarVerificacao: (email: string) => pedir<{ message: string }>('POST', '/club/auth/reenviar-verificacao', { email }),
  login: (login: string, senha: string) =>
    pedir<{ token: string; expiraEm: string; consumidor: ContaResumo; termosPendentes: TermoResumo[] }>('POST', '/club/auth/login', { login, senha }),
  logout: () => pedir<{ ok: true }>('POST', '/club/auth/logout', undefined, true),
  recuperarSenha: (email: string) => pedir<{ message: string }>('POST', '/club/auth/recuperar-senha', { email }),
  redefinirSenha: (token: string, novaSenha: string) => pedir<{ ok: true }>('POST', '/club/auth/redefinir-senha', { token, novaSenha }),
  eu: () => pedir<Eu>('GET', '/club/eu', undefined, true),
  atualizarEu: (d: { nome?: string; celular?: string | null; whatsapp?: string | null }) => pedir<Partial<Eu>>('PUT', '/club/eu', d, true),
  trocarSenha: (senhaAtual: string, novaSenha: string) => pedir<{ token: string }>('POST', '/club/eu/senha', { senhaAtual, novaSenha }, true),
  aceitarTermos: (aceites: string[]) => pedir<{ ok: true }>('POST', '/club/termos/aceitar', { aceites }, true),
  // Fase 5 — área do cliente
  lojas: (busca = '') => pedir<Array<ClubeResumo & { participo: boolean }>>('GET', `/club/lojas${busca ? `?busca=${encodeURIComponent(busca)}` : ''}`, undefined, true),
  clubes: () => pedir<Array<ClubeResumo & { status: StatusMembro; entrouEm: string }>>('GET', '/club/clubes', undefined, true),
  entrar: (clube: string) => pedir<{ status: StatusMembro }>('POST', `/club/clubes/${clube}/entrar`, {}, true),
  sair: (clube: string) => pedir<{ ok: true }>('POST', `/club/clubes/${clube}/sair`, {}, true),
  clube: (clube: string) => pedir<DetalheClube>('GET', `/club/clubes/${clube}`, undefined, true),
  consentir: (clube: string, canal: Canal, autorizar: boolean, termoVersaoId?: string) =>
    pedir<{ canal: Canal; autorizado: boolean; atualizadoEm: string }>('PUT', `/club/clubes/${clube}/consentimentos/${canal}`, { autorizar, termoVersaoId }, true),
  historico: (clube: string) => pedir<Array<{ id: string; canal: Canal; acao: 'CONCEDIDO' | 'REVOGADO'; origem: string; data: string; versaoTexto: number | null }>>('GET', `/club/clubes/${clube}/consentimentos/historico`, undefined, true),
  compras: (clube: string) => pedir<Array<{ id: string; data: string; total: number; desconto: number; itens: number }>>('GET', `/club/clubes/${clube}/compras`, undefined, true),
  promocoes: (clube: string) => pedir<PromocaoVitrine[]>('GET', `/club/clubes/${clube}/promocoes`, undefined, true),
  // Fase 4 · 5c — carteirinha com QR Code (o código troca a cada 24 h).
  carteirinha: (clube: string) => pedir<{ codigo: string; validoAte: string; qrCodeBase64: string }>('GET', `/club/clubes/${clube}/carteirinha`, undefined, true),
  // Fase 4 · plano 4 — loja do clube: catálogo e pedidos (o preço é sempre calculado pelo servidor).
  loja: (clube: string) => pedir<InfoLoja>('GET', `/club/clubes/${clube}/loja`, undefined, true),
  catalogo: (clube: string, filialId?: string) => pedir<{ ativa: boolean; filialId: string | null; produtos: ProdutoLoja[] }>('GET', `/club/clubes/${clube}/catalogo${filialId ? `?filialId=${encodeURIComponent(filialId)}` : ''}`, undefined, true),
  taxaEntrega: (clube: string, endereco: EnderecoEntrega) => pedir<TaxaEntregaLoja>('POST', `/club/clubes/${clube}/entrega/taxa`, { endereco }, true),
  pedir: (clube: string, d: NovoPedidoLoja) => pedir<{ pedido: PedidoLoja; pix: PixPedido | null }>('POST', `/club/clubes/${clube}/pedidos`, d, true),
  pedidos: (clube: string) => pedir<{ pedidos: PedidoLoja[] }>('GET', `/club/clubes/${clube}/pedidos`, undefined, true),
  pedido: (clube: string, id: string) => pedir<{ pedido: PedidoLoja; pix: PixPedido | null }>('GET', `/club/clubes/${clube}/pedidos/${id}`, undefined, true),
  pixPedido: (clube: string, id: string, novo = false) => pedir<{ pedido: PedidoLoja; pix: PixPedido | null }>('POST', `/club/clubes/${clube}/pedidos/${id}/pix`, { novo }, true),
  cancelarPedido: (clube: string, id: string) => pedir<{ ok: true }>('POST', `/club/clubes/${clube}/pedidos/${id}/cancelar`, {}, true),
  exportar: () => pedir<Record<string, unknown>>('GET', '/club/eu/exportar', undefined, true),
  encerrar: (senha: string) => pedir<{ ok: true }>('POST', '/club/eu/encerrar', { senha, confirmo: true }, true),
};

export interface PromocaoVitrine {
  id: string; tipo: 'TODOS' | 'MEMBROS'; titulo: string | null; descricao: string | null;
  produto: { nome: string; unidade: string; foto: string | null; /** Foto criada por IA: mostrar "imagem ilustrativa". */ ilustrativa?: boolean };
  de: number; por: number; desconto: number; fim: string; limitePorCliente: number | null; filiais: string[] | null;
}
export interface InfoLoja {
  ativa: boolean; pix: boolean; reservaHoras: number;
  retirada: { ativa: boolean; lojas: Array<{ id: string; nome: string; cidade: string | null }> };
  entrega: {
    ativa: boolean; bairros: Array<{ bairro: string; taxa: number }>; taxaPadrao: number | null; filialId: string | null;
    /** DISTANCIA: a taxa vem do servidor (km pela rua da loja até o endereço). */
    modo?: 'BAIRRO' | 'DISTANCIA'; distancia?: { fixa: number; porKm: number; raioMaxKm: number | null } | null; cidade?: string | null;
  };
}
export interface TaxaEntregaLoja { taxa: number; distanciaKm: number | null; modo: 'BAIRRO' | 'DISTANCIA'; aviso: string | null }
export interface ProdutoLoja { id: string; nome: string; unidade: string; descricao: string | null; imagem: string | null; categoria: string | null; fracionado: boolean; preco: number; precoFinal: number; precoDoClube: boolean; disponivel: boolean }
export interface EnderecoEntrega { logradouro: string; numero: string; complemento?: string; bairro: string; cidade?: string; referencia?: string }
export interface NovoPedidoLoja {
  modalidade: 'RETIRADA' | 'ENTREGA'; filialId?: string; pagamento: 'PIX' | 'DINHEIRO'; trocoPara?: number | null;
  endereco?: EnderecoEntrega | null; telefone?: string | null; observacao?: string | null; itens: Array<{ produtoId: string; quantidade: number }>;
}
export interface PedidoLoja {
  id: string; numero: number; status: string; statusRotulo: string; modalidade: 'RETIRADA' | 'ENTREGA'; pagamento: 'PIX' | 'DINHEIRO'; pago: boolean;
  filial: string | null; subtotal: number; desconto: number; taxaEntrega: number; distanciaKm?: number | null; total: number; trocoPara: number | null;
  endereco: EnderecoEntrega | null; observacao: string | null; reservaAte: string; criadoEm: string; canceladoMotivo: string | null;
  itens: Array<{ produtoId: string; nome: string; quantidade: number; preco: number; desconto: number; total: number; precoDoClube: boolean }>;
}
export interface PixPedido { copiaECola: string; qrCodeBase64: string | null; expiraEm: string; valor: number }
export type Canal = 'WHATSAPP' | 'EMAIL' | 'APP';
export type StatusMembro = 'ATIVO' | 'PENDENTE_VINCULO' | 'SAIU' | 'BLOQUEADO';
export interface ClubeResumo { id: string; nome: string; cor: string | null; beneficioPercentual: number | null; limiteBeneficio: number | null }
export interface DetalheClube {
  clube: ClubeResumo;
  membro: { status: StatusMembro; entrouEm: string };
  autorizacao: { id: string; versao: number; texto: string } | null;
  consentimentos: Array<{ canal: Canal; autorizado: boolean; atualizadoEm: string | null }>;
}
export const ROTULO_CANAL: Record<Canal, { nome: string; ajuda: string }> = {
  WHATSAPP: { nome: 'WhatsApp', ajuda: 'Ofertas e avisos da loja pelo WhatsApp' },
  EMAIL: { nome: 'E-mail', ajuda: 'Ofertas da loja por e-mail' },
  APP: { nome: 'Notificações no app', ajuda: 'Avisos dentro do NEXUS CLUB' },
};

const CHAVE_CLUBE = 'nexus_club_clube_atual';
export function clubeAtual(): string | null { return lerLocal(CHAVE_CLUBE); }
export function escolherClube(id: string) { try { localStorage.setItem(CHAVE_CLUBE, id); } catch { /* sem armazenamento */ } }

export const reais = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
export const dataCurta = (iso: string) => new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });

export const ROTULO_TERMO: Record<string, string> = { TERMOS_USO: 'Termos de Uso', POLITICA_PRIVACIDADE: 'Política de Privacidade' };

/** Mesma regra do servidor: 8 a 72 caracteres, com letras e números. */
export function problemaSenha(s: string): string | null {
  if (s.length < 8) return 'A senha precisa ter pelo menos 8 caracteres.';
  if (s.length > 72) return 'A senha pode ter no máximo 72 caracteres.';
  if (!/[A-Za-zÀ-ÿ]/.test(s) || !/\d/.test(s)) return 'A senha precisa ter letras e números.';
  return null;
}

/** Formata o CPF enquanto digita (000.000.000-00). */
export function mascaraCpf(v: string): string {
  const d = v.replace(/\D/g, '').slice(0, 11);
  return d.replace(/^(\d{3})(\d)/, '$1.$2').replace(/^(\d{3})\.(\d{3})(\d)/, '$1.$2.$3').replace(/\.(\d{3})(\d{1,2})$/, '.$1-$2');
}

/** Dígitos verificadores do CPF (mesma conta do servidor), para avisar antes de enviar. */
export function cpfValido(v: string): boolean {
  const c = v.replace(/\D/g, '');
  if (c.length !== 11 || /^(\d)\1{10}$/.test(c)) return false;
  const dig = (n: number) => {
    const soma = c.slice(0, n).split('').reduce((a, d, i) => a + Number(d) * (n + 1 - i), 0);
    const r = (soma * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return dig(9) === Number(c[9]) && dig(10) === Number(c[10]);
}
