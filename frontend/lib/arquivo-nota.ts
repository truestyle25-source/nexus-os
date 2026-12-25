// Arquivos da nota (foto, imagem ou PDF) → imagens prontas para enviar à leitura (plano da IA, Fase 5).
//
// Tudo acontece no aparelho: foto grande é reduzida e cada página do PDF vira uma imagem. Assim o
// servidor recebe sempre a mesma coisa e a pessoa confere ao lado do que foi enviado.
import { FOTO_BYTES_MAXIMOS, LADO_ENVIO, medidasDeEnvio } from './nota-foto';

/** Que papel está sendo lido: só muda o texto das orientações. */
export type Papel = 'nota' | 'cardapio' | 'receita';
export type Foto = { url: string; base64: string };
export const PDF_BYTES_MAXIMOS = 20 * 1024 * 1024;
/** O que os botões de escolher arquivo aceitam. */
export const ACEITA_NOTA = 'image/jpeg,image/png,image/webp,application/pdf';
export const ehPdf = (a: { name: string; type: string }) => a.type === 'application/pdf' || /\.pdf$/i.test(a.name);

async function telaParaFoto(tela: HTMLCanvasElement): Promise<Foto> {
  for (const qualidade of [0.9, 0.8, 0.65]) {
    const blob = await new Promise<Blob | null>((ok) => tela.toBlob(ok, 'image/jpeg', qualidade));
    if (!blob || blob.size > FOTO_BYTES_MAXIMOS) continue;
    const url = await new Promise<string>((ok, falha) => { const l = new FileReader(); l.onload = () => ok(String(l.result)); l.onerror = () => falha(l.error); l.readAsDataURL(blob); });
    return { url, base64: url.slice(url.indexOf(',') + 1) };
  }
  throw new Error('Não foi possível preparar esta foto. Tire outra.');
}
function novaTela(largura: number, altura: number) {
  const tela = document.createElement('canvas');
  tela.width = largura; tela.height = altura;
  const ctx = tela.getContext('2d')!;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, largura, altura);
  return { tela, ctx };
}

/** Foto de celular passa de 5 MB: reduz antes de enviar. */
async function daImagem(arquivo: File): Promise<Foto> {
  const imagem = await createImageBitmap(arquivo, { imageOrientation: 'from-image' }).catch(() => { throw new Error('Não foi possível abrir esta foto. Use uma foto JPG, PNG ou WEBP, ou um PDF.'); });
  const { largura, altura } = medidasDeEnvio(imagem.width, imagem.height);
  const { tela, ctx } = novaTela(largura, altura);
  ctx.drawImage(imagem, 0, 0, largura, altura);
  imagem.close();
  return telaParaFoto(tela);
}

/** Cada página do PDF vira uma imagem. O leitor de PDF só é baixado quando alguém escolhe um PDF. */
async function doPdf(arquivo: File, vagas: number, papel: Papel): Promise<Foto[]> {
  if (arquivo.size > PDF_BYTES_MAXIMOS) throw new Error('O PDF é grande demais (máximo 20 MB).');
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/legacy/build/pdf.worker.min.mjs', import.meta.url).toString();
  const tarefa = pdfjs.getDocument({ data: new Uint8Array(await arquivo.arrayBuffer()), standardFontDataUrl: '/pdfjs/standard_fonts/', wasmUrl: '/pdfjs/wasm/', useWasm: false });
  try {
    const pdf = await tarefa.promise.catch((e: { name?: string }) => {
      throw new Error(e?.name === 'PasswordException' ? papel === 'nota' ? 'Este PDF tem senha. Envie um PDF sem senha ou uma foto da nota.' : 'Este PDF tem senha. Envie um PDF sem senha ou uma foto.' : papel === 'nota' ? 'Não foi possível abrir este PDF. Envie outro arquivo ou uma foto da nota.' : 'Não foi possível abrir este PDF. Envie outro arquivo ou uma foto.');
    });
    // Cortar páginas esconderia itens: melhor recusar e dizer o que fazer.
    if (pdf.numPages > vagas) throw new Error(`Este PDF tem ${pdf.numPages} páginas e só cabem mais ${vagas}. ${papel === 'nota' ? 'Para notas longas, use o XML.' : 'Divida o PDF e envie em partes.'}`);
    const fotos: Foto[] = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const pagina = await pdf.getPage(n);
      const tamanho = pagina.getViewport({ scale: 1 });
      const janela = pagina.getViewport({ scale: LADO_ENVIO / Math.max(tamanho.width, tamanho.height) });
      const { tela } = novaTela(Math.round(janela.width), Math.round(janela.height));
      await pagina.render({ canvas: tela, viewport: janela }).promise;
      fotos.push(await telaParaFoto(tela));
    }
    return fotos;
  } finally { await tarefa.destroy(); }
}

/** Prepara os arquivos na ordem escolhida. Passou do limite de páginas, nada entra. */
export async function prepararArquivos(arquivos: File[], vagas: number, papel: Papel = 'nota'): Promise<Foto[]> {
  const fotos: Foto[] = [];
  for (const a of arquivos) {
    if (fotos.length >= vagas) throw new Error(`Cabem no máximo ${vagas} páginas. Escolha menos arquivos.`);
    if (ehPdf(a)) fotos.push(...await doPdf(a, vagas - fotos.length, papel)); else fotos.push(await daImagem(a));
  }
  return fotos;
}
