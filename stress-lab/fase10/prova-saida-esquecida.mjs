// Fase 10 — C-07 com a regra atual do fechamento: `data` é o dia ainda aberto ("hoje");
// o fechamento encerra os dias ANTERIORES. O cenário do Dia 05 manda `data` = o próprio dia
// da batida, por isso aquele dia não é encerrado e nada é marcado (roteiro do laboratório).
// Aqui: entrada sem saída no dia D, fechamento com data = D+1, e o dia D precisa ficar anotado.
import { req, est, pool, operadores } from '../fase8/comum.mjs';
import { entrar } from '../lib/api.mjs';
import fs from 'fs';

const senha = JSON.parse(fs.readFileSync(new URL('../saida/segredos.json', import.meta.url))).senha;
const resultado = [];
for (const emp of Object.values(est.empresas)) {
  const rh = { ...emp.atores[0], _senha: senha, empresa: { chave: emp.chave } };
  await entrar(rh, { silencioso: true });
  const f = emp.funcionarios.find((x) => !x.usuarioId && !['padeiro', 'garcom', 'cozinheiro'].includes(x.papel));
  // dia de semana recente (dentro da janela de 7 dias, sem justificativa)
  const d = new Date(); d.setUTCDate(d.getUTCDate() - 3); while ([0, 6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() - 1);
  const dia = d.toISOString().slice(0, 10);
  const dMais1 = new Date(d); dMais1.setUTCDate(dMais1.getUTCDate() + 1);
  await pool.query('delete from "Ponto" where "funcionarioId"=$1 and data=$2', [f.id, dia]);
  const b = await req(rh.token, 'POST', '/ponto/manual', { funcionarioId: f.id, tipo: 'ENTRADA', data: dia, hora: '08:00', justificativa: 'Prova C-07 (LAB)' });
  const fe = await req(rh.token, 'POST', '/ponto/fechar-expediente', { data: dMais1.toISOString().slice(0, 10) });
  const p = (await pool.query('select saida, inconsistencia, falta from "Ponto" where "funcionarioId"=$1 and data=$2', [f.id, dia])).rows[0];
  const ok = b.status < 300 && fe.status === 200 && p && !p.saida && !p.falta && /Saída não registrada/.test(p.inconsistencia ?? '');
  resultado.push({ empresa: emp.chave, dia, batida: b.status, fechamento: fe.status, inconsistencia: p?.inconsistencia ?? null, falta: p?.falta ?? null, ok });
  console.log(ok ? 'ok  ' : 'FALHA', emp.chave, dia, b.status, fe.status, p?.inconsistencia ?? '-');
}
fs.mkdirSync(new URL('./resultados/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL('./resultados/prova-saida-esquecida.json', import.meta.url), JSON.stringify(resultado, null, 1));
console.log(resultado.every((r) => r.ok) ? 'APROVADO' : 'REPROVADO', `${resultado.filter((r) => r.ok).length}/${resultado.length}`);
process.exit(0);
