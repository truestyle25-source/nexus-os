/**
 * Equipe do dia (15/12/2026, ideias do OpenJarvis): quem trabalha, quem está de folga e quem está
 * de férias num dia, lido da escala do RH (EscalaDia). Usado pelo resumo do dono (Painel do dono,
 * envio por e-mail/WhatsApp) e pela habilidade de RH da NEXUS AI.
 *
 * Só leitura. Férias vêm da própria escala: lançar férias grava cada dia com origem FERIAS
 * (escala-banco.service.ts). Funcionário desligado antes do dia não aparece.
 */
import { prisma } from '../../lib/prisma.js';
import { ehDiaValido } from '../../lib/data-calendario.js';

/** "AAAA-MM-DD" do dia no fuso da loja (padrão São Paulo). A escala guarda o dia sem fuso. */
export function diaLocal(agora: Date, fuso = 'America/Sao_Paulo'): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: fuso, year: 'numeric', month: '2-digit', day: '2-digit' }).format(agora);
}

export interface EquipeDoDia {
  dia: string;
  /** Há escala lançada para o dia? Sem escala, as listas vêm vazias e o resumo não fala da equipe. */
  temEscala: boolean;
  trabalham: Array<{ nome: string; entrada: string | null; saida: string | null }>;
  folga: string[];
  ferias: string[];
}

export async function equipeDoDia(empresaId: string, dia: string, filialId?: string | null): Promise<EquipeDoDia> {
  if (!ehDiaValido(dia)) throw new Error('Dia inválido (use AAAA-MM-DD).');
  const linhas = await prisma.escalaDia.findMany({
    where: { empresaId, data: dia },
    select: { funcionarioId: true, entrada: true, saida: true, folga: true, origem: true },
  });
  if (!linhas.length) return { dia, temEscala: false, trabalham: [], folga: [], ferias: [] };
  const inicioDoDia = new Date(`${dia}T00:00:00Z`);
  const funcs = await prisma.funcionario.findMany({
    where: {
      empresaId, id: { in: [...new Set(linhas.map((l) => l.funcionarioId))] },
      ...(filialId ? { filialId } : {}),
      OR: [{ dataDesligamento: null }, { dataDesligamento: { gte: inicioDoDia } }],
    },
    select: { id: true, nome: true },
  });
  const nome = new Map(funcs.map((f) => [f.id, f.nome]));
  const r: EquipeDoDia = { dia, temEscala: false, trabalham: [], folga: [], ferias: [] };
  for (const l of linhas) {
    const n = nome.get(l.funcionarioId);
    if (!n) continue;
    r.temEscala = true;
    if (l.origem === 'FERIAS') r.ferias.push(n);
    else if (l.folga) r.folga.push(n);
    else r.trabalham.push({ nome: n, entrada: l.entrada, saida: l.saida });
  }
  const porNome = (a: string, b: string) => a.localeCompare(b, 'pt-BR');
  r.folga.sort(porNome); r.ferias.sort(porNome);
  r.trabalham.sort((a, b) => (a.entrada ?? '99:99').localeCompare(b.entrada ?? '99:99') || porNome(a.nome, b.nome));
  return r;
}

/** Linhas do resumo (texto simples para e-mail/WhatsApp). Sem escala no dia, nada. */
export function linhasDaEquipe(e: EquipeDoDia | null | undefined): string[] {
  if (!e?.temEscala) return [];
  const lista = (nomes: string[]) => (nomes.length > 8 ? `${nomes.slice(0, 8).join(', ')} e mais ${nomes.length - 8}` : nomes.join(', '));
  return [
    `Equipe hoje: ${e.trabalham.length} trabalhando${e.folga.length ? ` · ${e.folga.length} de folga` : ''}${e.ferias.length ? ` · ${e.ferias.length} de férias` : ''}`,
    ...(e.folga.length ? [`  De folga: ${lista(e.folga)}`] : []),
    ...(e.ferias.length ? [`  De férias: ${lista(e.ferias)}`] : []),
  ];
}
