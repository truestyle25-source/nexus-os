// Matriz de permissões (Fase 5): cargo × tela do menu, ramo × tela, a partir do código real.
import { CARGOS, ROTULO_CARGO, permissoesDoCargo } from '../../backend/src/lib/permissoes-catalogo.js';
import { modulosDoPlano, RAMOS } from '../../backend/src/modules/assinatura/planos.js';
import { ACESSO_POR_ROTA, ACESSO_ABA_CONFIG, podeAcessar, podeVerAbaConfig } from '../../frontend/lib/acessoMenu.js';
const telas = ['/', ...Object.keys(ACESSO_POR_ROTA)];
const perms = Object.fromEntries(CARGOS.map((c) => [c, permissoesDoCargo(c).map((p) => `${p.modulo}:${p.acao}`)]));
const out: any = { cargos: {}, abasConfig: {}, ramos: {} };
for (const c of CARGOS) {
  out.cargos[c] = { rotulo: ROTULO_CARGO[c], telas: telas.filter((t) => podeAcessar(t, perms[c])), permissoes: perms[c] };
  out.abasConfig[c] = Object.keys(ACESSO_ABA_CONFIG).filter((a) => podeVerAbaConfig(a, perms[c]));
}
for (const r of RAMOS) for (const p of ['ESSENCIAL', 'COMPLETO', 'REDE']) out.ramos[`${r}/${p}`] = modulosDoPlano(p, r);
console.log(JSON.stringify(out, null, 1));
