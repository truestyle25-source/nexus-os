'use client';
/**
 * Plano da IA, Fase 5 — entrada de mercadoria pela foto da nota.
 * 1) tira ou escolhe as fotos (até 4 páginas da mesma nota) → a IA copia o que está impresso;
 * 2) confere ao lado da foto: cada dúvida fica marcada no campo e trava até corrigir ou clicar em "Conferi";
 * 3) segue para a mesma tela do XML (produto de cada item, pedido, dar entrada).
 * As contas são do servidor, refeitas a cada correção; nada é gravado no estoque antes do passo 3.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api } from '@/lib/api';
import { Aviso, Botao, CampoTexto, Secao, cx } from '@/components/produto/ui';
import { mensagemDeErro } from '@/lib/produto-ficha';
import {
  FOTO_BYTES_MAXIMOS, confirmacoes, duvidasAbertas, itemVazio, medidasDeEnvio, mostrarChave, mostrarDocumento, mostrarNumero, numeroDigitado, porCampo, soDigitos, textoFalta,
  type BoletoFoto, type Duvida, type ItemFoto, type Leitura, type NotaFoto,
} from '@/lib/nota-foto';
import EntradaXml, { type Analise } from './EntradaXml';
import css from './EntradaFoto.module.css';

type Foto = { url: string; base64: string };

/** Reduz no aparelho antes de enviar: foto de celular passa de 5 MB e gasta internet à toa. */
async function prepararFoto(arquivo: File): Promise<Foto> {
  if (arquivo.type === 'application/pdf') throw new Error('Este arquivo é um PDF. Envie uma foto da nota ou use o XML.');
  const imagem = await createImageBitmap(arquivo, { imageOrientation: 'from-image' }).catch(() => { throw new Error('Não foi possível abrir esta foto. Use uma foto JPG, PNG ou WEBP.'); });
  const { largura, altura } = medidasDeEnvio(imagem.width, imagem.height);
  const tela = document.createElement('canvas');
  tela.width = largura; tela.height = altura;
  const ctx = tela.getContext('2d')!;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, largura, altura);
  ctx.drawImage(imagem, 0, 0, largura, altura);
  imagem.close();
  for (const qualidade of [0.9, 0.8, 0.65]) {
    const blob = await new Promise<Blob | null>((ok) => tela.toBlob(ok, 'image/jpeg', qualidade));
    if (!blob || blob.size > FOTO_BYTES_MAXIMOS) continue;
    const dataUrl = await new Promise<string>((ok, falha) => { const l = new FileReader(); l.onload = () => ok(String(l.result)); l.onerror = () => falha(l.error); l.readAsDataURL(blob); });
    return { url: dataUrl, base64: dataUrl.slice(dataUrl.indexOf(',') + 1) };
  }
  throw new Error('Não foi possível preparar esta foto. Tire outra.');
}

/** Guarda o texto enquanto a pessoa digita; ao sair do campo mostra o número que valeu. */
function CampoNumero({ rotulo, valor, casas, obrigatorio, onChange }: { rotulo: string; valor: number | null; casas?: number; obrigatorio?: boolean; onChange: (v: number | null) => void }) {
  const [texto, setTexto] = useState<string | null>(null);
  return (
    <div onBlur={() => setTexto(null)}>
      <CampoTexto l={12} numero rotulo={rotulo} valor={texto ?? mostrarNumero(valor, casas)} onChange={(t) => { setTexto(t); const n = numeroDigitado(t); onChange(n ?? (obrigatorio ? null : 0)); }} />
    </div>
  );
}

export default function EntradaFoto({ fotosMaximas, aoFechar, aoConcluir }: { fotosMaximas: number; aoFechar: () => void; aoConcluir: (compraId: string, texto: string) => void }) {
  const escolher = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const [fotos, setFotos] = useState<Foto[]>([]);
  const [visivel, setVisivel] = useState(0);
  const [grande, setGrande] = useState(false);
  const [leituraId, setLeituraId] = useState('');
  const [nota, setNota] = useState<NotaFoto | null>(null);
  const [duvidas, setDuvidas] = useState<Duvida[]>([]);
  const [conferidas, setConferidas] = useState<ReadonlySet<string>>(new Set());
  /** A nota que as dúvidas da tela descrevem: enquanto for outra, não dá para continuar. */
  const [notaConferida, setNotaConferida] = useState<NotaFoto | null>(null);
  const [ocupado, setOcupado] = useState<'' | 'fotos' | 'lendo' | 'seguindo'>('');
  const [erro, setErro] = useState('');
  const [pronta, setPronta] = useState<{ corpo: Record<string, unknown>; analise: Analise } | null>(null);

  async function incluir(lista: FileList | null) {
    const novos = Array.from(lista ?? []).slice(0, fotosMaximas - fotos.length);
    if (!novos.length) return;
    setErro(''); setOcupado('fotos');
    try { const prontas: Foto[] = []; for (const f of novos) prontas.push(await prepararFoto(f)); setFotos((x) => [...x, ...prontas].slice(0, fotosMaximas)); } catch (e) { setErro(mensagemDeErro(e)); } finally { setOcupado(''); }
  }
  async function ler() {
    setErro(''); setOcupado('lendo');
    try {
      const { data } = await api.post<Leitura>('/api/v1/compras/foto/ler', { fotos: fotos.map((f) => f.base64) });
      setLeituraId(data.leituraId); setNota(data.nota); setNotaConferida(data.nota); setDuvidas(data.duvidas); setConferidas(new Set()); setVisivel(0);
    } catch (e) { setErro(mensagemDeErro(e)); } finally { setOcupado(''); }
  }
  function recomecar() { setNota(null); setNotaConferida(null); setDuvidas([]); setFotos([]); setErro(''); }

  // Cada correção volta ao servidor, que refaz as contas e diz o que ainda está em dúvida.
  useEffect(() => {
    if (!nota || nota === notaConferida) return;
    let vivo = true;
    const h = setTimeout(() => {
      api.post<{ duvidas: Duvida[] }>('/api/v1/compras/foto/conferir', { leituraId, nota })
        .then(({ data }) => { if (vivo) { setErro(''); setDuvidas(data.duvidas); setNotaConferida(nota); } })
        .catch((e) => { if (vivo) setErro(mensagemDeErro(e)); });
    }, 400);
    return () => { vivo = false; clearTimeout(h); };
  }, [nota, notaConferida, leituraId]);

  const campos = useMemo(() => porCampo(duvidas), [duvidas]);
  const abertas = duvidasAbertas(duvidas, conferidas);
  const recalculando = nota !== notaConferida;

  async function seguir() {
    if (!nota || recalculando || abertas.length) return;
    setErro(''); setOcupado('seguindo');
    try {
      const corpo = { leituraId, nota, confirmados: confirmacoes(duvidas, conferidas) };
      const { data } = await api.post<Analise>('/api/v1/compras/foto/analisar', corpo);
      setPronta({ corpo, analise: data });
    } catch (e) { setErro(mensagemDeErro(e)); } finally { setOcupado(''); }
  }

  const marcar = (id: string, sim: boolean) => setConferidas((x) => { const n = new Set(x); if (sim) n.add(id); else n.delete(id); return n; });
  const marcado = (campo: string) => cx(css.campo, (campos.get(campo) ?? []).some((d) => d.impeditiva || !conferidas.has(d.id)) && css.marcado);
  const avisos = (campo: string, rotulo?: string) => (campos.get(campo) ?? []).map((d) => {
    const ok = !d.impeditiva && conferidas.has(d.id);
    return (
      <div key={d.id} className={cx(css.duvida, ok && css.conferida)} data-duvida={ok ? 'conferida' : 'aberta'}>
        <span>{rotulo && <><strong>{rotulo}</strong>{' · '}</>}<span>{d.motivo}</span></span>
        {!d.impeditiva && <Botao pequeno desabilitado={recalculando} onClick={() => marcar(d.id, !ok)}>{ok ? 'Conferido ✓' : 'Conferi'}</Botao>}
      </div>
    );
  });
  /** Campo com a dúvida logo abaixo: é ali que a pessoa compara com a foto. */
  const comDuvida = (campo: string, conteudo: ReactNode) => <div className={marcado(campo)}>{conteudo}{avisos(campo)}</div>;
  /** Campos lado a lado: as dúvidas ficam embaixo da linha, com o nome do campo. */
  const linha = (lista: Array<[campo: string, rotulo: string, desenhar: (rotulo: string) => ReactNode]>) => (
    <div className={css.campo}>
      <div className={css.linha}>{lista.map(([campo, rotulo, desenhar]) => <div key={campo} className={marcado(campo)}>{desenhar(rotulo)}</div>)}</div>
      {lista.map(([campo, rotulo]) => avisos(campo, rotulo))}
    </div>
  );
  const proxima = () => document.querySelector('[data-duvida="aberta"]')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  if (pronta) return <EntradaXml foto={{ ...pronta, aoVoltar: () => setPronta(null) }} aoFechar={aoFechar} aoConcluir={aoConcluir} />;

  const muda = (p: Partial<NotaFoto>) => setNota((n) => n && { ...n, ...p });
  const mudaItem = (nItem: number, p: Partial<ItemFoto>) => setNota((n) => n && { ...n, itens: n.itens.map((i) => (i.nItem === nItem ? { ...i, ...p } : i)) });
  const mudaBoleto = (k: number, p: Partial<BoletoFoto>) => setNota((n) => n && { ...n, duplicatas: n.duplicatas.map((d, i) => (i === k ? { ...d, ...p } : d)) });
  const mudaTotal = (p: Partial<NotaFoto['totais']>) => setNota((n) => n && { ...n, totais: { ...n.totais, ...p } });
  const mudaEmitente = (p: Partial<NotaFoto['emitente']>) => setNota((n) => n && { ...n, emitente: { ...n.emitente, ...p } });

  if (!nota) {
    const cheio = fotos.length >= fotosMaximas || !!ocupado;
    return (
      <Secao titulo="Entrada pela foto da nota" descricao="Fotografe a nota inteira, reta e com boa luz. A IA preenche e você confere antes de lançar." acoes={<Botao pequeno onClick={aoFechar}>Fechar</Botao>}>
        <input ref={escolher} type="file" accept="image/jpeg,image/png,image/webp" multiple hidden aria-label="Fotos da nota" onChange={(e) => { void incluir(e.target.files); e.target.value = ''; }} />
        <input ref={camera} type="file" accept="image/*" capture="environment" hidden aria-label="Foto da câmera" onChange={(e) => { void incluir(e.target.files); e.target.value = ''; }} />
        <div style={{ display: 'flex', gap: 'var(--pf-3)', flexWrap: 'wrap', marginBottom: 'var(--pf-3)' }}>
          <span className={css.camera}><Botao primario={!fotos.length} desabilitado={cheio} onClick={() => camera.current?.click()}>Tirar foto</Botao></span>
          <Botao desabilitado={cheio} onClick={() => escolher.current?.click()}>{fotos.length ? 'Incluir outra página' : 'Escolher fotos'}</Botao>
          {fotos.length > 0 && <Botao primario desabilitado={!!ocupado} onClick={() => void ler()}>{ocupado === 'lendo' ? 'Lendo a nota…' : 'Ler a nota'}</Botao>}
        </div>
        {erro && <Aviso tom="erro">{erro}</Aviso>}
        {fotos.length > 0 && (
          <div className={css.miniaturas}>
            {fotos.map((f, i) => (
              <div key={f.url.slice(-60) + i} className={css.miniatura}>
                {/* eslint-disable-next-line @next/next/no-img-element -- foto local, só na memória do aparelho */}
                <img src={f.url} alt={`Página ${i + 1}`} />
                <span>{`Página ${i + 1}`}</span>
                <Botao pequeno desabilitado={!!ocupado} onClick={() => setFotos((x) => x.filter((_, k) => k !== i))}>Remover</Botao>
              </div>
            ))}
          </div>
        )}
        {ocupado === 'lendo' && <p role="status" style={{ fontSize: 13 }}>Pode levar até um minuto. Não feche esta tela.</p>}
        <p style={{ fontSize: 12, opacity: 0.7, marginBottom: 0 }}>{`Até ${fotosMaximas} páginas da mesma nota. Se você tem o arquivo XML, prefira ele: traz todos os impostos, lote e validade. A foto é enviada ao Google Gemini para leitura e não fica guardada no NEXUS.`}</p>
      </Secao>
    );
  }

  const t = nota.totais;
  const foto = fotos[visivel] ?? fotos[0];
  return (
    <Secao titulo="Confira a nota com a foto" descricao="Compare os campos com a foto. O que está marcado em vermelho precisa de você antes de continuar."
      acoes={<><Botao pequeno onClick={recomecar}>Usar outra foto</Botao><Botao pequeno onClick={aoFechar}>Fechar</Botao></>}>
      <div className={css.lado}>
        <div className={css.foto}>
          <div style={{ display: 'flex', gap: 'var(--pf-2)', flexWrap: 'wrap' }}>
            {fotos.length > 1 && fotos.map((_, i) => <Botao key={i} pequeno primario={i === visivel} onClick={() => setVisivel(i)}>{`Página ${i + 1}`}</Botao>)}
            <Botao pequeno onClick={() => setGrande((g) => !g)}>{grande ? 'Ver a página inteira' : 'Aumentar a foto'}</Botao>
          </div>
          {/* eslint-disable-next-line @next/next/no-img-element -- foto local, só na memória do aparelho */}
          <div className={css.quadro} tabIndex={0} aria-label="Foto da nota">{foto && <img src={foto.url} alt="Foto da nota" className={grande ? css.grande : undefined} />}</div>
        </div>

        <div className={css.campos}>
          <section className={css.item} aria-label="Dados da nota">
            {comDuvida('chave', <CampoTexto l={12} rotulo="Chave de acesso" inputMode="numeric" valor={mostrarChave(nota.chave)} onChange={(v) => muda({ chave: soDigitos(v, 44) })} />)}
            {linha([
              ['numero', 'Número da nota', (r) => <CampoTexto l={12} rotulo={r} inputMode="numeric" valor={nota.numero} onChange={(v) => muda({ numero: soDigitos(v, 9) })} />],
              ['serie', 'Série', (r) => <CampoTexto l={12} rotulo={r} inputMode="numeric" valor={nota.serie} onChange={(v) => muda({ serie: soDigitos(v, 3) })} />],
              ['dataEmissao', 'Data de emissão', (r) => <CampoTexto l={12} rotulo={r} tipo="date" valor={nota.dataEmissao ?? ''} onChange={(v) => muda({ dataEmissao: v || null })} />],
            ])}
            {comDuvida('emitenteNome', <CampoTexto l={12} rotulo="Fornecedor" valor={nota.emitente.nome} maxLength={150} onChange={(v) => mudaEmitente({ nome: v })} />)}
            {comDuvida('emitenteDocumento', <CampoTexto l={12} rotulo="CNPJ ou CPF do fornecedor" inputMode="numeric" valor={mostrarDocumento(nota.emitente.documento)} onChange={(v) => mudaEmitente({ documento: soDigitos(v, 14) })} />)}
          </section>

          {nota.itens.map((i, k) => (
            <section key={i.nItem} className={css.item} aria-label={`Item ${k + 1}`}>
              <div className={css.topoItem}><strong>{`Item ${k + 1}`}</strong>{nota.itens.length > 1 && <Botao pequeno onClick={() => muda({ itens: nota.itens.filter((x) => x.nItem !== i.nItem) })}>Remover</Botao>}</div>
              {comDuvida(`item:${i.nItem}:descricao`, <CampoTexto l={12} rotulo="Descrição" valor={i.descricao} maxLength={200} onChange={(v) => mudaItem(i.nItem, { descricao: v })} />)}
              {linha([
                [`item:${i.nItem}:quantidade`, 'Quantidade', (r) => <CampoNumero rotulo={r} casas={0} obrigatorio valor={i.quantidade} onChange={(v) => mudaItem(i.nItem, { quantidade: v })} />],
                [`item:${i.nItem}:unidade`, 'Unidade', (r) => <CampoTexto l={12} rotulo={r} maxLength={10} valor={i.unidade} onChange={(v) => mudaItem(i.nItem, { unidade: v.toUpperCase() })} />],
                [`item:${i.nItem}:valorUnit`, 'Preço (R$)', (r) => <CampoNumero rotulo={r} obrigatorio valor={i.valorUnit} onChange={(v) => mudaItem(i.nItem, { valorUnit: v })} />],
                [`item:${i.nItem}:valorProdutos`, 'Total da linha (R$)', (r) => <CampoNumero rotulo={r} obrigatorio valor={i.valorProdutos} onChange={(v) => mudaItem(i.nItem, { valorProdutos: v })} />],
              ])}
              {linha([
                [`item:${i.nItem}:codigo`, 'Código', (r) => <CampoTexto l={12} rotulo={r} maxLength={60} valor={i.codigo} onChange={(v) => mudaItem(i.nItem, { codigo: v })} />],
                [`item:${i.nItem}:desconto`, 'Desconto (R$)', (r) => <CampoNumero rotulo={r} valor={i.desconto} onChange={(v) => mudaItem(i.nItem, { desconto: v ?? 0 })} />],
                [`item:${i.nItem}:ipi`, 'IPI (R$)', (r) => <CampoNumero rotulo={r} valor={i.ipi} onChange={(v) => mudaItem(i.nItem, { ipi: v ?? 0 })} />],
              ])}
            </section>
          ))}
          <div><Botao pequeno desabilitado={nota.itens.length >= 300} onClick={() => muda({ itens: [...nota.itens, itemVazio(nota.itens)] })}>+ Item que faltou</Botao></div>

          <section className={css.item} aria-label="Totais da nota">
            <strong>Totais da nota</strong>
            {linha([
              ['produtos', 'Produtos (R$)', (r) => <CampoNumero rotulo={r} obrigatorio valor={t.produtos} onChange={(v) => mudaTotal({ produtos: v })} />],
              ...([['desconto', 'Desconto (R$)'], ['frete', 'Frete (R$)'], ['seguro', 'Seguro (R$)'], ['outras', 'Outras (R$)'], ['ipi', 'IPI (R$)'], ['st', 'ST (R$)']] as const)
                .map(([k, rotulo]): [string, string, (r: string) => ReactNode] => [k, rotulo, (r) => <CampoNumero rotulo={r} valor={t[k]} onChange={(v) => mudaTotal({ [k]: v ?? 0 })} />]),
              ['total', 'Total da nota (R$)', (r) => <CampoNumero rotulo={r} obrigatorio valor={t.total} onChange={(v) => mudaTotal({ total: v })} />],
            ])}
          </section>

          <section className={css.item} aria-label="Boletos">
            <strong>Boletos</strong>
            {nota.duplicatas.map((d, k) => (
              <div key={k}>{comDuvida(`boleto:${k + 1}`, (
                <div className={css.linha} style={{ alignItems: 'end' }}>
                  <div className={css.campo}><CampoTexto l={12} rotulo="Vencimento" tipo="date" valor={d.vencimento ?? ''} onChange={(v) => mudaBoleto(k, { vencimento: v || null })} /></div>
                  <CampoNumero rotulo="Valor (R$)" obrigatorio valor={d.valor} onChange={(v) => mudaBoleto(k, { valor: v })} />
                  <div><Botao pequeno onClick={() => muda({ duplicatas: nota.duplicatas.filter((_, x) => x !== k) })}>Remover</Botao></div>
                </div>
              ))}</div>
            ))}
            {comDuvida('boletos', <div><Botao pequeno desabilitado={nota.duplicatas.length >= 60} onClick={() => muda({ duplicatas: [...nota.duplicatas, { numero: null, vencimento: null, valor: null }] })}>+ Boleto</Botao></div>)}
          </section>

          {erro && <Aviso tom="erro">{erro}</Aviso>}
          <div className={css.rodape}>
            <span role="status" style={{ fontSize: 13 }}>{recalculando ? 'Refazendo as contas…' : textoFalta(abertas.length)}</span>
            <div style={{ display: 'flex', gap: 'var(--pf-2)', flexWrap: 'wrap' }}>
              {abertas.length > 0 && <Botao onClick={proxima}>Ir para o próximo</Botao>}
              <Botao primario desabilitado={recalculando || abertas.length > 0 || !!ocupado} onClick={() => void seguir()}>{ocupado === 'seguindo' ? 'Continuando…' : 'Continuar'}</Botao>
            </div>
          </div>
        </div>
      </div>
    </Secao>
  );
}
