'use client';

/**
 * Formulário DISC — aba do módulo Relatórios.
 *
 * Este componente é a FONTE REAL dos dados que o Radar mostra em "PERFIL DISC".
 * Sem avaliação gravada aqui, o Radar exibe "DISC não preenchido" — nunca um
 * número de exemplo.
 *
 * Princípios que o formulário respeita:
 *  - o questionário vem do BACKEND (`GET /radar/disc/questionario`): o texto
 *    das perguntas é conteúdo versionado e o cálculo precisa ser o do servidor;
 *  - as alternativas chegam SEM o fator que alimentam. Se o respondente soubesse,
 *    marcaria a alternativa que o resultado favorece, e a avaliação deixaria de
 *    medir comportamento para medir intenção;
 *  - o frontend NUNCA calcula percentual. Ele envia as respostas e mostra o
 *    que o servidor devolveu — se calculasse, os dois números divergiriam;
 *  - nada de dado fictício: sem funcionário real, o formulário avisa e não
 *    habilita a avaliação.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import api from '@/lib/api';
// Ciclo 1 — mesmo modal usado no Radar. Um componente só, para as duas telas
// não divergirem no que exigem e no que permitem.
import PlanoDesenvolvimentoModal from '@/components/rh/PlanoDesenvolvimentoModal';
import RelatorioDisc, { type FatorDisc, type PerfilTextoDisc, type RamoDisc } from '@/components/relatorios/RelatorioDisc';

/** Marcações de uma pergunta: a alternativa MAIS e a MENOS parecida com a pessoa. */
type Marcacao = { mais?: string; menos?: string };

type Pergunta = {
  id: string;
  texto: string;
  /** SEM `fator`: o mapeamento é interno do backend. */
  alternativas: Array<{ id: string; texto: string }>;
};

type Questionario = {
  total: number;
  fatores: Array<{ fator: FatorDisc; nome: string; descricao: string }>;
  perguntas: Pergunta[];
  /** Ramo da empresa: o texto das perguntas e o "onde rende" já vêm adaptados. */
  ramo?: RamoDisc;
  /** Textos do relatório por fator (vêm do servidor). */
  perfis?: Record<FatorDisc, PerfilTextoDisc>;
  regras: string[];
  aviso: string;
};

type Resultado = {
  D: number;
  I: number;
  S: number;
  C: number;
  predominante: FatorDisc;
  secundario?: FatorDisc;
  pontos: Record<FatorDisc, number>;
  answered: number;
  total: number;
};

type AvaliacaoSalva = {
  id: string;
  perfil: FatorDisc;
  resultado: { D: number; I: number; S: number; C: number };
  dataAvaliacao: string;
  /**
   * `false` quando a avaliação foi lançada com data anterior à que já estava
   * valendo. Ela entra no histórico, mas o Radar continua mostrando a mais
   * recente — e o gestor precisa saber disso, senão parece que o registro não
   * salvou.
   */
  vigente: boolean;
  vigenteId: string;
};

/** Uma linha do histórico, como devolvida por GET /radar/disc/historico. */
type LinhaHistorico = {
  id: string;
  perfil: FatorDisc | null;
  dataAvaliacao: string;
  vigente: boolean;
  aplicadoPor: string | null;
  observacoes: string | null;
  /** O JSON `scores` guardado; traz D/I/S/C quando a avaliação é do questionário. */
  scores: { D?: number; I?: number; S?: number; C?: number } | null;
};

const CORES: Record<FatorDisc, string> = {
  D: '#ef4444',
  I: '#f59e0b',
  S: '#22c55e',
  C: '#3b82f6',
};

export default function FormularioDisc() {
  const [questionario, setQuestionario] = useState<Questionario | null>(null);
  const [funcionarios, setFuncionarios] = useState<Array<{ id: string; nome: string; departamento: string | null }>>([]);
  const [funcionarioId, setFuncionarioId] = useState('');
  const [respostas, setRespostas] = useState<Record<string, Marcacao>>({});
  /** Avaliação do histórico com o relatório aberto (id), ou null. */
  const [relatorioAberto, setRelatorioAberto] = useState<string | null>(null);
  const [resultado, setResultado] = useState<Resultado | null>(null);
  const [confirmando, setConfirmando] = useState(false);
  const [salvo, setSalvo] = useState<AvaliacaoSalva | null>(null);
  /** Ciclo 1: abre o Plano de Desenvolvimento ancorado na avaliação salva. */
  const [planoAberto, setPlanoAberto] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [salvando, setSalvando] = useState(false);
  /**
   * Histórico do funcionário selecionado. Carregado por demanda (e recarregado
   * após cada gravação) em vez de junto com o questionário: ele só existe depois
   * que alguém é escolhido, e a lista completa de funcionários com histórico
   * seria uma consulta por pessoa.
   */
  const [historico, setHistorico] = useState<LinhaHistorico[]>([]);
  const [carregandoHistorico, setCarregandoHistorico] = useState(false);
  /**
   * Contexto profissional sobre a avaliação. O schema e a API já aceitam
   * `observacoes`; sem campo aqui, o gestor nunca tinha como preencher — e o
   * campo serve para registrar o contexto que o perfil não mede (cargo, fase
   * atual, quem aplicou), nunca para justificar o resultado.
   */
  const [observacoes, setObservacoes] = useState('');

  const rotulos = useMemo(() => {
    const m = new Map<FatorDisc, string>();
    for (const f of questionario?.fatores ?? []) m.set(f.fator, f.nome);
    return m;
  }, [questionario]);

  useEffect(() => {
    let vivo = true;
    (async () => {
      try {
        const [q, f] = await Promise.all([
          api.get<Questionario>('/radar/disc/questionario'),
          // Lista MÍNIMA específica do DISC (id, nome, departamento). Chamar
          // `GET /funcionarios` exigiria `rh:visualizar` e devolveria o
          // cadastro inteiro — cargo, salário, contato — para algo que só
          // precisa de um nome no seletor.
          api.get<Array<{ id: string; nome: string; departamento: string | null }>>('/radar/disc/funcionarios'),
        ]);
        if (!vivo) return;
        setQuestionario(q.data);
        setFuncionarios(f.data ?? []);
      } catch (e) {
        if (!vivo) return;
        // Distingue "sem permissão" de "servidor fora": antes as duas mostravam
        // a mesma mensagem genérica, e o gestor não sabia se era problema da
        // tela ou dele não ter acesso.
        const status = (e as { response?: { status?: number } })?.response?.status;
        if (status === 401 || status === 403) {
          setErro('Você não tem permissão para aplicar avaliações DISC. É preciso ter acesso a Relatórios ou ao RH.');
        } else if (status === undefined) {
          setErro('Não foi possível falar com o servidor. Verifique a conexão.');
        } else {
          setErro('Não foi possível carregar o questionário.');
        }
      } finally {
        if (vivo) setCarregando(false);
      }
    })();
    return () => { vivo = false; };
  }, []);

  // Pergunta respondida = MAIS e MENOS marcados (o servidor exige os dois).
  const respondidas = Object.values(respostas).filter((m) => m.mais && m.menos && m.mais !== m.menos).length;
  const payloadRespostas = useCallback(
    () => Object.entries(respostas).map(([perguntaId, m]) => ({ perguntaId, alternativaId: m.mais ?? '', menosId: m.menos ?? null })),
    [respostas],
  );
  /** Marca MAIS ou MENOS; a mesma alternativa não pode ser as duas coisas. */
  const marcar = useCallback((perguntaId: string, tipo: 'mais' | 'menos', alternativaId: string) => {
    setRespostas((r) => {
      const atual = { ...(r[perguntaId] ?? {}) };
      atual[tipo] = alternativaId;
      const outro = tipo === 'mais' ? 'menos' : 'mais';
      if (atual[outro] === alternativaId) delete atual[outro];
      return { ...r, [perguntaId]: atual };
    });
  }, []);
  const total = questionario?.total ?? 0;
  const completo = total > 0 && respondidas === total;

  /**
   * Carrega o histórico do funcionário escolhido.
   *
   * Falha aqui NÃO interrompe o preenchimento: o histórico é informativo, e
   * esconder o questionário porque a lista de avaliações anteriores não veio
   * seria trocarem uma informação a menos por nenhuma. O erro fica restrito ao
   * bloco de histórico.
   */
  const carregarHistorico = useCallback(async (id: string) => {
    if (!id) {
      setHistorico([]);
      return;
    }
    setCarregandoHistorico(true);
    try {
      const r = await api.get<{ avaliacoes: LinhaHistorico[] }>(
        `/radar/disc/historico?funcionarioId=${encodeURIComponent(id)}`,
      );
      setHistorico(Array.isArray(r.data?.avaliacoes) ? r.data.avaliacoes : []);
    } catch {
      setHistorico([]);
    } finally {
      setCarregandoHistorico(false);
    }
  }, []);

  // Recarrega ao trocar de funcionário. O `historico` também é zerado aqui para
  // que o bloco não mostre por um instante as avaliações da pessoa anterior.
  useEffect(() => {
    setHistorico([]);
    void carregarHistorico(funcionarioId);
  }, [funcionarioId, carregarHistorico]);

  /**
   * Pede o cálculo ao servidor antes de confirmar. Serve para o passo de
   * confirmação mostrar a prévia E para o backend recusar qualquer coisa que ele
   * não consiga fechar em 100%.
   */
  const revisar = useCallback(async () => {
    if (!funcionarioId || !completo) return;
    setErro(null);
    try {
      const r = await api.post<{ resultado: Resultado; completo: boolean }>('/radar/disc/calcular', {
        respostas: payloadRespostas(),
      });
      if (r.data.resultado.D + r.data.resultado.I + r.data.resultado.S + r.data.resultado.C !== 100) {
        setErro('O servidor devolveu um resultado que não fecha 100%. Avaliação cancelada.');
        return;
      }
      setResultado(r.data.resultado);
      setConfirmando(true);
    } catch (e) {
      setErro((e as Error)?.message ?? 'Não foi possível calcular o resultado.');
    }
  }, [funcionarioId, completo, payloadRespostas]);

  const confirmar = useCallback(async () => {
    if (!funcionarioId || !resultado) return;
    setSalvando(true);
    setErro(null);
    try {
      // A data é decidida pelo SERVIDOR (`radar.routes.ts`). Enviar a daqui
      // moveria o registro para o dia errado quando o navegador do gestor
      // está em outro fuso, e a data é o que decide a vigência.
      const r = await api.post<AvaliacaoSalva>('/radar/disc/avaliar', {
        funcionarioId,
        respostas: payloadRespostas(),
        observacoes: observacoes.trim() || null,
      });
      setSalvo(r.data);
      setConfirmando(false);
      setResultado(null);
      setObservacoes('');
      // Recarrega para que a avaliação recém-gravada apareça no histórico com a
      // marca de vigente, sem exigir recarregar a página.
      void carregarHistorico(funcionarioId);
    } catch (e) {
      setErro((e as Error)?.message ?? 'Não foi possível gravar a avaliação.');
    } finally {
      setSalvando(false);
    }
  }, [funcionarioId, resultado, payloadRespostas, observacoes, carregarHistorico]);

  if (carregando) {
    return <p className="mt-4 text-[12px] text-white/50">Carregando questionário…</p>;
  }
  if (erro && !carregando && !questionario) {
    return <p className="mt-4 text-[12px] text-[#ef4444]">{erro}</p>;
  }
  if (!questionario) return null;

  return (
    <div className="mt-4 space-y-4">
      {/* -- 1. Funcionário ---------------------------------------------- */}
      <div className="rounded-[12px] border border-[var(--nx-border)] bg-[var(--card2,var(--nx-surface-2))] p-4">
        <label className="block text-[10px] font-bold uppercase tracking-[0.8px] text-[var(--label2)]">
          Funcionário
        </label>
        {funcionarios.length === 0 ? (
          <p className="mt-2 text-[12px] text-[#f59e0b]">
            Nenhum funcionário cadastrado no RH. Cadastre em RH &gt; Funcionários antes de
            aplicar uma avaliação.
          </p>
        ) : (
          <select
            value={funcionarioId}
            onChange={(e) => {
              setFuncionarioId(e.target.value);
              // Zerar TUDO ao trocar de funcionário. Sem `setRespostas({})` as
              // respostas do funcionário anterior continuavam marcadas e o
              // cálculo misturava dois perfis — o novo recebia um resultado
              // baseado nas respostas de quem o gestor acabara de entrevistar.
              setRespostas({});
              setRelatorioAberto(null);
              setSalvo(null);
              setResultado(null);
              setErro(null);
            }}
            className="mt-2 h-[44px] w-full rounded-[12px] border border-[var(--border3)] bg-[var(--card3)] px-3 text-[12px] text-white outline-none focus:border-[#7C3AED]"
          >
            <option value="">Selecionar funcionário…</option>
            {funcionarios.map((f) => (
              <option key={f.id} value={f.id}>
                {f.nome}{f.departamento ? ` · ${f.departamento}` : ''}
              </option>
            ))}
          </select>
        )}
      </div>

      {/* -- Confirmação salva ------------------------------------------ */}
      {salvo && (
        <div className="rounded-[12px] border border-[color-mix(in_srgb,var(--nx-green)_35%,var(--nx-border))] bg-[color-mix(in_srgb,var(--nx-green)_10%,var(--nx-surface))] p-4">
          <p className="text-[13px] font-bold text-[var(--nx-green)]">Avaliação registrada</p>
          <p className="mt-1 text-[12px] text-[var(--nx-ink)]">
            Perfil predominante: <strong>{salvo.perfil}</strong> · D {salvo.resultado.D}% ·
            I {salvo.resultado.I}% · S {salvo.resultado.S}% · C {salvo.resultado.C}%
          </p>
          <p className="mt-1 text-[11px] text-[var(--nx-ink-2)]">
            Salva em {salvo.dataAvaliacao}. A avaliação anterior, se houver, continua no histórico.
          </p>
          {salvo.vigente ? (
            <p className="mt-1 text-[11px] text-[var(--nx-ink-2)]">
              Ela já aparece na seção PERFIL DISC do Radar Organizacional.
            </p>
          ) : (
            <p className="mt-1 text-[11px] text-[#f0c987">
              Guardada no histórico, mas <strong>não</strong> é a que vale no Radar: existe uma
              avaliação mais recente. O Radar continua exibindo a dela.
            </p>
          )}

          {/* Ciclo 1: o plano se ancora NESTA avaliação. O botão só aparece
              quando ela é a vigente — o plano deve descrever o perfil de hoje,
              não o de uma avaliação que já foi substituída. */}
          {salvo.vigente && (
            <button
              type="button"
              onClick={() => setPlanoAberto(true)}
              className="mt-3 h-[36px] inline-flex items-center justify-center rounded-[10px] bg-[var(--nx-accent)] px-4 text-[12px] font-bold text-[var(--nx-ink)] shadow-md transition hover:opacity-90 disabled:opacity-50"
            >
              Criar Plano de Desenvolvimento
            </button>
          )}
        </div>
      )}

      {salvo && questionario.perfis && (
        <RelatorioDisc
          dados={{
            nome: funcionarios.find((f) => f.id === funcionarioId)?.nome ?? 'Funcionário',
            data: salvo.dataAvaliacao,
            scores: salvo.resultado,
          }}
          perfis={questionario.perfis}
          nomes={rotulos}
          ramo={questionario.ramo ?? 'OUTRO'}
          aviso={questionario.aviso}
        />
      )}

      {planoAberto && salvo && (
        <PlanoDesenvolvimentoModal
          funcionarioId={funcionarioId}
          funcionarioNome={funcionarios.find((f) => f.id === funcionarioId)?.nome ?? 'Funcionário'}
          avaliacaoId={salvo.id}
          perfil={salvo.perfil}
          scores={salvo.resultado}
          aoFechar={() => setPlanoAberto(false)}
          aoSalvar={() => {
            setPlanoAberto(false);
            setErro(null);
          }}
        />
      )}

      {/* -- 2. Questionário -------------------------------------------- */}
      {!salvo && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[12px] text-white/60">
              {respondidas} de {total} perguntas respondidas
            </p>
            <div className="h-[6px] w-[200px] overflow-hidden rounded-full bg-[var(--nx-surface-3)]">
              <div
                className="h-full rounded-full bg-[#7C3AED] transition-all"
                style={{ width: total > 0 ? `${(respondidas / total) * 100}%` : '0%' }}
              />
            </div>
          </div>

          {funcionarioId && (
            <div className="rounded-[12px] border border-[#7C3AED]/40 bg-[#7C3AED]/8 p-3 text-[12px] text-white/80">
              <p className="font-bold text-white">Como responder</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">
                {questionario.regras.map((r) => <li key={r}>{r}</li>)}
              </ul>
            </div>
          )}

          {funcionarioId ? questionario.perguntas.map((p, i) => (
            <div key={p.id} className="rounded-[12px] border border-[var(--nx-border)] bg-[var(--card2,var(--nx-surface-2))] p-4">
              <p className="text-[10px] font-bold text-[var(--label2)]">{i + 1} de {total}</p>
              <p className="mt-1 text-[13px] font-bold text-white">{p.texto}</p>
              <div className="mt-3 space-y-2">
                <div className="flex items-center justify-end gap-2 pr-1 text-[10px] font-bold uppercase tracking-[0.6px] text-[var(--label2)]">
                  <span className="w-[64px] text-center">Mais</span>
                  <span className="w-[64px] text-center">Menos</span>
                </div>
                {p.alternativas.map((a) => {
                  const m = respostas[p.id] ?? {};
                  const ehMais = m.mais === a.id;
                  const ehMenos = m.menos === a.id;
                  return (
                    <div
                      key={a.id}
                      className="flex items-center gap-2.5 rounded-[10px] border border-[var(--border3)] bg-[var(--card3)] p-2.5 text-[12px] transition"
                      style={ehMais ? { borderColor: '#22c55e', background: '#22c55e14' } : ehMenos ? { borderColor: '#ef4444', background: '#ef444410' } : undefined}
                    >
                      <span className="flex-1 text-[var(--nx-ink-2)]">{a.texto}</span>
                      <button
                        type="button"
                        aria-pressed={ehMais}
                        aria-label={`Mais parecido comigo: ${a.texto}`}
                        onClick={() => marcar(p.id, 'mais', a.id)}
                        className={`h-[30px] w-[64px] rounded-[8px] border text-[11px] font-bold transition ${ehMais ? 'border-[#22c55e] bg-[#22c55e] text-[#0b1a10]' : 'border-[var(--border3)] text-white/60 hover:border-[#22c55e] hover:text-white'}`}
                      >
                        {ehMais ? '✓ Mais' : 'Mais'}
                      </button>
                      <button
                        type="button"
                        aria-pressed={ehMenos}
                        aria-label={`Menos parecido comigo: ${a.texto}`}
                        onClick={() => marcar(p.id, 'menos', a.id)}
                        className={`h-[30px] w-[64px] rounded-[8px] border text-[11px] font-bold transition ${ehMenos ? 'border-[#ef4444] bg-[#ef4444] text-white' : 'border-[var(--border3)] text-white/60 hover:border-[#ef4444] hover:text-white'}`}
                      >
                        {ehMenos ? '✓ Menos' : 'Menos'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )) : (
            <p className="rounded-[12px] border border-dashed border-[var(--nx-border)] p-6 text-center text-[12px] text-white/40">
              Selecione o funcionário para começar a responder.
            </p>
          )}

          {/* -- 3. Observações (opcional) ------------------------------- */}
          <div className="rounded-[12px] border border-[var(--nx-border)] bg-[var(--card2,var(--nx-surface-2))] p-4">
            <label className="block text-[10px] font-bold uppercase tracking-[0.8px] text-[var(--label2)]">
              Observações (opcional)
            </label>
            <p className="mt-1 text-[11px] text-white/45">
              Contexto profissional sobre esta avaliação — cargo atual, fase da equipe,
              quem aplicou. Não altera o resultado e não substitui o parecer do gestor.
            </p>
            <textarea
              value={observacoes}
              onChange={(e) => setObservacoes(e.target.value)}
              maxLength={2000}
              rows={3}
              placeholder="Ex.: avaliação aplicada na promoção a liderança, após 8 meses no cargo."
              className="mt-2 w-full resize-y rounded-[10px] border border-[var(--border3)] bg-[var(--card3)] p-3 text-[12px] text-white outline-none focus:border-[#7C3AED]"
            />
            <p className="mt-1 text-right text-[10px] text-white/30">{observacoes.length}/2000</p>
          </div>

          {/* -- 4. Finalização ------------------------------------------- */}
          <div className="flex flex-col items-center gap-2 rounded-[12px] border border-[var(--nx-border)] bg-[var(--card2,var(--nx-surface-2))] p-4">
            <p className="text-[12px] text-white/70">
              {completo
                ? 'Você respondeu todas as perguntas. Revise o resultado antes de confirmar.'
                : `Faltam ${total - respondidas} pergunta(s). A avaliação só é gravada quando todas forem respondidas.`}
            </p>
            {erro && <p className="text-[12px] text-[#ef4444]">{erro}</p>}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={revisar}
                disabled={!funcionarioId || !completo}
                className="h-[40px] rounded-[10px] bg-white px-4 text-[12px] font-bold text-[#111] transition hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Finalizar avaliação
              </button>
            </div>
            <p className="max-w-[520px] text-center text-[10.5px] leading-relaxed text-[var(--label2)]">
              {questionario.aviso}
            </p>
          </div>
        </div>
      )}

      {/* -- 4. Confirmação (inline, sem sair do layout) ---------------- */}
      {confirmando && resultado && (
        <div className="rounded-[12px] border border-[#7C3AED]/40 bg-[#7C3AED]/8 p-4">
          <p className="text-[13px] font-bold text-white">Confirmação da avaliação</p>
          <p className="mt-1 text-[12px] text-white/70">
            Você respondeu todas as {resultado.total} perguntas? Confira o resultado antes de
            confirmar — depois de gravado, ele fica disponível no Radar Organizacional.
          </p>

          <div className="mt-3 space-y-2">
            {(['D', 'I', 'S', 'C'] as FatorDisc[]).map((f) => (
              <div key={f} className="flex items-center gap-3">
                <span className="w-[120px] text-[12px]" style={{ color: CORES[f] }}>
                  {f} — {rotulos.get(f) ?? f}
                </span>
                <div className="h-[8px] flex-1 overflow-hidden rounded-full bg-[var(--nx-surface-3)]">
                  <div
                    className="h-full rounded-full"
                    style={{ width: `${resultado[f]}%`, background: CORES[f] }}
                  />
                </div>
                <span className="w-[46px] text-right text-[12px] font-bold text-white">
                  {resultado[f]}%
                </span>
              </div>
            ))}
          </div>

          <p className="mt-3 text-[12px] text-white/60">
            Soma: <strong className="text-white">
              {resultado.D + resultado.I + resultado.S + resultado.C}%
            </strong>{' '}
            · Perfil predominante:{' '}
            <strong style={{ color: CORES[resultado.predominante] }}>
              {resultado.predominante} — {rotulos.get(resultado.predominante) ?? resultado.predominante}
            </strong>
          </p>

          <div className="mt-4 flex gap-2">
            <button
              type="button"
              onClick={() => setConfirmando(false)}
              disabled={salvando}
              className="h-[40px] rounded-[10px] border border-[var(--nx-border)] bg-[var(--nx-surface-2)] px-4 text-[12px] font-bold text-[var(--nx-ink-2)] transition hover:border-[var(--nx-border-strong)] hover:text-[var(--nx-ink)]"
            >
              Voltar
            </button>
            <button
              type="button"
              onClick={confirmar}
              disabled={salvando}
              className="h-[40px] inline-flex items-center justify-center rounded-[10px] bg-[var(--nx-accent)] px-4 text-[12px] font-bold text-[var(--nx-ink)] shadow-md transition hover:opacity-90 disabled:opacity-50"
            >
              {salvando ? 'Confirmando…' : 'Confirmar avaliação'}
            </button>
          </div>
        </div>
      )}

      {/* -- 5. Histórico do funcionário -------------------------------
          Só aparece com um funcionário selecionado. Sem avaliação anterior,
          o texto diz isso explicitamente em vez de mostrar um espaço vazio
          que poderia ser lido como falha. */}
      {funcionarioId && (
        <div className="rounded-[12px] border border-[var(--nx-border)] bg-[var(--card2,var(--nx-surface-2))] p-4">
          <p className="text-[10px] font-bold uppercase tracking-[0.8px] text-[var(--label2)]">
            Histórico de avaliações
          </p>
          {carregandoHistorico ? (
            <p className="mt-2 text-[12px] text-white/50">Carregando histórico…</p>
          ) : historico.length === 0 ? (
            <p className="mt-2 text-[12px] text-white/50">
              Nenhuma avaliação registrada para este funcionário. A primeira que você
              salvar aparece aqui e passa a constar no Radar Organizacional.
            </p>
          ) : (
            <ul className="mt-2 space-y-1.5">
              {historico.map((h) => (
                <li
                  key={h.id}
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[10px] border border-[var(--border3)] bg-[var(--card3)] px-3 py-2 text-[12px]"
                >
                  <span className="text-white/70">{h.dataAvaliacao}</span>
                  {h.perfil ? (
                    <span className="font-bold" style={{ color: CORES[h.perfil] }}>
                      {h.perfil} — {rotulos.get(h.perfil) ?? h.perfil}
                    </span>
                  ) : (
                    <span className="text-white/40">Sem perfil definido</span>
                  )}
                  {h.scores && h.scores.D !== undefined && (
                    <span className="text-white/50">
                      D {h.scores.D}% · I {h.scores.I}% · S {h.scores.S}% · C {h.scores.C}%
                    </span>
                  )}
                  {h.vigente && (
                    <span className="font-bold text-[var(--nx-green)]">Vigente no Radar</span>
                  )}
                  {h.aplicadoPor && (
                    <span className="text-white/35">aplicado por {h.aplicadoPor}</span>
                  )}
                  {h.observacoes && (
                    <span className="w-full text-white/45">{h.observacoes}</span>
                  )}
                  {h.scores && h.scores.D !== undefined && questionario.perfis && (
                    <button
                      type="button"
                      onClick={() => setRelatorioAberto((atual) => (atual === h.id ? null : h.id))}
                      className="ml-auto rounded-[8px] border border-[var(--border3)] px-2.5 py-1 text-[11px] font-bold text-white/80 hover:border-[#7C3AED] hover:text-white"
                    >
                      {relatorioAberto === h.id ? 'Fechar relatório' : 'Ver relatório'}
                    </button>
                  )}
                  {relatorioAberto === h.id && h.scores && questionario.perfis && (
                    <div className="w-full pt-2">
                      <RelatorioDisc
                        dados={{
                          nome: funcionarios.find((f) => f.id === funcionarioId)?.nome ?? 'Funcionário',
                          data: h.dataAvaliacao,
                          scores: { D: h.scores.D ?? 0, I: h.scores.I ?? 0, S: h.scores.S ?? 0, C: h.scores.C ?? 0 },
                          observacoes: h.observacoes,
                          aplicadoPor: h.aplicadoPor,
                        }}
                        perfis={questionario.perfis}
                        nomes={rotulos}
                        ramo={questionario.ramo ?? 'OUTRO'}
                        aviso={questionario.aviso}
                      />
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-[10.5px] leading-relaxed text-[var(--label2)]">
            Apenas a avaliação marcada como vigente alimenta a seção PERFIL DISC do
            Radar. As demais permanecem registradas para comparação.
          </p>
        </div>
      )}
    </div>
  );
}

