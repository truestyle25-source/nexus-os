'use client';

/**
 * Fase 4 · plano 2 — cobrança de cartão na maquininha Mercado Pago Point.
 * Mesmo visual do PixQrCodeModal. O caixa manda o valor para a maquininha e o NEXUS consulta
 * o Mercado Pago a cada 3 segundos; o pagamento só entra na venda quando o servidor diz APROVADO.
 */
import { useEffect, useRef, useState } from 'react';
import api from '@/lib/api';
import { formatBRL } from '@/lib/format';

type Status = 'ENVIANDO' | 'PENDENTE' | 'APROVADO' | 'RECUSADO' | 'CANCELADO';

export default function CartaoPointModal({ valor, tipo, parcelas, onClose, onAprovado }: {
  valor: number;
  tipo: 'CREDITO' | 'DEBITO';
  parcelas: number;
  onClose: () => void;
  onAprovado: (id: string) => void | Promise<void>;
}) {
  const [id, setId] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>('ENVIANDO');
  const [erro, setErro] = useState<string | null>(null);
  const [cancelando, setCancelando] = useState(false);
  const enviado = useRef(false);
  const concluido = useRef(false);
  const onAprovadoRef = useRef(onAprovado);
  onAprovadoRef.current = onAprovado;

  useEffect(() => {
    if (enviado.current) return;
    enviado.current = true;
    api.post<{ id: string }>('/api/v1/pdv/cartao/cobrar', { amount: valor, tipo, parcelas: tipo === 'CREDITO' ? parcelas : 1 })
      .then(({ data }) => { setId(data.id); setStatus('PENDENTE'); })
      .catch((e: any) => { setErro(e?.response?.data?.error || e?.message || 'Não foi possível enviar para a maquininha.'); setStatus('CANCELADO'); });
  }, [valor, tipo, parcelas]);

  useEffect(() => {
    if (!id || status !== 'PENDENTE') return;
    const t = setInterval(async () => {
      try {
        const { data } = await api.post<{ status: Status }>(`/api/v1/pdv/cartao/${id}/status`, {});
        if (data.status === 'APROVADO' && !concluido.current) {
          concluido.current = true;
          setStatus('APROVADO');
          await onAprovadoRef.current(id);
        } else if (data.status !== 'PENDENTE') {
          setStatus(data.status);
        }
      } catch (e: any) {
        setErro(e?.response?.data?.error || e?.message || 'Não foi possível consultar a maquininha.');
      }
    }, 3000);
    return () => clearInterval(t);
  }, [id, status]);

  async function cancelar() {
    if (!id || status !== 'PENDENTE') { onClose(); return; }
    setCancelando(true);
    try {
      const { data } = await api.post<{ status: Status }>(`/api/v1/pdv/cartao/${id}/cancelar`, {});
      if (data.status === 'APROVADO' && !concluido.current) {
        // O cliente pagou no mesmo instante: o pagamento entra na venda.
        concluido.current = true;
        setStatus('APROVADO');
        await onAprovado(id);
        return;
      }
      onClose();
    } catch (e: any) {
      setErro(e?.response?.data?.error || e?.message || 'Não foi possível cancelar na maquininha.');
    } finally {
      setCancelando(false);
    }
  }

  const rotulo = tipo === 'CREDITO' ? `Crédito${parcelas > 1 ? ` em ${parcelas}x` : ''}` : 'Débito';

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 80, background: 'rgba(0,0,0,.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div className="admin-panel" style={{ maxWidth: 440, width: '100%', padding: 20, textAlign: 'center' }}>
        <h2 style={{ marginBottom: 4 }}>💳 Cartão • {formatBRL(valor)}</h2>
        <p style={{ fontSize: 12, opacity: 0.65, marginBottom: 12 }}>{rotulo} na maquininha Mercado Pago Point</p>
        {erro && <p className="admin-message admin-error">{erro}</p>}
        {status === 'ENVIANDO' && <p className="empty-state">Enviando o valor para a maquininha…</p>}
        {status === 'PENDENTE' && (
          <p style={{ fontSize: 15, margin: '18px 0' }}>Peça para o cliente passar ou aproximar o cartão na maquininha.<br /><small style={{ opacity: 0.6 }}>Aguardando a aprovação…</small></p>
        )}
        {status === 'APROVADO' && <p className="admin-message" style={{ color: '#10b981' }}>Pagamento aprovado.</p>}
        {status === 'RECUSADO' && <p className="admin-message admin-error">A maquininha não aprovou o pagamento. Tente outro cartão ou outra forma.</p>}
        {status === 'CANCELADO' && !erro && <p className="admin-message admin-error">Cobrança cancelada.</p>}
        <div style={{ display: 'flex', gap: 8, marginTop: 14, justifyContent: 'center' }}>
          {status === 'PENDENTE' ? (
            <button type="button" className="admin-secondary" style={{ padding: '10px 16px', borderRadius: 10 }} disabled={cancelando} onClick={cancelar}>
              {cancelando ? 'Cancelando…' : 'Cancelar na maquininha'}
            </button>
          ) : status !== 'APROVADO' && status !== 'ENVIANDO' ? (
            <button type="button" className="admin-secondary" style={{ padding: '10px 16px', borderRadius: 10 }} onClick={onClose}>Fechar</button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
