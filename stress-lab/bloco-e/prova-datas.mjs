// Prova C-02: vencimento 31/02 recusado nas 5 empresas do laboratório; 28/02 aceito.
import fs from 'fs';
import { entrar, chamar } from '../lib/api.mjs';
const est = JSON.parse(fs.readFileSync(new URL('../saida/estado.json', import.meta.url)));
const senha = JSON.parse(fs.readFileSync(new URL('../saida/segredos.json', import.meta.url))).senha;
for (const [chave, emp] of Object.entries(est.empresas)) {
  const a = { ...emp.atores.find((x) => x._segredo2fa), _senha: senha, empresa: { chave: emp.chave } };
  await entrar(a, { silencioso: true });
  const base = { tipo: 'DESPESA', categoria: 'fornecedores', descricao: 'Prova C-02', valor: 10, status: 'PENDENTE' };
  const ruim = await chamar(a, 'POST', '/financeiro', { ...base, vencimento: '2027-02-31' }, { modulo: 'financeiro', operacao: 'Prova C-02', esperado: [400] });
  const ok = await chamar(a, 'POST', '/financeiro', { ...base, vencimento: '2027-02-28' }, { modulo: 'financeiro', operacao: 'Prova C-02' });
  console.log(`${chave}: 31/02 → HTTP ${ruim.status} (${JSON.stringify(ruim.dados?.detalhes?.[0]?.message ?? ruim.dados?.error)}); 28/02 → HTTP ${ok.status}, vencimento ${String(ok.dados?.vencimento).slice(0, 10)}`);
}
