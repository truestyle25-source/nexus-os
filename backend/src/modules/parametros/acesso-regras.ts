/**
 * Configurações › Segurança aplicadas em toda requisição autenticada:
 *  - senha vencida (seguranca.senhaValidadeDias): só deixa trocar a senha, ver a conta e sair;
 *  - horário de acesso da equipe (seguranca.horarioAcessoEquipe): operador e supervisor
 *    fora do horário não usam o sistema (gestores e financeiro não têm restrição).
 */
import { dentroDoHorario, horaNoFuso } from './catalogo.js';
import { fusoDaEmpresa, valoresEfetivos } from './parametros.service.js';

/** Rotas que sempre ficam abertas para a pessoa resolver a situação. */
const SEMPRE_ABERTAS = /^\/(auth\/(me|logout|alterar-senha|dois-fatores)|usuarios\/me)(\/|\?|$)/;
export const CARGOS_COM_HORARIO = new Set(['OPERADOR', 'SUPERVISOR']);

export function senhaVencida(senhaDesde: Date | null, dias: number, agora = Date.now()): boolean {
  if (!dias || !senhaDesde) return false;
  return agora - senhaDesde.getTime() > dias * 86_400_000;
}

export async function foraDoHorario(empresaId: string, cargo: string | null, agora = new Date()): Promise<string | null> {
  if (!cargo || !CARGOS_COM_HORARIO.has(cargo.toUpperCase())) return null;
  const faixa = String((await valoresEfetivos(empresaId, null))['seguranca.horarioAcessoEquipe'].valor ?? '');
  if (!faixa) return null;
  return dentroDoHorario(faixa, horaNoFuso(await fusoDaEmpresa(empresaId), agora)) ? null : faixa;
}

export async function regraDeAcesso(
  empresaId: string,
  u: { cargo: string | null; senhaDesde: Date | null },
  url: string,
): Promise<{ error: string; codigo: string } | null> {
  if (SEMPRE_ABERTAS.test(url)) return null;
  try {
    const regras = await valoresEfetivos(empresaId, null);
    const dias = Number(regras['seguranca.senhaValidadeDias'].valor);
    if (senhaVencida(u.senhaDesde, dias)) {
      return { error: `Sua senha venceu (a empresa pede troca a cada ${dias} dias). Troque a senha em Configurações › Minha Conta.`, codigo: 'SENHA_VENCIDA' };
    }
    const faixa = await foraDoHorario(empresaId, u.cargo);
    if (faixa) return { error: `Fora do horário de acesso da equipe (${faixa.replace('-', ' às ')}).`, codigo: 'FORA_DO_HORARIO' };
  } catch {
    // Falha ao ler a configuração não derruba o sistema: vale a regra antiga (sem restrição).
  }
  return null;
}
