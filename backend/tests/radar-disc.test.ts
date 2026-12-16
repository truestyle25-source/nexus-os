/**
 * Testa o cálculo do DISC.
 *
 * O foco NÃO é "o resultado parece razoável" — é que o número seja DETERMINÍSTICO
 * e que a soma seja sempre 100. Um percentual de perfil comportamental que não
 * fecha é pior que não existir, porque o gestor confia no número.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  calcularDisc,
  QUESTIONARIO_DISC,
  TOTAL_PERGUNTAS_DISC,
  FATORES_DISC,
  definirVigenciasDisc,
  alternativasEmOrdemDeExibicao,
  PERFIS_DISC,
  perguntaParaRamo,
  type RamoDisc,
  type FatorDisc,
} from '../src/modules/radar/radar.disc.ts';

/**
 * Monta respostas: MAIS parecida = fator desejado; MENOS parecida = o fator
 * indicado em `menos` (ou o "oposto" clássico do mais, quando omitido).
 */
const OPOSTO: Record<FatorDisc, FatorDisc> = { D: 'S', I: 'C', S: 'D', C: 'I' };
function responder(comPorFator: FatorDisc[], menos?: FatorDisc[]) {
  return QUESTIONARIO_DISC.map((p, i) => {
    const alvo = comPorFator[i % comPorFator.length];
    const baixo = menos ? menos[i % menos.length] : OPOSTO[alvo];
    return {
      perguntaId: p.id,
      alternativaId: p.alternativas.find((a) => a.fator === alvo)!.id,
      menosId: p.alternativas.find((a) => a.fator === baixo)!.id,
    };
  });
}

test('questionário: 24 perguntas, 4 alternativas, um fator por alternativa, ids novos', () => {
  assert.equal(TOTAL_PERGUNTAS_DISC, 24);
  const ids = new Set<string>();
  for (const p of QUESTIONARIO_DISC) {
    assert.ok(!/^q\d+$/.test(p.id), `${p.id} não pode reaproveitar id da versão antiga`);
    ids.add(p.id);
    assert.equal(p.alternativas.length, 4, `${p.id} deve ter 4 alternativas`);
    const fatores = p.alternativas.map((a) => a.fator).sort();
    assert.deepEqual(fatores, ['C', 'D', 'I', 'S'], `${p.id} deve cobrir os 4 fatores uma vez`);
  }
  assert.equal(ids.size, 24, 'ids únicos');
});

test('ordem exibida: embaralhada, estável e sem padrão de letra', () => {
  const primeiraPorFator: Record<FatorDisc, number> = { D: 0, I: 0, S: 0, C: 0 };
  for (const p of QUESTIONARIO_DISC) {
    const a = alternativasEmOrdemDeExibicao(p);
    const b = alternativasEmOrdemDeExibicao(p);
    assert.deepEqual(a.map((x) => x.id), b.map((x) => x.id), 'mesma pergunta, mesma ordem');
    assert.deepEqual(a.map((x) => x.id).sort(), ['a', 'b', 'c', 'd'], 'não perde alternativa');
    primeiraPorFator[a[0].fator]++;
  }
  // Nenhum fator ocupa a primeira posição em mais da metade das perguntas.
  for (const f of FATORES_DISC) {
    assert.ok(primeiraPorFator[f] <= 12, `${f} aparece primeiro em ${primeiraPorFator[f]} de 24`);
  }
});

test('soma sempre 100 com respostas completas', () => {
  for (const padrao of [['D'], ['I'], ['S'], ['C'], ['D', 'I'], ['S', 'C'], ['D', 'S'], ['I', 'C']]) {
    const r = calcularDisc(responder(padrao as FatorDisc[]));
    const soma = r.D + r.I + r.S + r.C;
    assert.equal(soma, 100, `padrão ${padrao} somou ${soma}`);
    assert.equal(r.answered, 24);
  }
});

test('D em tudo como mais e S como menos: D 50%, I 25%, S 0%, C 25%', () => {
  const r = calcularDisc(responder(['D'], ['S']));
  assert.deepEqual([r.D, r.I, r.S, r.C], [50, 25, 0, 25]);
  assert.equal(r.predominante, 'D');
  assert.equal(r.secundario, 'I', 'empate I/C desempata na ordem clássica');
});

test('pergunta sem a marcação de MENOS não conta como respondida', () => {
  const r = calcularDisc(QUESTIONARIO_DISC.map((p) => ({ perguntaId: p.id, alternativaId: 'a' })));
  assert.equal(r.answered, 0);
});

test('mais e menos na mesma alternativa não contam', () => {
  const r = calcularDisc(QUESTIONARIO_DISC.map((p) => ({ perguntaId: p.id, alternativaId: 'a', menosId: 'a' })));
  assert.equal(r.answered, 0);
});

test('resposta da versão antiga (q1..q12) é ignorada', () => {
  const r = calcularDisc([{ perguntaId: 'q1', alternativaId: 'a', menosId: 'b' }]);
  assert.equal(r.answered, 0);
  assert.equal(r.total, 24);
});

test('última resposta da mesma pergunta vence', () => {
  const p = QUESTIONARIO_DISC[0];
  const idDe = (f: FatorDisc) => p.alternativas.find((a) => a.fator === f)!.id;
  const r = calcularDisc([
    { perguntaId: p.id, alternativaId: idDe('D'), menosId: idDe('S') },
    { perguntaId: p.id, alternativaId: idDe('C'), menosId: idDe('I') },
  ]);
  assert.equal(r.answered, 1);
  assert.deepEqual(r.pontos, { D: 1, I: 0, S: 1, C: 2 });
});

test('nenhuma resposta não quebra', () => {
  const r = calcularDisc([]);
  assert.equal(r.answered, 0);
  assert.equal(r.D + r.I + r.S + r.C, 0);
  assert.equal(r.total, 24);
});

test('percentual nunca sai negativo nem acima de 100 e sempre soma 100', () => {
  let conferidas = 0;
  for (const mais of FATORES_DISC) for (const menos of FATORES_DISC) for (const mais2 of FATORES_DISC) {
    if (mais === menos) continue;
    const menos2 = OPOSTO[mais2];
    const r = calcularDisc(responder([mais, mais, mais2], [menos, menos, menos2]));
    for (const f of FATORES_DISC) assert.ok(r[f] >= 0 && r[f] <= 100);
    assert.equal(r.D + r.I + r.S + r.C, 100);
    conferidas++;
  }
  assert.ok(conferidas >= 48);
});

test('ramo: ninguém recebe pergunta do dia a dia de outro ramo', () => {
  const proibido: Record<RamoDisc, RegExp> = {
    ROUPAS: /pedido|prato|card[aá]pio|comanda|cozinha|insumo|ingrediente|gôndola|por quilo/i,
    ALIMENTACAO: /peça|provador|tamanho|look|coleção|etiqueta|gôndola|por quilo/i,
    MERCADO: /peça|provador|look|coleção|prato|card[aá]pio|comanda|cozinha|insumo/i,
    OUTRO: /peça|provador|look|coleção|prato|card[aá]pio|comanda|cozinha|insumo|gôndola/i,
  };
  for (const ramo of Object.keys(proibido) as RamoDisc[]) {
    for (const original of QUESTIONARIO_DISC) {
      const p = perguntaParaRamo(original, ramo);
      const textos = [p.texto, ...p.alternativas.map((a) => a.texto)].join(' | ');
      assert.ok(!proibido[ramo].test(textos), `${ramo} ${p.id}: ${textos}`);
      // O fator de cada letra é o mesmo em todos os ramos.
      assert.deepEqual(p.alternativas.map((a) => [a.id, a.fator]), original.alternativas.map((a) => [a.id, a.fator]));
    }
    for (const f of FATORES_DISC) assert.ok(PERFIS_DISC[f].ondeRende[ramo], `${f} sem onde rende para ${ramo}`);
  }
});

test('relatório: todo fator tem textos completos', () => {
  for (const f of FATORES_DISC) {
    const t = PERFIS_DISC[f];
    assert.ok(t.titulo && t.resumo && t.comoComunicar && t.ondeRende.OUTRO);
    assert.ok(t.pontosFortes.length >= 3 && t.pontosAtencao.length >= 3 && t.comoLiderar.length >= 3);
  }
});

// ===========================================================================
//  VIGÊNCIA
// ===========================================================================
// A regra que decide qual avaliação o Radar mostra. É o ponto onde um bug
// entrega o perfil ERRADO na tela sem nenhum erro visível: nada quebra, o número
// só sai trocado. Por isso os cenários abaixo são os que já quebraram.

/** Avaliação fictícia; só id, datas e ordem de gravação importam aqui. */
function aval(id: string, data: string, criadaEm: number) {
  return {
    id,
    dataAvaliacao: new Date(`${data}T12:00:00`),
    createdAt: new Date(2026, 8, 27, 10, criadaEm),
  };
}

test('vigência: a primeira avaliação é a vigente', () => {
  const { vigenteId, desligarIds } = definirVigenciasDisc([aval('a1', '2026-09-28', 0)]);
  assert.equal(vigenteId, 'a1');
  assert.deepEqual(desligarIds, []);
});

test('vigência: lista vazia não elege ninguém (primeira gravação do func.)', () => {
  // A versão anterior desestruturava `const [{ id }] = []` e estouravava TypeError
  // aqui — a primeira avaliação de qualquer funcionário respondia HTTP 500.
  const { vigenteId, desligarIds } = definirVigenciasDisc([]);
  assert.equal(vigenteId, null);
  assert.deepEqual(desligarIds, []);
});

test('vigência: avaliação nova, mais recente, assume', () => {
  const r = definirVigenciasDisc([aval('antiga', '2026-09-10', 0), aval('nova', '2026-09-28', 5)]);
  assert.equal(r.vigenteId, 'nova');
  assert.deepEqual(r.desligarIds, ['antiga']);
});

test('vigência: avaliação RETROATIVA NÃO rouba a vigência', () => {
  // O caso que motivou a regra: o RH lança a de 10/09 depois da de 28/09.
  // "Última gravada" faria o Radar voltar a mostrar o perfil antigo.
  const r = definirVigenciasDisc([aval('recente', '2026-09-28', 0), aval('retroativa', '2026-09-10', 5)]);
  assert.equal(r.vigenteId, 'recente', 'a retroativa foi gravada por último, mas é a mais antiga');
  assert.deepEqual(r.desligarIds, ['retroativa']);
});

test('vigência: sempre sobra EXATAMENTE uma vigente, nunca duas nem zero', () => {
  // Ordens de gravação propositalmente embaralhadas, incluindo empates de data.
  const cenarios = [
    [aval('a', '2026-09-28', 0), aval('b', '2026-09-10', 1), aval('c', '2026-09-20', 2)],
    [aval('c', '2026-09-20', 2), aval('a', '2026-09-28', 0), aval('b', '2026-09-10', 1)],
    [aval('x', '2026-09-28', 0), aval('y', '2026-09-28', 1)],
    [aval('y', '2026-09-28', 1), aval('x', '2026-09-28', 0)],
    [aval('so', '2026-01-01', 0)],
  ];
  for (const lista of cenarios) {
    const { vigenteId, desligarIds } = definirVigenciasDisc(lista);
    assert.ok(vigenteId, 'sempre deve haver uma vigente');
    assert.equal(
      desligarIds.filter((id) => id === vigenteId).length,
      0,
      'a vigente não pode aparecer na lista de desligadas',
    );
    assert.equal(
      desligarIds.length + 1,
      lista.length,
      `todas as ${lista.length} avaliações devem ser classificadas (1 vigente + N desligadas)`,
    );
  }
});

test('vigência: empate de data desempata pela gravação mais recente, de forma estável', () => {
  const x = aval('x', '2026-09-28', 0);
  const y = aval('y', '2026-09-28', 1);
  // Mesma data, y gravada depois: y vence nas duas ordens de entrada.
  assert.equal(definirVigenciasDisc([x, y]).vigenteId, 'y');
  assert.equal(definirVigenciasDisc([y, x]).vigenteId, 'y');
  // E repetir a chamada não muda nada — precisa ser idempotente.
  assert.equal(definirVigenciasDisc([x, y, x]).vigenteId, 'y');
});

test('vigência: a data manda sobre a ordem de gravação', () => {
  const antigaMasGravadaDepois = aval('antiga', '2026-01-05', 99);
  const recenteMasGravadaAntes = aval('recente', '2026-09-28', 1);
  assert.equal(
    definirVigenciasDisc([antigaMasGravadaDepois, recenteMasGravadaAntes]).vigenteId,
    'recente',
  );
});

test('vigência: não muta a lista recebida', () => {
  // A rota passa direto o resultado do Prisma; ordenar o array no lugar
  // rearranjaria a ordem que o resto do handler espera.
  const lista = [aval('a', '2026-09-10', 0), aval('b', '2026-09-28', 1)];
  const copia = [...lista];
  definirVigenciasDisc(lista);
  assert.deepEqual(lista, copia);
});
