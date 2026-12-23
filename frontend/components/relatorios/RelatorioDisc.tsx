'use client';

/**
 * Relatório do perfil DISC de uma pessoa.
 *
 * Os textos (pontos fortes, atenção, como liderar...) vêm do BACKEND, no
 * `GET /radar/disc/questionario` (campo `perfis`), e o "onde rende" já vem por
 * ramo. Esta tela só organiza o que veio de lá a partir dos percentuais que o
 * servidor gravou; não calcula perfil nenhum.
 */
export type FatorDisc = 'D' | 'I' | 'S' | 'C';
export type RamoDisc = 'MERCADO' | 'ROUPAS' | 'ALIMENTACAO' | 'OUTRO';

export type PerfilTextoDisc = {
  titulo: string;
  resumo: string;
  pontosFortes: string[];
  pontosAtencao: string[];
  comoLiderar: string[];
  comoComunicar: string;
  ondeRende: Record<RamoDisc, string>;
};

export type DadosRelatorioDisc = {
  nome: string;
  data: string;
  scores: Record<FatorDisc, number>;
  observacoes?: string | null;
  aplicadoPor?: string | null;
};

const FATORES: FatorDisc[] = ['D', 'I', 'S', 'C'];

const CORES: Record<FatorDisc, string> = {
  D: '#ef4444',
  I: '#f59e0b',
  S: '#22c55e',
  C: '#3b82f6',
};

/** Cores fixas para a impressão (papel branco, sem as variáveis do tema). */
const CORES_PAPEL: Record<FatorDisc, string> = { D: '#dc2626', I: '#d97706', S: '#16a34a', C: '#2563eb' };

/** Fatores do maior para o menor; empate na ordem clássica D > I > S > C. */
export function ordenarFatores(scores: Record<FatorDisc, number>): FatorDisc[] {
  return [...FATORES].sort((a, b) => (scores[b] ?? 0) - (scores[a] ?? 0));
}

function escapar(t: string): string {
  return t.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function imprimir(
  dados: DadosRelatorioDisc,
  perfis: Record<FatorDisc, PerfilTextoDisc>,
  nomes: Map<FatorDisc, string>,
  ramo: RamoDisc,
  aviso: string,
) {
  const [p1, p2] = ordenarFatores(dados.scores);
  const t1 = perfis[p1];
  const t2 = perfis[p2];
  const lista = (itens: string[]) => `<ul>${itens.map((i) => `<li>${escapar(i)}</li>`).join('')}</ul>`;
  const barras = FATORES.map((f) => `
    <div class="barra"><span class="rot" style="color:${CORES_PAPEL[f]}">${f} · ${escapar(nomes.get(f) ?? f)}</span>
    <span class="trilho"><span style="width:${dados.scores[f]}%;background:${CORES_PAPEL[f]}"></span></span>
    <b>${dados.scores[f]}%</b></div>`).join('');
  const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8">
<title>Perfil DISC · ${escapar(dados.nome)}</title>
<style>
  body{font-family:Arial,Helvetica,sans-serif;color:#111;margin:32px;font-size:13px;line-height:1.45}
  h1{font-size:20px;margin:0}h2{font-size:14px;margin:18px 0 6px;border-bottom:1px solid #ddd;padding-bottom:4px}
  .sub{color:#555;margin:4px 0 16px}.perfil{font-size:16px;font-weight:bold;margin:8px 0}
  .barra{display:flex;align-items:center;gap:10px;margin:4px 0}.rot{width:150px;font-weight:bold}
  .trilho{flex:1;height:10px;background:#eee;border-radius:6px;overflow:hidden}.trilho span{display:block;height:100%}
  .cols{display:flex;gap:24px}.cols>div{flex:1}ul{margin:4px 0 0 18px;padding:0}
  .aviso{margin-top:24px;font-size:11px;color:#666;border-top:1px solid #ddd;padding-top:8px}
</style></head><body>
<h1>Relatório de perfil comportamental (DISC)</h1>
<p class="sub">${escapar(dados.nome)} · avaliação de ${escapar(dados.data)}${dados.aplicadoPor ? ` · aplicada por ${escapar(dados.aplicadoPor)}` : ''}</p>
${barras}
<p class="perfil">Perfil: ${escapar(t1.titulo)} (${p1}) com traços de ${escapar(t2.titulo)} (${p2})</p>
<p>${escapar(t1.resumo)}</p>
<div class="cols"><div><h2>Pontos fortes</h2>${lista(t1.pontosFortes)}</div><div><h2>Pontos de atenção</h2>${lista(t1.pontosAtencao)}</div></div>
<h2>Como liderar</h2>${lista(t1.comoLiderar)}
<h2>Como se comunicar</h2><p>${escapar(t1.comoComunicar)}</p>
<h2>Onde costuma render mais</h2><p>${escapar(t1.ondeRende[ramo] ?? t1.ondeRende.OUTRO)}</p>
<h2>Traço secundário: ${escapar(t2.titulo)} (${p2})</h2><p>${escapar(t2.resumo)}</p>
${dados.observacoes ? `<h2>Observações</h2><p>${escapar(dados.observacoes)}</p>` : ''}
<p class="aviso">${escapar(aviso)}</p>
</body></html>`;
  const w = window.open('', '_blank', 'width=900,height=1000');
  if (!w) return;
  w.document.open();
  w.document.write(html);
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 300);
}

function Lista({ titulo, itens, cor }: { titulo: string; itens: string[]; cor: string }) {
  return (
    <div className="rounded-[10px] border border-[var(--border3)] bg-[var(--card3)] p-3">
      <p className="text-[10px] font-bold uppercase tracking-[0.8px]" style={{ color: cor }}>{titulo}</p>
      <ul className="mt-2 space-y-1">
        {itens.map((i) => (
          <li key={i} className="flex gap-2 text-[12px] text-[var(--nx-ink-2)]">
            <span style={{ color: cor }}>•</span>
            <span>{i}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function RelatorioDisc({
  dados,
  perfis,
  nomes,
  ramo,
  aviso,
}: {
  dados: DadosRelatorioDisc;
  perfis: Record<FatorDisc, PerfilTextoDisc>;
  nomes: Map<FatorDisc, string>;
  ramo: RamoDisc;
  aviso: string;
}) {
  const [p1, p2] = ordenarFatores(dados.scores);
  const t1 = perfis[p1];
  const t2 = perfis[p2];
  if (!t1 || !t2) return null;

  return (
    <div className="rounded-[12px] border border-[var(--nx-border)] bg-[var(--card2,var(--nx-surface-2))] p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.8px] text-[var(--label2)]">
            Relatório do perfil · {dados.nome} · {dados.data}
          </p>
          <p className="mt-1 text-[16px] font-bold text-white">
            <span style={{ color: CORES[p1] }}>{t1.titulo} ({p1})</span>
            <span className="text-white/60"> com traços de </span>
            <span style={{ color: CORES[p2] }}>{t2.titulo} ({p2})</span>
          </p>
        </div>
        <button
          type="button"
          onClick={() => imprimir(dados, perfis, nomes, ramo, aviso)}
          className="h-[36px] rounded-[10px] border border-[var(--border3)] bg-[var(--card3)] px-4 text-[12px] font-bold text-white transition hover:border-[#3a3a6a]"
        >
          Imprimir relatório
        </button>
      </div>

      <div className="mt-3 space-y-2">
        {FATORES.map((f) => (
          <div key={f} className="flex items-center gap-3">
            <span className="w-[130px] text-[12px]" style={{ color: CORES[f] }}>
              {f} · {nomes.get(f) ?? f}
            </span>
            <div className="h-[8px] flex-1 overflow-hidden rounded-full bg-[var(--nx-surface-3)]">
              <div className="h-full rounded-full" style={{ width: `${dados.scores[f]}%`, background: CORES[f] }} />
            </div>
            <span className="w-[46px] text-right text-[12px] font-bold text-white">{dados.scores[f]}%</span>
          </div>
        ))}
      </div>

      <p className="mt-3 text-[12.5px] leading-relaxed text-[var(--nx-ink-2)]">{t1.resumo}</p>

      <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
        <Lista titulo="Pontos fortes" itens={t1.pontosFortes} cor="var(--nx-green)" />
        <Lista titulo="Pontos de atenção" itens={t1.pontosAtencao} cor="var(--nx-amber)" />
        <Lista titulo="Como liderar" itens={t1.comoLiderar} cor="#a78bfa" />
      </div>

      <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="rounded-[10px] border border-[var(--border3)] bg-[var(--card3)] p-3">
          <p className="text-[10px] font-bold uppercase tracking-[0.8px] text-[var(--label2)]">Como se comunicar</p>
          <p className="mt-1 text-[12px] text-[var(--nx-ink-2)]">{t1.comoComunicar}</p>
        </div>
        <div className="rounded-[10px] border border-[var(--border3)] bg-[var(--card3)] p-3">
          <p className="text-[10px] font-bold uppercase tracking-[0.8px] text-[var(--label2)]">Onde costuma render mais</p>
          <p className="mt-1 text-[12px] text-[var(--nx-ink-2)]">{t1.ondeRende[ramo] ?? t1.ondeRende.OUTRO}</p>
        </div>
      </div>

      <p className="mt-3 text-[12px] text-white/60">
        <strong style={{ color: CORES[p2] }}>Traço secundário, {t2.titulo}:</strong> {t2.resumo}
      </p>
      <p className="mt-3 text-[10.5px] leading-relaxed text-[var(--label2)]">{aviso}</p>
    </div>
  );
}
