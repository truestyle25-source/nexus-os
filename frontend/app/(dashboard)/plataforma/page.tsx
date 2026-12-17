'use client';

import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import ModuleHeader from '@/components/ModuleHeader';
import { EmptyState } from '@/components/ui';
import ListaClientes, { type Indicadores, type LinhaCliente } from '@/components/plataforma/ListaClientes';
import FichaCliente from '@/components/plataforma/FichaCliente';
import { VisaoGeral, Cobrancas, TabelaPrecos, Avisos, Historico } from '@/components/plataforma/AbasAdmin';
import Chamados from '@/components/plataforma/Chamados';
import AcessosClientes from '@/components/plataforma/AcessosClientes';
import { falhaIgnorada } from '@/lib/falha-ignorada';

/**
 * NEXUS Admin — painel do dono da plataforma (etapa B · S2, ampliado em 04/12/2026).
 *
 * Só abre para quem está em PLATAFORMA_ADMIN_EMAILS no servidor (conferido no banco a
 * cada chamada) e, em produção, com o login em duas etapas ligado. Mostra dados de conta
 * e de uso de cada cliente; nunca vendas, clientes ou produtos deles.
 * Toda alteração pede um motivo e vai para a auditoria.
 */
interface Resumo {
  indicadores: Indicadores;
  planos: Array<{ id: string; preco: number; empresas: number }>;
  empresas: LinhaCliente[];
}

const ABAS = [
  { id: 'clientes', rotulo: 'Clientes' },
  { id: 'visao', rotulo: 'Visão geral' },
  { id: 'cobrancas', rotulo: 'Cobranças' },
  { id: 'precos', rotulo: 'Tabela de preços' },
  { id: 'avisos', rotulo: 'Avisos aos clientes' },
  { id: 'chamados', rotulo: 'Chamados' },
  { id: 'acessos', rotulo: 'Acesso às contas' },
  { id: 'historico', rotulo: 'Histórico' },
] as const;
type Aba = (typeof ABAS)[number]['id'];
/** 16/12/2026: a equipe de suporte (PLATAFORMA_SUPORTE_EMAILS) vê só estas abas. */
const ABAS_DA_EQUIPE: Aba[] = ['chamados', 'acessos'];

export default function PlataformaPage() {
  const [resumo, setResumo] = useState<Resumo | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [aba, setAba] = useState<Aba>('clientes');
  const [cliente, setCliente] = useState<string | null>(null);
  const [mensagem, setMensagem] = useState<{ texto: string; ok: boolean } | null>(null);
  const [soEquipe, setSoEquipe] = useState(false);

  const carregar = useCallback(() => {
    api.get<{ ok: boolean; admin?: boolean }>('/plataforma/acesso').then(({ data }) => {
      if (data?.ok && data.admin === false) { setSoEquipe(true); setAba((a) => (ABAS_DA_EQUIPE.includes(a) ? a : 'chamados')); }
    }).catch(falhaIgnorada('plataforma/page'));
    api.get<Resumo>('/plataforma/resumo')
      .then(({ data }) => { setResumo(data); setErro(null); })
      .catch((e: any) => setErro(e?.message || 'Não foi possível carregar.'));
  }, []);
  useEffect(() => { carregar(); }, [carregar]);
  // Abre a ficha pelo endereço (?cliente=id), para dar para voltar e compartilhar o link.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('cliente');
    if (id) setCliente(id);
  }, []);
  const abrirCliente = useCallback((id: string | null) => {
    setCliente(id);
    if (id) setAba('clientes');
    const url = new URL(window.location.href);
    if (id) url.searchParams.set('cliente', id); else url.searchParams.delete('cliente');
    window.history.replaceState(null, '', url.toString());
    window.scrollTo({ top: 0 });
    document.getElementById('nx-conteudo')?.scrollTo({ top: 0 });
  }, []);
  const aviso = useCallback((texto: string, ok = true) => {
    setMensagem({ texto, ok });
    window.setTimeout(() => setMensagem((m) => (m?.texto === texto ? null : m)), 6000);
  }, []);

  if (erro && !resumo && !soEquipe) {
    return (
      <main className="p-6 md:p-8 space-y-5 max-w-[1400px] mx-auto">
        <ModuleHeader kicker="Sistema" title="NEXUS Admin" />
        <EmptyState title="Painel indisponível" description={erro} />
      </main>
    );
  }

  return (
    <main className="p-6 md:p-8 space-y-5 max-w-[1400px] mx-auto">
      <ModuleHeader
        kicker="Administração da plataforma"
        title="NEXUS Admin"
        subtitle="Quem usa o NEXUS: planos, ramos, lojas, pagamento, acesso e uso. Só você vê esta tela."
        action={<button type="button" onClick={carregar} className="h-9 px-4 rounded-[10px] border border-white/10 text-white/70 hover:text-white text-[12.5px]">Atualizar</button>}
      />

      <nav className="flex flex-wrap gap-2" aria-label="Seções do NEXUS Admin">
        {ABAS.filter((a) => !soEquipe || ABAS_DA_EQUIPE.includes(a.id)).map((a) => (
          <button key={a.id} type="button" onClick={() => { setAba(a.id); if (a.id !== 'clientes') abrirCliente(null); else if (aba === 'clientes') abrirCliente(null); }}
            aria-current={aba === a.id ? 'page' : undefined}
            className={`h-9 px-4 rounded-[10px] border text-[12.5px] ${aba === a.id ? 'border-white bg-white text-black font-medium' : 'border-white/[0.06] bg-[#1A1A2E] text-white/55 hover:text-white'}`}>
            {a.rotulo}
            {a.id === 'chamados' && (resumo?.indicadores.chamadosAbertos ?? 0) > 0 && <span className="ml-1.5 rounded-full bg-amber-500/20 px-1.5 text-[11px] text-amber-200">{resumo!.indicadores.chamadosAbertos}</span>}
          </button>
        ))}
      </nav>

      {mensagem && (
        <div role="status" className={`rounded-[12px] border px-4 py-2.5 text-[13px] ${mensagem.ok ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200' : 'border-red-500/30 bg-red-500/10 text-red-200'}`}>{mensagem.texto}</div>
      )}

      {aba === 'acessos' ? (
        <AcessosClientes />
      ) : aba === 'chamados' && soEquipe ? (
        <Chamados abertos={0} />
      ) : !resumo ? (
        <div className="h-64 bg-[#1A1A2E] border border-white/[0.06] rounded-[16px] animate-pulse" />
      ) : aba === 'clientes' ? (
        cliente
          ? <FichaCliente id={cliente} aoVoltar={() => abrirCliente(null)} aoMudar={carregar} aviso={aviso} />
          : <ListaClientes empresas={resumo.empresas} indicadores={resumo.indicadores} aoAbrir={abrirCliente} />
      ) : aba === 'visao' ? (
        <VisaoGeral indicadores={resumo.indicadores} planos={resumo.planos} empresas={resumo.empresas} aoAbrir={abrirCliente} />
      ) : aba === 'cobrancas' ? (
        <Cobrancas aoAbrir={abrirCliente} />
      ) : aba === 'precos' ? (
        <TabelaPrecos aviso={aviso} />
      ) : aba === 'avisos' ? (
        <Avisos empresas={resumo.empresas} aviso={aviso} />
      ) : aba === 'chamados' ? (
        <Chamados abertos={resumo.indicadores.chamadosAbertos} />
      ) : (
        <Historico />
      )}
    </main>
  );
}
