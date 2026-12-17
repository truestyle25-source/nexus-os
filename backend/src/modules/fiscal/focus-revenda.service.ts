/**
 * Fase 2 · 2.3 — Focus NFe como REVENDA: o NEXUS cadastra cada cliente (empresa emitente) na conta de
 * revenda da Focus, com o certificado A1 DA PRÓPRIA EMPRESA, e recebe os tokens de emissão dela.
 *
 * Segurança do certificado:
 *  - o arquivo .pfx e a senha passam pelo servidor só para serem enviados à Focus (HTTPS) e
 *    NÃO são gravados no banco, em arquivo nem em log (nem em auditoria);
 *  - fica guardado só o que não é segredo: validade, CNPJ do certificado e o id da empresa na Focus;
 *  - os tokens devolvidos vão cifrados para a Central (mesma proteção das outras chaves);
 *  - cada empresa só mexe no próprio cadastro (empresaId do usuário logado).
 *
 * API (doc.focusnfe.com.br/reference/criar_empresa): POST /v2/empresas (atualizar: PUT /v2/empresas/{id}),
 * HTTP Basic com o token da revenda; campos arquivo_certificado_base64 e senha_certificado;
 * resposta com id, token_producao, token_homologacao, certificado_valido_ate, certificado_cnpj.
 *
 * Sem FOCUS_REVENDA_TOKEN no servidor, nada é enviado (FuncionalidadeNaoConfigurada): pronto para 2027.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { encryptSecret } from '../../lib/secrets.js';
import { ErroDeNegocio, FuncionalidadeNaoConfigurada } from '../../lib/erros.js';
import { logDe } from '../../lib/logger.js';
import { basicAuth } from '../integracoes/central/adaptadores.js';
import { credenciaisInternas, registrarEvento } from '../integracoes/central/central.service.js';
import { ehHomologacao } from '../../lib/ambiente.js';
import { falhaIgnorada } from '../../lib/logger.js';

const log = logDe('focus-revenda');
const so = (v: unknown) => String(v ?? '').replace(/\D/g, '');

/** URL da API de revenda. Em testes (fora de produção) pode apontar para o servidor local. */
export function urlRevenda(env: NodeJS.ProcessEnv = process.env): string {
  const outra = env.FOCUS_REVENDA_URL?.trim();
  if (outra && env.NODE_ENV !== 'production' && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(outra)) return outra;
  return 'https://api.focusnfe.com.br';
}

const REGIME: Record<string, number> = { SIMPLES_NACIONAL: 1, SIMPLES_EXCESSO_SUBLIMITE: 2, REGIME_NORMAL: 3, MEI: 4 };

export interface PedidoCertificado {
  certificadoBase64: string; senha: string;
  cscProducao?: string | null; idTokenProducao?: number | null; cscHomologacao?: string | null; idTokenHomologacao?: number | null;
}

/** Confere o arquivo antes de enviar: base64 válido, tamanho razoável e cara de PKCS#12 (começa com SEQUENCE 0x30). */
export function conferirCertificado(base64: string): Buffer {
  const limpo = base64.replace(/^data:[^,]+,/, '').replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+=*$/.test(limpo)) throw new ErroDeNegocio('O arquivo do certificado não está em base64.', 400);
  const buf = Buffer.from(limpo, 'base64');
  if (buf.length < 500 || buf.length > 64 * 1024) throw new ErroDeNegocio('O arquivo não parece um certificado A1 (.pfx).', 400);
  if (buf[0] !== 0x30) throw new ErroDeNegocio('O arquivo não parece um certificado A1 (.pfx ou .p12).', 400);
  return buf;
}

/** Envia (ou renova) o certificado A1 da empresa na conta de revenda e liga a Central com os tokens. */
export async function cadastrarNaFocus(empresaId: string, usuarioId: string, pedido: PedidoCertificado) {
  const tokenRevenda = process.env.FOCUS_REVENDA_TOKEN?.trim();
  if (!tokenRevenda) throw new FuncionalidadeNaoConfigurada('A conta de revenda da Focus NFe ainda não está ligada no servidor (FOCUS_REVENDA_TOKEN). Enquanto isso, a empresa pode usar o próprio token da Focus na Central.');
  const buf = conferirCertificado(pedido.certificadoBase64);
  if (!pedido.senha || pedido.senha.length > 200) throw new ErroDeNegocio('Informe a senha do certificado.', 400);
  const empresa = await prisma.empresa.findUnique({ where: { id: empresaId }, select: { cnpj: true, nome: true, razaoSocial: true, inscricaoEstadual: true, regimeTributario: true, endereco: true, cidade: true, estado: true, cep: true } });
  const faltando: string[] = [];
  if (so(empresa?.cnpj).length !== 14) faltando.push('CNPJ');
  if (!empresa?.regimeTributario) faltando.push('regime tributário');
  if (!empresa?.cidade || (empresa?.estado ?? '').length !== 2) faltando.push('cidade e UF');
  if (faltando.length) throw new ErroDeNegocio(`Complete o cadastro da empresa antes: ${faltando.join(', ')}.`, 422);

  const atual = await credenciaisInternas(empresaId, 'focusnfe').catch(falhaIgnorada('fiscal/focus-revenda.service', null));
  const idFocus = atual?.config?.focusEmpresaId ? Number(atual.config.focusEmpresaId) : null;
  const corpo = {
    cnpj: so(empresa!.cnpj), nome: (empresa!.razaoSocial || empresa!.nome).slice(0, 120), nome_fantasia: empresa!.nome.slice(0, 120),
    ...(so(empresa!.inscricaoEstadual) ? { inscricao_estadual: Number(so(empresa!.inscricaoEstadual)) } : {}),
    regime_tributario: REGIME[empresa!.regimeTributario!] ?? 1,
    logradouro: (empresa!.endereco ?? '').slice(0, 60), municipio: empresa!.cidade, uf: empresa!.estado!.toUpperCase(),
    ...(so(empresa!.cep).length === 8 ? { cep: Number(so(empresa!.cep)) } : {}),
    habilita_nfe: true, habilita_nfce: true,
    ...(pedido.cscProducao ? { csc_nfce_producao: pedido.cscProducao, id_token_nfce_producao: pedido.idTokenProducao ?? 1 } : {}),
    ...(pedido.cscHomologacao ? { csc_nfce_homologacao: pedido.cscHomologacao, id_token_nfce_homologacao: pedido.idTokenHomologacao ?? 1 } : {}),
    arquivo_certificado_base64: buf.toString('base64'), senha_certificado: pedido.senha,
  };
  const url = `${urlRevenda()}/v2/empresas${idFocus ? `/${idFocus}` : ''}`;
  const inicio = Date.now();
  let r: Response;
  try {
    r = await fetch(url, { method: idFocus ? 'PUT' : 'POST', redirect: 'manual', signal: AbortSignal.timeout(30_000), headers: { Authorization: basicAuth(tokenRevenda, ''), 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(corpo) });
  } catch {
    await registrarEvento({ empresaId, provedor: 'focusnfe', operacao: 'SALVAR', ok: false, codigoErro: 'REDE', mensagem: 'Certificado não enviado: sem comunicação com a Focus NFe.', duracaoMs: Date.now() - inicio, usuarioId });
    throw new ErroDeNegocio('Sem comunicação com a Focus NFe. Tente de novo em instantes.', 502);
  }
  const json: any = await r.json().catch(() => ({}));
  if (!r.ok) {
    const motivo = r.status === 422
      ? 'A Focus recusou o certificado (senha errada, vencido ou de outro CNPJ).'
      : r.status === 401 ? 'O token de revenda do servidor foi recusado pela Focus.' : `A Focus respondeu ${r.status}.`;
    const detalhe = String(json?.mensagem ?? json?.erros?.[0]?.mensagem ?? '').replace(/senha[^.]*?\S+/gi, 'senha ***').slice(0, 200);
    await registrarEvento({ empresaId, provedor: 'focusnfe', operacao: 'SALVAR', ok: false, codigoErro: `HTTP_${r.status}`, mensagem: `${motivo}${detalhe ? ` ${detalhe}` : ''}`, duracaoMs: Date.now() - inicio, usuarioId });
    throw new ErroDeNegocio(`${motivo}${detalhe ? ` (${detalhe})` : ''}`, r.status === 422 ? 422 : 502);
  }
  if (json.certificado_cnpj && so(json.certificado_cnpj) !== so(empresa!.cnpj)) {
    throw new ErroDeNegocio('O certificado é de outro CNPJ. Envie o A1 desta empresa.', 422);
  }
  const ambiente = ehHomologacao() ? 'HOMOLOGACAO' : (atual?.config?.ambiente === 'PRODUCAO' ? 'PRODUCAO' : 'HOMOLOGACAO');
  const token = ambiente === 'PRODUCAO' ? json.token_producao : json.token_homologacao;
  const segredos = { ...(atual?.segredos ?? {}), ...(token ? { token: String(token) } : {}),
    ...(json.token_producao ? { tokenProducao: String(json.token_producao) } : {}), ...(json.token_homologacao ? { tokenHomologacao: String(json.token_homologacao) } : {}) };
  const config = { ...(atual?.config ?? {}), ambiente, focusEmpresaId: String(json.id ?? idFocus ?? ''), revenda: 'SIM',
    certificadoValidoAte: json.certificado_valido_ate ?? null, certificadoCnpj: json.certificado_cnpj ? so(json.certificado_cnpj) : null, certificadoEnviadoEm: new Date().toISOString() };
  const reg = await prisma.integracaoExterno.findFirst({ where: { empresaId, tipo: 'FOCUS_NFE' }, select: { id: true, conectadoEm: true } });
  const dados = { nome: 'Focus NFe', config: config as Prisma.InputJsonValue, credenciais: encryptSecret(JSON.stringify(segredos)), status: token ? 'CONECTADO' : 'CREDENCIAIS_SALVAS', ultimoTesteEm: new Date(), conectadoEm: reg?.conectadoEm ?? new Date(), erros: Prisma.DbNull };
  if (reg) await prisma.integracaoExterno.update({ where: { id: reg.id }, data: dados });
  else await prisma.integracaoExterno.create({ data: { empresaId, tipo: 'FOCUS_NFE', ...dados } });
  await registrarEvento({ empresaId, provedor: 'focusnfe', operacao: 'SALVAR', ok: true, mensagem: `Certificado A1 ${idFocus ? 'renovado' : 'cadastrado'} na Focus (revenda). Válido até ${config.certificadoValidoAte ?? 'data não informada'}.`, duracaoMs: Date.now() - inicio, usuarioId });
  log.info({ empresaId, renovacao: !!idFocus }, 'certificado enviado à Focus (revenda)');
  return { ok: true, ambiente, focusEmpresaId: config.focusEmpresaId, certificadoValidoAte: config.certificadoValidoAte, renovado: !!idFocus };
}

/** Situação do certificado (sem segredo): para a tela Fiscal e o aviso de vencimento. */
export async function situacaoCertificado(empresaId: string) {
  const cfg = (await credenciaisInternas(empresaId, 'focusnfe').catch(falhaIgnorada('fiscal/focus-revenda.service', null)))?.config ?? null;
  const validoAte = cfg?.certificadoValidoAte ? new Date(String(cfg.certificadoValidoAte)) : null;
  const dias = validoAte && !Number.isNaN(validoAte.getTime()) ? Math.floor((validoAte.getTime() - Date.now()) / 86_400_000) : null;
  return {
    revenda: cfg?.revenda === 'SIM', revendaDisponivel: !!process.env.FOCUS_REVENDA_TOKEN?.trim(),
    validoAte: validoAte?.toISOString() ?? null, diasParaVencer: dias,
    situacao: dias === null ? 'SEM_CERTIFICADO' : dias < 0 ? 'VENCIDO' : dias <= 30 ? 'VENCE_EM_BREVE' : 'OK',
  };
}
