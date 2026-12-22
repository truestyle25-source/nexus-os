// Fase 9 — observabilidade no laboratório (só local): sobe o backend com monitor de 15 s,
// faz vendas, derruba o banco no meio e confere no LOG e na rota de monitoramento se dá
// para saber onde, quando, qual operação/módulo/dependência falhou, se gravou e se é seguro repetir.
import fs from 'fs';
import { execSync, spawn } from 'child_process';
import { API, req, operadores, itensAleatorios, corpoVenda, garantirEstoque, pararBanco, subirBanco, matarBackend, esperarPronto
  , dormir, uuid } from '../fase8/comum.mjs';

const LOG = '/root/lab/server.log';
const resultado = { verificacoes: [] };
const ok = (nome, cond, detalhe) => { resultado.verificacoes.push({ nome, ok: Boolean(cond), ...(detalhe !== undefined ? { detalhe } : {}) }); console.log(cond ? 'ok  ' : 'FALHA', nome, detalhe !== undefined ? JSON.stringify(detalhe).slice(0, 200) : ''); };
const linhasDesde = (pos) => fs.readFileSync(LOG, 'utf8').slice(pos).split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

// 1) operadores (antes de reiniciar, para saber o e-mail do "dono da plataforma" do laboratório)
await garantirEstoque();
const ops = await operadores(3);
const [dono, outro] = ops;

// 2) reinicia o backend com monitor de 15 s e o caixa 1 como dono da plataforma (só no laboratório)
matarBackend('SIGTERM'); await dormir(1500);
const env = execSync('bash -c ". /root/lab/env.sh && env"').toString().split('\n').reduce((o, l) => { const i = l.indexOf('='); if (i > 0) o[l.slice(0, i)] = l.slice(i + 1); return o; }, {});
// PLATAFORMA_EXIGIR_2FA=0: o laboratório roda com NODE_ENV=production e o caixa de teste não tem 2 etapas.
Object.assign(env, { OBS_JANELA_MS: '15000', PLATAFORMA_ADMIN_EMAILS: dono.ator.email, PLATAFORMA_EXIGIR_2FA: '0' });
fs.writeFileSync(LOG, '');
spawn('node', ['dist/server.js'], { cwd: '/home/user/nexus-os/backend', env, detached: true, stdio: ['ignore', fs.openSync(LOG, 'a'), fs.openSync(LOG, 'a')] }).unref();
ok('backend subiu', await esperarPronto() !== null);
const inicio = Date.now();

// 3) venda normal: uma linha com rota, módulo, empresa, operador, status e duração
let pos = fs.statSync(LOG).size;
const chave = uuid();
const v = await req(dono.ator.token, 'POST', '/vendas', corpoVenda(dono, itensAleatorios(dono.emp)), { 'x-idempotency-key': chave });
await dormir(1000);
let l = linhasDesde(0).find((x) => x.evento === 'requisicao' && x.rota === '/vendas' && x.metodo === 'POST');
ok('venda gravada', v.status === 201, v.status);
ok('linha da venda tem rota/módulo/empresa/operador/status/duração/id', l && l.modulo === 'vendas' && l.empresaId && l.usuarioId && l.status === 201 && typeof l.duracaoMs === 'number' && l.reqId,
  l && { modulo: l.modulo, status: l.status, duracaoMs: l.duracaoMs, temEmpresa: !!l.empresaId, temUsuario: !!l.usuarioId });
ok('venda: só 1 linha por requisição (sem incoming/completed)', linhasDesde(0).filter((x) => x.msg === 'incoming request' || x.msg === 'request completed').length === 0);

// 4) venda presa no caixa chega ao servidor, com o que o servidor sabe da chave
pos = fs.statSync(LOG).size;
const base = { operacaoId: uuid(), tipo: 'VENDA', situacao: 'PERSISTENTE', tentativas: 5, idadeS: 95, erro: 'O servidor teve um problema. Tente de novo em instantes. (referência 1234abcd)' };
const t1 = await req(dono.ator.token, 'POST', '/telemetria/pdv-fila', { ...base, idempotencyKey: chave });
const chaveNunca = uuid();
const t2 = await req(dono.ator.token, 'POST', '/telemetria/pdv-fila', { ...base, operacaoId: uuid(), situacao: 'DIVERGENCIA', idempotencyKey: chaveNunca });
const t3 = await fetch(API + '/telemetria/pdv-fila', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...base, idempotencyKey: chave }) }).then((r) => r.status);
const t4 = await req(dono.ator.token, 'POST', '/telemetria/pdv-fila', { ...base, idempotencyKey: chave, itens: [{ x: 1 }], situacao: 'OUTRA' });
await dormir(1000);
const filaTodas = linhasDesde(0).filter((x) => x.evento === 'pdv_fila_falha');
const fila = [filaTodas.find((x) => x.idempotencyKey === chave), filaTodas.find((x) => x.idempotencyKey === chaveNunca)];
ok('relato da fila aceito (204) e sem login recusado (401) e formato errado (400)', t1.status === 204 && t2.status === 204 && t3 === 401 && t4.status === 400, [t1.status, t2.status, t3, t4.status]);
ok('relato de chave que o servidor gravou diz CONFIRMADA e venda gravada', fila[0]?.chaveNoServidor === 'CONFIRMADA' && fila[0]?.vendaGravada === true, fila[0] && { chave: fila[0].chaveNoServidor, gravada: fila[0].vendaGravada });
ok('relato de chave que nunca chegou diz NAO_RECEBIDA', fila[1]?.chaveNoServidor === 'NAO_RECEBIDA' && fila[1]?.situacao === 'DIVERGENCIA', fila[1] && { chave: fila[1].chaveNoServidor });
ok('relato da fila tem empresa e operador', fila.every((x) => x?.empresaId && x?.usuarioId));

// 5) rota de monitoramento: só o dono da plataforma
const m403 = await req(outro.ator.token, 'GET', '/plataforma/monitoramento');
const m200 = await req(dono.ator.token, 'GET', '/plataforma/monitoramento');
const rotaVendas = m200.dados?.desdeQueSubiu?.rotasComFalha !== undefined && JSON.stringify(m200.dados).includes('POST /vendas');
ok('monitoramento: outro usuário 403, dono 200', m403.status === 403 && m200.status === 200, [m403.status, m200.status]);
ok('monitoramento mostra tempos por rota (POST /vendas) e banco', rotaVendas, m200.dados?.janelaAtual?.geral);
const textoMon = JSON.stringify(m200.dados);
ok('monitoramento sem e-mail, nome de empresa ou token', !textoMon.includes('@') && !textoMon.includes('(LAB)') && !/eyJ[A-Za-z0-9_-]{10,}/.test(textoMon));

// 6) banco cai: cada falha diz rota, módulo, dependência, se gravou e se é seguro repetir
pos = fs.statSync(LOG).size;
pararBanco();
const quedas = [];
for (let i = 0; i < 6; i++) quedas.push((await req(dono.ator.token, 'GET', '/pdv/caixa/atual', null, {}, 8000)).status);
for (let i = 0; i < 6; i++) quedas.push((await req(dono.ator.token, 'POST', '/vendas', corpoVenda(dono, itensAleatorios(dono.emp)), { 'x-idempotency-key': uuid() }, 8000)).status);
await dormir(1000);
const erros = linhasDesde(pos).filter((x) => x.evento === 'erro_interno');
const errLeitura = erros.find((x) => x.metodo === 'GET');
const errVenda = erros.find((x) => x.metodo === 'POST' && x.rota === '/vendas');
ok('com o banco fora as requisições falham (5xx)', quedas.every((s) => s >= 500), quedas);
ok('falha de leitura: dependência banco, gravação não se aplica, seguro repetir', errLeitura?.dependencia === 'banco' && errLeitura?.persistida === 'nao-se-aplica' && errLeitura?.seguroRepetir === 'sim' && errLeitura?.modulo === 'pdv',
  errLeitura && { rota: errLeitura.rota, modulo: errLeitura.modulo, dependencia: errLeitura.dependencia, codigo: errLeitura.codigo, persistida: errLeitura.persistida, seguroRepetir: errLeitura.seguroRepetir });
ok('falha da venda: dependência banco, não gravou, seguro repetir (chave de idempotência)', errVenda?.dependencia === 'banco' && errVenda?.persistida === 'nao' && errVenda?.seguroRepetir === 'sim',
  errVenda && { rota: errVenda.rota, dependencia: errVenda.dependencia, codigo: errVenda.codigo, persistida: errVenda.persistida, seguroRepetir: errVenda.seguroRepetir });
ok('resposta 500 traz a referência = reqId do log', erros.length > 0 && erros.every((x) => x.reqId));
subirBanco();
ok('backend volta sozinho', await esperarPronto() !== null);

// 7) monitor de 15 s: resumo no log e alerta de limiar (12 falhas em poucas requisições)
pos = 0;
await dormir(17000);
const todas = linhasDesde(0);
const resumo = todas.filter((x) => x.evento === 'metricas');
const limiar = todas.filter((x) => x.evento === 'limiar_ultrapassado');
ok('resumo periódico no log com banco e tempos', resumo.length >= 1 && resumo.at(-1).banco?.ok === true && resumo.some((r) => r.geral?.total > 0), resumo.at(-1) && { banco: resumo.at(-1).banco, geral: resumo.at(-1).geral });
ok('alerta de limiar "taxa-5xx" disparado', limiar.some((x) => x.chave === 'taxa-5xx'), limiar.map((x) => x.texto));

// 8) nada sensível no log inteiro desta rodada
const bruto = fs.readFileSync(LOG, 'utf8');
ok('log sem token, senha ou e-mail', !/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/.test(bruto) && !/"senha"\s*:\s*"[^[]/.test(bruto) && !/[A-Za-z0-9._-]+@[A-Za-z0-9-]+\.[A-Za-z]/.test(bruto), { bytes: bruto.length });

resultado.duracaoS = Math.round((Date.now() - inicio) / 1000);
resultado.aprovado = resultado.verificacoes.every((x) => x.ok);
fs.mkdirSync(new URL('./resultados/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL('./resultados/verificar.json', import.meta.url), JSON.stringify(resultado, null, 1));
console.log(resultado.aprovado ? 'APROVADO' : 'REPROVADO', `${resultado.verificacoes.filter((x) => x.ok).length}/${resultado.verificacoes.length}`);
process.exit(resultado.aprovado ? 0 : 1);
