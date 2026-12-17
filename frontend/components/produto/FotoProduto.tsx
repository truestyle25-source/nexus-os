'use client';
/**
 * Bloco "Foto do produto" da aba PDV (NEXUS CLUB, F-Foto + foto por IA).
 * Substitui só o antigo campo "Imagem do produto (URL)": enviar/trocar/remover a foto
 * (arrastar e soltar; no celular abre câmera ou galeria), gerar com IA e, como alternativa, o link.
 * A foto vai direto para o servidor (POST/DELETE /produtos/:id/imagem), que confere
 * o conteúdo, tira os metadados e gera os tamanhos. O link continua no formulário da ficha.
 *
 * IA: POST /produtos/:id/imagem/ia devolve só uma PRÉVIA (nada é gravado). "Salvar foto"
 * grava a prévia pelo mesmo caminho do envio, marcada como gerada por IA.
 * Limite de 30 gerações por mês por empresa, contado no servidor.
 */
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { Botao, CampoTexto, estilos } from './ui';
import { fichaApi, mensagemDeErro, type Ficha, type UsoFotoIa } from '@/lib/produto-ficha';
import { falhaIgnorada } from '@/lib/falha-ignorada';

const TIPOS = ['image/jpeg', 'image/png', 'image/webp'];
const LIMITE = 5 * 1024 * 1024;

function paraBase64(arquivo: File): Promise<string> {
  return new Promise((ok, falha) => {
    const leitor = new FileReader();
    leitor.onload = () => ok(String(leitor.result).split(',')[1] ?? '');
    leitor.onerror = () => falha(new Error('Não foi possível ler o arquivo.'));
    leitor.readAsDataURL(arquivo);
  });
}

/** Foto ainda não gravada: escolhida no aparelho ou criada pela IA. */
type Escolhida =
  | { tipo: 'arquivo'; arquivo: File; previa: string }
  | { tipo: 'ia'; nome: string; base64: string; previa: string };

export function FotoProduto({ ficha, link, onLink, podeEditar, onMudou }: {
  ficha: Ficha; link: string; onLink?: (v: string) => void; podeEditar: boolean; onMudou: () => Promise<unknown> | void;
}) {
  const entrada = useRef<HTMLInputElement>(null);
  const geracao = useRef(0);
  const [escolhida, setEscolhida] = useState<Escolhida | null>(null);
  const [mostrarLink, setMostrarLink] = useState(!ficha.temFotoEnviada && !!link);
  const [arrastando, setArrastando] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [gerando, setGerando] = useState(false);
  const [detalhes, setDetalhes] = useState('');
  const [uso, setUso] = useState<UsoFotoIa | null>(null);
  const [aviso, setAviso] = useState<{ tom: 'erro' | 'ok'; texto: string } | null>(null);

  useEffect(() => () => { if (escolhida?.tipo === 'arquivo') URL.revokeObjectURL(escolhida.previa); }, [escolhida]);
  useEffect(() => {
    if (!podeEditar) return;
    let vivo = true;
    fichaApi.usoFotoIa().then((u) => { if (vivo) setUso(u); }).catch(falhaIgnorada('produto/FotoProduto'));
    return () => { vivo = false; };
  }, [podeEditar]);

  const linkValido = /^https?:\/\//i.test(link);
  const enviada = ficha.foto?.detalhe ?? null;
  const mostrada = escolhida?.previa ?? enviada ?? (linkValido ? link : null);
  const seloIa = escolhida ? escolhida.tipo === 'ia' : !!(enviada && ficha.fotoGeradaPorIa);
  const esgotado = !!uso && uso.usadas >= uso.limite;
  const iaIndisponivel = !!uso && !uso.configurada;
  const ocupadoGeral = ocupado || gerando;

  const escolher = (arquivo: File | undefined) => {
    setAviso(null);
    if (!arquivo) return;
    if (!TIPOS.includes(arquivo.type)) { setAviso({ tom: 'erro', texto: 'Envie uma foto em JPG, PNG ou WEBP.' }); return; }
    if (arquivo.size > LIMITE) { setAviso({ tom: 'erro', texto: 'A foto passa de 5 MB. Envie uma foto menor.' }); return; }
    setEscolhida({ tipo: 'arquivo', arquivo, previa: URL.createObjectURL(arquivo) });
  };

  const gerarComIa = async () => {
    if (iaIndisponivel) { setAviso({ tom: 'erro', texto: 'Geração por IA indisponível no momento. Envie uma foto.' }); return; }
    const minha = ++geracao.current;
    setGerando(true); setAviso(null);
    try {
      const r = await fichaApi.gerarFotoIa(ficha.produto.id, detalhes.trim() || undefined);
      if (minha !== geracao.current) return; // cancelada enquanto a IA trabalhava
      setUso((u) => ({ usadas: r.usadas, limite: r.limite, configurada: u?.configurada ?? true }));
      setEscolhida({ tipo: 'ia', nome: r.imagem.nome, base64: r.imagem.base64, previa: `data:image/webp;base64,${r.imagem.base64}` });
    } catch (e) {
      if (minha !== geracao.current) return;
      setAviso({ tom: 'erro', texto: mensagemDeErro(e) });
      fichaApi.usoFotoIa().then(setUso).catch(falhaIgnorada('produto/FotoProduto'));
    } finally {
      if (minha === geracao.current) setGerando(false);
    }
  };

  const cancelarGeracao = () => { geracao.current++; setGerando(false); };

  const salvar = async () => {
    if (!escolhida) return;
    setOcupado(true); setAviso(null);
    try {
      if (escolhida.tipo === 'ia') await fichaApi.enviarFoto(ficha.produto.id, { nome: escolhida.nome, base64: escolhida.base64 }, true);
      else await fichaApi.enviarFoto(ficha.produto.id, { nome: escolhida.arquivo.name, base64: await paraBase64(escolhida.arquivo) });
      setEscolhida(null);
      await onMudou();
      setAviso({ tom: 'ok', texto: 'Foto salva.' });
    } catch (e) { setAviso({ tom: 'erro', texto: mensagemDeErro(e) }); } finally { setOcupado(false); }
  };

  const remover = async () => {
    setAviso(null);
    if (escolhida) { setEscolhida(null); return; }
    if (!ficha.temFotoEnviada) { onLink?.(''); return; }
    if (!window.confirm('Remover a foto deste produto?')) return;
    setOcupado(true);
    try { await fichaApi.removerFoto(ficha.produto.id); await onMudou(); setAviso({ tom: 'ok', texto: 'Foto removida.' }); }
    catch (e) { setAviso({ tom: 'erro', texto: mensagemDeErro(e) }); } finally { setOcupado(false); }
  };

  const soltar = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault(); setArrastando(false);
    if (podeEditar && !ocupadoGeral) escolher(e.dataTransfer.files?.[0]);
  };

  const cota = uso && uso.configurada ? <span className={estilos.fotoCota}>IA: {uso.usadas} de {uso.limite} usadas neste mês</span> : null;
  const botaoIa = (rotulo: string) => (
    <Botao ia onClick={gerarComIa} desabilitado={ocupadoGeral || esgotado}
      titulo={esgotado ? 'Limite mensal de imagens por IA atingido' : iaIndisponivel ? 'Geração por IA indisponível no momento' : 'A IA cria uma foto a partir do cadastro do produto'}>
      ✨ {rotulo}
    </Botao>
  );

  return (
    <div className={`${estilos.c12} ${estilos.foto}`} onDragOver={(e) => { e.preventDefault(); if (podeEditar) setArrastando(true); }} onDragLeave={() => setArrastando(false)} onDrop={soltar}>
      <div className={`${estilos.fotoPrevia} ${gerando ? estilos.fotoCarregando : ''}`}>
        {gerando
          ? <span className={estilos.ajuda} role="status">Criando a foto…</span>
          : mostrada ? <img src={mostrada} alt={`Foto de ${ficha.produto.nome}`} /> : <span className={estilos.ajuda}>Sem foto</span>}
        {!gerando && mostrada && seloIa && <span className={estilos.fotoSeloIa}>✨ gerada por IA</span>}
      </div>
      <div className={estilos.fotoCorpo}>
        <div className={estilos.fotoTitulo}>Foto do produto</div>
        <div className={estilos.ajuda}>
          {gerando
            ? <>A IA está criando a imagem de “{ficha.produto.nome}”. Isso leva de 10 a 30 segundos; você pode continuar editando a ficha.</>
            : escolhida?.tipo === 'ia'
              ? <>Confira se a foto representa o produto. Ela só é gravada quando você clicar em “Salvar foto”.</>
              : <>Usada no catálogo do PDV, nas promoções e no NEXUS CLUB (catálogo e loja).<br />
                JPG, PNG ou WEBP · até 5 MB · recomendado 600×600 px. A foto é ajustada para quadrado e otimizada automaticamente.</>}
        </div>
        {podeEditar && (
          <div className={estilos.fotoAcoes}>
            {gerando ? (
              <>
                <Botao primario desabilitado>📷 {mostrada ? 'Trocar foto' : 'Enviar foto'}</Botao>
                <Botao ia desabilitado>✨ Gerando…</Botao>
                <Botao onClick={cancelarGeracao}>Cancelar</Botao>
              </>
            ) : escolhida ? (
              <>
                <Botao primario onClick={salvar} desabilitado={ocupado}>{ocupado ? 'Salvando…' : 'Salvar foto'}</Botao>
                {escolhida.tipo === 'ia' ? botaoIa('Gerar outra') : <Botao onClick={() => entrada.current?.click()} desabilitado={ocupado}>Escolher outra</Botao>}
                <Botao onClick={remover} desabilitado={ocupado}>Cancelar</Botao>
                {escolhida.tipo === 'ia' && cota}
              </>
            ) : (
              <>
                <Botao primario onClick={() => entrada.current?.click()} desabilitado={ocupado}>📷 {mostrada ? 'Trocar foto' : 'Enviar foto'}</Botao>
                {botaoIa('Gerar com IA')}
                {(ficha.temFotoEnviada || linkValido) && <Botao perigo onClick={remover} desabilitado={ocupado}>🗑 Remover</Botao>}
                <Botao onClick={() => setMostrarLink((v) => !v)} desabilitado={ocupado}>🔗 Usar link (URL)</Botao>
                {cota}
              </>
            )}
            <input ref={entrada} type="file" accept={TIPOS.join(',')} hidden onChange={(e) => { escolher(e.target.files?.[0]); e.target.value = ''; }} />
          </div>
        )}
        {podeEditar && !gerando && !escolhida && !esgotado && (
          <CampoTexto l={12} rotulo="Detalhes para a IA (opcional)" valor={detalhes} onChange={setDetalhes} maxLength={300}
            placeholder="ex.: pacote a vácuo preto, marca Pilão, fundo branco" />
        )}
        {podeEditar && !gerando && (
          aviso?.tom === 'erro'
            ? <div className={`${estilos.fotoSoltar} ${estilos.fotoSoltarErro}`} role="alert">{aviso.texto}</div>
            : esgotado && !escolhida
              ? <div className={`${estilos.fotoSoltar} ${estilos.fotoSoltarErro}`}>Limite de {uso!.limite} imagens por IA neste mês atingido. Renova no dia 1º. Enquanto isso, envie uma foto.</div>
              : <div className={`${estilos.fotoSoltar} ${arrastando ? estilos.fotoSoltarAtivo : ''}`}>
                {escolhida?.tipo === 'ia'
                  ? 'Cada geração conta 1 do limite mensal, mesmo se você cancelar. Ao salvar, a foto segue o mesmo caminho da foto enviada (3 tamanhos, armazenamento privado).'
                  : escolhida
                    ? 'Prévia da foto escolhida. Ela só é gravada quando você clicar em "Salvar foto".'
                    : `Arraste uma imagem aqui, toque em "${mostrada ? 'Trocar foto' : 'Enviar foto'}" (no celular abre a câmera ou a galeria) ou use "Gerar com IA" para a IA montar a foto pelo cadastro. A prévia aparece antes de salvar.`}
              </div>
        )}
        {aviso?.tom === 'ok' && <div className={estilos.ajuda} role="status">{aviso.texto}</div>}
        {!podeEditar && aviso?.tom === 'erro' && <div className={estilos.erroTexto} role="status">{aviso.texto}</div>}
        {mostrarLink && (
          <CampoTexto l={12} rotulo="Imagem do produto (URL)" valor={link} onChange={onLink} placeholder="https://…"
            ajuda={ficha.temFotoEnviada ? 'A foto enviada tem prioridade sobre o link. Remova a foto para usar o link.' : 'Salvo com o botão Salvar da ficha.'} />
        )}
        <div className={estilos.fotoTamanhos}><span>miniatura 160 px</span><span>lista 400 px</span><span>detalhe 1000 px</span></div>
      </div>
    </div>
  );
}
