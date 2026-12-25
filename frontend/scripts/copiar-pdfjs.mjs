/**
 * Copia para public/pdfjs o que o leitor de PDF busca só quando precisa: fontes padrão (PDF sem fonte
 * embutida) e os leitores de imagem de PDF escaneado, em JavaScript (a CSP do app não libera WebAssembly).
 * Roda antes do build (npm run build). A pasta não vai para o Git.
 */
import { cpSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const origem = fileURLToPath(new URL('../node_modules/pdfjs-dist/', import.meta.url));
const destino = fileURLToPath(new URL('../public/pdfjs/', import.meta.url));
mkdirSync(`${destino}wasm`, { recursive: true });
cpSync(`${origem}standard_fonts`, `${destino}standard_fonts`, { recursive: true });
for (const f of ['jbig2_nowasm_fallback.js', 'openjpeg_nowasm_fallback.js', 'LICENSE_JBIG2', 'LICENSE_OPENJPEG']) cpSync(`${origem}wasm/${f}`, `${destino}wasm/${f}`);
