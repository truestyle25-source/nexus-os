'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import api from '@/lib/api';
import ModuleHeader from '@/components/ModuleHeader';
import { Panel, SectionTitle, EmptyState, Badge } from '@/components/ui';
import { formatDate } from '@/lib/format';
import ConversaChamado from '@/components/suporte/ConversaChamado';
import AcessoDoSuporte from '@/components/suporte/AcessoDoSuporte';
import { falhaIgnorada } from '@/lib/falha-ignorada';

/**
 * Ajuda (etapa F · S7): artigos curtos por ramo e chamado de suporte com prazo de resposta.
 */
interface Artigo { id: string; titulo: string; ramos?: string[]; passos: string[]; link?: { href: string; rotulo: string } }

const ARTIGOS: Artigo[] = [
  { id: 'caixa', titulo: 'Abrir o caixa e fazer a primeira venda', passos: ['Entre em PDV e clique em Abrir caixa, informando o troco inicial.', 'Leia o código de barras ou digite o nome do produto.', 'Adicione o pagamento (dinheiro, PIX ou cartão na maquininha Mercado Pago Point, se estiver ligada em Integrações) e finalize com F4.', 'Sem internet, o caixa continua vendendo em dinheiro e envia tudo quando a conexão voltar.'], link: { href: '/pdv', rotulo: 'Ir para o PDV' } },
  { id: 'nota', titulo: 'Ligar a nota fiscal (NFC-e e NF-e)', passos: ['Antes de tudo: a nota só funciona depois de ligada. Enquanto isso, a tela Fiscal mostra "Inativo" e as vendas saem só com o cupom.', 'Você precisa de uma conta na Focus NFe e do certificado digital A1 da empresa (o contador ajuda).', 'Em Integrações, abra o cartão Focus NFe e cole o token da sua conta.', 'Envie o certificado digital A1 e informe o CSC da Sefaz.', 'Faça uma venda de teste em homologação antes de passar para produção.', 'Notas com problema aparecem em Fiscal › Atenção.'], link: { href: '/central-integracoes', rotulo: 'Abrir Integrações' } },
  { id: 'xml', titulo: 'Dar entrada na mercadoria pelo XML do fornecedor', passos: ['Em Compras, clique em Entrada por XML e escolha o arquivo da nota.', 'Confira o vínculo de cada item com o seu produto (na segunda vez ele já vem certo).', 'Ao confirmar, o estoque, o custo e o contas a pagar são atualizados.'], link: { href: '/compras', rotulo: 'Abrir Compras' } },
  { id: 'importar', titulo: 'Trazer os produtos do sistema antigo', passos: ['No sistema antigo, exporte a lista de produtos para Excel ou CSV (ou use a planilha modelo da Importação).', 'Em Importação, envie o arquivo e diga qual coluna é qual.', 'Confira: o NEXUS mostra linha por linha o que entra, o que atualiza e o que tem erro antes de gravar.'], link: { href: '/importacao', rotulo: 'Abrir Importação' } },
  { id: 'balanca', titulo: 'Usar a balança e a etiqueta de peso', ramos: ['MERCADO', 'ALIMENTACAO'], passos: ['Em Gôndola › Balança, escolha o formato da etiqueta (prefixo 2, preço ou peso).', 'Marque os produtos de peso como venda fracionada e gere a carga da balança.', 'No caixa, ao ler a etiqueta, o produto entra com o peso ou valor certo.'], link: { href: '/gondola', rotulo: 'Abrir Gôndola' } },
  { id: 'validade', titulo: 'Controlar validade e lote', ramos: ['MERCADO', 'ALIMENTACAO'], passos: ['Na entrada por XML, os lotes da nota são registrados sozinhos.', 'Em Gôndola › Validade, veja o que vence nos próximos dias e registre o descarte.'], link: { href: '/gondola', rotulo: 'Abrir Gôndola' } },
  { id: 'mesas', titulo: 'Mesas, comandas e cozinha', ramos: ['ALIMENTACAO'], passos: ['No cadastro de cada prato, ligue "Envio para cozinha" (bebidas prontas podem ficar desligadas).', 'Em Mesas, abra a mesa ou comanda e lance os itens com as escolhas do preparo.', 'A cozinha vê o pedido na tela Cozinha e marca quando fica pronto.', 'Para receber, clique em Fechar conta: a comanda vai para o caixa.'], link: { href: '/mesas', rotulo: 'Abrir Mesas' } },
  { id: 'custo', titulo: 'Saber o custo e a margem de cada prato', ramos: ['ALIMENTACAO'], passos: ['Cadastre a ficha técnica do prato em Produtos.', 'Em Mesas › Cardápio e custo, veja custo, margem e os pratos que dão prejuízo.'], link: { href: '/mesas', rotulo: 'Abrir Cardápio' } },
  { id: 'grade', titulo: 'Cadastrar roupa com tamanho e cor', ramos: ['ROUPAS'], passos: ['Cadastre o modelo uma vez em Produtos.', 'Em Moda › Grade, escolha o modelo, informe tamanhos e cores e clique em Gerar.', 'Cada combinação ganha código de barras próprio; imprima as etiquetas na mesma tela.'], link: { href: '/moda', rotulo: 'Abrir Moda' } },
  { id: 'troca', titulo: 'Fazer uma troca e usar o vale-troca', ramos: ['ROUPAS'], passos: ['Em Moda › Trocas, encontre a venda e marque as peças que voltaram.', 'O sistema devolve as peças ao estoque e gera o vale (código VT-…) para imprimir.', 'No caixa, digite o código no campo Vale-troca para usar o saldo.'], link: { href: '/moda', rotulo: 'Abrir Moda' } },
  { id: 'comissao', titulo: 'Comissão dos vendedores', ramos: ['ROUPAS'], passos: ['No caixa, escolha quem atendeu no campo Vendedor.', 'Em Moda › Comissão, veja o total de cada vendedor no mês, já descontando as trocas.'], link: { href: '/moda', rotulo: 'Abrir Moda' } },
  { id: 'clube', titulo: 'Fidelizar clientes com o NEXUS CLUB', passos: ['Ligue o clube e defina o desconto de membro.', 'O cliente se cadastra pelo celular e mostra a carteirinha no caixa.'], link: { href: '/clientes', rotulo: 'Abrir Clientes' } },
  { id: 'assinatura', titulo: 'Plano, pagamento e nota da mensalidade', passos: ['Em Assinatura, escolha o plano e a forma de pagamento (PIX, boleto ou cartão).', 'O pagamento é confirmado sozinho. Com atraso, o sistema avisa antes de limitar o uso.'], link: { href: '/assinatura', rotulo: 'Abrir Assinatura' } },
];

const CATEGORIAS = [
  { id: 'DUVIDA', rotulo: 'Dúvida de uso' }, { id: 'PROBLEMA', rotulo: 'Algo não funciona' }, { id: 'FISCAL', rotulo: 'Nota fiscal' },
  { id: 'COBRANCA', rotulo: 'Cobrança e plano' }, { id: 'SUGESTAO', rotulo: 'Sugestão' },
];
const campo = 'rounded-[10px] bg-[#121221] border border-white/10 px-3 text-[12.5px] text-white outline-none focus:border-[#7C3AED]';

export default function AjudaPage() {
  const [ramo, setRamo] = useState<string | null>(null);
  const [busca, setBusca] = useState('');
  const [aberto, setAberto] = useState<string | null>(null);
  useEffect(() => { api.get('/assinatura/acesso').then(({ data }) => setRamo(data.ramo ?? null)).catch(falhaIgnorada('ajuda/page')); }, []);

  const artigos = useMemo(() => {
    const t = busca.trim().toLowerCase();
    return ARTIGOS.filter((a) => (!ramo || !a.ramos || a.ramos.includes(ramo)) && (!t || a.titulo.toLowerCase().includes(t) || a.passos.some((p) => p.toLowerCase().includes(t))));
  }, [ramo, busca]);

  return (
    <main className="p-6 md:p-8 space-y-5 max-w-[1200px] mx-auto">
      <ModuleHeader kicker="Suporte" title="Ajuda" subtitle="Passo a passo das tarefas mais comuns e um canal direto com o suporte." />
      <div className="grid grid-cols-1 lg:grid-cols-[1fr_400px] gap-4">
        <Panel>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SectionTitle kicker="Como fazer">Artigos</SectionTitle>
            <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="O que você quer fazer?" className={`${campo} h-9 w-full md:w-64`} aria-label="Buscar na ajuda" />
          </div>
          <div className="mt-4 space-y-2">
            {artigos.length === 0 && <EmptyState title="Nada encontrado" description="Tente outra palavra ou abra um chamado ao lado." />}
            {artigos.map((a) => (
              <div key={a.id} className="rounded-[12px] bg-[#121221] border border-white/[0.06]">
                <button type="button" onClick={() => setAberto(aberto === a.id ? null : a.id)} aria-expanded={aberto === a.id} className="w-full flex items-center justify-between gap-2 px-4 py-3 text-left text-[13px] text-white font-semibold">
                  {a.titulo}<span className="text-white/40">{aberto === a.id ? '−' : '+'}</span>
                </button>
                {aberto === a.id && (
                  <div className="px-4 pb-4">
                    <ol className="list-decimal pl-5 space-y-1 text-[12.5px] text-white/70">{a.passos.map((p) => <li key={p}>{p}</li>)}</ol>
                    {a.link && <Link href={a.link.href} className="mt-3 inline-flex h-8 items-center px-3 rounded-[10px] border border-white/10 text-[12px] text-white/75 hover:text-white">{a.link.rotulo} →</Link>}
                  </div>
                )}
              </div>
            ))}
          </div>
        </Panel>
        <NovoChamado />
      </div>
    </main>
  );
}

function NovoChamado() {
  const [categoria, setCategoria] = useState('DUVIDA');
  const [assunto, setAssunto] = useState('');
  const [mensagem, setMensagem] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [aviso, setAviso] = useState<{ ok: boolean; texto: string } | null>(null);
  const [meus, setMeus] = useState<any[] | null>(null);
  const [conversa, setConversa] = useState<string | null>(null);
  const carregar = useCallback(() => { api.get('/suporte/chamados').then(({ data }) => setMeus(data)).catch(() => setMeus([])); }, []);
  useEffect(() => { carregar(); }, [carregar]);

  async function enviar() {
    setEnviando(true); setAviso(null);
    try {
      const tela = typeof document !== 'undefined' && document.referrer ? new URL(document.referrer).pathname.slice(0, 120) : null;
      const { data } = await api.post('/suporte/chamados', { categoria, assunto, mensagem, tela });
      setAviso({ ok: true, texto: `Chamado aberto. Resposta até ${formatDate(data.prazo)}.` });
      setAssunto(''); setMensagem(''); carregar();
    } catch (e: any) { setAviso({ ok: false, texto: e?.response?.data?.error ?? e?.message ?? 'Não foi possível abrir o chamado.' }); } finally { setEnviando(false); }
  }

  async function fechar(id: string) { await api.post(`/suporte/chamados/${id}/fechar`, {}).catch(falhaIgnorada('ajuda/page')); carregar(); }

  return (
    <div className="space-y-4">
      <Panel>
        <SectionTitle kicker="Fale com a gente">Abrir chamado</SectionTitle>
        <div className="mt-3 space-y-2 text-[12px] text-white/60">
          <label className="block space-y-1">Assunto do chamado
            <select value={categoria} onChange={(e) => setCategoria(e.target.value)} className={`${campo} h-9 w-full`}>{CATEGORIAS.map((c) => <option key={c.id} value={c.id}>{c.rotulo}</option>)}</select>
          </label>
          <label className="block space-y-1">Resumo<input value={assunto} onChange={(e) => setAssunto(e.target.value)} maxLength={120} placeholder="Ex.: a nota da venda 123 não saiu" className={`${campo} h-9 w-full`} /></label>
          <label className="block space-y-1">Conte o que aconteceu<textarea value={mensagem} onChange={(e) => setMensagem(e.target.value)} rows={5} maxLength={4000} className={`${campo} w-full py-2`} placeholder="O que você fez, o que esperava e o que apareceu na tela. Não escreva senhas." /></label>
          <button type="button" disabled={enviando || assunto.trim().length < 3 || mensagem.trim().length < 10} onClick={() => void enviar()} className="h-9 w-full rounded-[10px] bg-[#7C3AED] hover:bg-[#6B4FE0] text-white text-[12.5px] font-semibold disabled:opacity-40">{enviando ? 'Enviando…' : 'Enviar chamado'}</button>
          {aviso && <p role="status" className={aviso.ok ? 'text-emerald-300' : 'text-red-300'}>{aviso.texto}</p>}
          <p className="text-[11px] text-white/35">Problemas e nota fiscal: resposta em até 8 horas. Outros assuntos: até 24 horas.</p>
        </div>
      </Panel>
      <Panel>
        <SectionTitle kicker="Acompanhar">Meus chamados</SectionTitle>
        {!meus ? <div className="mt-3 h-12 rounded-[10px] bg-white/[0.03] animate-pulse" /> : meus.length === 0 ? <p className="mt-3 text-[12px] text-white/40">Você ainda não abriu chamados.</p> : (
          <div className="mt-3 space-y-2">
            {meus.map((c) => (
              <div key={c.id} className="rounded-[10px] bg-[#121221] border border-white/[0.06] p-3 text-[12.5px]">
                <div className="flex items-center justify-between gap-2"><span className="text-white font-medium">{c.assunto}</span><Badge tone={c.status === 'RESPONDIDO' ? 'emerald' : c.status === 'ABERTO' ? 'amber' : 'neutral'}>{c.status === 'ABERTO' ? 'Aguardando' : c.status === 'RESPONDIDO' ? 'Respondido' : 'Fechado'}</Badge></div>
                <div className="text-[11px] text-white/35">{formatDate(c.createdAt)}</div>
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <button type="button" onClick={() => setConversa(conversa === c.id ? null : c.id)} aria-expanded={conversa === c.id} className="text-[11.5px] font-medium text-[#A78BFA] hover:text-white">
                    {conversa === c.id ? 'Esconder conversa' : 'Abrir conversa'}{c.naoLidas > 0 && <span className="ml-1.5 rounded-full bg-[#7C3AED] px-1.5 text-[11px] text-white">{c.naoLidas} nova(s)</span>}
                  </button>
                  {c.status === 'RESPONDIDO' && <button type="button" onClick={() => void fechar(c.id)} className="text-[11.5px] text-white/50 hover:text-white">Resolvido, pode fechar</button>}
                </div>
                {conversa === c.id && <div className="mt-2"><ConversaChamado lado="cliente" chamadoId={c.id} fechado={c.status === 'FECHADO'} aoMudar={carregar} /></div>}
              </div>
            ))}
          </div>
        )}
      </Panel>
      <AcessoDoSuporte chamados={meus ?? []} />
    </div>
  );
}
