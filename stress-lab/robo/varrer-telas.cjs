// Robô de telas: abre cada tela do NEXUS (frontend real + backend de homologação) com um
// usuário fictício, conta os elementos interativos e clica em cada botão, um por vez
// (recarregando a tela antes de cada clique). Para cada clique registra: chamadas à API
// (método, rota, status), erros no console, janelas de confirmação, mudança de tela e se algo abriu.
// Botões destrutivos ou de saída são listados, mas não clicados (para não estragar o cenário).
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const APP = process.env.ROBO_APP || 'http://localhost:4300';
const LAB = 'http://127.0.0.1:4400';
const SAIDA = process.argv[2] || path.join(__dirname, '..', 'saida', 'robo');
const PERFIS = (process.argv[3] || 'SUPERMERCADO:gerente').split(',').map((x) => x.split(':'));
const MAX_CLIQUES = Number(process.env.ROBO_MAX_CLIQUES || 60);
const TODAS_TELAS = ['', 'pdv', 'vendas', 'produtos', 'estoque', 'compras', 'fornecedores', 'clientes', 'financeiro', 'fluxo', 'dre', 'fiscal', 'rh', 'ponto', 'radar-organizacional', 'metas', 'indicadores', 'relatorios', 'alertas', 'mesas', 'cozinha', 'gondola', 'moda', 'chat', 'ia', 'nexus-ai', 'intelligence', 'importacao', 'central-integracoes', 'configuracoes', 'usuarios', 'assinatura', 'auditoria', 'ajuda', 'admin', 'plataforma', 'pesquisa', 'products'];
const TELAS = process.env.ROBO_TELAS ? process.env.ROBO_TELAS.split(',').map((t) => (t === 'inicio' ? '' : t)) : TODAS_TELAS;
const NAO_CLICAR = /sair|logout|excluir|apagar|remover|desligar|encerrar|desativar|cancelar venda|anonimizar|limpar|zerar|resetar|arquivar/i;
fs.mkdirSync(path.join(SAIDA, 'fotos'), { recursive: true });

const linhas = [['perfil', 'tela', 'elemento', 'tipo', 'rotulo', 'clicado', 'resultado', 'chamadas_api', 'erros_console', 'observacao']];
const resumoTelas = [];
const csv = (v) => '"' + String(v ?? '').replace(/"/g, '""').replace(/\s+/g, ' ').slice(0, 300) + '"';

async function token(empresa, papel) {
  const r = await fetch(`${LAB}/interno/token?empresa=${empresa}&papel=${papel}`);
  if (!r.ok) throw new Error(`sem token para ${empresa}/${papel}`);
  return r.json();
}

async function abrir(contexto, rota) {
  const page = await contexto.newPage();
  const chamadas = []; const erros = [];
  page.on('response', (r) => { const u = r.url(); if (u.startsWith('http://localhost:4333')) chamadas.push(`${r.request().method()} ${u.replace('http://localhost:4333', '').split('?')[0]} ${r.status()}`); });
  page.on('console', (m) => { if (m.type() === 'error') erros.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => erros.push('EXCEÇÃO: ' + String(e.message).slice(0, 200)));
  page.on('dialog', (d) => { erros.push(`janela: ${d.message().slice(0, 120)}`); d.dismiss().catch(() => {}); });
  await page.goto(`${APP}/${rota}`, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch((e) => erros.push('NAVEGAÇÃO: ' + e.message.slice(0, 120)));
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(400);
  return { page, chamadas, erros };
}

async function elementos(page) {
  return page.evaluate(() => {
    const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
    const todos = [...document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [role=tab], [role=button]')].filter(vis);
    const main = document.querySelector('main') || document.body;
    return {
      total: todos.length,
      porTipo: todos.reduce((c, el) => { const t = el.getAttribute('role') === 'tab' ? 'aba' : el.tagName.toLowerCase(); c[t] = (c[t] || 0) + 1; return c; }, {}),
      botoes: [...main.querySelectorAll('button, [role=tab], [role=button]')].filter(vis).map((el, i) => ({ i, rotulo: (el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || '').trim().slice(0, 60), desabilitado: el.disabled || el.getAttribute('aria-disabled') === 'true', tipo: el.getAttribute('role') === 'tab' ? 'aba' : 'botao' })),
      texto: (main.innerText || '').slice(0, 200),
    };
  });
}

(async () => {
  const navegador = await chromium.launch();
  for (const [empresa, papel] of PERFIS) {
    const t = await token(empresa, papel);
    const perfil = `${empresa}/${papel}`;
    const contexto = await navegador.newContext({ viewport: { width: 1440, height: 900 } });
    await contexto.addCookies([{ name: 'nexus_auth', value: '1', domain: 'localhost', path: '/' }]);
    await contexto.addInitScript((tk) => { try { localStorage.setItem('nexus_token', tk); } catch {} }, t.token);
    for (const tela of TELAS) {
      const { page, chamadas, erros } = await abrir(contexto, tela);
      const url = page.url();
      const el = await elementos(page).catch(() => ({ total: 0, porTipo: {}, botoes: [], texto: '' }));
      const falhasApi = chamadas.filter((c) => / (4\d\d|5\d\d)$/.test(c) && !/ 404$/.test(c));
      await page.screenshot({ path: path.join(SAIDA, 'fotos', `${empresa}-${papel}-${tela || 'inicio'}.png`) }).catch(() => {});
      resumoTelas.push({ perfil, tela: tela || 'inicio', urlFinal: url.replace(APP, ''), elementos: el.total, porTipo: el.porTipo, botoes: el.botoes.length, chamadasAoAbrir: chamadas.length, falhasApi, errosConsole: erros });
      await page.close();
      if (!url.includes(`/${tela}`) && tela) continue; // tela redirecionou (sem acesso / não é do ramo)
      let cliques = 0;
      for (const b of el.botoes) {
        if (cliques >= MAX_CLIQUES) break;
        const id = `${tela || 'inicio'}#${b.i}`;
        if (b.desabilitado) { linhas.push([perfil, tela || 'inicio', id, b.tipo, b.rotulo, 'não', 'DESABILITADO', '', '', '']); continue; }
        if (NAO_CLICAR.test(b.rotulo)) { linhas.push([perfil, tela || 'inicio', id, b.tipo, b.rotulo, 'não', 'NÃO TESTADO', '', '', 'ação destrutiva ou de saída: não clicada no robô']); continue; }
        cliques++;
        const s = await abrir(contexto, tela);
        const antesCh = s.chamadas.length; const antesErr = s.erros.length;
        const antesHtml = await s.page.evaluate(() => document.body.innerHTML.length).catch(() => 0);
        let resultado = 'RESPONDEU'; let obs = '';
        try {
          const alvo = s.page.locator('main button, main [role=tab], main [role=button]').filter({ visible: true }).nth(b.i);
          await alvo.click({ timeout: 4000 });
          await s.page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
          await s.page.waitForTimeout(500);
        } catch (e) { resultado = 'NÃO CLICÁVEL'; obs = e.message.split('\n')[0].slice(0, 140); }
        const novas = s.chamadas.slice(antesCh); const novosErros = s.erros.slice(antesErr);
        const depoisHtml = await s.page.evaluate(() => document.body.innerHTML.length).catch(() => 0);
        const mudouUrl = s.page.url() !== `${APP}/${tela}` && !(tela === '' && s.page.url() === `${APP}/`);
        if (resultado === 'RESPONDEU') {
          if (novas.some((c) => / 5\d\d$/.test(c))) resultado = 'ERRO 5xx';
          else if (novosErros.some((e) => e.startsWith('EXCEÇÃO'))) resultado = 'EXCEÇÃO NA TELA';
          else if (novas.some((c) => / 4\d\d$/.test(c))) resultado = 'API RECUSOU (4xx)';
          else if (!novas.length && !mudouUrl && Math.abs(depoisHtml - antesHtml) < 20) resultado = 'SEM EFEITO VISÍVEL';
          if (mudouUrl) obs = `foi para ${s.page.url().replace(APP, '')}`;
        }
        linhas.push([perfil, tela || 'inicio', id, b.tipo, b.rotulo, 'sim', resultado, novas.join(' | '), novosErros.join(' | '), obs]);
        await s.page.close();
      }
      fs.writeFileSync(path.join(SAIDA, 'botoes.csv'), linhas.map((l) => l.map(csv).join(',')).join('\n'));
      fs.writeFileSync(path.join(SAIDA, 'telas.json'), JSON.stringify(resumoTelas, null, 1));
      process.stdout.write(`${perfil} ${tela || 'inicio'}: ${el.total} elementos, ${cliques} cliques\n`);
    }
    await contexto.close();
  }
  await navegador.close();
})();
