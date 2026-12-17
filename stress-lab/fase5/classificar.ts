// Classifica cada clique do robô (Fase 5) nas categorias pedidas pelo Samuel.
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { rotaNoPlano } from '../../backend/src/modules/assinatura/planos.ts';
// Conferidos um a um (verificar.cjs, lendo o texto da tela, janelas e downloads).
function conferido(tela: string, rot: string): [string, string] | null {
  if (tela === 'pdv' && /Dinheiro/.test(rot)) return ['Informativo', 'forma de pagamento já selecionada'];
  if (tela === 'pdv' && /PIX/.test(rot)) return ['Funcional', 'troca a forma e abre o campo de valor'];
  if (tela === 'pdv') return ['Dependente de configuração', 'caixa fechado: o PDV só lista produtos com o caixa aberto (aviso na tela)'];
  if (/mostrar/.test(rot)) return ['Funcional', 'mostra o salário (o robô não viu: o texto tem quase o mesmo tamanho)'];
  if (rot === 'Bloquear') return ['Funcional', 'pede confirmação antes de bloquear (o robô recusa confirmações)'];
  if (tela === 'compras') return ['Funcional', 'abre o histórico/a compra (conferido)'];
  if (tela === 'inicio' && /Ontem|Ano|Recolher|Saídas/.test(rot)) return ['Funcional', 'troca o período/painel (conferido)'];
  if (rot === 'ANALISAR') return ['Sem implementação → corrigido', 'com o campo vazio não fazia nada; agora avisa o que escrever'];
  if (/^R\$ \d/.test(rot)) return ['Funcional', 'preenche o valor do campo (valor de campo não aparece no texto)'];
  if (tela === 'assinatura') return ['Funcional', 'escolhe a forma/periodicidade da cobrança (a seleção muda só a cor)'];
  if (/Crear usuario|Criar usuário|Create user/.test(rot)) return ['Funcional', 'formulário vazio: o navegador mostra "preencha este campo" (validação nativa)'];
  if (tela === 'alertas' && rot === 'Avisos') return ['Informativo', 'filtro sem dados diferentes no laboratório'];
  if (tela === 'relatorios' && rot === 'Vendas') return ['Informativo', 'aba que já estava selecionada'];
  if (rot === 'Selecionar Todas') return ['Informativo', 'nenhuma meta no laboratório para selecionar'];
  if (/^(Mês|30 dias|NF-e|REAIS|Painel do dono|Balança|Ativos|Ativo|Saldo)/.test(rot)) return ['Informativo', 'aba/filtro que já estava selecionado'];
  return null;
}
const dir = process.argv[2];
const modulos: Record<string, string[]> = JSON.parse(readFileSync(new URL('./modulos.json', import.meta.url), 'utf8'));
function csv(t: string): string[][] {
  const out: string[][] = []; let row: string[] = []; let cur = ''; let q = false;
  for (let i = 0; i < t.length; i++) { const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(cur); cur = ''; } else if (c === '\n') { row.push(cur); out.push(row); row = []; cur = ''; } else if (c !== '\r') cur += c; }
  if (cur || row.length) { row.push(cur); out.push(row); } return out;
}
const JA_ATIVO = /^(Todos|Todas|Todos \d+|Todos \(|Todas \(|Visão Geral|Lista|Grade|Validade|Salão|Cadastro|Este mês|Hoje|Português|Pedidos|Resumo|Geral|Nova conversa|Dia|Ativo \()/i;
const ARQUIVO = /export|csv|pdf|imprimir|baixar|download|anexar|xlsx|planilha|modelo/i;
const out: string[][] = [['perfil', 'tela', 'elemento', 'tipo', 'rotulo', 'resultado_robo', 'categoria', 'motivo', 'chamadas_recusadas']];
for (const sub of readdirSync(dir)) {
  const f = `${dir}/${sub}/botoes.csv`; if (!existsSync(f)) continue;
  const [cab, ...linhas] = csv(readFileSync(f, 'utf8')); const ix = (k: string) => cab.indexOf(k);
  const empresa = sub.split('-')[0];
  for (const l of linhas) {
    if (l.length < 5) continue;
    const res = l[ix('resultado')], rot = l[ix('rotulo')], tela = l[ix('tela')];
    const chamadas = (l[ix('chamadas_api')] || '').split(' | ').filter(Boolean);
    const ruins = chamadas.filter((c) => !/ (2|3)\d\d$/.test(c));
    let cat = '', mot = '';
    if (res === 'RESPONDEU') { cat = 'Funcional'; mot = chamadas.length ? 'servidor respondeu' : 'a tela mudou'; }
    else if (res === 'DESABILITADO') { cat = 'Desabilitado intencionalmente'; mot = 'espera preencher/selecionar antes'; }
    else if (res === 'NÃO TESTADO') { cat = 'Não clicado (proteção do teste)'; mot = 'excluir, sair, cancelar ou ação sem volta'; }
    else if (res === 'NÃO CLICÁVEL') { cat = 'Não alcançado pelo robô'; mot = 'a tela mudou com um clique anterior (aba/janela) e o botão saiu da lista; não é defeito'; }
    else if (res === 'ERRO 5xx') {
      if (ruins.some((c) => c.includes('/tts'))) { cat = 'Dependente de integração externa'; mot = 'voz (Edge TTS) sem internet no laboratório'; }
      else if (ruins.some((c) => c.includes('/ponto/sincronizar'))) { cat = 'Dependente de integração externa'; mot = 'relógio de ponto ControlID não existe no laboratório (502)'; }
      else if (ruins.some((c) => /\/assinatura\/checkout 503$/.test(c))) { cat = 'Dependente de integração externa'; mot = 'cobrança (Asaas/InfinitePay) não ligada no laboratório (503 com aviso)'; }
      else if (ruins.some((c) => c.includes('/garcom/painel'))) { cat = 'Com defeito (corrigido na Fase 5)'; mot = 'pedido do QR fora do formato derrubava o painel do garçom'; }
      else { cat = 'Com defeito'; mot = 'erro do servidor'; }
    } else if (res.startsWith('API RECUSOU')) {
      const plano = ruins.filter((c) => { const [m, u] = c.split(' '); return / 403$/.test(c) && !rotaNoPlano(modulos[empresa] ?? null, u, m); });
      if (ruins.some((c) => / 503$/.test(c))) { cat = 'Dependente de integração externa'; mot = 'cobrança (Asaas) não ligada no laboratório'; }
      else if (plano.length && plano.length === ruins.filter((c) => / 403$/.test(c)).length && ruins.every((c) => / 403$/.test(c))) { cat = 'Bloqueado por permissão (ramo/plano)'; mot = 'tela/aba de outro ramo ou fora do plano (C-09)'; }
      else if (ruins.every((c) => / 403$/.test(c))) { cat = 'Bloqueado por permissão (cargo)'; mot = 'o cargo não tem a permissão (C-10)'; }
      else if (ruins.some((c) => /^POST \/painel-dono\/envios 400$/.test(c))) { cat = 'Funcional'; mot = 'formulário vazio: o servidor recusou e a tela mostrou o motivo (validação)'; }
      else if (ruins.some((c) => /\/f4seed/.test(c))) { cat = 'Dado de laboratório'; mot = 'registro semeado na Fase 4 com valores fictícios inválidos; o servidor recusou corretamente'; }
      else { cat = 'A revisar'; mot = ruins.join(' '); }
    } else if (res === 'SEM EFEITO VISÍVEL') {
      if (ARQUIVO.test(rot)) { cat = 'Funcional'; mot = 'baixa arquivo, imprime ou abre a escolha de arquivo (o robô não vê)'; }
      else if (JA_ATIVO.test(rot)) { cat = 'Informativo'; mot = 'aba/filtro que já estava selecionado'; }
      else if (l[ix('tipo')] === 'aba') { cat = 'Informativo'; mot = 'filtro sem dados diferentes no laboratório'; }
      else { const c = conferido(tela, rot); if (c) [cat, mot] = c; else { cat = 'A revisar'; mot = 'sem chamada e sem mudança visível'; } }
    } else { cat = 'A revisar'; mot = res; }
    out.push([l[0], tela, l[ix('elemento')], l[ix('tipo')], rot, res, cat, mot, ruins.join(' ')]);
  }
}
const esc = (v: string) => `"${String(v ?? '').replace(/"/g, '""')}"`;
writeFileSync(`${dir}/classificacao.csv`, out.map((r) => r.map(esc).join(',')).join('\n') + '\n');
const cont: Record<string, number> = {};
for (const r of out.slice(1)) cont[r[6]] = (cont[r[6]] ?? 0) + 1;
console.log(JSON.stringify({ total: out.length - 1, cont }, null, 1));
