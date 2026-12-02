'use client';
/**
 * Início do cliente (mockup 02): troca de clube, cartão "seu clube nesta loja" e últimas compras.
 * Só dados reais: benefício configurado pela loja e vendas ligadas a esta pessoa nesta loja.
 * Promoções em destaque: as ativas da vitrine (Fase 7), com preço calculado pelo servidor.
 */
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { clubApi, dataCurta, reais, type PromocaoVitrine } from '@/lib/club/api';
import { CartaoPromocao } from '@/components/club/CartaoPromocao';
import { AppClube, Caixa, Secao, SeletorClube, useMeusClubes, useSessaoClube } from '@/components/club/AppClube';
import { Aviso } from '@/components/club/ui';

type Compra = { id: string; data: string; total: number; itens: number };

export default function InicioClube() {
  const { eu, erro } = useSessaoClube();
  const { clubes, selecionado, clube, escolher, erro: erroClubes } = useMeusClubes(!!eu);
  const [compras, setCompras] = useState<Compra[] | null>(null);
  const [promos, setPromos] = useState<PromocaoVitrine[] | null>(null);
  // Fase 4 · 5c — carteirinha com QR Code para mostrar no caixa.
  const [qr, setQr] = useState<{ qrCodeBase64: string; validoAte: string } | null>(null);
  const [erroQr, setErroQr] = useState<string | null>(null);
  async function abrirCarteirinha() {
    if (!selecionado) return;
    setErroQr(null);
    try { setQr(await clubApi.carteirinha(selecionado)); } catch (e: any) { setErroQr(e?.message || 'Não foi possível abrir a carteirinha.'); }
  }

  useEffect(() => {
    setCompras(null); setPromos(null);
    if (!selecionado) return;
    clubApi.promocoes(selecionado).then(setPromos).catch(() => setPromos([]));
    if (clube?.status !== 'ATIVO') return;
    clubApi.compras(selecionado).then(setCompras).catch(() => setCompras([]));
  }, [selecionado, clube?.status]);

  return (
    <AppClube eu={eu} carregando={!eu && !erro}>
      {(erro || erroClubes) && <Aviso tom="erro">{erro || erroClubes}</Aviso>}
      {eu && (
        <>
          <h1 className="text-[22px] font-bold mt-1">Olá, {eu.nome.split(' ')[0]} 👋</h1>
          <p className="text-[13px] text-[#8B8BA7] mb-4">
            {clubes == null ? 'Carregando seus clubes…' : clubes.length ? `Você participa de ${clubes.length} ${clubes.length === 1 ? 'clube' : 'clubes'}` : 'Você ainda não participa de nenhum clube.'}
          </p>

          {clubes && clubes.length === 0 && (
            <Caixa className="p-5 text-center">
              <p className="text-[15px] font-semibold mb-1">Encontre as lojas onde você compra</p>
              <p className="text-[13px] text-[#8B8BA7] mb-4">Entre no clube de cada loja para ver benefícios e suas compras.</p>
              <Link href="/club/lojas" className="inline-flex h-11 px-5 items-center rounded-[14px] bg-[#7C3AED] font-semibold text-[14px]">Encontrar loja</Link>
            </Caixa>
          )}

          {clubes && clubes.length > 0 && (
            <>
              <SeletorClube clubes={clubes} selecionado={selecionado} escolher={escolher} />
              {clube && (
                <div className="mt-4 rounded-[22px] p-5 bg-gradient-to-br from-[#7C3AED] to-[#A78BFA] shadow-[0_12px_30px_rgba(124,58,237,0.35)]">
                  <p className="text-[11px] font-bold tracking-[0.14em] uppercase text-white/80">Seu clube nesta loja</p>
                  <p className="text-[22px] font-bold mt-1">{clube.nome}</p>
                  <p className="text-[13px] text-white/85">Cliente desde {new Date(clube.entrouEm).toLocaleDateString('pt-BR', { month: 'short', year: 'numeric' })}</p>
                  {clube.beneficioPercentual ? (
                    <p className="mt-3 rounded-[12px] bg-white/15 px-3 py-2 text-[13px] font-semibold">
                      Benefício do clube: {clube.beneficioPercentual.toLocaleString('pt-BR')}% de desconto{clube.limiteBeneficio ? ` (até ${reais(clube.limiteBeneficio)} por compra)` : ''}
                    </p>
                  ) : null}
                  {clube.status === 'ATIVO' && (
                    <button type="button" onClick={() => void abrirCarteirinha()} className="mt-3 w-full flex items-center justify-between rounded-[12px] bg-white px-3 py-2 text-[13px] font-semibold text-[#5B21B6]">
                      <span>🪪 Mostrar carteirinha no caixa</span><span>QR →</span>
                    </button>
                  )}
                  {clube.status === 'ATIVO' && (
                    <Link href="/club/loja" className="mt-2 flex items-center justify-between rounded-[12px] bg-white/15 px-3 py-2 text-[13px] font-semibold">
                      <span>🛍️ Fazer pedido na loja</span><span>Retirar ou receber em casa →</span>
                    </Link>
                  )}
                  {erroQr && <p className="mt-2 text-[12px] text-white/90">{erroQr}</p>}
                  {!!promos?.length && (
                    <Link href="/club/promocoes" className="mt-3 flex items-center justify-between rounded-[12px] bg-white/15 px-3 py-2 text-[13px] font-semibold">
                      <span>🏷️ {promos.length} {promos.length === 1 ? 'promoção ativa' : 'promoções ativas'} para você</span><span>Ver →</span>
                    </Link>
                  )}
                </div>
              )}
              {!!promos?.length && (
                <Secao titulo="Em destaque" acao={<Link href="/club/promocoes" className="text-[13px] font-semibold text-[#A78BFA]">Ver todas</Link>}>
                  <div className="grid grid-cols-2 gap-3">{promos.slice(0, 2).map((p) => <CartaoPromocao key={p.id} p={p} compacto />)}</div>
                </Secao>
              )}
              {clube?.status === 'PENDENTE_VINCULO' && (
                <div className="mt-4"><Aviso>A loja está confirmando o seu cadastro. Enquanto isso, as compras e as autorizações ficam aguardando.</Aviso></div>
              )}

              {clube?.status === 'ATIVO' && (
                <Secao titulo="Últimas compras" acao={<Link href="/club/compras" className="text-[13px] font-semibold text-[#A78BFA]">Ver todas</Link>}>
                  <Caixa>
                    {compras == null && <p className="p-4 text-[13px] text-[#8B8BA7]">Carregando…</p>}
                    {compras?.length === 0 && <p className="p-4 text-[13px] text-[#8B8BA7]">Nenhuma compra identificada nesta loja ainda. Elas aparecem aqui quando o caixa identifica você.</p>}
                    {compras?.slice(0, 3).map((c, i) => (
                      <div key={c.id} className={`flex items-center justify-between px-4 py-3 text-[14px] ${i ? 'border-t border-[#2A2A3E]' : ''}`}>
                        <span className="text-[#C9C9E0]">{dataCurta(c.data)} · {c.itens} {c.itens === 1 ? 'item' : 'itens'}</span>
                        <span className="font-bold">{reais(c.total)}</span>
                      </div>
                    ))}
                  </Caixa>
                </Secao>
              )}
            </>
          )}
        </>
      )}
      {qr && clube && (
        <div role="dialog" aria-label="Carteirinha do clube" className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4" onClick={() => setQr(null)}>
          <div className="w-full max-w-[340px] rounded-[22px] bg-[#1A1A2E] p-5 text-center" onClick={(e) => e.stopPropagation()}>
            <p className="text-[11px] font-bold tracking-[0.14em] uppercase text-[#A78BFA]">Carteirinha · {clube.nome}</p>
            <p className="text-[18px] font-bold mt-1">{eu?.nome}</p>
            <img src={qr.qrCodeBase64} alt="QR Code da carteirinha" className="mx-auto mt-4 w-[240px] h-[240px] rounded-[12px] bg-white p-2" />
            <p className="text-[12px] text-[#8B8BA7] mt-3">Mostre este código no caixa. Ele troca sozinho e vale até {new Date(qr.validoAte).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}.</p>
            <button type="button" onClick={() => setQr(null)} className="mt-4 h-11 w-full rounded-[14px] bg-[#7C3AED] font-semibold text-[14px]">Fechar</button>
          </div>
        </div>
      )}
    </AppClube>
  );
}
