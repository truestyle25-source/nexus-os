// 16/12/2026 — anexo da conversa do chamado: só foto ou áudio de verdade (confere os bytes).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tipoDoAnexo } from '../src/modules/suporte/suporte-conversa.routes.js';

const pad = (b: number[] | Buffer) => Buffer.concat([Buffer.from(b), Buffer.alloc(16)]);

test('reconhece fotos e áudios pelos primeiros bytes', () => {
  assert.equal(tipoDoAnexo(pad([0x89, 0x50, 0x4e, 0x47]))?.mime, 'image/png');
  assert.equal(tipoDoAnexo(pad([0xff, 0xd8, 0xff, 0xe0]))?.mime, 'image/jpeg');
  assert.equal(tipoDoAnexo(pad(Buffer.from('RIFF0000WEBP')))?.tipo, 'IMAGEM');
  assert.equal(tipoDoAnexo(pad([0x1a, 0x45, 0xdf, 0xa3]))?.mime, 'audio/webm');
  assert.equal(tipoDoAnexo(pad(Buffer.from('OggS')))?.mime, 'audio/ogg');
  assert.equal(tipoDoAnexo(pad(Buffer.from('0000ftypM4A ')))?.mime, 'audio/mp4');
  assert.equal(tipoDoAnexo(pad(Buffer.from('ID3')))?.mime, 'audio/mpeg');
  assert.equal(tipoDoAnexo(pad(Buffer.from('RIFF0000WAVE')))?.mime, 'audio/wav');
});

test('recusa HTML, script, PDF e arquivo curto', () => {
  assert.equal(tipoDoAnexo(pad(Buffer.from('<html><script>alert(1)</script>'))), null);
  assert.equal(tipoDoAnexo(pad(Buffer.from('%PDF-1.7'))), null);
  assert.equal(tipoDoAnexo(Buffer.from([0x89, 0x50])), null);
});
