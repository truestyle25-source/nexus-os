/**
 * Leitura de fotos pela IA (plano da IA, Fase 5) — separada do chat da NEXUS AI.
 *
 * - A IA só TRANSCREVE: devolve um JSON no formato pedido, sem ferramentas e sem gravar nada. Texto
 *   dentro da foto é conteúdo a copiar, nunca ordem.
 * - A foto é regravada sem metadados (GPS, aparelho) antes de sair, e não fica guardada no NEXUS.
 * - Entra no mesmo limite mensal da IA. Se a IA cair, só a foto para: XML e digitação continuam.
 */
import sharp from 'sharp';
import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { ErroDeNegocio, FuncionalidadeNaoConfigurada } from '../../lib/erros.js';
import { formatoPeloConteudo } from '../produtos/produto-foto.js';
import { custoCentavos, registrarConsumo, situacaoConsumo } from '../nexus-ai/consumo.js';

export const FOTOS_MAXIMAS = 4;
export const FOTO_BYTES_MAXIMOS = 5 * 1024 * 1024;
const LADO_MAXIMO = 3000;
const LADO_MINIMO = 500;
const PIXELS_MAXIMOS = 50_000_000;
/** Vale para as duas tentativas somadas: a hospedagem derruba respostas acima de 100 s. */
const TIMEOUT_MS = 90_000;
const MAX_TOKENS = 32_768;
type Tipo = 'NOTA' | 'CARDAPIO' | 'RECEITA';
/** O que a pessoa faz quando a foto não serve ou a IA está fora: muda conforme o papel. */
const TEXTOS: Record<Tipo, { fora: string; limite: string; grande: string }> = {
  NOTA: {
    fora: 'A leitura por foto está indisponível agora. Tente de novo em alguns minutos ou use o XML da nota.',
    limite: 'A entrada por XML e a digitação continuam funcionando.', grande: 'O documento é grande demais para ler por foto. Use o XML da nota.',
  },
  CARDAPIO: {
    fora: 'A leitura por foto está indisponível agora. Tente de novo em alguns minutos ou cadastre os itens em Produtos.',
    limite: 'O cadastro em Produtos e a importação por planilha continuam funcionando.', grande: 'O cardápio é grande demais para ler de uma vez. Envie menos páginas.',
  },
  RECEITA: {
    fora: 'A leitura por foto está indisponível agora. Tente de novo em alguns minutos ou monte a ficha técnica em Produtos.',
    limite: 'A ficha técnica em Produtos continua funcionando.', grande: 'A receita é grande demais para ler de uma vez. Fotografe só a lista de ingredientes.',
  },
};

type Log = { warn: (o: unknown, m: string) => void };

export const leituraConfigurada = () => Boolean(process.env.GEMINI_API_KEY);
export const modeloDeLeitura = () => process.env.GEMINI_MODEL_FOTO || process.env.GEMINI_MODEL || 'gemini-3.6-flash';

/** Testes de tela do CI: a IA pode apontar para um servidor local de mentira. Nunca em produção. */
export function enderecoDaIa(env: NodeJS.ProcessEnv = process.env): string {
  const outro = env.GEMINI_URL_LOCAL?.trim();
  if (outro && env.NODE_ENV !== 'production' && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(outro)) return outro;
  return 'https://generativelanguage.googleapis.com';
}

/** Confere pelo conteúdo, endireita pela câmera, reduz e regrava sem metadados. */
export async function prepararFoto(corpo: Buffer): Promise<Buffer> {
  if (corpo.length === 0) throw new ErroDeNegocio('Arquivo vazio.', 400);
  if (corpo.length > FOTO_BYTES_MAXIMOS) throw new ErroDeNegocio('Cada foto pode ter até 5 MB.', 413);
  if (!formatoPeloConteudo(corpo)) throw new ErroDeNegocio('Envie a foto em JPG, PNG ou WEBP.', 400);
  try {
    const { width = 0, height = 0 } = await sharp(corpo, { limitInputPixels: PIXELS_MAXIMOS }).metadata();
    if (Math.min(width, height) < LADO_MINIMO) throw new ErroDeNegocio('A foto é pequena demais para ler. Tire outra mais de perto, com boa luz.', 422);
    return await sharp(corpo, { limitInputPixels: PIXELS_MAXIMOS, failOn: 'error' })
      .rotate().flatten({ background: '#ffffff' })
      .resize(LADO_MAXIMO, LADO_MAXIMO, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 88 }).toBuffer();
  } catch (e) {
    if (e instanceof ErroDeNegocio) throw e;
    throw new ErroDeNegocio('Não foi possível abrir esta foto. Tire outra e tente de novo.', 400);
  }
}

async function chamarIa(fora: string, fotos: Buffer[], instrucao: string, formato: object, log?: Log) {
  const chave = process.env.GEMINI_API_KEY;
  if (!chave) throw new FuncionalidadeNaoConfigurada(fora);
  const modelo = modeloDeLeitura();
  const prazo = AbortSignal.timeout(TIMEOUT_MS);
  const enviar = (altaResolucao: boolean) => fetch(`${enderecoDaIa()}/v1beta/models/${encodeURIComponent(modelo)}:generateContent`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': chave }, signal: prazo,
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: instrucao }] },
      contents: [{ role: 'user', parts: [
        ...fotos.map((f) => ({ inlineData: { mimeType: 'image/jpeg', data: f.toString('base64') }, ...(altaResolucao ? { mediaResolution: { level: 'MEDIA_RESOLUTION_ULTRA_HIGH' } } : {}) })),
        { text: 'Transcreva o documento das fotos no formato pedido.' },
      ] }],
      generationConfig: { temperature: 0, maxOutputTokens: MAX_TOKENS, responseMimeType: 'application/json', responseJsonSchema: formato },
    }),
  });
  let r: Response;
  try {
    r = await enviar(true);
    // Letra miúda pede a resolução mais alta; modelo que não a conhece responde 400 e lê na normal.
    if (r.status === 400) r = await enviar(false);
  } catch (e) {
    log?.warn({ err: e, modelo }, 'leitura de foto: sem comunicação com o provedor');
    throw new ErroDeNegocio(fora, 503);
  }
  const json = (await r.json().catch(() => ({}))) as any;
  if (!r.ok) {
    log?.warn({ status: r.status, modelo, erro: String(json?.error?.message ?? '').slice(0, 300) }, 'leitura de foto: provedor recusou');
    throw new ErroDeNegocio(fora, 503);
  }
  const entrada = Number(json?.usageMetadata?.promptTokenCount ?? 0);
  const saida = Number(json?.usageMetadata?.candidatesTokenCount ?? 0) + Number(json?.usageMetadata?.thoughtsTokenCount ?? 0);
  const candidato = json?.candidates?.[0];
  const texto = ((candidato?.content?.parts ?? []) as any[]).filter((p) => typeof p.text === 'string' && !p.thought).map((p) => p.text).join('');
  let dados: unknown = null;
  try { dados = JSON.parse(texto); } catch { log?.warn({ modelo, motivo: candidato?.finishReason ?? json?.promptFeedback?.blockReason ?? null }, 'leitura de foto: resposta sem JSON'); }
  return { dados, modelo, entrada, saida, cortada: candidato?.finishReason === 'MAX_TOKENS' };
}

/** Uma leitura por vez por pessoa: clique repetido não paga duas leituras. */
const emAndamento = new Set<string>();

/**
 * Lê as fotos e guarda a leitura. `interpretar` transforma o JSON da IA nos dados da tela e lança
 * ErroDeNegocio quando a foto não serve (a tentativa fica registrada com o motivo).
 */
export async function lerFotos<T>(p: {
  empresaId: string; usuarioId: string; tipo: Tipo; fotos: Buffer[]; instrucao: string; formato: object; interpretar: (dados: unknown) => T; log?: Log;
}): Promise<{ leituraId: string; lido: T }> {
  const textos = TEXTOS[p.tipo];
  if (!p.fotos.length || p.fotos.length > FOTOS_MAXIMAS) throw new ErroDeNegocio(`Envie de 1 a ${FOTOS_MAXIMAS} fotos.`, 400);
  if (!leituraConfigurada()) throw new FuncionalidadeNaoConfigurada(textos.fora);
  const vez = `${p.empresaId}:${p.usuarioId}`;
  if (emAndamento.has(vez)) throw new ErroDeNegocio('Já há uma foto sendo lida. Aguarde terminar.', 409);
  emAndamento.add(vez);
  try {
    const consumo = await situacaoConsumo(p.empresaId);
    if (consumo.bloqueado) throw new ErroDeNegocio(`${consumo.motivo} ${textos.limite}`, 429);
    const fotos: Buffer[] = [];
    for (const f of p.fotos) fotos.push(await prepararFoto(f));
    const r = await chamarIa(textos.fora, fotos, p.instrucao, p.formato, p.log);
    const custo = custoCentavos(r.entrada, r.saida);
    await registrarConsumo(p.empresaId, { execucoes: 1, tokensEntrada: r.entrada, tokensSaida: r.saida, custoCentavos: custo });
    const base = { empresaId: p.empresaId, usuarioId: p.usuarioId, tipo: p.tipo, fotos: fotos.length, modelo: r.modelo, custoCentavos: custo };
    try {
      if (r.cortada) throw new ErroDeNegocio(textos.grande, 422);
      if (!r.dados) throw new ErroDeNegocio('Não consegui ler esta foto. Tire outra, reta e com boa luz.', 422);
      const lido = p.interpretar(r.dados);
      const { id } = await prisma.leituraFoto.create({ data: { ...base, situacao: 'LIDA', lido: lido as Prisma.InputJsonValue }, select: { id: true } });
      return { leituraId: id, lido };
    } catch (e) {
      if (e instanceof ErroDeNegocio) await prisma.leituraFoto.create({ data: { ...base, situacao: 'FALHOU', motivo: e.message.slice(0, 300) } });
      throw e;
    }
  } finally { emAndamento.delete(vez); }
}
