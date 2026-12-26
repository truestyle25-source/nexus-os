// Contrato de GET /indicadores/ramo e a forma de escrever cada valor.

export type FormatoIndicador = 'REAIS' | 'REAIS_INTEIRO' | 'PERCENTUAL' | 'NUMERO' | 'MINUTOS' | 'VEZES';

export interface IndicadoresRamo {
  mes: string;
  filialId: string | null;
  ramo: string | null;
  saude: Array<{ id: string; titulo: string; valor: number | null; formato: FormatoIndicador; detalhe: string; nota: string | null; tom: 'BOM' | 'RUIM' | 'NEUTRO' }>;
  secoes: Array<{
    ramo: string;
    nome: string;
    cartoes: IndicadoresRamo['saude'];
    grafico: { titulo: string; detalhe: string; formato: FormatoIndicador; vazio: string; barras: Array<{ rotulo: string; valor: number }> };
  }>;
}

const numero = (v: number, minimo: number, maximo = minimo) => v.toLocaleString('pt-BR', { minimumFractionDigits: minimo, maximumFractionDigits: maximo });

export function textoDoValor(valor: number | null, formato: FormatoIndicador): string {
  if (valor === null || !Number.isFinite(valor)) return '—';
  const sinal = valor < 0 ? '-' : '';
  const v = Math.abs(valor);
  switch (formato) {
    case 'REAIS': return `${sinal}R$ ${numero(v, 2)}`;
    case 'REAIS_INTEIRO': return `${sinal}R$ ${numero(v, 0)}`;
    case 'PERCENTUAL': return `${sinal}${numero(v, 0, 1)}%`;
    case 'MINUTOS': return `${sinal}${numero(v, 0)} min`;
    case 'VEZES': return `${sinal}${numero(v, 1)}x`;
    default: return `${sinal}${numero(v, 1)}`;
  }
}

/** Mês atual e os 11 anteriores (AAAA-MM), no calendário do navegador. */
export function ultimosMeses(hoje = new Date()): Array<{ valor: string; rotulo: string }> {
  const nomes = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
  return Array.from({ length: 12 }, (_, i) => {
    const d = new Date(hoje.getFullYear(), hoje.getMonth() - i, 1);
    return { valor: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`, rotulo: `${nomes[d.getMonth()]} de ${d.getFullYear()}` };
  });
}

/** Primeiro e último dia do mês; no mês em andamento, até hoje. */
export function diasDoMes(mes: string, hoje = new Date()): { inicio: string; fim: string } {
  const [ano, m] = mes.split('-').map(Number);
  const dois = (n: number) => String(n).padStart(2, '0');
  const atual = hoje.getFullYear() === ano && hoje.getMonth() + 1 === m;
  return { inicio: `${mes}-01`, fim: `${mes}-${dois(atual ? hoje.getDate() : new Date(ano, m, 0).getDate())}` };
}
