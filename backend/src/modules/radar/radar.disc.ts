/**
 * QUESTIONÁRIO DISC — a fonte da verdade do cálculo.
 *
 * Por que mora no BACKEND e não no navegador:
 *
 *  - é a FONTE DA VERDADE do cálculo. Se o front calculasse os percentuais, ele
 *    poderia divergir do que o Radar mostra, e ninguém teria como conferir;
 *  - o texto das perguntas é conteúdo do produto versionado. Mudar a metodologia
 *    invalida a comparação entre avaliações, então precisa de histórico, não de
 *    um deploy de front;
 *  - o cálculo precisa ser auditável: a partir das alternativas marcadas o
 *    servidor deriva D/I/S/C, e o número gravado é sempre esse.
 *
 * METODOLOGIA (adaptada do modelo de Marston, com forced-choice). Cada pergunta
 * oferece 4 alternativas; cada alternativa vale pontos para exatamente UM
 * fator. Isso evita o viés de quem "quer dar nota alta" em todos os itens: o
 * respondente escolhe entre opções, não concorda com afirmações.
 *
 * O respondente NÃO vê qual alternativa alimenta qual fator. Ver a alternativa,
 * ou o resultado da sua própria avaliação, seria medir o que a pessoa espera da
 * empresa, e não como ela age.
 *
 * TRÊS REGRAS QUE O MODELO NÃO CUMPRE, por escolha declarada:
 *  1. não mede capacidade, inteligência ou desempenho;
 *  2. não é diagnóstico psicológico e não serve para laudo;
 *  3. não diz se alguém é adequado a um cargo. Quem decide isso é o gestor, com
 *     o resultado como UM dos insumos — nunca como veredito.
 */
export type FatorDisc = 'D' | 'I' | 'S' | 'C';

export const FATORES_DISC: FatorDisc[] = ['D', 'I', 'S', 'C'];

export const NOMES_FATOR: Record<FatorDisc, string> = {
  D: 'Dominância',
  I: 'Influência',
  S: 'Estabilidade',
  C: 'Conformidade',
};

export const DESCRICAO_FATOR: Record<FatorDisc, string> = {
  D: 'Age para avançar rápido; prioriza resultado sobre consenso.',
  I: 'Busca interlocução e alinhamento; comunica e mobiliza pessoas.',
  S: 'Valoriza previsibilidade e permanência; sustenta o time.',
  C: 'Prioriza precisão, norma e procedimento; evita risco.',
};

export type AlternativaDisc = {
  id: string;
  texto: string;
  /** Ponto que a alternativa dá ao fator. Uma alternativa, um fator. */
  fator: FatorDisc;
};

export type PerguntaDisc = {
  id: string;
  texto: string;
  alternativas: AlternativaDisc[];
  /**
   * Texto adaptado ao ramo da empresa, só nas situações que citam o dia a dia
   * (fila, cliente em dúvida, produto novo). Muda só as PALAVRAS: o fator de
   * cada alternativa (a, b, c, d) é o mesmo em todos os ramos, então o cálculo
   * e a comparação entre empresas não mudam.
   */
  porRamo?: Partial<Record<RamoDisc, { texto?: string; alternativas?: [string, string, string, string] }>>;
};

/** Ramos do NEXUS (ver `RAMOS` em assinatura/planos.ts). OUTRO e vazio usam o texto geral. */
export type RamoDisc = 'MERCADO' | 'ROUPAS' | 'ALIMENTACAO' | 'OUTRO';

export function normalizarRamoDisc(ramo: string | null | undefined): RamoDisc {
  const r = String(ramo ?? '').toUpperCase();
  return r === 'MERCADO' || r === 'ROUPAS' || r === 'ALIMENTACAO' ? r : 'OUTRO';
}

/** A pergunta com o texto do ramo (ou o geral). Ids e fatores não mudam. */
export function perguntaParaRamo(p: PerguntaDisc, ramo: RamoDisc): PerguntaDisc {
  const v = p.porRamo?.[ramo];
  if (!v) return p;
  return {
    id: p.id,
    texto: v.texto ?? p.texto,
    alternativas: p.alternativas.map((a, i) => ({ ...a, texto: v.alternativas?.[i] ?? a.texto })),
  };
}

/**
 * Versão da metodologia gravada em `scores.metodo`.
 *
 * v1 ('forced-choice-12'): 12 perguntas, só "mais parecido", alternativas
 * sempre na ordem D, I, S, C (a letra A era sempre Dominância, e quem respondia
 * percebia o padrão).
 * v2 ('mais-menos-24'): 24 situações da rotina de loja, o respondente marca a
 * alternativa MAIS parecida e a MENOS parecida com ele, e as alternativas são
 * exibidas embaralhadas. As avaliações v1 continuam no histórico com o
 * resultado que foi gravado; não são recalculadas.
 */
export const METODO_DISC = 'mais-menos-24';

/** Atalho para escrever as perguntas: alternativas sempre na ordem D, I, S, C. */
function q(
  id: string, texto: string, d: string, i: string, s: string, c: string,
  porRamo?: PerguntaDisc['porRamo'],
): PerguntaDisc {
  return {
    id,
    texto,
    porRamo,
    alternativas: [
      { id: 'a', texto: d, fator: 'D' },
      { id: 'b', texto: i, fator: 'I' },
      { id: 'c', texto: s, fator: 'S' },
      { id: 'd', texto: c, fator: 'C' },
    ],
  };
}

/**
 * As 24 situações (v2).
 *
 * Cada bloco cobre D, I, S e C exatamente uma vez. A ordem aqui é a canônica;
 * a ordem EXIBIDA é embaralhada por `alternativasEmOrdemDeExibicao`.
 * Os ids 'm1'..'m24' não se repetem com os da v1 ('q1'..'q12'), para que uma
 * resposta antiga nunca seja lida como resposta de uma pergunta nova.
 */
export const QUESTIONARIO_DISC: PerguntaDisc[] = [
  q('m1', 'Chega um cliente irritado reclamando de um produto. Eu:',
    'Resolvo na hora: troco, devolvo ou dou uma solução e encerro o assunto',
    'Converso, deixo o clima mais leve e tento reconquistar o cliente',
    'Escuto com calma até o fim, sem interromper, para ele se sentir respeitado',
    'Confiro a nota, a garantia e a política da loja antes de responder', {
      ALIMENTACAO: {
        texto: 'Chega um cliente irritado reclamando do pedido (demora, item errado, sabor). Eu:',
        alternativas: [
          'Resolvo na hora: refaço, troco ou desconto e encerro o assunto',
          'Converso, deixo o clima mais leve e tento reconquistar o cliente',
          'Escuto com calma até o fim, sem interromper, para ele se sentir respeitado',
          'Confiro a comanda e o que foi pedido antes de responder',
        ],
      },
      ROUPAS: {
        texto: 'Chega um cliente irritado querendo trocar uma peça (tamanho, defeito, não gostou). Eu:',
        alternativas: [
          'Resolvo na hora: troco, ofereço outra peça ou crédito e encerro o assunto',
          'Converso, deixo o clima mais leve e aproveito para mostrar outras peças',
          'Escuto com calma até o fim, sem interromper, para ele se sentir respeitado',
          'Confiro a etiqueta, a nota e a política de trocas antes de responder',
        ],
      },
    }),
  q('m2', 'A loja está cheia e a fila do caixa cresceu. Eu:',
    'Assumo o comando e redistribuo as pessoas para atender mais rápido',
    'Animo o time e converso com quem está na fila para ninguém se irritar',
    'Continuo no meu posto, atendendo um por vez, no meu ritmo de sempre',
    'Sigo o procedimento para não errar troco, cupom nem registro', {
      ALIMENTACAO: {
        texto: 'Horário de pico: os pedidos estão acumulando. Eu:',
        alternativas: [
          'Assumo o comando e redistribuo as pessoas para dar vazão aos pedidos',
          'Animo o time e converso com os clientes que estão esperando',
          'Continuo no meu posto, fazendo um pedido por vez, no meu ritmo de sempre',
          'Sigo a ordem das comandas para não errar nem esquecer nenhum pedido',
        ],
      },
      ROUPAS: {
        texto: 'A loja está cheia: provador lotado e fila no caixa. Eu:',
        alternativas: [
          'Assumo o comando e redistribuo as pessoas para atender mais rápido',
          'Animo o time e converso com os clientes para ninguém se irritar',
          'Continuo no meu posto, atendendo um cliente por vez, no meu ritmo de sempre',
          'Sigo o procedimento para não errar troco, etiqueta nem peça devolvida ao provador',
        ],
      },
    }),
  q('m3', 'Quando recebo uma meta de vendas, o que mais me move é:',
    'Bater e passar da meta, de preferência antes do prazo',
    'O reconhecimento e a comemoração com a equipe quando dá certo',
    'Saber que o time está junto e que ninguém vai ficar para trás',
    'Entender como a meta foi calculada e acompanhar os números de perto'),
  q('m4', 'Numa reunião da equipe, eu costumo:',
    'Ir direto ao ponto e propor uma decisão',
    'Falar bastante, dar ideias e puxar a conversa',
    'Ouvir mais do que falar e apoiar o que o grupo decidir',
    'Fazer perguntas e pedir detalhes antes de concordar'),
  q('m5', 'Mudou o jeito de fazer uma tarefa (sistema, processo, layout). Eu:',
    'Aceito rápido e já começo a fazer do jeito novo',
    'Gosto da novidade e ajudo a convencer os colegas',
    'Preciso de um tempo para me acostumar e prefiro mudar aos poucos',
    'Quero entender o motivo e ver o passo a passo antes de mudar'),
  q('m6', 'Um colega errou e isso me atrapalhou. Eu:',
    'Falo direto com ele, na hora, o que precisa ser corrigido',
    'Chamo para conversar de um jeito leve, sem criar clima ruim',
    'Prefiro deixar passar para não ter conflito',
    'Mostro onde foi o erro e como evitar que se repita'),
  q('m7', 'O que mais me incomoda no trabalho é:',
    'Lentidão e gente que enrola para decidir',
    'Ambiente fechado, sem conversa e sem reconhecimento',
    'Mudança de última hora e clima de briga',
    'Bagunça, erro por descuido e regra que não é seguida'),
  q('m8', 'Recebo uma tarefa sem muita explicação. Eu:',
    'Decido do meu jeito e faço, depois ajusto se precisar',
    'Pergunto para os colegas e resolvo junto com alguém',
    'Faço como já foi feito antes, para não arriscar',
    'Busco a instrução certa antes de começar'),
  q('m9', 'Quando preciso convencer alguém de uma ideia, eu:',
    'Mostro o resultado que ela vai trazer, de forma firme',
    'Uso entusiasmo, exemplos e histórias',
    'Explico com paciência e respeito o tempo da pessoa',
    'Apresento dados, números e argumentos lógicos'),
  q('m10', 'No meu dia de trabalho, eu me sinto melhor quando:',
    'Tenho desafios e autonomia para decidir',
    'Estou em contato com muita gente',
    'A rotina é tranquila e eu sei o que esperar',
    'Tudo está organizado e feito com qualidade'),
  q('m11', 'Diante de um problema urgente, minha primeira reação é:',
    'Agir imediatamente',
    'Chamar as pessoas e resolver em conjunto',
    'Manter a calma e não deixar o time se desesperar',
    'Analisar a causa antes de mexer em qualquer coisa'),
  q('m12', 'Ao atender um cliente que está em dúvida, eu:',
    'Indico logo a melhor opção e fecho a venda',
    'Puxo conversa, crio afinidade e mostro as novidades',
    'Deixo ele à vontade e respondo com paciência, sem pressionar',
    'Explico em detalhes as características e as diferenças dos produtos', {
      ALIMENTACAO: {
        texto: 'Ao atender um cliente que não sabe o que pedir, eu:',
        alternativas: [
          'Indico logo o prato mais pedido e fecho o pedido',
          'Puxo conversa, conto as novidades e sugiro algo especial',
          'Deixo ele à vontade e respondo com paciência, sem pressionar',
          'Explico os ingredientes, as porções e o que vem em cada opção',
        ],
      },
      ROUPAS: {
        texto: 'Ao atender um cliente em dúvida entre peças, eu:',
        alternativas: [
          'Indico logo a peça que mais combina com ele e fecho a venda',
          'Puxo conversa, mostro as novidades e monto um look com ele',
          'Deixo ele à vontade no provador e ajudo só quando ele pedir',
          'Explico tecido, caimento, tamanho e cuidados de cada peça',
        ],
      },
      MERCADO: {
        texto: 'Ao atender um cliente em dúvida entre marcas ou produtos, eu:',
        alternativas: [
          'Indico logo a melhor opção e resolvo a dúvida',
          'Puxo conversa e conto as ofertas e novidades da loja',
          'Deixo ele à vontade e respondo com paciência, sem pressionar',
          'Comparo preço por quilo, validade e diferenças entre os produtos',
        ],
      },
    }),
  q('m13', 'Meus colegas costumam me ver como uma pessoa:',
    'Decidida e direta',
    'Comunicativa e animada',
    'Calma e confiável',
    'Cuidadosa e detalhista'),
  q('m14', 'Quando recebo uma crítica, eu:',
    'Discuto se não concordo e defendo meu ponto',
    'Fico chateado no começo, mas converso e resolvo',
    'Aceito sem discutir, mesmo quando não concordo',
    'Peço exemplos concretos para entender onde errei'),
  q('m15', 'Para fazer o fechamento do caixa ou do estoque, eu:',
    'Faço rápido para terminar logo e partir para o próximo',
    'Prefiro fazer junto com alguém, conversando',
    'Sigo o mesmo passo a passo de todo dia, sem pressa',
    'Confiro tudo duas vezes até bater certinho', {
      ALIMENTACAO: { texto: 'Para fazer o fechamento do caixa ou a contagem de insumos, eu:' },
    }),
  q('m16', 'Se o gerente sair por uma semana, eu:',
    'Assumo as decisões que precisarem ser tomadas',
    'Mantenho o time unido e animado',
    'Cuido para que a rotina continue igual',
    'Garanto que os processos e registros sejam seguidos'),
  q('m17', 'Num conflito entre dois colegas, eu:',
    'Intervenho e digo o que deve ser feito',
    'Tento reaproximar os dois com uma boa conversa',
    'Fico neutro e ofereço apoio aos dois',
    'Procuro os fatos para entender quem está certo'),
  q('m18', 'Diante de um risco (produto novo, promoção diferente), eu:',
    'Arrisco: quem não tenta não ganha',
    'Fico empolgado e topo se o time topar',
    'Prefiro esperar e ver se dá certo com outros',
    'Só entro depois de calcular os riscos', {
      ALIMENTACAO: { texto: 'Diante de um risco (prato novo no cardápio, promoção diferente), eu:' },
      ROUPAS: { texto: 'Diante de um risco (coleção nova, liquidação diferente), eu:' },
    }),
  q('m19', 'Quando termino minhas tarefas antes da hora, eu:',
    'Procuro um novo desafio ou outra meta',
    'Vou conversar e ajudar quem está precisando',
    'Ajudo no que me pedirem, sem me impor',
    'Reviso o que fiz para ver se está tudo certo'),
  q('m20', 'O elogio que mais me agrada é:',
    '"Você resolveu o que ninguém resolvia"',
    '"Todo mundo gosta de trabalhar com você"',
    '"Dá para contar com você sempre"',
    '"Seu trabalho não tem um erro"'),
  q('m21', 'Ao treinar um colega novo, eu:',
    'Mostro o essencial rápido e deixo ele fazer',
    'Apresento a equipe e deixo ele à vontade',
    'Acompanho de perto, com paciência, pelo tempo que precisar',
    'Passo o procedimento completo, passo a passo'),
  q('m22', 'Minhas decisões costumam ser:',
    'Rápidas e firmes',
    'Baseadas no que sinto e no que as pessoas pensam',
    'Cuidadosas, pensando em não prejudicar ninguém',
    'Baseadas em fatos e regras'),
  q('m23', 'Quando um processo da loja não funciona bem, eu:',
    'Mudo por conta própria para dar resultado',
    'Junto o pessoal e sugiro ideias novas',
    'Me adapto e sigo, mesmo não sendo o ideal',
    'Anoto os problemas e proponho uma melhoria organizada'),
  q('m24', 'No fim do dia, eu me sinto realizado quando:',
    'Bati a meta e resolvi os problemas',
    'Fiz bons contatos e me diverti com o time',
    'O dia foi tranquilo e ajudei quem precisava',
    'Tudo foi feito do jeito certo, sem erro'),
];

export const TOTAL_PERGUNTAS_DISC = QUESTIONARIO_DISC.length;

/**
 * Ordem em que as alternativas aparecem na tela.
 *
 * Embaralhada, mas DETERMINÍSTICA por pergunta (hash do id): a mesma pergunta
 * aparece sempre igual (dá para imprimir e aplicar no papel), e perguntas
 * diferentes têm ordens diferentes, então "a letra A" não indica fator nenhum.
 */
export function alternativasEmOrdemDeExibicao(p: PerguntaDisc): AlternativaDisc[] {
  let h = 2166136261;
  for (const ch of p.id) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  const lista = [...p.alternativas];
  for (let i = lista.length - 1; i > 0; i--) {
    h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0;
    const j = h % (i + 1);
    [lista[i], lista[j]] = [lista[j], lista[i]];
  }
  return lista;
}

/**
 * Leitura de cada fator para o relatório. Linguagem de loja, sem rótulo
 * clínico: descreve estilo, não capacidade.
 */
export type PerfilTextoDisc = {
  titulo: string;
  resumo: string;
  pontosFortes: string[];
  pontosAtencao: string[];
  comoLiderar: string[];
  comoComunicar: string;
  /** Onde a pessoa costuma render mais, por ramo (OUTRO = texto geral). */
  ondeRende: Record<RamoDisc, string>;
};

export const PERFIS_DISC: Record<FatorDisc, PerfilTextoDisc> = {
  D: {
    titulo: 'Executor',
    resumo: 'Pessoa de ação, focada em resultado. Gosta de desafio, decide rápido e assume a frente quando algo precisa acontecer.',
    pontosFortes: ['Toma decisões rápidas', 'Busca e bate metas', 'Resolve problemas difíceis', 'Assume responsabilidade em momentos de pressão'],
    pontosAtencao: ['Pode atropelar pessoas e processos', 'Impaciência com quem é mais lento', 'Pode soar ríspido ao dar feedback', 'Tende a pular etapas e detalhes'],
    comoLiderar: ['Dê metas claras e autonomia para chegar nelas', 'Ofereça desafios e responsabilidades novas', 'Combine limites: o que ele pode decidir sozinho e o que não', 'Reconheça resultados concretos'],
    comoComunicar: 'Seja direto e breve. Vá ao ponto, fale de resultado e evite rodeios.',
    ondeRende: {
      OUTRO: 'Metas de vendas, abertura de loja, resolução de problemas, liderança de turno.',
      MERCADO: 'Liderança de turno, abertura e fechamento da loja, negociação com fornecedor, metas de setor.',
      ROUPAS: 'Metas de vendas, liderança da equipe de salão, vitrine e lançamento de coleção.',
      ALIMENTACAO: 'Liderança de turno, horário de pico, coordenação da cozinha e do salão.',
    },
  },
  I: {
    titulo: 'Comunicador',
    resumo: 'Pessoa sociável e entusiasmada, que se conecta fácil com clientes e colegas. Motiva o time e gosta de reconhecimento.',
    pontosFortes: ['Atendimento caloroso e encantamento do cliente', 'Anima e une a equipe', 'Persuasão e venda consultiva', 'Facilidade para lidar com gente nova'],
    pontosAtencao: ['Pode se dispersar e conversar demais', 'Dificuldade com tarefas repetitivas e detalhadas', 'Promete mais do que consegue cumprir', 'Pode desanimar sem reconhecimento'],
    comoLiderar: ['Reconheça em público as conquistas', 'Combine prazos e confira o andamento', 'Coloque em contato com clientes e na integração de novos colegas', 'Ajude a organizar a rotina com listas simples'],
    comoComunicar: 'Seja amigável e positivo. Dê espaço para ele falar e use exemplos e histórias.',
    ondeRende: {
      OUTRO: 'Atendimento, vendas, eventos e promoções, recepção de clientes, integração de novos colegas.',
      MERCADO: 'Atendimento, degustações e ações promocionais, clube de fidelidade, integração de novos colegas.',
      ROUPAS: 'Venda consultiva no salão, montagem de looks, redes sociais e eventos da loja.',
      ALIMENTACAO: 'Atendimento no salão e no balcão, sugestão de pratos, delivery e fidelização.',
    },
  },
  S: {
    titulo: 'Apoiador',
    resumo: 'Pessoa calma, leal e paciente. Gosta de rotina, ajuda os colegas e mantém o ambiente estável.',
    pontosFortes: ['Constância e confiabilidade', 'Paciência com clientes e colegas', 'Bom ouvinte, ajuda a acalmar conflitos', 'Leal à equipe e à empresa'],
    pontosAtencao: ['Resistência a mudanças repentinas', 'Dificuldade em dizer não', 'Evita conflito, mesmo quando precisa falar', 'Pode demorar para tomar decisões'],
    comoLiderar: ['Avise mudanças com antecedência e explique o porquê', 'Dê segurança e mostre que o trabalho dele é valorizado', 'Peça a opinião dele em particular', 'Ofereça um ritmo estável e processos claros'],
    comoComunicar: 'Seja calmo e sincero. Dê tempo para ele pensar e evite pressão.',
    ondeRende: {
      OUTRO: 'Caixa, pós-venda, atendimento de clientes fiéis, rotinas de reposição, treinamento com paciência.',
      MERCADO: 'Caixa, reposição de gôndola, padaria e açougue com rotina fixa, atendimento de clientes fiéis.',
      ROUPAS: 'Caixa, provador, pós-venda e trocas, atendimento de clientes fiéis.',
      ALIMENTACAO: 'Preparo com rotina fixa, montagem de pedidos, caixa, atendimento de clientes fiéis.',
    },
  },
  C: {
    titulo: 'Analista',
    resumo: 'Pessoa cuidadosa, organizada e precisa. Valoriza regras, qualidade e fazer certo da primeira vez.',
    pontosFortes: ['Atenção aos detalhes e baixa taxa de erro', 'Organização e controle', 'Segue normas e procedimentos', 'Análise de números e problemas'],
    pontosAtencao: ['Pode ser lento por excesso de conferência', 'Perfeccionismo e autocrítica', 'Dificuldade com improviso e decisões sem dados', 'Pode parecer distante ou crítico'],
    comoLiderar: ['Explique o padrão esperado e os critérios de qualidade', 'Dê tempo para fazer bem feito', 'Dê feedback com fatos e exemplos', 'Coloque em tarefas de controle e conferência'],
    comoComunicar: 'Seja objetivo e preciso. Traga dados, detalhes e o passo a passo.',
    ondeRende: {
      OUTRO: 'Estoque, inventário, conferência de notas, fechamento de caixa, financeiro, qualidade.',
      MERCADO: 'Recebimento e conferência de mercadoria, validade, inventário, precificação e etiquetas.',
      ROUPAS: 'Estoque por grade (cor e tamanho), etiquetagem, inventário, fechamento de caixa.',
      ALIMENTACAO: 'Controle de insumos, fichas técnicas, validade e higiene, fechamento de caixa.',
    },
  },
};

/**
 * Resultado do questionário: percentuais por fator + perfil predominante.
 *
 * `percentuais` SEMPRE soma 100 (arredondado). As respostas dão pontos por
 * fator; o percentual é a fatia desses pontos. Ver `calcularDisc`.
 */
export type ResultadoDisc = {
  D: number;
  I: number;
  S: number;
  C: number;
  predominante: FatorDisc;
  /** Segundo fator mais forte (o perfil é lido como "predominante/secundário"). */
  secundario: FatorDisc;
  /** Pontos brutos por fator, para auditoria. */
  pontos: Record<FatorDisc, number>;
  answered: number;
  total: number;
};

export type RespostaDisc = { perguntaId: string; alternativaId: string; menosId?: string | null };

/** Pontos que cada pergunta distribui: mais = 2, as duas do meio = 1 cada, menos = 0. */
const PONTOS_POR_PERGUNTA = 4;

/**
 * Calcula D/I/S/C a partir das alternativas marcadas.
 *
 * Regras do cálculo, todas declaradas para que o número seja conferível:
 *
 *  1. Em cada pergunta a pessoa marca a alternativa MAIS parecida com ela
 *     (`alternativaId`) e a MENOS parecida (`menosId`). A mais vale 2 pontos
 *     para o seu fator, as duas não marcadas valem 1 cada, a menos vale 0.
 *     Assim cada pergunta distribui exatamente 4 pontos.
 *  2. Pergunta só conta como respondida com as DUAS marcações, e diferentes.
 *  3. O percentual de cada fator é sua fatia sobre o total (4 × respondidas).
 *     A soma é 100 por construção; a diferença de arredondamento vai para o
 *     fator predominante.
 *  4. Empate: desempate na ordem clássica D > I > S > C.
 *  5. Pergunta sem resposta NÃO conta como zero. A rota recusa salvar
 *     avaliação incompleta.
 */
export function calcularDisc(respostas: RespostaDisc[]): ResultadoDisc {
  // Uma resposta por pergunta: a ÚLTIMA ocorrência vence.
  const ultimaPorPergunta = new Map<string, RespostaDisc>();
  for (const r of respostas) {
    if (!QUESTIONARIO_DISC.some((p) => p.id === r.perguntaId)) continue;
    ultimaPorPergunta.set(r.perguntaId, r);
  }

  const pontos: Record<FatorDisc, number> = { D: 0, I: 0, S: 0, C: 0 };
  let answered = 0;
  for (const [perguntaId, r] of ultimaPorPergunta) {
    const pergunta = QUESTIONARIO_DISC.find((p) => p.id === perguntaId)!;
    const mais = pergunta.alternativas.find((a) => a.id === r.alternativaId);
    const menos = pergunta.alternativas.find((a) => a.id === r.menosId);
    if (!mais || !menos || mais.id === menos.id) continue;
    answered++;
    for (const a of pergunta.alternativas) {
      pontos[a.fator] += a.id === mais.id ? 2 : a.id === menos.id ? 0 : 1;
    }
  }

  const total = TOTAL_PERGUNTAS_DISC;
  if (answered === 0) {
    return { D: 0, I: 0, S: 0, C: 0, predominante: 'D', secundario: 'I', pontos, answered, total };
  }

  const totalPontos = answered * PONTOS_POR_PERGUNTA;
  const arredondado: Record<FatorDisc, number> = { D: 0, I: 0, S: 0, C: 0 };
  for (const f of FATORES_DISC) {
    arredondado[f] = Math.round((pontos[f] / totalPontos) * 100);
  }
  let soma = FATORES_DISC.reduce((s, f) => s + arredondado[f], 0);

  // Ordem por pontos; em empate fica a ordem clássica D > I > S > C (sort estável).
  const ordem = [...FATORES_DISC].sort((x, y) => pontos[y] - pontos[x]);
  const [predominante, secundario] = ordem;

  let i = 0;
  while (soma !== 100 && i < ordem.length * 100) {
    const passo = soma < 100 ? 1 : -1;
    const f = ordem[i % ordem.length];
    if (arredondado[f] + passo >= 0 && arredondado[f] + passo <= 100) {
      arredondado[f] += passo;
      soma += passo;
    }
    i++;
  }

  return { ...arredondado, predominante, secundario, pontos, answered, total };
}

/**
 * REGRA DE VIGÊNCIA de uma avaliação comportamental.
 *
 * Vence a avaliação de DATA MAIS RECENTE, e não a última gravada. As duas coisas
 * só costumam coincidir; divergem quando o RH registra uma avaliação antiga
 * depois de uma nova (o questionário foi aplicado em 10/09 mas só lançado hoje,
 * depois de uma de 28/09). Se a vigência fosse "a última gravada", o Radar
 * passaria a exibir o perfil velho como se fosse o atual, sem nenhum aviso.
 *
 * Devolve os ids que devem ficar com `vigente: true` — no máximo um. Os demais
 * vão para `false`, mas continuam no histórico.
 *
 * Desempate de data: vence a registrada mais recentemente (`createdAt`). É
 * arbitrário, porém DETERMINÍSTICO — a mesma entrada produz sempre a mesma
 * saída, que é o que permite testar.
 *
 * Fica aqui, e não na rota, porque é regra de negócio do modelo DISC e precisa
 * ser testável sem subir servidor nem banco.
 */
export function definirVigenciasDisc<T extends { id: string; dataAvaliacao: Date; createdAt: Date }>(
  avaliacoes: T[],
): { vigenteId: string | null; desligarIds: string[] } {
  if (avaliacoes.length === 0) return { vigenteId: null, desligarIds: [] };

  const ordenada = [...avaliacoes].sort(
    (a, b) =>
      b.dataAvaliacao.getTime() - a.dataAvaliacao.getTime() ||
      b.createdAt.getTime() - a.createdAt.getTime(),
  );
  const [vencedora] = ordenada;
  return {
    vigenteId: vencedora.id,
    desligarIds: ordenada.slice(1).map((a) => a.id),
  };
}
