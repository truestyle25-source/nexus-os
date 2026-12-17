// Prova D-01: compra de produto por KG nas empresas do laboratório (sem unidades cadastradas),
// enviada como a tela envia (sem unidade de compra). Uso: node bloco-e/prova-compra-kg.mjs
import fs from 'fs';
import { entrar, chamar } from '../lib/api.mjs';
const est = JSON.parse(fs.readFileSync(new URL('../saida/estado.json', import.meta.url)));
const senha = JSON.parse(fs.readFileSync(new URL('../saida/segredos.json', import.meta.url))).senha;
for (const chave of ['SUPERMERCADO', 'RESTAURANTE', 'PADARIA']) {
  const emp = est.empresas[chave];
  const a = { ...emp.atores.find((x) => x.papel === 'gerente'), _senha: senha, empresa: { chave: emp.chave } };
  await entrar(a, { silencioso: true });
  const ctx = { modulo: 'compras', operacao: 'Prova D-01' };
  const kg = emp.produtos.find((p) => String(p.unidade).toUpperCase() === 'KG');
  const filial = emp.filiais?.[0] ?? emp.filial;
  const forn = emp.fornecedores[0];
  const r = await chamar(a, 'POST', '/compras', { filialId: filial.id, fornecedorId: forn.id, itens: [{ produtoId: kg.id, quantidade: 12.5, valorUnit: 6.4 }] }, ctx);
  const item = r.dados?.itens?.[0];
  console.log(`${chave}: ${kg.nome} 12,5 kg → HTTP ${r.status}${item ? ` (unidade ${item.unidadeCompra}, base ${item.quantidadeBase})` : ` ${JSON.stringify(r.dados).slice(0, 160)}`}`);
}
