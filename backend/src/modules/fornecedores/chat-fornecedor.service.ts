/**
 * Chat com fornecedor pelo WhatsApp (10/12/2026).
 *
 * Complementa o envio automático do pedido de compra: a pessoa escolhe o
 * fornecedor e conversa com ele numa tela só. As mensagens são as mesmas da
 * Central (WhatsappMensagem): o que sai daqui, o pedido de compra e o que o
 * fornecedor responde (webhook) aparecem juntos, pelo número do fornecedor.
 *
 * Regra da Meta: texto livre só dentro de 24 h desde a última mensagem do
 * fornecedor. Fora disso, só um modelo aprovado (Central › WhatsApp ›
 * "Modelo para chamar fornecedor").
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { ErroDeNegocio, NaoEncontrado } from '../../lib/erros.js';
import { credenciaisInternas } from '../integracoes/central/central.service.js';
import { enviarWhatsApp, telefoneWhatsApp } from '../integracoes/central/whatsapp.service.js';
import { falhaIgnorada } from '../../lib/logger.js';

const JANELA_MS = 24 * 60 * 60 * 1000;

/**
 * Formas do mesmo celular brasileiro: a Meta às vezes identifica o contato sem o 9
 * da frente (55 + DDD + 8 dígitos), embora a gente cadastre com ele.
 */
export function variantesTelefone(digitos: string): string[] {
  const v = new Set([digitos]);
  if (/^55\d{2}9\d{8}$/.test(digitos)) v.add(digitos.slice(0, 4) + digitos.slice(5));
  if (/^55\d{2}[6-9]\d{7}$/.test(digitos)) v.add(`${digitos.slice(0, 4)}9${digitos.slice(4)}`);
  return [...v];
}

type FornecedorComContatos = {
  id: string; nome: string; nomeFantasia: string | null; whatsapp: string | null; status: string;
  contatos: Array<{ nome: string; whatsapp: string | null; celular: string | null; principal: boolean }>;
};

/** Números de WhatsApp do fornecedor: o principal primeiro, depois os dos contatos. */
function numerosDo(f: FornecedorComContatos): Array<{ telefone: string; rotulo: string }> {
  const lista: Array<{ telefone: string; rotulo: string }> = [];
  const add = (bruto: string | null, rotulo: string) => {
    const t = bruto ? telefoneWhatsApp(bruto) : null;
    if (t && !lista.some((x) => x.telefone === t)) lista.push({ telefone: t, rotulo });
  };
  add(f.whatsapp, 'Principal');
  for (const c of [...f.contatos].sort((a, b) => Number(b.principal) - Number(a.principal))) add(c.whatsapp || c.celular, c.nome);
  return lista;
}

const selecaoFornecedor = {
  id: true, nome: true, nomeFantasia: true, whatsapp: true, status: true,
  contatos: { select: { nome: true, whatsapp: true, celular: true, principal: true } },
} as const;

async function estadoWhatsApp(empresaId: string) {
  const cred = await credenciaisInternas(empresaId, 'whatsapp').catch(falhaIgnorada('fornecedores/chat-fornecedor.service', null));
  const modelo = cred?.config?.modeloConversa && /^[a-z0-9_]{1,512}$/.test(cred.config.modeloConversa) ? cred.config.modeloConversa : null;
  return {
    conectado: cred?.status === 'CONECTADO',
    modelo,
    modeloComVariavel: cred?.config?.modeloConversaVariavel !== '0',
    idioma: cred?.config?.idiomaModelo || 'pt_BR',
  };
}

/** Lista de conversas: fornecedores com WhatsApp, os que falaram por último primeiro. */
export async function listarConversas(empresaId: string) {
  const fornecedores = await prisma.fornecedor.findMany({ where: { empresaId }, select: selecaoFornecedor, orderBy: { nome: 'asc' } });
  const comNumero = fornecedores.map((f) => ({ f, numeros: numerosDo(f) })).filter((x) => x.numeros.length);
  const todos = [...new Set(comNumero.flatMap((x) => x.numeros.flatMap((n) => variantesTelefone(n.telefone))))];
  // Última mensagem e última recebida por número, numa consulta só (DISTINCT ON do Postgres).
  type Linha = { telefone: string; direcao: string; conteudo: string | null; status: string; createdAt: Date; ultimaRecebida: Date | null };
  const linhas = todos.length ? await prisma.$queryRaw<Linha[]>(Prisma.sql`
    SELECT DISTINCT ON (m."telefone") m."telefone", m."direcao", m."conteudo", m."status", m."createdAt",
      (SELECT max(r."createdAt") FROM "WhatsappMensagem" r
        WHERE r."empresaId" = ${empresaId} AND r."telefone" = m."telefone" AND r."direcao" = 'RECEBIDA') AS "ultimaRecebida"
    FROM "WhatsappMensagem" m
    WHERE m."empresaId" = ${empresaId} AND m."telefone" IN (${Prisma.join(todos)})
    ORDER BY m."telefone", m."createdAt" DESC
  `) : [];
  const ultimas = linhas;
  const recebidas = linhas.filter((l) => l.ultimaRecebida).map((l) => ({ telefone: l.telefone, createdAt: l.ultimaRecebida! }));
  const ultPor = new Map(ultimas.map((m) => [m.telefone, m]));
  const recPor = new Map(recebidas.map((m) => [m.telefone, m.createdAt]));
  const agora = Date.now();
  const conversas = comNumero.map(({ f, numeros }) => {
    const vars = numeros.flatMap((n) => variantesTelefone(n.telefone));
    const ultima = vars.map((t) => ultPor.get(t)).filter(Boolean).sort((a, b) => b!.createdAt.getTime() - a!.createdAt.getTime())[0] ?? null;
    const ultRecebida = vars.map((t) => recPor.get(t)).filter(Boolean).sort((a, b) => b!.getTime() - a!.getTime())[0] ?? null;
    return {
      id: f.id, nome: f.nomeFantasia || f.nome, razaoSocial: f.nome, status: f.status, telefone: numeros[0].telefone,
      ultima: ultima ? { direcao: ultima.direcao, conteudo: ultima.conteudo, status: ultima.status, em: ultima.createdAt } : null,
      janelaAberta: !!ultRecebida && agora - ultRecebida.getTime() < JANELA_MS,
      respondeu: ultima?.direcao === 'RECEBIDA',
    };
  });
  conversas.sort((a, b) => (b.ultima?.em.getTime() ?? 0) - (a.ultima?.em.getTime() ?? 0) || a.nome.localeCompare(b.nome, 'pt-BR'));
  return {
    whatsapp: await estadoWhatsApp(empresaId),
    conversas,
    semNumero: fornecedores.length - comNumero.length,
  };
}

async function fornecedorDaEmpresa(empresaId: string, id: string) {
  const f = await prisma.fornecedor.findFirst({ where: { id, empresaId }, select: selecaoFornecedor });
  if (!f) throw NaoEncontrado('Fornecedor não encontrado.');
  return f;
}

/** Conversa com um fornecedor: mensagens (mais antigas primeiro) e o estado da janela de 24 h. */
export async function conversa(empresaId: string, fornecedorId: string, limite = 200) {
  const f = await fornecedorDaEmpresa(empresaId, fornecedorId);
  const numeros = numerosDo(f);
  const vars = numeros.flatMap((n) => variantesTelefone(n.telefone));
  const mensagens = vars.length ? (await prisma.whatsappMensagem.findMany({
    where: { empresaId, telefone: { in: vars } }, orderBy: { createdAt: 'desc' }, take: Math.min(limite, 500),
    select: { id: true, direcao: true, telefone: true, nomeContato: true, tipo: true, conteudo: true, status: true, erro: true, origem: true, createdAt: true },
  })).reverse() : [];
  const ultRecebida = [...mensagens].reverse().find((m) => m.direcao === 'RECEBIDA')?.createdAt ?? null;
  const fechaEm = ultRecebida ? new Date(ultRecebida.getTime() + JANELA_MS) : null;
  return {
    fornecedor: { id: f.id, nome: f.nomeFantasia || f.nome, razaoSocial: f.nome, status: f.status },
    numeros,
    whatsapp: await estadoWhatsApp(empresaId),
    janela: { aberta: !!fechaEm && fechaEm.getTime() > Date.now(), fechaEm },
    mensagens,
  };
}

/** Envia pelo Chat: texto livre dentro da janela; fora dela, o modelo configurado na Central. */
export async function enviarNoChat(empresaId: string, usuarioId: string, fornecedorId: string, p: { texto: string; telefone?: string }) {
  const f = await fornecedorDaEmpresa(empresaId, fornecedorId);
  if (f.status === 'Bloqueado') throw new ErroDeNegocio('Fornecedor bloqueado: desbloqueie no cadastro para conversar.', 409);
  const numeros = numerosDo(f);
  if (!numeros.length) throw new ErroDeNegocio('Este fornecedor não tem WhatsApp no cadastro. Inclua em Fornecedores › contato.', 400);
  const destino = p.telefone ? numeros.find((n) => n.telefone === telefoneWhatsApp(p.telefone!)) : numeros[0];
  if (!destino) throw new ErroDeNegocio('Número não pertence a este fornecedor.', 400);
  const texto = p.texto.trim();
  if (!texto) throw new ErroDeNegocio('Escreva a mensagem.', 400);
  const vars = variantesTelefone(destino.telefone);
  const ultRecebida = await prisma.whatsappMensagem.findFirst({ where: { empresaId, telefone: { in: vars }, direcao: 'RECEBIDA' }, orderBy: { createdAt: 'desc' }, select: { createdAt: true, telefone: true } });
  const aberta = !!ultRecebida && Date.now() - ultRecebida.createdAt.getTime() < JANELA_MS;
  // Responde no número exato de onde o fornecedor escreveu (com ou sem o 9).
  const para = aberta && ultRecebida ? ultRecebida.telefone : destino.telefone;
  if (aberta) {
    return enviarWhatsApp(empresaId, usuarioId, { para, tipo: 'TEXTO', texto, origem: 'CHAT_FORNECEDOR', baseFornecedor: true });
  }
  const w = await estadoWhatsApp(empresaId);
  if (!w.modelo) {
    throw new ErroDeNegocio('O fornecedor não escreveu nas últimas 24 h: a Meta só deixa mandar um modelo aprovado. Cadastre o "Modelo para chamar fornecedor" na Central › WhatsApp (avançado), ou peça para ele mandar uma mensagem primeiro.', 409, { codigo: 'JANELA_FECHADA' });
  }
  return enviarWhatsApp(empresaId, usuarioId, {
    para, tipo: 'MODELO', origem: 'CHAT_FORNECEDOR', baseFornecedor: true,
    modelo: { nome: w.modelo, idioma: w.idioma, parametros: w.modeloComVariavel ? [texto] : [] },
  });
}
