'use client';

/**
 * Fase 8 — modelo completo do ramo (Configurações › Empresa): mostra o que falta criar
 * (grupos de produto, parâmetros, setores da cozinha, jornadas) e cria só isso. Nada que já
 * existe é trocado.
 */
import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import { Badge } from '@/components/ui';
import { botao, campo, msgErro } from '../base';

type Sim = {
  ramo: string;
  categorias: { criar: string[]; jaExistem: string[] };
  parametros: { gravar: Array<{ chave: string; valor: unknown }>; mantidos: Array<{ chave: string; valorAtual: unknown; valorModelo: unknown }> };
  setores: { criar: string[]; jaExistem: string[] };
  jornadas: { criar: string[]; jaExistem: string[] };
  tiposProduto: { criar: number };
};
const RAMOS: Record<string, string> = { MERCADO: 'Mercado', ROUPAS: 'Loja de roupas', ALIMENTACAO: 'Alimentação' };
const RAMO_DO_PLANO: Record<string, string> = { MERCADO: 'MERCADO', OUTRO: 'MERCADO', MODA: 'ROUPAS', ROUPAS: 'ROUPAS', ALIMENTACAO: 'ALIMENTACAO' };

export default function ModeloRamo({ podeEditar, aviso }: { podeEditar: boolean; aviso: (t: string, tipo: 'success' | 'error') => void }) {
  const [ramo, setRamo] = useState('');
  const [sim, setSim] = useState<Sim | null>(null);
  const [ocupado, setOcupado] = useState(false);
  useEffect(() => { api.get('/empresa/guia').then(({ data }) => setRamo(RAMO_DO_PLANO[String(data?.ramo ?? '')] ?? 'MERCADO')).catch(() => setRamo('MERCADO')); }, []);
  const simular = useCallback(() => {
    if (!ramo) return;
    setSim(null);
    api.get<Sim>(`/parametros/modelos/${ramo}/simular`).then(({ data }) => setSim(data)).catch((e) => aviso(msgErro(e, 'Não foi possível simular.'), 'error'));
  }, [ramo, aviso]);
  useEffect(simular, [simular]);
  const aplicar = async () => {
    if (!window.confirm('Criar o que falta do modelo? Nada do que já existe será alterado.')) return;
    setOcupado(true);
    try { await api.post(`/parametros/modelos/${ramo}/aplicar`); aviso('Modelo aplicado: só o que faltava foi criado.', 'success'); simular(); }
    catch (e) { aviso(msgErro(e, 'Não foi possível aplicar.'), 'error'); } finally { setOcupado(false); }
  };
  const nada = sim && !sim.categorias.criar.length && !sim.parametros.gravar.length && !sim.setores.criar.length && !sim.jornadas.criar.length && !sim.tiposProduto.criar;
  const Linha = ({ titulo, criar, existem }: { titulo: string; criar: string[]; existem: number }) => (
    <div className="rounded-[12px] border border-white/[0.06] bg-white/[0.02] p-3">
      <p className="text-[12.5px] font-semibold text-white">{titulo}</p>
      <p className="text-[11.5px] text-white/45 mb-1">{criar.length} a criar · {existem} já existe(m)</p>
      <div className="flex flex-wrap gap-1">{criar.slice(0, 20).map((c) => <Badge key={c} tone="accent">{c}</Badge>)}{criar.length > 20 && <Badge tone="neutral">+{criar.length - 20}</Badge>}</div>
    </div>
  );
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <select className={campo} value={ramo} onChange={(e) => setRamo(e.target.value)} aria-label="Ramo do modelo">{Object.entries(RAMOS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <button className={botao} onClick={aplicar} disabled={!podeEditar || ocupado || !sim || !!nada}>{ocupado ? 'Aplicando…' : nada ? 'Tudo já existe' : 'Criar o que falta'}</button>
        {!podeEditar && <span className="text-[11.5px] text-white/40">Precisa da permissão de editar a empresa.</span>}
      </div>
      {!sim ? <div className="h-20 rounded-[12px] bg-white/[0.03] animate-pulse" /> : (
        <div className="grid gap-2 md:grid-cols-2">
          <Linha titulo="Grupos de produto" criar={sim.categorias.criar} existem={sim.categorias.jaExistem.length} />
          <Linha titulo="Parâmetros" criar={sim.parametros.gravar.map((p) => p.chave)} existem={sim.parametros.mantidos.length} />
          <Linha titulo="Setores de produção" criar={sim.setores.criar} existem={sim.setores.jaExistem.length} />
          <Linha titulo="Jornadas de trabalho" criar={sim.jornadas.criar} existem={sim.jornadas.jaExistem.length} />
        </div>
      )}
    </div>
  );
}
