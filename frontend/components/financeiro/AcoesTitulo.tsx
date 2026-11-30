'use client';
// P7 — Baixa, estorno de baixa e cancelamento de um título do Financeiro.
// Tudo é decidido no servidor (POST /financeiro/:id/baixa, /estornar-baixa e
// /cancelar), com auditoria; esta tela só pede a data ou o motivo e mostra o
// resultado. Títulos de venda e títulos com cobrança em andamento no provedor
// não mostram as ações: o servidor recusaria, e o caminho certo é outro.
import { useState } from 'react';
import { Ban, CheckCircle2, RotateCcw } from 'lucide-react';
import api from '@/lib/api';
import { mensagemDeErroApi } from '@/lib/erros-api';
import { formatDate } from '@/lib/format';

export interface TituloAcoes {
  id: string; statusUp: string; vendaId?: string | null;
  cobrancaId?: string | null; cobrancaStatus?: string | null; pagamentoExternoId?: string | null; pagoEm?: string | null;
}

const lbl = { fontSize: 10, color: 'var(--muted)', textTransform: 'uppercase' as const, letterSpacing: '.06em', marginBottom: 4 };
const campo = { width: '100%', height: 36, background: 'var(--nexus-panel-2)', border: '1px solid var(--border)', borderRadius: 8, padding: '0 10px', color: '#fff', fontSize: 12 };
const botao = { height: 34, borderRadius: 8, padding: '0 12px', fontSize: 12, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' } as const;
const primario = { ...botao, background: 'var(--primary)', color: '#fff', border: 'none' };
const secundario = { ...botao, background: 'var(--card2)', color: '#fff', border: '1px solid var(--nexus-border)' };
const perigo = { ...botao, background: 'var(--card2)', color: 'var(--danger)', border: '1px solid var(--nexus-border)' };

/** Hoje no relógio do navegador, como AAAA-MM-DD (valor do `<input type="date">`). */
function hojeLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export default function AcoesTitulo({ titulo, onAtualizado, avisar }: {
  titulo: TituloAcoes;
  onAtualizado: (l: { status: string; pagoEm?: string | null }) => void;
  avisar: (texto: string, tipo?: 'ok' | 'warn' | 'err') => void;
}) {
  const [modo, setModo] = useState<'baixa' | 'cancelar' | 'estornar' | null>(null);
  const [data, setData] = useState(hojeLocal());
  const [motivo, setMotivo] = useState('');
  const [ocupado, setOcupado] = useState(false);

  const emAberto = titulo.statusUp === 'PENDENTE' || titulo.statusUp === 'VENCIDO';
  const cobrancaAtiva = Boolean(titulo.cobrancaId) && titulo.cobrancaStatus !== 'CANCELADA';
  const deVenda = Boolean(titulo.vendaId);
  const podeBaixar = emAberto && !cobrancaAtiva && !deVenda;
  const podeEstornar = titulo.statusUp === 'PAGO' && !deVenda && !titulo.pagamentoExternoId;

  async function enviar() {
    if (ocupado || !modo) return;
    if ((modo === 'cancelar' || modo === 'estornar') && motivo.trim().length < 10) { avisar('Explique o motivo (mínimo 10 letras).', 'warn'); return; }
    setOcupado(true);
    try {
      const rota = modo === 'baixa' ? 'baixa' : modo === 'cancelar' ? 'cancelar' : 'estornar-baixa';
      const corpo = modo === 'baixa' ? { dataPagamento: data } : { motivo: motivo.trim() };
      const { data: l } = await api.post<{ status: string; pagoEm?: string | null }>(`/financeiro/${titulo.id}/${rota}`, corpo);
      avisar(modo === 'baixa' ? `Baixa registrada em ${formatDate(`${data}T12:00:00`)}.` : modo === 'cancelar' ? 'Título cancelado.' : 'Baixa estornada: o título voltou a ficar em aberto.');
      setModo(null); setMotivo('');
      onAtualizado(l);
    } catch (e: unknown) {
      avisar(mensagemDeErroApi(e, 'Não foi possível concluir a ação.'), 'err');
    } finally { setOcupado(false); }
  }

  if (!podeBaixar && !podeEstornar) {
    if (!emAberto && titulo.statusUp !== 'PAGO') return null;
    const texto = deVenda
      ? 'Título de venda: para desfazer, cancele a venda na aba Vendas, com estorno do financeiro.'
      : cobrancaAtiva
        ? 'Cobrança em andamento no provedor: a baixa acontece quando o provedor confirmar o pagamento.'
        : 'Pago pelo provedor da cobrança.';
    return <div style={{ marginTop: 16, fontSize: 11, color: 'var(--muted)', lineHeight: 1.5 }}>{texto}</div>;
  }

  return (
    <div style={{ marginTop: 16, background: 'var(--card2)', border: '1px solid var(--nexus-border)', borderRadius: 10, padding: 12 }}>
      {modo === null && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {podeBaixar && <button type="button" onClick={() => { setData(hojeLocal()); setModo('baixa'); }} style={primario}><CheckCircle2 size={14} /> Dar baixa</button>}
          {podeBaixar && <button type="button" onClick={() => setModo('cancelar')} style={perigo}><Ban size={14} /> Cancelar título</button>}
          {podeEstornar && <button type="button" onClick={() => setModo('estornar')} style={secundario}><RotateCcw size={14} /> Estornar baixa</button>}
          {podeEstornar && titulo.pagoEm && <span style={{ fontSize: 11, color: 'var(--muted)', alignSelf: 'center' }}>Pago em {formatDate(titulo.pagoEm)}</span>}
        </div>
      )}
      {modo === 'baixa' && (
        <div>
          <div style={lbl}>Data do pagamento</div>
          <input type="date" value={data} max={hojeLocal()} onChange={(e) => setData(e.target.value)} style={campo} aria-label="Data do pagamento" />
        </div>
      )}
      {(modo === 'cancelar' || modo === 'estornar') && (
        <div>
          <div style={lbl}>{modo === 'cancelar' ? 'Motivo do cancelamento' : 'Motivo do estorno'}</div>
          <input value={motivo} onChange={(e) => setMotivo(e.target.value)} maxLength={300} placeholder="Mínimo 10 letras" style={campo} aria-label={modo === 'cancelar' ? 'Motivo do cancelamento' : 'Motivo do estorno'} />
        </div>
      )}
      {modo !== null && (
        <div style={{ display: 'flex', gap: 8, marginTop: 10, justifyContent: 'flex-end' }}>
          <button type="button" onClick={() => { setModo(null); setMotivo(''); }} style={secundario} disabled={ocupado}>Voltar</button>
          <button type="button" onClick={() => void enviar()} style={modo === 'cancelar' ? { ...perigo, fontWeight: 700 } : primario} disabled={ocupado}>
            {ocupado ? 'Salvando…' : modo === 'baixa' ? 'Confirmar baixa' : modo === 'cancelar' ? 'Confirmar cancelamento' : 'Confirmar estorno'}
          </button>
        </div>
      )}
      <div style={{ marginTop: 10, fontSize: 11, color: 'var(--muted)', lineHeight: 1.5 }}>
        A baixa marca o título como pago na data informada e ele entra no Fluxo de Caixa nesse dia. O cancelamento e o estorno pedem motivo. Tudo fica na auditoria.
      </div>
    </div>
  );
}
