import { prisma } from '../../src/lib/prisma.js';

/**
 * Dados de teste isolados (empresa, filial e operador de caixa) que os testes
 * de PDV/RH usam. Antes eles precisavam ser criados à mão pelo
 * scripts/fixtures-pdv-test.sql; agora cada teste chama esta função, que cria
 * o que faltar e não mexe no que já existe (pode rodar quantas vezes quiser).
 *
 * Só funciona no banco de teste: os ids são fixos e começam com "pdv-audit-test-".
 */
export const FIXTURE_PDV = {
  empresaId: 'pdv-audit-test-empresa',
  filialId: 'pdv-audit-test-filial',
  operadorId: 'pdv-audit-test-operador',
} as const;

const PERMISSOES_OPERADOR: Array<[string, string]> = [
  ['pdv', 'visualizar'], ['pdv', 'criar'], ['pdv', 'editar'], ['vendas', 'visualizar'], ['vendas', 'criar'],
];

export async function garantirFixturePdv() {
  const { empresaId, filialId, operadorId } = FIXTURE_PDV;
  await prisma.empresa.upsert({ where: { id: empresaId }, update: {}, create: { id: empresaId, nome: 'Empresa isolada testes PDV' } as any });
  await prisma.filial.upsert({
    where: { id: filialId }, update: {},
    create: { id: filialId, empresaId, nome: 'Filial isolada testes PDV', status: 'ATIVO', fusoHorario: 'America/Sao_Paulo' } as any,
  });
  await prisma.usuario.upsert({
    where: { id: operadorId }, update: {},
    create: {
      id: operadorId, empresaId, filialId, nome: 'Operador isolado testes PDV',
      email: `${operadorId}@nexus.test`, senhaHash: 'fixture-isolada-nao-usada', status: 'ATIVO',
    } as any,
  });
  for (const [modulo, acao] of PERMISSOES_OPERADOR) {
    const existe = await prisma.permissao.findFirst({ where: { usuarioId: operadorId, modulo, acao } });
    if (!existe) await prisma.permissao.create({ data: { usuarioId: operadorId, modulo, acao, permitido: true } as any });
  }
  return FIXTURE_PDV;
}
