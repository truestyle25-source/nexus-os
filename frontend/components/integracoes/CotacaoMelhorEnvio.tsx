'use client';
// Aba "Cotar frete" do Melhor Envio: cotação real (Correios, Jadlog e demais transportadoras
// habilitadas na conta) pelo token da empresa. Só cota; a compra da etiqueta segue no painel
// do Melhor Envio.
import { useState } from 'react';
import { Truck } from 'lucide-react';
import api from '@/lib/api';
import { mensagemDeErroApi } from '@/lib/erros-api';

type Opcao = { id: number; servico: string; transportadora: string; preco: number | null; prazoDias: number | null; erro: string | null };

const entrada = 'h-10 w-full rounded-[10px] border border-[var(--nx-border)] bg-[var(--nx-surface-2)] px-3 text-[13px] text-[var(--nx-ink)] focus:outline-none focus:border-[var(--nx-accent)]';
const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export function CotacaoMelhorEnvio({ conectado, cepOrigemPadrao }: { conectado: boolean; cepOrigemPadrao: string }) {
  const [f, setF] = useState({ cepOrigem: cepOrigemPadrao, cepDestino: '', pesoKg: '1', alturaCm: '10', larguraCm: '15', comprimentoCm: '20', valorDeclarado: '' });
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [opcoes, setOpcoes] = useState<Opcao[] | null>(null);
  const n = (v: string) => Number(v.replace(',', '.'));

  async function cotar() {
    setErro(null); setOpcoes(null); setOcupado(true);
    try {
      const corpo = {
        ...(f.cepOrigem.trim() ? { cepOrigem: f.cepOrigem } : {}), cepDestino: f.cepDestino,
        pesoKg: n(f.pesoKg), alturaCm: n(f.alturaCm), larguraCm: n(f.larguraCm), comprimentoCm: n(f.comprimentoCm),
        ...(f.valorDeclarado.trim() ? { valorDeclarado: n(f.valorDeclarado) } : {}),
      };
      setOpcoes((await api.post<{ opcoes: Opcao[] }>('/integracoes/central/melhor-envio/cotar', corpo)).data.opcoes);
    } catch (e) { setErro(mensagemDeErroApi(e, 'Não foi possível cotar o frete.')); } finally { setOcupado(false); }
  }

  if (!conectado) return <p className="text-[13px] text-[var(--nx-ink-3)]">Conecte e valide o token na aba Configuração para cotar fretes.</p>;
  const campo = (k: keyof typeof f, rotulo: string, extra?: string) => (
    <label className="block"><span className="text-[12px] text-[var(--nx-ink-2)]">{rotulo}</span>
      <input className={`${entrada} mt-1`} inputMode="decimal" value={f[k]} placeholder={extra} onChange={(e) => setF({ ...f, [k]: e.target.value })} aria-label={rotulo} />
    </label>
  );
  return (
    <div className="space-y-3">
      <p className="text-[12px] text-[var(--nx-ink-3)]">Cotação real nas transportadoras habilitadas na sua conta do Melhor Envio. A compra da etiqueta continua no painel do Melhor Envio.</p>
      <div className="grid grid-cols-2 gap-3">
        {campo('cepOrigem', 'CEP de origem', 'só números')}
        {campo('cepDestino', 'CEP de destino', 'só números')}
        {campo('pesoKg', 'Peso (kg)')}
        {campo('valorDeclarado', 'Valor declarado (R$)', 'opcional')}
        {campo('alturaCm', 'Altura (cm)')}
        {campo('larguraCm', 'Largura (cm)')}
        {campo('comprimentoCm', 'Comprimento (cm)')}
      </div>
      <button type="button" onClick={cotar} disabled={ocupado || !f.cepDestino.trim()} className="h-10 px-4 rounded-[10px] bg-[var(--nx-accent)] text-[13px] font-medium text-[var(--nx-ink)] hover:bg-[var(--nx-accent-2)] disabled:opacity-50 inline-flex items-center gap-2"><Truck className="w-4 h-4" />{ocupado ? 'Cotando…' : 'Cotar frete'}</button>
      {erro && <p role="alert" className="rounded-[10px] border border-[color-mix(in_srgb,var(--nx-amber)_40%,var(--nx-border))] px-3 py-2 text-[12px] text-[var(--nx-amber)]">{erro}</p>}
      {opcoes && (
        <ul className="divide-y divide-[var(--nx-border)]" data-testid="cotacao-melhor-envio">
          {opcoes.length === 0 && <li className="py-2 text-[12px] text-[var(--nx-ink-3)]">Nenhuma transportadora atende esse trecho.</li>}
          {opcoes.map((o) => (
            <li key={o.id} className="py-2 flex items-center justify-between gap-3 text-[12px]">
              <span className="min-w-0"><span className="text-[var(--nx-ink)]">{o.transportadora} · {o.servico}</span>{o.erro && <span className="block text-[var(--nx-ink-3)]">{o.erro}</span>}</span>
              {o.preco != null && <span className="shrink-0 text-right text-[var(--nx-ink)]">{brl(o.preco)}<span className="block text-[var(--nx-ink-3)]">{o.prazoDias != null ? `${o.prazoDias} dia(s) úteis` : ''}</span></span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
