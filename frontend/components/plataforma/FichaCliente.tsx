'use client';

import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import { Panel, SectionTitle, Badge, EmptyState } from '@/components/ui';
import { formatBRL, formatDate, formatDateTime } from '@/lib/format';
import { STATUS, RAMO, PLANO, ADICIONAL, Linha, Janela, Rotulo, campo, botao, botaoPrimario, botaoPerigo, msgErro } from './comum';

/**
 * NEXUS Admin › ficha de um cliente: o que contratou, lojas, pessoas, acesso, cobranças,
 * anotações e histórico. Toda ação pede um motivo e fica no histórico (auditoria).
 */
interface Ficha {
  empresa: { id: string; nome: string; razaoSocial: string | null; cnpj: string | null; cidade: string | null; estado: string | null; ramo: string | null; ativa: boolean; criadaEm: string };
  assinatura: null | {
    status: string; statusEfetivo: string; plano: string | null; valorMensal: number; isenta: boolean; trialFim: string; proximaCobranca: string | null; atrasadaDesde: string | null;
    ramosExtras: string[]; adicionais: string[]; usuariosExtras: number; descontoPercentual: number; ciclo: string; cobrancaForma: string | null; temCobrancaRecorrente: boolean;
    bloqueioManual: string | null; bloqueioMotivo: string | null; bloqueioMensagem: string | null; bloqueadoEm: string | null;
  };
  acesso: null | { nivel: string; motivo: string; manual?: boolean };
  mensalidade: null | { itens: Array<{ descricao: string; quantidade: number; unitario: number; total: number }>; subtotal: number; desconto: number; total: number; ciclo: string; valorCobranca: number; lojasIncluidas: number; maxLojas: number | null; limiteUsuarios: number | null };
  filiais: Array<{ id: string; nome: string; cidade: string | null; estado: string | null; status: string; deposito: boolean; vendas30d: number; caixasUsados30d: number; createdAt: string }>;
  usuarios: Array<{ id: string; nome: string; email: string; cargo: string | null; status: string; ultimoLogin: string | null; duasEtapas: boolean }>;
  pagamentos: Array<{ id: string; valor: number; status: string; vencimento: string | null; pagoEm: string | null; linkPagamento: string | null }>;
  notas: Array<{ id: string; texto: string; criadaEm: string; autor: string }>;
  historico: Array<{ id: string; createdAt: string; contexto: string | null; entidade: string }>;
  donoDaPlataforma: boolean;
}

const NIVEL: Record<string, { rotulo: string; cor: string }> = {
  LIVRE: { rotulo: 'Liberado', cor: 'text-emerald-300' }, AVISO: { rotulo: 'Liberado com aviso', cor: 'text-amber-300' },
  SOMENTE_LEITURA: { rotulo: 'Só leitura', cor: 'text-amber-300' }, BLOQUEADO: { rotulo: 'Bloqueado', cor: 'text-red-300' },
};

export default function FichaCliente({ id, aoVoltar, aoMudar, aviso }: { id: string; aoVoltar: () => void; aoMudar: () => void; aviso: (m: string, ok?: boolean) => void }) {
  const [f, setF] = useState<Ficha | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [janela, setJanela] = useState<null | 'ajuste' | 'bloqueio' | { duasEtapas: { id: string; nome: string } }>(null);
  const [nota, setNota] = useState('');

  const carregar = useCallback(() => {
    api.get<Ficha>(`/plataforma/empresas/${id}`).then(({ data }) => { setF(data); setErro(null); }).catch((e) => setErro(msgErro(e, 'Não foi possível abrir o cliente.')));
  }, [id]);
  useEffect(() => { carregar(); }, [carregar]);
  const recarregar = () => { carregar(); aoMudar(); };

  async function acao(fn: () => Promise<unknown>, ok: string) {
    try { await fn(); aviso(ok, true); recarregar(); } catch (e) { aviso(msgErro(e, 'Não foi possível concluir.'), false); }
  }

  if (erro) return <Panel><EmptyState title="Cliente indisponível" description={erro} /><div className="mt-3"><button type="button" className={botao} onClick={aoVoltar}>Voltar à lista</button></div></Panel>;
  if (!f) return <div className="h-64 bg-[#1A1A2E] border border-white/[0.06] rounded-[16px] animate-pulse" />;

  const a = f.assinatura;
  const st = a ? STATUS[a.statusEfetivo] ?? { rotulo: a.statusEfetivo, tom: 'neutral' as const } : null;
  const lojasPagas = f.filiais.filter((x) => x.status === 'ATIVO' && !x.deposito).length;
  const nivel = f.acesso ? NIVEL[f.acesso.nivel] ?? { rotulo: f.acesso.nivel, cor: 'text-white' } : null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <button type="button" onClick={aoVoltar} className="text-[11px] uppercase tracking-[0.14em] text-[#A78BFA] hover:underline">Clientes ›</button>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[22px] font-bold text-white">{f.empresa.nome}</h2>
            {st && (a?.bloqueioManual ? <Badge tone="red">{a.bloqueioManual === 'BLOQUEADO' ? 'Bloqueada por você' : 'Só leitura (você)'}</Badge> : <Badge tone={st.tom}>{st.rotulo}</Badge>)}
            {a?.isenta && <Badge tone="neutral">Isenta</Badge>}
            {f.donoDaPlataforma && <Badge tone="accent">Sua empresa</Badge>}
          </div>
          <div className="text-[12px] text-white/40">
            {f.empresa.razaoSocial ? `${f.empresa.razaoSocial} · ` : ''}{f.empresa.cnpj ?? 'sem CNPJ'} · {f.empresa.cidade ? `${f.empresa.cidade}/${f.empresa.estado ?? ''}` : 'cidade não informada'} · cliente desde {formatDate(f.empresa.criadaEm)}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[1.35fr_1fr] gap-4">
        <div className="space-y-4">
          <Panel>
            <SectionTitle kicker="Contrato">O que ele contratou</SectionTitle>
            {!a ? <p className="mt-3 text-[12.5px] text-white/50">Empresa sem registro de assinatura.</p> : (
              <>
                <div className="mt-3">
                  <Linha rotulo="Ramo">{f.empresa.ramo ? RAMO[f.empresa.ramo] : '—'}{a.ramosExtras.length ? ` + ${a.ramosExtras.map((r) => RAMO[r] ?? r).join(' + ')}` : ''}</Linha>
                  {f.mensalidade ? f.mensalidade.itens.map((i) => (
                    <Linha key={i.descricao} rotulo={i.descricao}>{i.quantidade > 1 ? `${i.quantidade} × ${formatBRL(i.unitario)} = ` : ''}<b>{formatBRL(i.total)}</b></Linha>
                  )) : <Linha rotulo="Plano">ainda não escolheu (teste grátis)</Linha>}
                  {f.mensalidade && f.mensalidade.desconto > 0 && <Linha rotulo={`Desconto (${a.descontoPercentual}%)`}><span className="text-emerald-300">− {formatBRL(f.mensalidade.desconto)}</span></Linha>}
                  {f.mensalidade && (
                    <Linha rotulo="Total por mês"><span className="text-[16px] font-bold text-white">{formatBRL(f.mensalidade.total)}</span>{f.mensalidade.ciclo === 'ANUAL' && <span className="block text-[11px] text-white/45">anual: {formatBRL(f.mensalidade.valorCobranca)} por ano</span>}</Linha>
                  )}
                  {f.mensalidade && Math.abs(f.mensalidade.total - a.valorMensal) > 0.009 && (
                    <Linha rotulo="Gravado na cobrança"><span className="text-amber-300">{formatBRL(a.valorMensal)} (diferente do cálculo)</span></Linha>
                  )}
                  <Linha rotulo="Teste grátis">{a.status === 'TRIAL' ? `até ${formatDate(a.trialFim)}` : 'encerrado'}</Linha>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" className={botaoPrimario} onClick={() => setJanela('ajuste')}>Mudar plano, ramo, extras ou desconto</button>
                  <button type="button" className={botao} onClick={() => setJanela('ajuste')}>Estender teste</button>
                </div>
              </>
            )}
          </Panel>

          <Panel>
            <SectionTitle kicker="Lojas">Lojas ({lojasPagas} que vendem{f.mensalidade ? `, ${f.mensalidade.lojasIncluidas} incluída(s)` : ''})</SectionTitle>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-[12.5px]">
                <thead><tr className="text-left text-[11px] uppercase text-white/35"><th className="py-2 pr-3 font-medium">Loja</th><th className="py-2 pr-3 font-medium">Cidade</th><th className="py-2 pr-3 font-medium text-right">Caixas (30 dias)</th><th className="py-2 pr-3 font-medium text-right">Vendas 30 dias</th><th className="py-2 font-medium" /></tr></thead>
                <tbody>
                  {f.filiais.map((x) => (
                    <tr key={x.id} className="border-t border-white/[0.05] text-white/75">
                      <td className="py-2 pr-3 font-semibold text-white">{x.nome}</td>
                      <td className="py-2 pr-3">{x.cidade ?? '—'}</td>
                      <td className="py-2 pr-3 text-right">{x.caixasUsados30d}</td>
                      <td className="py-2 pr-3 text-right">{x.vendas30d}</td>
                      <td className="py-2 text-right">{x.status !== 'ATIVO' ? <Badge tone="neutral">Inativa</Badge> : x.deposito ? <Badge tone="neutral">Depósito · não cobra</Badge> : <Badge tone="emerald">Ativa</Badge>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>

          <Panel>
            <SectionTitle kicker="Pessoas">Usuários ({f.usuarios.filter((u) => u.status === 'ATIVO').length} ativos{f.mensalidade?.limiteUsuarios ? ` de ${f.mensalidade.limiteUsuarios}` : ''})</SectionTitle>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-[12.5px]">
                <thead><tr className="text-left text-[11px] uppercase text-white/35"><th className="py-2 pr-3 font-medium">Nome</th><th className="py-2 pr-3 font-medium">Cargo</th><th className="py-2 pr-3 font-medium">Último acesso</th><th className="py-2 pr-3 font-medium">Duas etapas</th><th className="py-2" /></tr></thead>
                <tbody>
                  {f.usuarios.map((u) => (
                    <tr key={u.id} className={`border-t border-white/[0.05] ${u.status === 'ATIVO' ? 'text-white/75' : 'text-white/35'}`}>
                      <td className="py-2 pr-3"><span className="font-semibold text-white/90">{u.nome}</span><div className="text-[11px] text-white/35">{u.email}</div></td>
                      <td className="py-2 pr-3">{u.cargo ?? '—'}{u.status !== 'ATIVO' ? ' (desligado)' : ''}</td>
                      <td className="py-2 pr-3">{u.ultimoLogin ? formatDate(u.ultimoLogin) : 'nunca'}</td>
                      <td className="py-2 pr-3">{u.duasEtapas ? <span className="text-emerald-300">ligado ✓</span> : <span className="text-white/40">desligado</span>}</td>
                      <td className="py-2 text-right">{u.duasEtapas && <button type="button" className={botao} onClick={() => setJanela({ duasEtapas: { id: u.id, nome: u.nome } })}>Reiniciar duas etapas</button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        </div>

        <div className="space-y-4">
          <Panel>
            <SectionTitle kicker="Acesso">Controle de acesso</SectionTitle>
            <div className="mt-3">
              <Linha rotulo="Acesso agora"><b className={nivel?.cor}>{nivel?.rotulo ?? '—'}</b></Linha>
              {f.acesso?.motivo && <Linha rotulo="O cliente vê">{f.acesso.motivo}</Linha>}
              {a?.bloqueioManual && <Linha rotulo="Bloqueado por você em">{a.bloqueadoEm ? formatDateTime(a.bloqueadoEm) : '—'} · {a.bloqueioMotivo}</Linha>}
              <Linha rotulo="Bloqueio automático">{a?.isenta ? 'isenta (nunca)' : 'após 3 dias de atraso'}</Linha>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {a?.bloqueioManual
                ? <button type="button" className={botaoPrimario} onClick={() => setJanela('bloqueio')}>Liberar acesso</button>
                : <button type="button" className={botaoPerigo} disabled={f.donoDaPlataforma} onClick={() => setJanela('bloqueio')}>Bloquear ou deixar só leitura</button>}
            </div>
            <p className="mt-2 text-[11px] text-white/35">Toda ação pede um motivo e fica no histórico. Bloqueado, o cliente ainda abre Assinatura, Ajuda e a exportação dos dados dele.</p>
          </Panel>

          <Panel>
            <SectionTitle kicker="Cobranças">Cobranças (Asaas)</SectionTitle>
            {f.pagamentos.length === 0 ? <p className="mt-3 text-[12.5px] text-white/45">Nenhuma cobrança ainda{a?.temCobrancaRecorrente ? '' : ' (não contratou pelo Asaas)'}.</p> : (
              <div className="mt-3">
                {f.pagamentos.slice(0, 8).map((p) => (
                  <Linha key={p.id} rotulo={`${p.vencimento ? formatDate(p.vencimento) : '—'} · ${formatBRL(p.valor)}`}>
                    {p.status === 'PAGO' ? <span className="text-emerald-300">Pago {p.pagoEm ? formatDate(p.pagoEm) : ''}</span>
                      : p.status === 'ESTORNADO' ? <span className="text-white/50">Estornado</span>
                      : p.vencimento && new Date(p.vencimento).getTime() < Date.now() - 86_400_000 ? <span className="text-red-300">Vencida</span> : <span>Em aberto</span>}
                  </Linha>
                ))}
              </div>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" className={botao} disabled={!f.pagamentos.some((p) => p.status === 'PENDENTE' && p.linkPagamento)}
                onClick={() => acao(() => api.post(`/plataforma/empresas/${id}/segunda-via`, {}), '2ª via enviada por e-mail ao dono da loja.')}>Reenviar 2ª via</button>
              <button type="button" className={botao} disabled={!a?.plano}
                onClick={() => acao(() => api.post(`/plataforma/empresas/${id}/recalcular`, {}), 'Mensalidade recalculada.')}>Recalcular e reenviar ao Asaas</button>
            </div>
          </Panel>

          <Panel>
            <SectionTitle kicker="Interno">Anotações (o cliente não vê)</SectionTitle>
            <div className="mt-3 flex gap-2">
              <input className={campo} value={nota} onChange={(e) => setNota(e.target.value)} placeholder="Ex.: ligar dia 10 para oferecer o Completo" maxLength={2000} />
              <button type="button" className={botaoPrimario} disabled={nota.trim().length < 2}
                onClick={() => acao(async () => { await api.post(`/plataforma/empresas/${id}/notas`, { texto: nota.trim() }); setNota(''); }, 'Anotação salva.')}>Salvar</button>
            </div>
            <div className="mt-3 space-y-2">
              {f.notas.map((n) => (
                <div key={n.id} className="rounded-[10px] bg-[#121221] border border-white/[0.05] px-3 py-2 text-[12.5px]">
                  <div className="text-white/85 whitespace-pre-wrap">{n.texto}</div>
                  <div className="text-[11px] text-white/35">{n.autor} · {formatDateTime(n.criadaEm)}</div>
                </div>
              ))}
            </div>
          </Panel>

          <Panel>
            <SectionTitle kicker="Histórico">O que já foi feito</SectionTitle>
            {f.historico.length === 0 ? <p className="mt-3 text-[12.5px] text-white/45">Nada registrado ainda.</p> : (
              <div className="mt-3">
                {f.historico.slice(0, 15).map((h) => (
                  <Linha key={h.id} rotulo={formatDateTime(h.createdAt)}>{(h.contexto ?? h.entidade).replace(/^NEXUS Admin: |^Painel da plataforma: /, '')}</Linha>
                ))}
              </div>
            )}
          </Panel>
        </div>
      </div>

      {janela === 'ajuste' && a && <JanelaAjuste id={id} f={f} aoFechar={() => setJanela(null)} aoSalvar={(m) => { setJanela(null); aviso(m, true); recarregar(); }} />}
      {janela === 'bloqueio' && a && <JanelaBloqueio id={id} bloqueado={Boolean(a.bloqueioManual)} aoFechar={() => setJanela(null)} aoSalvar={(m) => { setJanela(null); aviso(m, true); recarregar(); }} />}
      {janela && typeof janela === 'object' && (
        <JanelaMotivo titulo={`Reiniciar duas etapas de ${janela.duasEtapas.nome}`} texto="A pessoa entra só com a senha e liga as duas etapas de novo no próximo acesso. Use quando ela perdeu o celular."
          aoFechar={() => setJanela(null)}
          aoConfirmar={async (motivo) => { await api.post(`/plataforma/empresas/${id}/usuarios/${janela.duasEtapas.id}/reiniciar-duas-etapas`, { motivo }); setJanela(null); aviso('Duas etapas reiniciadas.', true); recarregar(); }} />
      )}
    </div>
  );
}

function JanelaAjuste({ id, f, aoFechar, aoSalvar }: { id: string; f: Ficha; aoFechar: () => void; aoSalvar: (m: string) => void }) {
  const a = f.assinatura!;
  const [plano, setPlano] = useState(a.plano ?? '');
  const [ramo, setRamo] = useState(f.empresa.ramo ?? 'OUTRO');
  const [extras, setExtras] = useState<string[]>(a.ramosExtras);
  const [adicionais, setAdicionais] = useState<string[]>(a.adicionais);
  const [usuariosExtras, setUsuariosExtras] = useState(String(a.usuariosExtras));
  const [desconto, setDesconto] = useState(String(a.descontoPercentual));
  const [ciclo, setCiclo] = useState(a.ciclo);
  const [isenta, setIsenta] = useState(a.isenta);
  const [dias, setDias] = useState('');
  const [motivo, setMotivo] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  const alterna = (lista: string[], v: string) => (lista.includes(v) ? lista.filter((x) => x !== v) : [...lista, v]);

  async function salvar() {
    setErro(null); setSalvando(true);
    try {
      const { data } = await api.patch<{ mensalidade: number; asaas: string | null }>(`/plataforma/empresas/${id}/assinatura`, {
        plano: plano || null, ramo, ramosExtras: extras.filter((r) => r !== ramo), adicionais,
        usuariosExtras: Number(usuariosExtras) || 0, descontoPercentual: Math.min(100, Math.max(0, Number(desconto) || 0)), ciclo, isenta,
        ...(dias ? { estenderTesteDias: Number(dias) } : {}), motivo,
      });
      aoSalvar(`Salvo. Mensalidade agora: ${formatBRL(data.mensalidade)}${data.asaas === 'falhou' ? ' (o Asaas não respondeu: use "Recalcular e reenviar")' : data.asaas === 'ok' ? ' (Asaas atualizado)' : ''}.`);
    } catch (e) { setErro(msgErro(e, 'Não foi possível salvar.')); } finally { setSalvando(false); }
  }

  return (
    <Janela titulo={`Ajustar ${f.empresa.nome}`} aoFechar={aoFechar} rodape={<button type="button" className={botaoPrimario} disabled={salvando || motivo.trim().length < 3} onClick={salvar}>{salvando ? 'Salvando…' : 'Salvar'}</button>}>
      <div className="grid grid-cols-2 gap-3">
        <Rotulo texto="Plano">
          <select className={campo} value={plano} onChange={(e) => setPlano(e.target.value)}>
            <option value="">Sem plano (teste)</option>{Object.entries(PLANO).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </Rotulo>
        <Rotulo texto="Ramo principal">
          <select className={campo} value={ramo} onChange={(e) => setRamo(e.target.value)}>
            {Object.entries(RAMO).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </Rotulo>
      </div>
      <Rotulo texto="Complementos de outro ramo (cada um soma à mensalidade)">
        <div className="flex flex-wrap gap-3">
          {['MERCADO', 'ROUPAS', 'ALIMENTACAO'].filter((r) => r !== ramo).map((r) => (
            <label key={r} className="flex items-center gap-1.5 text-white/80"><input type="checkbox" checked={extras.includes(r)} onChange={() => setExtras(alterna(extras, r))} />{RAMO[r]}</label>
          ))}
        </div>
      </Rotulo>
      <Rotulo texto="Adicionais (só cobram no Essencial)">
        <div className="flex flex-wrap gap-3">
          {Object.entries(ADICIONAL).map(([k, v]) => (
            <label key={k} className="flex items-center gap-1.5 text-white/80"><input type="checkbox" checked={adicionais.includes(k)} onChange={() => setAdicionais(alterna(adicionais, k))} />{v}</label>
          ))}
        </div>
      </Rotulo>
      <div className="grid grid-cols-3 gap-3">
        <Rotulo texto="Usuários extras"><input className={campo} type="number" min={0} max={500} value={usuariosExtras} onChange={(e) => setUsuariosExtras(e.target.value)} /></Rotulo>
        <Rotulo texto="Desconto (%)"><input className={campo} type="number" min={0} max={100} value={desconto} onChange={(e) => setDesconto(e.target.value)} /></Rotulo>
        <Rotulo texto="Cobrança">
          <select className={campo} value={ciclo} onChange={(e) => setCiclo(e.target.value)}><option value="MENSAL">Mensal</option><option value="ANUAL">Anual</option></select>
        </Rotulo>
      </div>
      <div className="grid grid-cols-2 gap-3 items-end">
        <Rotulo texto="Dar mais dias de teste"><input className={campo} type="number" min={1} max={90} value={dias} onChange={(e) => setDias(e.target.value)} placeholder="Ex.: 7" /></Rotulo>
        <label className="flex items-center gap-2 text-white/80 pb-2"><input type="checkbox" checked={isenta} onChange={(e) => setIsenta(e.target.checked)} />Isenta de cobrança</label>
      </div>
      <Rotulo texto="Motivo (fica no histórico)"><input className={campo} value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ex.: loja abriu uma lanchonete" /></Rotulo>
      <p className="text-[11px] text-white/40">A mensalidade é recalculada com a tabela de preços e enviada ao Asaas (vale para as cobranças ainda não pagas).</p>
      {erro && <p role="alert" className="text-red-300 text-[12px]">{erro}</p>}
    </Janela>
  );
}

function JanelaBloqueio({ id, bloqueado, aoFechar, aoSalvar }: { id: string; bloqueado: boolean; aoFechar: () => void; aoSalvar: (m: string) => void }) {
  const [nivel, setNivel] = useState(bloqueado ? 'LIBERADO' : 'BLOQUEADO');
  const [motivo, setMotivo] = useState('');
  const [mensagem, setMensagem] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  async function salvar() {
    setErro(null);
    try {
      await api.post(`/plataforma/empresas/${id}/bloqueio`, { nivel, motivo, ...(mensagem.trim() ? { mensagem: mensagem.trim() } : {}) });
      aoSalvar(nivel === 'LIBERADO' ? 'Acesso liberado.' : nivel === 'BLOQUEADO' ? 'Acesso bloqueado.' : 'Cliente agora só consulta.');
    } catch (e) { setErro(msgErro(e, 'Não foi possível salvar.')); }
  }
  return (
    <Janela titulo={bloqueado ? 'Liberar acesso' : 'Bloquear ou deixar só leitura'} aoFechar={aoFechar}
      rodape={<button type="button" className={nivel === 'LIBERADO' ? botaoPrimario : botaoPerigo} disabled={motivo.trim().length < 3} onClick={salvar}>Confirmar</button>}>
      {!bloqueado && (
        <Rotulo texto="O que fazer">
          <select className={campo} value={nivel} onChange={(e) => setNivel(e.target.value)}>
            <option value="BLOQUEADO">Bloquear (não usa nada além de Assinatura, Ajuda e exportar dados)</option>
            <option value="SOMENTE_LEITURA">Só leitura (consulta, mas não vende nem altera)</option>
          </select>
        </Rotulo>
      )}
      <Rotulo texto="Motivo (só você vê; fica no histórico)"><input className={campo} value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder={bloqueado ? 'Ex.: pagou' : 'Ex.: cheque devolvido'} /></Rotulo>
      {nivel !== 'LIBERADO' && (
        <Rotulo texto="Mensagem que o cliente vê (opcional)"><input className={campo} value={mensagem} onChange={(e) => setMensagem(e.target.value)} maxLength={300} placeholder="Ex.: Fale com o financeiro do NEXUS." /></Rotulo>
      )}
      {erro && <p role="alert" className="text-red-300 text-[12px]">{erro}</p>}
    </Janela>
  );
}

function JanelaMotivo({ titulo, texto, aoFechar, aoConfirmar }: { titulo: string; texto: string; aoFechar: () => void; aoConfirmar: (motivo: string) => Promise<void> }) {
  const [motivo, setMotivo] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  return (
    <Janela titulo={titulo} aoFechar={aoFechar}
      rodape={<button type="button" className={botaoPrimario} disabled={motivo.trim().length < 3} onClick={() => aoConfirmar(motivo).catch((e) => setErro(msgErro(e, 'Não foi possível concluir.')))}>Confirmar</button>}>
      <p className="text-white/60 text-[12.5px]">{texto}</p>
      <Rotulo texto="Motivo (fica no histórico)"><input className={campo} value={motivo} onChange={(e) => setMotivo(e.target.value)} /></Rotulo>
      {erro && <p role="alert" className="text-red-300 text-[12px]">{erro}</p>}
    </Janela>
  );
}
