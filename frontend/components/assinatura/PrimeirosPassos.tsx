'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import api from '@/lib/api';
import { carregarPermissoes, pode } from '@/lib/permissoes';
import { Panel, SectionTitle } from '@/components/ui';
import { falhaIgnorada } from '@/lib/falha-ignorada';

/**
 * Etapa B · S3 — primeiro acesso guiado. Aparece no Dashboard até o cliente concluir
 * os passos ou fechar o guia. Cada passo é conferido no servidor (ex.: "primeiro produto"
 * fica feito quando existe um produto).
 */
interface Passo { id: string; titulo: string; ajuda: string; link: string; concluido: boolean }
interface Guia { ramo: string | null; encerrado: boolean; passos: Passo[]; ramos: Array<{ id: string; nome: string }> }

export default function PrimeirosPassos() {
  const [guia, setGuia] = useState<Guia | null>(null);

  useEffect(() => {
    let vivo = true;
    // Fase 5 (C-10): o guia de implantação é de quem configura a empresa (empresa:editar);
    // os demais cargos não o veem (antes o "Fechar guia" levava 403).
    void carregarPermissoes().then((perms) => {
      if (!vivo || !pode(perms, 'empresa:editar')) return;
      api.get<Guia>('/empresa/guia').then(({ data }) => { if (vivo) setGuia(data); }).catch(falhaIgnorada('assinatura/PrimeirosPassos'));
    });
    return () => { vivo = false; };
  }, []);

  async function mudar(dados: Record<string, unknown>) {
    try {
      const { data } = await api.patch<Omit<Guia, 'ramos'>>('/empresa/guia', dados);
      setGuia((g) => (g ? { ...g, ...data } : g));
    } catch { /* sem permissão: o guia continua como está */ }
  }

  if (!guia || guia.encerrado || guia.passos.length === 0) return null;
  const feitos = guia.passos.filter((p) => p.concluido).length;
  if (feitos === guia.passos.length) return null;
  const pct = Math.round((feitos / guia.passos.length) * 100);

  return (
    <Panel className="mb-5">
      <SectionTitle
        kicker="Primeiros passos"
        right={<button type="button" onClick={() => mudar({ encerrar: true })} className="text-[12px] text-white/40 hover:text-white">Fechar guia</button>}
      >
        Deixe sua loja pronta para vender ({feitos} de {guia.passos.length})
      </SectionTitle>
      <div className="mt-3 h-1.5 rounded-full bg-white/[0.06] overflow-hidden">
        <div className="h-full bg-[#7C3AED]" style={{ width: `${pct}%` }} />
      </div>
      {!guia.ramo && (
        <div className="mt-4 flex flex-wrap items-center gap-2 text-[12.5px]">
          <span className="text-white/50">Qual é o seu negócio?</span>
          {guia.ramos.map((r) => (
            <button key={r.id} type="button" onClick={() => mudar({ ramo: r.id })} className="h-8 px-3 rounded-[10px] border border-white/10 text-white/70 hover:text-white">{r.nome}</button>
          ))}
        </div>
      )}
      <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-2">
        {guia.passos.map((p) => (
          <div key={p.id} className={`flex items-start gap-3 rounded-[12px] border px-3 py-2.5 ${p.concluido ? 'border-emerald-500/20 bg-emerald-500/[0.05]' : 'border-white/[0.06] bg-[#121221]'}`}>
            <span className={`mt-0.5 h-5 w-5 shrink-0 rounded-full border text-[11px] flex items-center justify-center ${p.concluido ? 'border-emerald-400 bg-emerald-400 text-black' : 'border-white/25 text-transparent'}`}>✓</span>
            <div className="min-w-0 flex-1">
              <Link href={p.link} className={`text-[13px] font-medium ${p.concluido ? 'text-white/50 line-through' : 'text-white hover:underline'}`}>{p.titulo}</Link>
              <div className="text-[11.5px] text-white/40">{p.ajuda}</div>
            </div>
            {!p.concluido && ['fiscal', 'equipe', 'xml', 'clube', 'ficha'].includes(p.id) && (
              <button type="button" onClick={() => mudar({ concluir: p.id })} className="text-[11px] text-white/35 hover:text-white shrink-0">Já fiz</button>
            )}
          </div>
        ))}
      </div>
    </Panel>
  );
}
