/**
 * Importar e exportar FUNCIONÁRIOS e FORNECEDORES por planilha (16/12/2026,
 * pedido do Samuel: "hoje é só produtos").
 *
 * Mesmo jeito da importação de produtos: ler o arquivo (Excel .xlsx ou CSV) →
 * escolher qual coluna é qual → conferir (nada é gravado) → importar. Cada
 * linha é tratada sozinha: uma linha com problema não trava as outras.
 *
 * A gravação passa pelas MESMAS rotas das telas (POST/PUT /funcionarios e
 * /api/v1/fornecedores), chamadas por dentro com o login de quem importa: as
 * regras, as permissões e a auditoria de cada cadastro continuam valendo.
 *
 * Quem já existe é reconhecido pelo CPF (funcionário) ou CNPJ/CPF (fornecedor);
 * sem documento, pelo nome exato. Existente é atualizado só com "Atualizar
 * existentes" ligado.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { ErroDeNegocio } from '../../lib/erros.js';
import { permissaoMiddleware } from '../../middlewares/auth.js';
import { registrarAuditoria } from '../auditoria/auditoria.service.js';
import { decodificarTexto, lerCsv, lerXlsx, normalizarTexto } from '../produtos/importacao-planilha.service.js';
import { CATEGORIAS_FORNECEDOR, CONDICOES_PAGAMENTO } from '../fornecedores/fornecedores.service.js';

export const TIPOS = ['funcionarios', 'fornecedores'] as const;
export type TipoCadastro = (typeof TIPOS)[number];

interface DefCampo { rotulo: string; apelidos: string[]; obrigatorio?: boolean }

/** Campos de cada cadastro: rótulo da planilha exportada + nomes que reconhecemos na importada. */
export const CAMPOS: Record<TipoCadastro, Record<string, DefCampo>> = {
  funcionarios: {
    nome: { rotulo: 'Nome', apelidos: ['nome', 'funcionario', 'colaborador', 'nomecompleto', 'empregado'], obrigatorio: true },
    cpf: { rotulo: 'CPF', apelidos: ['cpf', 'documento'] },
    cargo: { rotulo: 'Cargo', apelidos: ['cargo', 'funcao'] },
    setor: { rotulo: 'Setor', apelidos: ['setor', 'departamento', 'area'] },
    dataAdmissao: { rotulo: 'Admissão', apelidos: ['admissao', 'dataadmissao', 'dataadmissão', 'contratacao'] },
    salario: { rotulo: 'Salário', apelidos: ['salario', 'salariobase', 'remuneracao'] },
    tipoContrato: { rotulo: 'Contrato', apelidos: ['contrato', 'tipocontrato', 'vinculo'] },
    email: { rotulo: 'E-mail', apelidos: ['email', 'e-mail'] },
    telefone: { rotulo: 'Telefone', apelidos: ['telefone', 'celular', 'whatsapp', 'fone'] },
    matricula: { rotulo: 'Matrícula', apelidos: ['matricula', 'registro', 'codigo'] },
    pis: { rotulo: 'PIS', apelidos: ['pis', 'pispasep', 'nit'] },
    rg: { rotulo: 'RG', apelidos: ['rg', 'identidade'] },
    dataNascimento: { rotulo: 'Nascimento', apelidos: ['nascimento', 'datanascimento'] },
    endereco: { rotulo: 'Endereço', apelidos: ['endereco', 'logradouro'] },
    cep: { rotulo: 'CEP', apelidos: ['cep'] },
  },
  fornecedores: {
    nome: { rotulo: 'Nome', apelidos: ['nome', 'fornecedor', 'razaosocial', 'empresa'], obrigatorio: true },
    cnpj: { rotulo: 'CNPJ/CPF', apelidos: ['cnpj', 'cnpjcpf', 'cpfcnpj', 'documento', 'cpf'] },
    contato: { rotulo: 'Contato', apelidos: ['contato', 'responsavel', 'vendedor', 'representante'] },
    telefone: { rotulo: 'Telefone', apelidos: ['telefone', 'fone'] },
    whatsapp: { rotulo: 'WhatsApp', apelidos: ['whatsapp', 'celular', 'zap'] },
    email: { rotulo: 'E-mail', apelidos: ['email', 'e-mail'] },
    categoria: { rotulo: 'Categoria', apelidos: ['categoria', 'segmento', 'ramo'] },
    produtos: { rotulo: 'Produtos', apelidos: ['produtos', 'fornece', 'itens'] },
    condicaoPagamento: { rotulo: 'Condição de pagamento', apelidos: ['condicaopagamento', 'condicao', 'prazo', 'pagamento'] },
    observacoes: { rotulo: 'Observações', apelidos: ['observacoes', 'obs', 'observacao'] },
  },
};

const LIMITE_ARQUIVO = 15 * 1024 * 1024;
const LIMITE_LINHAS = 20_000;
export const LIMITE_LOTE = 500;
const soDigitos = (v: string) => v.replace(/\D/g, '');

export function sugerir(tipo: TipoCadastro, colunas: string[]): Record<string, number> {
  const r: Record<string, number> = {};
  const usadas = new Set<number>();
  const norm = colunas.map(normalizarTexto);
  for (const passo of [1, 2]) {
    for (const [campo, def] of Object.entries(CAMPOS[tipo])) {
      if (r[campo] !== undefined) continue;
      for (const a of def.apelidos.map(normalizarTexto)) {
        const i = norm.findIndex((n, idx) => !usadas.has(idx) && (passo === 1 ? n === a : a.length >= 3 && n.startsWith(a)));
        if (i >= 0) { r[campo] = i; usadas.add(i); break; }
      }
    }
  }
  return r;
}

export async function lerArquivoCadastro(tipo: TipoCadastro, nomeArquivo: string, base64: string) {
  const buf = Buffer.from(base64, 'base64');
  if (!buf.length) throw new ErroDeNegocio('O arquivo está vazio.', 400);
  if (buf.length > LIMITE_ARQUIVO) throw new ErroDeNegocio('Arquivo maior que 15 MB. Divida a planilha em partes.', 400);
  const ext = (nomeArquivo.split('.').pop() ?? '').toLowerCase();
  const ehZip = buf[0] === 0x50 && buf[1] === 0x4b;
  if (ext === 'xls' && !ehZip) throw new ErroDeNegocio('Arquivo .xls (Excel antigo) não é aceito. No Excel, use "Salvar como" → ".xlsx" ou "CSV".', 400);
  const todas = ehZip ? await lerXlsx(buf) : lerCsv(decodificarTexto(buf));
  if (!todas.length) throw new ErroDeNegocio('Nenhuma linha encontrada no arquivo.', 400);
  // Cabeçalho: entre as 10 primeiras, a linha com mais colunas reconhecidas.
  const conhecidos = new Set(Object.values(CAMPOS[tipo]).flatMap((d) => d.apelidos.map(normalizarTexto)));
  let ic = 0;
  let pontos = -1;
  for (let i = 0; i < Math.min(10, todas.length); i++) {
    const p = todas[i].filter((x) => conhecidos.has(normalizarTexto(x))).length;
    if (p > pontos) { ic = i; pontos = p; }
  }
  const larg = Math.max(...todas.slice(ic, ic + 200).map((l) => l.length));
  const colunas = Array.from({ length: larg }, (_, i) => (todas[ic][i] ?? '').trim() || `Coluna ${i + 1}`);
  const linhas = todas.slice(ic + 1).map((l, i) => ({ linha: ic + 2 + i, valores: colunas.map((_, c) => l[c] ?? '') }));
  if (!linhas.length) throw new ErroDeNegocio('O arquivo só tem o cabeçalho, sem cadastros.', 400);
  if (linhas.length > LIMITE_LINHAS) throw new ErroDeNegocio(`O arquivo tem ${linhas.length} linhas; o máximo é ${LIMITE_LINHAS}.`, 400);
  return { colunas, linhas, sugestao: sugerir(tipo, colunas), formato: ehZip ? 'xlsx' : 'csv' };
}

/* ---------------------------------------------------------- conversões -- */

/** "05/03/2024", "2024-03-05" ou número de série do Excel → "AAAA-MM-DD". */
export function dataDaPlanilha(v: string): string | null {
  const t = v.trim();
  if (!t) return null;
  let m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (m) {
    const ano = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    const d = new Date(Date.UTC(ano, Number(m[2]) - 1, Number(m[1])));
    return d.getUTCDate() === Number(m[1]) ? d.toISOString().slice(0, 10) : null;
  }
  m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  if (/^\d{5}(\.\d+)?$/.test(t)) {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(t)) * 86_400_000);
    return d.toISOString().slice(0, 10);
  }
  return null;
}

/** "R$ 1.234,56" / "1234.56" → número; vazio → null; inválido → NaN. */
export function valorDaPlanilha(v: string): number | null {
  let t = v.replace(/R\$|\s/g, '');
  if (!t) return null;
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  const n = Number(t);
  return Number.isFinite(n) ? n : Number.NaN;
}

const emailValido = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

export type Acao = 'CRIAR' | 'ATUALIZAR' | 'JA_EXISTE' | 'ERRO';
export interface ResultadoLinha { linha: number; nome: string; acao: Acao; mensagem?: string; avisos: string[] }

/** Monta o corpo da rota da tela a partir da linha. Devolve erro de validação quando não dá para gravar. */
export function montarCorpo(tipo: TipoCadastro, c: Record<string, string | undefined>): { corpo?: Record<string, unknown>; erro?: string; avisos: string[] } {
  const avisos: string[] = [];
  const val = (k: string) => (c[k] ?? '').trim();
  const nome = val('nome');
  if (nome.length < 2) return { erro: 'Nome vazio ou com menos de 2 letras.', avisos };
  const email = val('email');
  if (email && !emailValido(email)) return { erro: `E-mail inválido: ${email}`, avisos };
  const corpo: Record<string, unknown> = { nome };
  if (email) corpo.email = email;
  if (tipo === 'funcionarios') {
    const cpf = soDigitos(val('cpf'));
    if (val('cpf') && cpf.length !== 11) return { erro: 'CPF precisa ter 11 números.', avisos };
    if (cpf) corpo.cpf = cpf;
    for (const [campo, destino] of [['dataAdmissao', 'dataAdmissao'], ['dataNascimento', 'dataNascimento']] as const) {
      if (!val(campo)) continue;
      const d = dataDaPlanilha(val(campo));
      if (!d) return { erro: `Data inválida em ${CAMPOS.funcionarios[campo].rotulo}: ${val(campo)}`, avisos };
      corpo[destino] = d;
    }
    if (val('salario')) {
      const s = valorDaPlanilha(val('salario'));
      if (s === null || Number.isNaN(s) || s < 0) return { erro: `Salário inválido: ${val('salario')}`, avisos };
      corpo.salario = s;
    }
    if (val('cargo')) corpo.cargoTexto = val('cargo').slice(0, 120);
    if (val('setor')) corpo.departamentoTexto = val('setor').slice(0, 120);
    for (const k of ['tipoContrato', 'telefone', 'matricula', 'pis', 'rg', 'endereco', 'cep']) if (val(k)) corpo[k] = val(k);
    if (!cpf) avisos.push('Sem CPF: o funcionário é reconhecido pelo nome.');
  } else {
    const doc = soDigitos(val('cnpj'));
    if (val('cnpj') && doc.length !== 11 && doc.length !== 14) return { erro: 'CNPJ precisa ter 14 números (ou CPF 11).', avisos };
    if (doc) corpo.cnpj = doc;
    const cat = CATEGORIAS_FORNECEDOR.find((x) => normalizarTexto(x) === normalizarTexto(val('categoria')));
    if (val('categoria')) corpo.categoria = cat ?? 'Outros';
    if (val('categoria') && !cat) avisos.push(`Categoria "${val('categoria')}" não existe: entra como Outros.`);
    const cond = CONDICOES_PAGAMENTO.find((x) => normalizarTexto(x) === normalizarTexto(val('condicaoPagamento')));
    if (cond) corpo.condicaoPagamento = cond;
    for (const k of ['contato', 'telefone', 'whatsapp', 'produtos', 'observacoes']) if (val(k)) corpo[k] = val(k);
    if (!cond && val('condicaoPagamento')) {
      // Não se perde: a condição que o NEXUS não tem na lista vai para as observações.
      corpo.observacoes = [corpo.observacoes, `Condição de pagamento: ${val('condicaoPagamento')}`].filter(Boolean).join(' · ').slice(0, 2000);
      avisos.push(`Condição "${val('condicaoPagamento')}" não está na lista do NEXUS: foi para as observações.`);
    }
  }
  return { corpo, avisos };
}

async function acharExistente(tipo: TipoCadastro, empresaId: string, corpo: Record<string, unknown>): Promise<{ id: string } | null> {
  const nome = String(corpo.nome);
  if (tipo === 'funcionarios') {
    const cpf = corpo.cpf as string | undefined;
    if (cpf) {
      const fmt = `${cpf.slice(0, 3)}.${cpf.slice(3, 6)}.${cpf.slice(6, 9)}-${cpf.slice(9)}`;
      return prisma.funcionario.findFirst({ where: { empresaId, cpf: { in: [cpf, fmt] } }, select: { id: true } });
    }
    return prisma.funcionario.findFirst({ where: { empresaId, nome: { equals: nome, mode: 'insensitive' } }, select: { id: true } });
  }
  const doc = corpo.cnpj as string | undefined;
  if (doc) {
    const achado = await prisma.fornecedor.findFirst({ where: { empresaId, cnpj: doc }, select: { id: true } });
    if (achado) return achado;
  }
  return prisma.fornecedor.findFirst({ where: { empresaId, nome: { equals: nome, mode: 'insensitive' } }, select: { id: true } });
}

/* ------------------------------------------------------------ exportar -- */

export async function exportarCadastro(tipo: TipoCadastro, empresaId: string): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const campos = Object.entries(CAMPOS[tipo]);
  const ws = wb.addWorksheet(tipo === 'funcionarios' ? 'Funcionários' : 'Fornecedores');
  ws.addRow(campos.map(([, d]) => d.rotulo)).font = { bold: true };
  const data = (d: Date | null) => (d ? d.toISOString().slice(0, 10).split('-').reverse().join('/') : '');
  if (tipo === 'funcionarios') {
    const lista = await prisma.funcionario.findMany({
      where: { empresaId },
      include: { cargo: { select: { nome: true } }, departamento: { select: { nome: true } } },
      orderBy: { nome: 'asc' },
    });
    for (const f of lista) {
      ws.addRow([f.nome, f.cpf ?? '', f.cargo?.nome ?? '', f.departamento?.nome ?? '', data(f.dataAdmissao), f.salario === null ? '' : Number(f.salario),
        f.tipoContrato ?? '', f.email ?? '', f.telefone ?? '', f.matricula ?? '', f.pis ?? '', f.rg ?? '', data(f.dataNascimento), f.endereco ?? '', f.cep ?? '']);
    }
  } else {
    const lista = await prisma.fornecedor.findMany({ where: { empresaId }, orderBy: { nome: 'asc' } });
    for (const f of lista) {
      ws.addRow([f.nome, f.cnpj ?? '', f.contato ?? '', f.telefone ?? '', f.whatsapp ?? '', f.email ?? '', f.categoria ?? '', f.produtos ?? '', f.condicaoPagamento ?? '', f.observacoes ?? '']);
    }
  }
  ws.columns.forEach((c) => { c.width = 20; });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/* --------------------------------------------------------------- rotas -- */

export async function importacaoCadastrosRoutes(app: FastifyInstance) {
  const modulo: Record<TipoCadastro, string> = { funcionarios: 'rh', fornecedores: 'fornecedores' };
  for (const tipo of TIPOS) {
    const ver = [app.authenticate, await permissaoMiddleware(modulo[tipo], 'visualizar')];
    const criar = [app.authenticate, await permissaoMiddleware(modulo[tipo], 'criar')];

    app.get(`/importacao/${tipo}/exportar`, { preHandler: ver }, async (req: FastifyRequest) => {
      const buf = await exportarCadastro(tipo, req.user.empresaId);
      return { nome: `${tipo}-nexus-${new Date().toISOString().slice(0, 10)}.xlsx`, base64: buf.toString('base64') };
    });

    app.post(`/importacao/${tipo}/ler`, { preHandler: criar, bodyLimit: 21 * 1024 * 1024 }, async (req: FastifyRequest) => {
      const corpo = z.object({ nomeArquivo: z.string().min(1).max(255), base64: z.string().min(1) }).parse(req.body);
      return lerArquivoCadastro(tipo, corpo.nomeArquivo, corpo.base64);
    });

    const nomesCampos = Object.keys(CAMPOS[tipo]);
    const esquema = z.object({
      simular: z.boolean(),
      atualizarExistentes: z.boolean().default(false),
      linhas: z.array(z.object({
        linha: z.number().int().min(1),
        campos: z.record(z.enum(nomesCampos as [string, ...string[]]), z.string().max(2000).optional()),
      })).min(1).max(LIMITE_LOTE),
    });

    app.post(`/importacao/${tipo}/processar`, { preHandler: criar, bodyLimit: 8 * 1024 * 1024 }, async (req: FastifyRequest) => {
      const corpo = esquema.parse(req.body);
      const empresaId = req.user.empresaId;
      const cabecalhos = { authorization: req.headers.authorization ?? '', cookie: req.headers.cookie ?? '', 'x-nexus-app': '1', 'content-type': 'application/json' };
      const resultados: ResultadoLinha[] = [];
      const vistosNoArquivo = new Set<string>();
      for (const l of corpo.linhas) {
        const m = montarCorpo(tipo, l.campos);
        const nome = (l.campos.nome ?? '').trim() || `Linha ${l.linha}`;
        if (!m.corpo) { resultados.push({ linha: l.linha, nome, acao: 'ERRO', mensagem: m.erro, avisos: m.avisos }); continue; }
        const chave = String(m.corpo.cpf ?? m.corpo.cnpj ?? normalizarTexto(String(m.corpo.nome)));
        if (vistosNoArquivo.has(chave)) { resultados.push({ linha: l.linha, nome, acao: 'ERRO', mensagem: 'Repetido no arquivo (mesmo documento ou nome).', avisos: m.avisos }); continue; }
        vistosNoArquivo.add(chave);
        const existente = await acharExistente(tipo, empresaId, m.corpo);
        const acao: Acao = existente ? (corpo.atualizarExistentes ? 'ATUALIZAR' : 'JA_EXISTE') : 'CRIAR';
        if (corpo.simular || acao === 'JA_EXISTE') { resultados.push({ linha: l.linha, nome, acao, avisos: m.avisos }); continue; }
        // Fornecedor novo precisa de categoria; no existente, coluna vazia não apaga a atual.
        if (tipo === 'fornecedores' && !existente && !m.corpo.categoria) m.corpo.categoria = 'Outros';
        const url = tipo === 'funcionarios'
          ? (existente ? `/funcionarios/${existente.id}` : '/funcionarios')
          : (existente ? `/api/v1/fornecedores/${existente.id}` : '/api/v1/fornecedores');
        const resp = await app.inject({ method: existente ? 'PUT' : 'POST', url, headers: cabecalhos, payload: m.corpo });
        if (resp.statusCode >= 200 && resp.statusCode < 300) resultados.push({ linha: l.linha, nome, acao, avisos: m.avisos });
        else {
          let msg = `Recusado (HTTP ${resp.statusCode}).`;
          try { const j = resp.json() as { error?: string; message?: string }; msg = j.error ?? j.message ?? msg; } catch { /* corpo não é JSON */ }
          resultados.push({ linha: l.linha, nome, acao: 'ERRO', mensagem: msg, avisos: m.avisos });
        }
      }
      const totais = {
        criar: resultados.filter((r) => r.acao === 'CRIAR').length,
        atualizar: resultados.filter((r) => r.acao === 'ATUALIZAR').length,
        jaExiste: resultados.filter((r) => r.acao === 'JA_EXISTE').length,
        erro: resultados.filter((r) => r.acao === 'ERRO').length,
      };
      if (!corpo.simular) {
        await registrarAuditoria({
          usuarioId: req.user.id, empresaId, acao: 'IMPORTAR', entidade: tipo === 'funcionarios' ? 'Funcionario' : 'Fornecedor', entidadeId: 'planilha',
          valorNovo: { linhas: corpo.linhas.length, ...totais }, origem: 'IMPORTADO', ip: req.ip,
          contexto: `Importação de ${tipo} por planilha`,
        });
      }
      return { resultados, totais };
    });
  }
}
