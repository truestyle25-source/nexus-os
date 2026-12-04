'use client';

/**
 * Configurações nível ERP (04/12/2026).
 *
 * Painéis usados pela aba Configurações:
 *  - PainelParametros: regras do módulo (PDV, Estoque, Financeiro, RH, IA, Segurança),
 *    por empresa ou por filial, gravadas no servidor e aplicadas por ele;
 *  - PainelSessoes: onde a pessoa está conectada (e, para o gestor, a equipe);
 *  - PainelPerfis: perfis de acesso próprios da empresa e aplicação a usuários;
 *  - PainelFiliais: dados de cada filial, fuso da empresa e resumo fiscal;
 *  - PainelFerramentas: saúde da configuração, modelos por ramo, cópia entre filiais,
 *    exportar/importar e histórico de mudanças.
 *
 * Nada aqui decide regra: a tela mostra e grava; quem aplica é o servidor.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import api from '@/lib/api';
import { mensagemDeErroApi } from '@/lib/erros-api';
import { Badge } from '@/components/ui';

type Aviso = (mensagem: string, tipo?: 'success' | 'error' | 'warning') => void;
type Filial = { id: string; nome: string; cidade?: string | null; estado?: string | null; status?: string };

type Param = {
  chave: string; grupo: string; rotulo: string; ajuda: string; ondeVale: string; porFilial: boolean;
  tipo: 'numero' | 'booleano' | 'horario'; padrao: number | boolean | string; min?: number; max?: number; unidade?: string; inteiro?: boolean;
  valor: number | boolean | string; origem: 'padrao' | 'empresa' | 'filial';
};

const botao = 'h-10 px-4 rounded-[10px] bg-[var(--card2)] border border-[var(--border)] text-[12.5px] text-white/75 hover:text-white hover:border-[var(--primary)]/50 transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
const botaoPrimario = 'h-10 px-4 rounded-[10px] bg-[var(--primary)] text-[12.5px] font-semibold text-white hover:brightness-110 transition disabled:opacity-40 disabled:cursor-not-allowed';
const campo = 'h-10 rounded-[10px] bg-[var(--card2)] border border-[var(--border)] px-3 text-[13px] text-white outline-none focus:border-[var(--primary)]';

export function Cartao({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <div className={`nx-card bg-[var(--card)] border border-[var(--border)] rounded-[16px] p-5 shadow-[0_8px_32px_rgba(0,0,0,0.25)] ${className}`}>{children}</div>;
}
export function Cabecalho({ kicker, titulo, direita }: { kicker?: string; titulo: string; direita?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
      <div className="min-w-0">
        {kicker && <div className="text-[10px] uppercase tracking-[0.14em] text-[var(--label)] font-semibold">{kicker}</div>}
        <h3 className="text-[15px] font-semibold text-white mt-1">{titulo}</h3>
      </div>
      {direita && <div className="flex flex-wrap items-center gap-2 shrink-0">{direita}</div>}
    </div>
  );
}
function Interruptor({ ativo, onChange, rotulo, desligado }: { ativo: boolean; onChange: (v: boolean) => void; rotulo: string; desligado?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={ativo} aria-label={rotulo} disabled={desligado} onClick={() => onChange(!ativo)}
      className={`relative w-[42px] h-[22px] rounded-full border transition-colors duration-200 shrink-0 disabled:opacity-40 ${ativo ? 'bg-[var(--primary)]/70 border-[var(--primary)]' : 'bg-[var(--card2)] border-[var(--border)]'}`}>
      <span className={`absolute top-[2px] h-[16px] w-[16px] rounded-full bg-white transition-all duration-200 ${ativo ? 'left-[22px]' : 'left-[3px]'}`} />
    </button>
  );
}
const ORIGEM: Record<Param['origem'], { texto: string; tom: 'neutral' | 'accent' | 'emerald' }> = {
  padrao: { texto: 'padrão', tom: 'neutral' },
  empresa: { texto: 'da empresa', tom: 'accent' },
  filial: { texto: 'desta filial', tom: 'emerald' },
};
function mostrarValor(p: Pick<Param, 'tipo' | 'unidade'>, v: unknown): string {
  if (p.tipo === 'booleano') return v ? 'sim' : 'não';
  if (p.tipo === 'horario') return v ? String(v).replace('-', ' às ') : 'sem restrição';
  if (p.unidade === 'R$') return Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  return `${Number(v).toLocaleString('pt-BR')}${p.unidade ? ` ${p.unidade}` : ''}`;
}
function dataHora(iso: string) {
  return new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function useFiliais() {
  const [filiais, setFiliais] = useState<Filial[]>([]);
  const carregar = useCallback(() => {
    api.get<{ filiais: Filial[] }>('/filiais', { params: { incluirInativas: 'true' } })
      .then(({ data }) => setFiliais(data.filiais ?? [])).catch(() => setFiliais([]));
  }, []);
  useEffect(() => { carregar(); }, [carregar]);
  return { filiais, recarregar: carregar };
}

/* ============================== Parâmetros ============================== */

export function PainelParametros({ grupo, titulo, aviso, podeEditar }: { grupo: string; titulo: string; aviso: Aviso; podeEditar: boolean }) {
  const { filiais } = useFiliais();
  const [filialId, setFilialId] = useState('');
  const [lista, setLista] = useState<Param[] | null>(null);
  const [erro, setErro] = useState('');
  const [rascunho, setRascunho] = useState<Record<string, unknown>>({});
  const [salvando, setSalvando] = useState(false);
  const [historico, setHistorico] = useState<Array<any> | null>(null);

  const carregar = useCallback(() => {
    setErro('');
    api.get<{ parametros: Param[] }>('/parametros', { params: { filialId } })
      .then(({ data }) => { setLista(data.parametros.filter((p) => p.grupo === grupo)); setRascunho({}); })
      .catch((e) => setErro(mensagemDeErroApi(e, 'Não foi possível carregar as regras.')));
  }, [filialId, grupo]);
  useEffect(() => { carregar(); }, [carregar]);

  const temPorFilial = (lista ?? []).some((p) => p.porFilial);
  const mudou = Object.keys(rascunho).length > 0;
  const ativas = filiais.filter((f) => f.status !== 'INATIVO');

  async function salvar(valores: Record<string, unknown>) {
    setSalvando(true);
    try {
      const { data } = await api.put<{ alterados: string[] }>('/parametros', { filialId, valores });
      aviso(data.alterados.length ? `${data.alterados.length} regra(s) salva(s). Já valem no servidor.` : 'Nada mudou.', 'success');
      carregar();
      if (historico) abrirHistorico();
    } catch (e) {
      aviso(mensagemDeErroApi(e, 'Não foi possível salvar.'), 'error');
    } finally {
      setSalvando(false);
    }
  }
  function abrirHistorico() {
    api.get<any[]>('/parametros/historico', { params: { limite: 200 } })
      .then(({ data }) => setHistorico(data.filter((h) => (lista ?? []).some((p) => p.chave === h.chave))))
      .catch(() => setHistorico([]));
  }

  return (
    <Cartao>
      <Cabecalho
        kicker={`Configurações • ${titulo}`}
        titulo="Regras aplicadas pelo servidor"
        direita={
          <>
            {temPorFilial && (
              <select aria-label="Valer para" value={filialId} onChange={(e) => setFilialId(e.target.value)} className={campo}>
                <option value="">Empresa inteira</option>
                {ativas.map((f) => <option key={f.id} value={f.id}>Só na filial {f.nome}</option>)}
              </select>
            )}
            <button type="button" className={botao} onClick={() => (historico ? setHistorico(null) : abrirHistorico())}>{historico ? 'Fechar histórico' : 'Histórico'}</button>
          </>
        }
      />
      {erro && <p className="mb-3 rounded-[10px] border border-red-500/30 bg-red-500/10 px-3 py-2 text-[12px] text-red-300">{erro}</p>}
      {!lista && !erro && <p className="text-[12.5px] text-white/40">Carregando…</p>}
      <div className="flex flex-col gap-2">
        {(lista ?? []).map((p) => {
          const bloqueadaNaFilial = Boolean(filialId) && !p.porFilial;
          const valor = p.chave in rascunho ? rascunho[p.chave] : p.valor;
          const alterado = p.chave in rascunho;
          return (
            <div key={p.chave} className={`bg-[var(--card2)] border rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 ${alterado ? 'border-[var(--primary)]/60' : 'border-[var(--border)]'}`}>
              <div className="min-w-[240px] flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[13px] text-white/90">{p.rotulo}</span>
                  <Badge tone={ORIGEM[p.origem].tom}>{ORIGEM[p.origem].texto}</Badge>
                  {!p.porFilial && <Badge tone="neutral">empresa inteira</Badge>}
                </div>
                <p className="text-[11.5px] text-white/45 mt-1">{p.ajuda}</p>
                <p className="text-[10px] uppercase tracking-[0.12em] text-[var(--label)] mt-1">{p.ondeVale}{p.origem !== 'padrao' ? ` · padrão: ${mostrarValor(p, p.padrao)}` : ''}</p>
              </div>
              <div className="flex items-center gap-2">
                {p.tipo === 'booleano' ? (
                  <Interruptor rotulo={p.rotulo} ativo={Boolean(valor)} desligado={!podeEditar || bloqueadaNaFilial} onChange={(v) => setRascunho((r) => ({ ...r, [p.chave]: v }))} />
                ) : (
                  <div className="flex items-center gap-1.5">
                    <input
                      aria-label={p.rotulo}
                      disabled={!podeEditar || bloqueadaNaFilial}
                      inputMode={p.tipo === 'numero' ? 'decimal' : 'text'}
                      placeholder={p.tipo === 'horario' ? '06:00-23:00' : undefined}
                      value={String(valor ?? '')}
                      onChange={(e) => setRascunho((r) => ({ ...r, [p.chave]: p.tipo === 'numero' ? e.target.value : e.target.value }))}
                      className={`${campo} ${p.tipo === 'horario' ? 'w-[130px]' : 'w-[96px]'} text-right disabled:opacity-50`}
                    />
                    {p.unidade && <span className="text-[11.5px] text-white/45 min-w-[54px]">{p.unidade}</span>}
                  </div>
                )}
                {podeEditar && p.origem !== 'padrao' && !alterado && !bloqueadaNaFilial && (
                  <button type="button" className="text-[11px] text-white/40 hover:text-white" onClick={() => salvar({ [p.chave]: null })} disabled={salvando}>
                    {p.origem === 'filial' ? 'seguir a empresa' : 'voltar ao padrão'}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {podeEditar && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button type="button" className={botaoPrimario} disabled={!mudou || salvando} onClick={() => salvar(rascunho)}>{salvando ? 'Salvando…' : 'Salvar regras'}</button>
          <button type="button" className={botao} disabled={!mudou || salvando} onClick={() => setRascunho({})}>Desfazer</button>
          <span className="text-[11px] text-white/35">Cada mudança fica no histórico, com quem mudou e quando.</span>
        </div>
      )}
      {!podeEditar && <p className="mt-4 text-[11px] text-white/35">Só quem pode editar a empresa muda estas regras.</p>}
      {historico && <TabelaHistorico linhas={historico} />}
    </Cartao>
  );
}

function valorHistorico(v: unknown): string {
  if (v === null || v === undefined) return 'padrão';
  if (v === true) return 'sim';
  if (v === false) return 'não';
  if (v === '') return 'sem restrição';
  return typeof v === 'number' ? v.toLocaleString('pt-BR') : String(v);
}

function TabelaHistorico({ linhas }: { linhas: any[] }) {
  if (!linhas.length) return <p className="mt-4 text-[12px] text-white/40">Nenhuma mudança registrada ainda.</p>;
  return (
    <div className="mt-4 overflow-x-auto rounded-xl border border-[var(--border)]">
      <table className="w-full text-[12px]">
        <thead className="bg-[var(--card2)] text-[10px] uppercase tracking-[0.12em] text-[var(--label)]">
          <tr><th className="text-left px-3 py-2">Quando</th><th className="text-left px-3 py-2">Quem</th><th className="text-left px-3 py-2">Regra</th><th className="text-left px-3 py-2">Onde</th><th className="text-left px-3 py-2">De → Para</th><th className="text-left px-3 py-2">Como</th></tr>
        </thead>
        <tbody>
          {linhas.map((h) => (
            <tr key={h.id} className="border-t border-[var(--border)] text-white/75">
              <td className="px-3 py-2 whitespace-nowrap">{dataHora(h.createdAt)}</td>
              <td className="px-3 py-2">{h.usuarioNome ?? '—'}</td>
              <td className="px-3 py-2">{h.rotulo}</td>
              <td className="px-3 py-2">{h.filialNome ? `Filial ${h.filialNome}` : 'Empresa'}</td>
              <td className="px-3 py-2 whitespace-nowrap">{valorHistorico(h.valorAnterior)} → {valorHistorico(h.valorNovo)}</td>
              <td className="px-3 py-2">{({ MANUAL: 'na tela', PADRAO: 'voltou ao padrão', COPIA: 'cópia de filial', IMPORTACAO: 'importação', MODELO: 'modelo do ramo' } as Record<string, string>)[h.origem] ?? h.origem}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ============================== Sessões ============================== */

type Sessao = { id: string; usuarioNome?: string; ip: string | null; navegador: string | null; criadaEm: string; expiraEm: string; atual: boolean };
function nomeNavegador(ua: string | null): string {
  if (!ua) return 'Navegador desconhecido';
  const so = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '';
  const nav = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : ua.split(/[ /]/)[0];
  return [nav, so].filter(Boolean).join(' · ');
}

export function PainelSessoes({ aviso, verEquipe }: { aviso: Aviso; verEquipe: boolean }) {
  const [minhas, setMinhas] = useState<Sessao[] | null>(null);
  const [equipe, setEquipe] = useState<Sessao[] | null>(null);
  const carregar = useCallback(() => {
    api.get<Sessao[]>('/sessoes').then(({ data }) => setMinhas(data)).catch(() => setMinhas([]));
    if (verEquipe) api.get<Sessao[]>('/sessoes/empresa').then(({ data }) => setEquipe(data)).catch(() => setEquipe(null));
  }, [verEquipe]);
  useEffect(() => { carregar(); }, [carregar]);

  async function encerrar(id: string) {
    try { await api.post(`/sessoes/${id}/encerrar`, {}); aviso('Sessão encerrada.', 'success'); carregar(); }
    catch (e) { aviso(mensagemDeErroApi(e, 'Não foi possível encerrar.'), 'error'); }
  }
  async function encerrarOutras() {
    try { const { data } = await api.post<{ encerradas: number }>('/sessoes/encerrar-outras', {}); aviso(`${data.encerradas} sessão(ões) encerrada(s).`, 'success'); carregar(); }
    catch (e) { aviso(mensagemDeErroApi(e, 'Não foi possível encerrar.'), 'error'); }
  }
  const linha = (s: Sessao, mostrarNome: boolean) => (
    <div key={s.id} className="bg-[var(--card2)] border border-[var(--border)] rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
      <div>
        <div className="text-[13px] text-white/90 flex items-center gap-2">
          {mostrarNome && <span className="font-semibold">{s.usuarioNome}</span>}
          {nomeNavegador(s.navegador)} {s.atual && <Badge tone="emerald" dot>esta sessão</Badge>}
        </div>
        <div className="text-[11.5px] text-white/45 mt-1">Entrou em {dataHora(s.criadaEm)} · IP {s.ip ?? '—'} · vale até {dataHora(s.expiraEm)}</div>
      </div>
      {!s.atual && <button type="button" className={botao} onClick={() => encerrar(s.id)}>Encerrar</button>}
    </div>
  );
  return (
    <Cartao>
      <Cabecalho kicker="Segurança" titulo="Sessões abertas" direita={(minhas ?? []).length > 1 ? <button type="button" className={botao} onClick={encerrarOutras}>Sair dos outros aparelhos</button> : undefined} />
      <div className="flex flex-col gap-2">
        {minhas === null ? <p className="text-[12.5px] text-white/40">Carregando…</p> : minhas.map((s) => linha(s, false))}
      </div>
      {verEquipe && equipe && (
        <>
          <h4 className="text-[12px] uppercase tracking-[0.12em] text-[var(--label)] mt-5 mb-2">Equipe conectada agora ({equipe.length})</h4>
          <div className="flex flex-col gap-2">{equipe.filter((s) => !s.atual).map((s) => linha(s, true))}</div>
          {equipe.filter((s) => !s.atual).length === 0 && <p className="text-[12px] text-white/40">Ninguém mais conectado.</p>}
        </>
      )}
      <p className="mt-4 text-[11px] text-white/35">Encerrar desconecta na hora: o aparelho precisa entrar de novo com senha. Sessões de antes desta atualização não aparecem na lista.</p>
    </Cartao>
  );
}

/* ============================== Perfis de acesso ============================== */

type Perm = { modulo: string; acao: string };
type Perfil = { id: string; nome: string; descricao: string | null; permissoes: Perm[]; usuarios: number };
type DadosPerfis = { perfis: Perfil[]; catalogo: { modulos: string[]; acoes: string[]; especiais: Array<Perm & { rotulo: string; descricao: string }> }; cargos: Array<{ cargo: string; rotulo: string; permissoes: Perm[] }> };

const NOME_MODULO: Record<string, string> = {
  empresa: 'Empresa', usuarios: 'Usuários', produtos: 'Produtos', custos: 'Custos', estoque: 'Estoque', compras: 'Compras', fornecedores: 'Fornecedores',
  clientes: 'Clientes', vendas: 'Vendas', pdv: 'PDV', financeiro: 'Financeiro', dre: 'DRE', roi: 'ROI', metas: 'Metas', rh: 'RH', ponto: 'Ponto',
  dashboard: 'Dashboard', auditoria: 'Auditoria', alertas: 'Alertas', notificacoes: 'Notificações', automacao: 'Automações', pesquisa: 'Busca',
  integracoes: 'Integrações', api_publica: 'API pública', importacao: 'Importação', relatorios: 'Relatórios', ia: 'IA', assinatura: 'Assinatura', fiscal: 'Fiscal',
};
const NOME_ACAO: Record<string, string> = { visualizar: 'Ver', criar: 'Criar', editar: 'Editar', excluir: 'Excluir', cancelar: 'Cancelar', administrar: 'Administrar' };

export function PainelPerfis({ aviso, usuarios, aoMudar }: { aviso: Aviso; usuarios: Array<{ id: string; nome: string; email: string; perfilAcessoId?: string | null }>; aoMudar?: () => void }) {
  const [dados, setDados] = useState<DadosPerfis | null>(null);
  const [editando, setEditando] = useState<{ id?: string; nome: string; descricao: string; marcadas: Set<string> } | null>(null);
  const [aplicar, setAplicar] = useState<{ usuarioId: string; perfilId: string }>({ usuarioId: '', perfilId: '' });
  const carregar = useCallback(() => {
    api.get<DadosPerfis>('/perfis-acesso').then(({ data }) => setDados(data)).catch((e) => aviso(mensagemDeErroApi(e, 'Não foi possível carregar os perfis.'), 'error'));
  }, [aviso]);
  useEffect(() => { carregar(); }, [carregar]);

  const k = (p: Perm) => `${p.modulo}:${p.acao}`;
  function novo(base?: Perm[], nome = '') { setEditando({ nome, descricao: '', marcadas: new Set((base ?? []).map(k)) }); }
  function alternar(chave: string) {
    setEditando((e) => { if (!e) return e; const m = new Set(e.marcadas); if (m.has(chave)) m.delete(chave); else m.add(chave); return { ...e, marcadas: m }; });
  }
  async function salvar() {
    if (!editando) return;
    const permissoes = [...editando.marcadas].map((c) => { const [modulo, acao] = c.split(':'); return { modulo, acao }; });
    try {
      if (editando.id) {
        const { data } = await api.put<{ usuariosAtualizados: number }>(`/perfis-acesso/${editando.id}`, { nome: editando.nome, descricao: editando.descricao || null, permissoes });
        aviso(`Perfil salvo. ${data.usuariosAtualizados} usuário(s) atualizados na hora.`, 'success');
      } else {
        await api.post('/perfis-acesso', { nome: editando.nome, descricao: editando.descricao || null, permissoes });
        aviso('Perfil criado.', 'success');
      }
      setEditando(null); carregar(); aoMudar?.();
    } catch (e) { aviso(mensagemDeErroApi(e, 'Não foi possível salvar o perfil.'), 'error'); }
  }
  async function excluir(p: Perfil) {
    try { await api.delete(`/perfis-acesso/${p.id}`); aviso('Perfil excluído.', 'success'); carregar(); }
    catch (e) { aviso(mensagemDeErroApi(e, 'Não foi possível excluir.'), 'error'); }
  }
  async function aplicarPerfil() {
    try { await api.put(`/usuarios/${aplicar.usuarioId}/perfil-acesso`, { perfilAcessoId: aplicar.perfilId }); aviso('Perfil aplicado: as permissões já valem.', 'success'); setAplicar({ usuarioId: '', perfilId: '' }); carregar(); aoMudar?.(); }
    catch (e) { aviso(mensagemDeErroApi(e, 'Não foi possível aplicar.'), 'error'); }
  }

  if (!dados) return <Cartao><p className="text-[12.5px] text-white/40">Carregando perfis…</p></Cartao>;
  return (
    <div className="space-y-4">
      <Cartao>
        <Cabecalho kicker="Usuários e Permissões" titulo="Perfis de acesso da empresa"
          direita={<>
            <select aria-label="Começar de um cargo" className={campo} value="" onChange={(e) => { const c = dados.cargos.find((x) => x.cargo === e.target.value); if (c) novo(c.permissoes, `${c.rotulo} (cópia)`); }}>
              <option value="">Começar de um cargo…</option>
              {dados.cargos.map((c) => <option key={c.cargo} value={c.cargo}>{c.rotulo}</option>)}
            </select>
            <button type="button" className={botaoPrimario} onClick={() => novo()}>Novo perfil</button>
          </>} />
        {dados.perfis.length === 0 && <p className="text-[12.5px] text-white/45">Nenhum perfil próprio ainda. Os 4 cargos prontos (Operador, Supervisor, Financeiro/RH e Gestor) continuam valendo; crie um perfil quando precisar de algo no meio do caminho.</p>}
        <div className="flex flex-col gap-2">
          {dados.perfis.map((p) => (
            <div key={p.id} className="bg-[var(--card2)] border border-[var(--border)] rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-[13px] text-white/90 font-semibold">{p.nome}</div>
                <div className="text-[11.5px] text-white/45 mt-1">{p.permissoes.length} permissão(ões) · {p.usuarios} usuário(s){p.descricao ? ` · ${p.descricao}` : ''}</div>
              </div>
              <div className="flex gap-2">
                <button type="button" className={botao} onClick={() => setEditando({ id: p.id, nome: p.nome, descricao: p.descricao ?? '', marcadas: new Set(p.permissoes.map(k)) })}>Editar</button>
                <button type="button" className={botao} disabled={p.usuarios > 0} title={p.usuarios ? 'Em uso' : undefined} onClick={() => excluir(p)}>Excluir</button>
              </div>
            </div>
          ))}
        </div>
        {dados.perfis.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <select aria-label="Usuário" className={campo} value={aplicar.usuarioId} onChange={(e) => setAplicar((a) => ({ ...a, usuarioId: e.target.value }))}>
              <option value="">Escolha o usuário…</option>
              {usuarios.map((u) => <option key={u.id} value={u.id}>{u.nome}</option>)}
            </select>
            <select aria-label="Perfil" className={campo} value={aplicar.perfilId} onChange={(e) => setAplicar((a) => ({ ...a, perfilId: e.target.value }))}>
              <option value="">Escolha o perfil…</option>
              {dados.perfis.map((p) => <option key={p.id} value={p.id}>{p.nome}</option>)}
            </select>
            <button type="button" className={botao} disabled={!aplicar.usuarioId || !aplicar.perfilId} onClick={aplicarPerfil}>Aplicar perfil</button>
          </div>
        )}
        <p className="mt-4 text-[11px] text-white/35">Ninguém dá a outra pessoa uma permissão que ele mesmo não tem, e ninguém troca o próprio perfil. Editar um perfil atualiza na hora todos que o usam.</p>
      </Cartao>

      {editando && (
        <Cartao>
          <Cabecalho kicker={editando.id ? 'Editar perfil' : 'Novo perfil'} titulo={editando.nome || 'Sem nome'}
            direita={<><button type="button" className={botao} onClick={() => setEditando(null)}>Cancelar</button><button type="button" className={botaoPrimario} disabled={editando.nome.trim().length < 2} onClick={salvar}>Salvar perfil</button></>} />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-4">
            <input aria-label="Nome do perfil" placeholder="Nome (ex.: Caixa sênior)" className={campo} value={editando.nome} onChange={(e) => setEditando({ ...editando, nome: e.target.value })} />
            <input aria-label="Descrição" placeholder="Para que serve (opcional)" className={campo} value={editando.descricao} onChange={(e) => setEditando({ ...editando, descricao: e.target.value })} />
          </div>
          <div className="overflow-x-auto rounded-xl border border-[var(--border)]">
            <table className="w-full text-[12px]">
              <thead className="bg-[var(--card2)] text-[10px] uppercase tracking-[0.12em] text-[var(--label)]">
                <tr><th className="text-left px-3 py-2">Módulo</th>{dados.catalogo.acoes.map((a) => <th key={a} className="px-2 py-2">{NOME_ACAO[a] ?? a}</th>)}<th className="px-2 py-2">Tudo</th></tr>
              </thead>
              <tbody>
                {dados.catalogo.modulos.map((m) => {
                  const todas = dados.catalogo.acoes.every((a) => editando.marcadas.has(`${m}:${a}`));
                  return (
                    <tr key={m} className="border-t border-[var(--border)]">
                      <td className="px-3 py-1.5 text-white/80">{NOME_MODULO[m] ?? m}</td>
                      {dados.catalogo.acoes.map((a) => (
                        <td key={a} className="text-center"><input type="checkbox" aria-label={`${NOME_MODULO[m] ?? m}: ${NOME_ACAO[a] ?? a}`} checked={editando.marcadas.has(`${m}:${a}`)} onChange={() => alternar(`${m}:${a}`)} /></td>
                      ))}
                      <td className="text-center"><input type="checkbox" aria-label={`${NOME_MODULO[m] ?? m}: tudo`} checked={todas} onChange={() => setEditando((e) => { if (!e) return e; const s = new Set(e.marcadas); for (const a of dados.catalogo.acoes) { if (todas) s.delete(`${m}:${a}`); else s.add(`${m}:${a}`); } return { ...e, marcadas: s }; })} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <h4 className="text-[12px] uppercase tracking-[0.12em] text-[var(--label)] mt-4 mb-2">Alçadas do caixa</h4>
          <div className="flex flex-col gap-2">
            {dados.catalogo.especiais.map((e) => (
              <label key={k(e)} className="flex items-center gap-3 text-[12.5px] text-white/80">
                <input type="checkbox" checked={editando.marcadas.has(k(e))} onChange={() => alternar(k(e))} />
                <span><b>{e.rotulo}</b> <span className="text-white/45">— {e.descricao}</span></span>
              </label>
            ))}
          </div>
        </Cartao>
      )}
    </div>
  );
}

/* ============================== Filiais e fiscal ============================== */

type FichaFilial = { id: string; nome: string; cnpj: string | null; inscricaoEstadual: string | null; endereco: string | null; cep: string | null; cidade: string | null; estado: string | null; telefone: string | null; fusoHorario: string | null; deposito?: boolean; status: string };
const FUSOS = ['America/Sao_Paulo', 'America/Bahia', 'America/Fortaleza', 'America/Recife', 'America/Belem', 'America/Manaus', 'America/Cuiaba', 'America/Campo_Grande', 'America/Porto_Velho', 'America/Boa_Vista', 'America/Rio_Branco', 'America/Noronha'];
const ROTULO_FUSO: Record<string, string> = {
  'America/Sao_Paulo': 'Brasília (SP, RJ, MG, Sul, GO, DF)', 'America/Bahia': 'Bahia', 'America/Fortaleza': 'Nordeste (CE, RN, PB, MA, PI)', 'America/Recife': 'Pernambuco',
  'America/Belem': 'Pará e Amapá', 'America/Manaus': 'Amazonas', 'America/Cuiaba': 'Mato Grosso', 'America/Campo_Grande': 'Mato Grosso do Sul', 'America/Porto_Velho': 'Rondônia',
  'America/Boa_Vista': 'Roraima', 'America/Rio_Branco': 'Acre (-5h)', 'America/Noronha': 'Fernando de Noronha (-2h)',
};

export function PainelFiliais({ aviso, podeEditar, fusoEmpresa, aoSalvarFusoEmpresa, abrirId, aoMudar }: { aviso: Aviso; podeEditar: boolean; fusoEmpresa: string | null; aoSalvarFusoEmpresa: (f: string) => Promise<void>; abrirId?: { id: string; vez: number } | null; aoMudar?: () => void }) {
  const { recarregar } = useFiliais();
  const [ficha, setFicha] = useState<FichaFilial | null>(null);
  const [fiscal, setFiscal] = useState<any>(null);
  useEffect(() => { api.get('/configuracoes/fiscal-resumo').then(({ data }) => setFiscal(data)).catch(() => setFiscal(null)); }, []);

  const abrir = useCallback((id: string) => {
    api.get<FichaFilial>(`/filiais/${id}/ficha`).then(({ data }) => setFicha(data)).catch((e) => aviso(mensagemDeErroApi(e, 'Não foi possível abrir a filial.'), 'error'));
  }, [aviso]);
  useEffect(() => { if (abrirId?.id) abrir(abrirId.id); }, [abrirId, abrir]);
  async function salvar() {
    if (!ficha) return;
    try {
      const { id, ...resto } = ficha;
      await api.put(`/filiais/${id}`, { nome: resto.nome, cnpj: resto.cnpj || null, inscricaoEstadual: resto.inscricaoEstadual || null, endereco: resto.endereco || null, cep: resto.cep || null, cidade: resto.cidade || null, estado: resto.estado || null, telefone: resto.telefone || null, fusoHorario: resto.fusoHorario || 'America/Sao_Paulo', status: resto.status === 'INATIVO' ? 'INATIVO' : 'ATIVO', deposito: Boolean(resto.deposito) });
      aviso('Filial salva.', 'success'); setFicha(null); recarregar(); aoMudar?.();
    } catch (e) { aviso(mensagemDeErroApi(e, 'Não foi possível salvar a filial.'), 'error'); }
  }
  const set = (k: keyof FichaFilial) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setFicha((f) => (f ? { ...f, [k]: e.target.value } : f));
  const ROT_REGIME: Record<string, string> = { SIMPLES_NACIONAL: 'Simples Nacional', SIMPLES_EXCESSO_SUBLIMITE: 'Simples (excesso de sublimite)', REGIME_NORMAL: 'Regime normal' };

  return (
    <div className="space-y-4">
      {ficha && (
      <Cartao>
        <Cabecalho kicker="Empresa e filiais" titulo="Dados da filial" />
        {(
          <div className="rounded-xl border border-[var(--primary)]/40 p-4">
            <div className="text-[13px] text-white font-semibold mb-3">Filial {ficha.nome}</div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {([['nome', 'Nome'], ['cnpj', 'CNPJ'], ['inscricaoEstadual', 'Inscrição estadual'], ['endereco', 'Endereço'], ['cep', 'CEP'], ['cidade', 'Cidade'], ['estado', 'UF'], ['telefone', 'Telefone']] as Array<[keyof FichaFilial, string]>).map(([k2, rot]) => (
                <label key={k2} className="flex flex-col gap-1 text-[10px] uppercase tracking-[0.12em] text-[var(--label)]">
                  {rot}
                  <input disabled={!podeEditar} className={`${campo} normal-case tracking-normal`} value={String(ficha[k2] ?? '')} onChange={set(k2)} maxLength={k2 === 'estado' ? 2 : 200} />
                </label>
              ))}
              <label className="flex flex-col gap-1 text-[10px] uppercase tracking-[0.12em] text-[var(--label)]">
                Fuso horário
                <select disabled={!podeEditar} className={`${campo} normal-case tracking-normal`} value={ficha.fusoHorario ?? 'America/Sao_Paulo'} onChange={set('fusoHorario')}>
                  {FUSOS.map((f) => <option key={f} value={f}>{ROTULO_FUSO[f]}</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[10px] uppercase tracking-[0.12em] text-[var(--label)]">
                Situação
                <select disabled={!podeEditar} className={`${campo} normal-case tracking-normal`} value={ficha.status} onChange={set('status')}>
                  <option value="ATIVO">Ativa</option><option value="INATIVO">Inativa</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[10px] uppercase tracking-[0.12em] text-[var(--label)]">
                Tipo
                <select disabled={!podeEditar} className={`${campo} normal-case tracking-normal`} value={ficha.deposito ? 'DEPOSITO' : 'LOJA'} onChange={(e) => setFicha((f) => (f ? { ...f, deposito: e.target.value === 'DEPOSITO' } : f))}>
                  <option value="LOJA">Loja (vende)</option><option value="DEPOSITO">Depósito (não vende)</option>
                </select>
              </label>
            </div>
            <div className="mt-3 flex gap-2">
              {podeEditar && <button type="button" className={botaoPrimario} onClick={salvar}>Salvar filial</button>}
              <button type="button" className={botao} onClick={() => setFicha(null)}>Fechar</button>
            </div>
            <p className="mt-3 text-[11px] text-white/35">O fuso decide o dia do caixa e do ponto da filial. Inativar exige pelo menos outra filial ativa e nenhum caixa aberto. Depósito não abre caixa e não entra na mensalidade; reativar uma loja ou transformar um depósito em loja pode somar à mensalidade (o valor aparece antes de confirmar).</p>
          </div>
        )}
      </Cartao>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Cartao>
          <Cabecalho kicker="Empresa" titulo="Fuso horário da empresa" />
          <select aria-label="Fuso da empresa" disabled={!podeEditar} className={`${campo} w-full`} value={fusoEmpresa ?? 'America/Sao_Paulo'} onChange={(e) => aoSalvarFusoEmpresa(e.target.value)}>
            {FUSOS.map((f) => <option key={f} value={f}>{ROTULO_FUSO[f]}</option>)}
          </select>
          <p className="mt-3 text-[11px] text-white/35">Vale para o ponto, o horário de acesso da equipe e as filiais sem fuso próprio.</p>
        </Cartao>
        <Cartao>
          <Cabecalho kicker="Fiscal" titulo="Situação fiscal" direita={<Link href="/fiscal" className={botao + ' inline-flex items-center'}>Abrir Fiscal</Link>} />
          {!fiscal ? <p className="text-[12.5px] text-white/40">Sem acesso ou carregando…</p> : (
            <div className="flex flex-col gap-2 text-[12.5px] text-white/80">
              <div className="flex justify-between"><span>Regime tributário</span><b>{fiscal.regimeTributario ? ROT_REGIME[fiscal.regimeTributario] ?? fiscal.regimeTributario : 'não informado'}</b></div>
              <div className="flex justify-between"><span>Emissão (Focus NFe)</span><b>{fiscal.focus === 'CONECTADO' ? 'conectada' : 'não conectada'}</b></div>
              {fiscal.series.map((s: any) => <div key={`${s.modelo}${s.serie}`} className="flex justify-between"><span>{s.modelo === 'NFCE' ? 'NFC-e' : 'NF-e'} série {s.serie}</span><b>último nº {s.ultimoNumero ?? '—'} ({s.notas} notas)</b></div>)}
              {fiscal.series.length === 0 && <div className="text-white/45">Nenhuma nota emitida ainda.</div>}
              <div className="flex justify-between"><span>Números pulados sem inutilizar</span><b className={fiscal.lacunas ? 'text-amber-300' : ''}>{fiscal.lacunas}</b></div>
              <div className="flex justify-between"><span>Notas pendentes</span><b className={fiscal.pendentes ? 'text-amber-300' : ''}>{fiscal.pendentes}</b></div>
              <p className="text-[11px] text-white/35 mt-1">Certificado, CSC e série ficam na Focus NFe (Integrações › Focus NFe); a numeração segue a da Focus.</p>
            </div>
          )}
        </Cartao>
      </div>
    </div>
  );
}

/* ============================== Saúde e ferramentas ============================== */

export function PainelFerramentas({ aviso, podeEditar }: { aviso: Aviso; podeEditar: boolean }) {
  const [saude, setSaude] = useState<{ percentual: number; itens: Array<{ id: string; titulo: string; ok: boolean; detalhe: string; onde: string; importancia: string }> } | null>(null);
  const [modelos, setModelos] = useState<Array<{ ramo: string; nome: string; descricao: string; valores: Record<string, unknown> }>>([]);
  const [historico, setHistorico] = useState<any[] | null>(null);
  const { filiais } = useFiliais();
  const [copia, setCopia] = useState<{ de: string; para: string[] }>({ de: '', para: [] });
  const arquivo = useRef<HTMLInputElement>(null);

  const carregar = useCallback(() => {
    api.get('/configuracoes/saude').then(({ data }) => setSaude(data)).catch(() => setSaude(null));
    api.get('/parametros/modelos').then(({ data }) => setModelos(data)).catch(() => setModelos([]));
    api.get<any[]>('/parametros/historico', { params: { limite: 300 } }).then(({ data }) => setHistorico(data)).catch(() => setHistorico([]));
  }, []);
  useEffect(() => { carregar(); }, [carregar]);

  async function usarModelo(ramo: string, nome: string) {
    if (!window.confirm(`Aplicar o modelo "${nome}"? As regras listadas passam a valer para a empresa inteira (fica no histórico e dá para voltar).`)) return;
    try { const { data } = await api.post<{ alterados: string[] }>(`/parametros/modelos/${ramo}`, {}); aviso(`Modelo aplicado: ${data.alterados.length} regra(s) mudaram.`, 'success'); carregar(); }
    catch (e) { aviso(mensagemDeErroApi(e, 'Não foi possível aplicar.'), 'error'); }
  }
  async function copiar() {
    try { const { data } = await api.post<{ alterados: number }>('/parametros/copiar', { deFilialId: copia.de, paraFilialIds: copia.para }); aviso(`Cópia feita: ${data.alterados} regra(s) mudaram.`, 'success'); setCopia({ de: '', para: [] }); carregar(); }
    catch (e) { aviso(mensagemDeErroApi(e, 'Não foi possível copiar.'), 'error'); }
  }
  async function exportar() {
    try {
      const { data } = await api.get('/parametros/exportar');
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a'); a.href = url; a.download = `nexus-configuracoes-${new Date().toISOString().slice(0, 10)}.json`; a.click(); URL.revokeObjectURL(url);
    } catch (e) { aviso(mensagemDeErroApi(e, 'Não foi possível exportar.'), 'error'); }
  }
  async function importar(f: File) {
    try {
      const dados = JSON.parse(await f.text());
      const { data } = await api.post<{ alterados: number; filiaisNaoEncontradas: string[]; chavesIgnoradas: string[] }>('/parametros/importar', dados);
      const extra = [data.filiaisNaoEncontradas.length ? `filiais não achadas: ${data.filiaisNaoEncontradas.join(', ')}` : '', data.chavesIgnoradas.length ? `${data.chavesIgnoradas.length} item(ns) desconhecidos ignorados` : ''].filter(Boolean).join('; ');
      aviso(`Importado: ${data.alterados} regra(s) mudaram.${extra ? ` (${extra})` : ''}`, data.filiaisNaoEncontradas.length ? 'warning' : 'success');
      carregar();
    } catch (e) { aviso(mensagemDeErroApi(e, 'Arquivo inválido: use um arquivo exportado pelo NEXUS.'), 'error'); }
    finally { if (arquivo.current) arquivo.current.value = ''; }
  }
  const ativas = filiais.filter((f) => f.status !== 'INATIVO');
  const cor = (p: number) => (p >= 80 ? 'text-emerald-300' : p >= 50 ? 'text-amber-300' : 'text-red-300');

  return (
    <div className="space-y-4">
      <Cartao>
        <Cabecalho kicker="Saúde da configuração" titulo="O que falta para a loja funcionar completa" direita={saude ? <span className={`text-[26px] font-bold ${cor(saude.percentual)}`}>{saude.percentual}%</span> : undefined} />
        {!saude ? <p className="text-[12.5px] text-white/40">Carregando…</p> : (
          <div className="flex flex-col gap-2">
            {saude.itens.map((i) => (
              <div key={i.id} className="bg-[var(--card2)] border border-[var(--border)] rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-[13px] text-white/90 flex items-center gap-2">{i.ok ? '✅' : i.importancia === 'ALTA' ? '⚠️' : '•'} {i.titulo} {!i.ok && <Badge tone={i.importancia === 'ALTA' ? 'red' : 'amber'}>{i.importancia === 'ALTA' ? 'importante' : i.importancia === 'MEDIA' ? 'recomendado' : 'opcional'}</Badge>}</div>
                  <div className="text-[11.5px] text-white/45 mt-1">{i.detalhe}</div>
                </div>
                {!i.ok && <span className="text-[11px] text-white/50">{i.onde}</span>}
              </div>
            ))}
          </div>
        )}
      </Cartao>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Cartao>
          <Cabecalho kicker="Modelos" titulo="Usar o modelo do seu ramo" />
          <div className="flex flex-col gap-2">
            {modelos.map((m) => (
              <div key={m.ramo} className="bg-[var(--card2)] border border-[var(--border)] rounded-xl px-4 py-3 flex items-center justify-between gap-3">
                <div><div className="text-[13px] text-white/90 font-semibold">{m.nome}</div><div className="text-[11.5px] text-white/45 mt-1">{m.descricao}</div></div>
                <button type="button" className={botao} disabled={!podeEditar} onClick={() => usarModelo(m.ramo, m.nome)}>Usar</button>
              </div>
            ))}
          </div>
        </Cartao>
        <Cartao>
          <Cabecalho kicker="Ferramentas" titulo="Copiar, exportar e importar" />
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <select aria-label="Copiar da filial" className={campo} value={copia.de} onChange={(e) => setCopia({ de: e.target.value, para: [] })}>
                <option value="">Copiar regras da filial…</option>
                {ativas.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
              </select>
              {copia.de && ativas.filter((f) => f.id !== copia.de).map((f) => (
                <label key={f.id} className="text-[12px] text-white/75 flex items-center gap-1.5"><input type="checkbox" checked={copia.para.includes(f.id)} onChange={() => setCopia((c) => ({ ...c, para: c.para.includes(f.id) ? c.para.filter((x) => x !== f.id) : [...c.para, f.id] }))} />{f.nome}</label>
              ))}
              {copia.de && ativas.length < 2 && <span className="text-[11.5px] text-white/45">Só há uma filial ativa.</span>}
              <button type="button" className={botao} disabled={!podeEditar || !copia.de || !copia.para.length} onClick={copiar}>Copiar</button>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={botao} onClick={exportar}>Exportar configuração</button>
              <button type="button" className={botao} disabled={!podeEditar} onClick={() => arquivo.current?.click()}>Importar arquivo</button>
              <input ref={arquivo} type="file" accept="application/json,.json" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) importar(f); }} />
            </div>
            <p className="text-[11px] text-white/35">Exporte de uma loja pronta e importe numa loja nova: as filiais são achadas pelo nome. Nenhuma senha ou chave vai no arquivo.</p>
          </div>
        </Cartao>
      </div>

      <Cartao>
        <Cabecalho kicker="Auditoria" titulo="Histórico de mudanças nas configurações" />
        {historico ? <TabelaHistorico linhas={historico} /> : <p className="text-[12.5px] text-white/40">Carregando…</p>}
      </Cartao>
    </div>
  );
}

/** Busca dentro das Configurações: acha a aba de uma regra pelo nome. */
export function useBuscaConfiguracoes() {
  const [indice, setIndice] = useState<Array<{ texto: string; grupo: string }>>([]);
  useEffect(() => {
    api.get<{ parametros: Param[] }>('/parametros').then(({ data }) => setIndice(data.parametros.map((p) => ({ texto: `${p.rotulo} ${p.ajuda}`, grupo: p.grupo })))).catch(() => setIndice([]));
  }, []);
  return useMemo(() => indice, [indice]);
}
