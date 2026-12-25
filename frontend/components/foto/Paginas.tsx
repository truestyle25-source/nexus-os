'use client';
/**
 * Leitura por foto (plano da IA, Fases 5 a 7): escolher as páginas (câmera, imagem ou PDF) e mostrar a
 * foto ao lado da conferência. Cada tela (nota, cardápio, receita) cuida só dos campos dela.
 */
import { useEffect, useRef, useState } from 'react';
import { Aviso, Botao, Secao } from '@/components/produto/ui';
import { ACEITA_NOTA, prepararArquivos, type Foto, type Papel } from '@/lib/arquivo-nota';
import { mensagemDeErro } from '@/lib/produto-ficha';
import css from '@/components/compra/EntradaFoto.module.css';

export function EscolherPaginas(p: {
  papel: Papel; titulo: string; descricao: string; rodape: string; /** Nome do campo de arquivos. */ rotulo: string; ler: string; lendo: string;
  ocupado: boolean; erro: string; /** Arquivos já escolhidos fora daqui. */ iniciais?: File[]; fotosMaximas: number; fotos: Foto[];
  aoMudar: (mudar: (x: Foto[]) => Foto[]) => void; aoLer: () => void; aoFechar: () => void;
}) {
  const escolher = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const [preparando, setPreparando] = useState(false);
  const [falha, setFalha] = useState('');
  const { fotos, fotosMaximas } = p;
  const parado = p.ocupado || preparando;
  const cheio = fotos.length >= fotosMaximas || parado;

  async function incluir(novos: File[]) {
    if (!novos.length) return;
    setFalha(''); setPreparando(true);
    try { const prontas = await prepararArquivos(novos, fotosMaximas - fotos.length, p.papel); p.aoMudar((x) => [...x, ...prontas].slice(0, fotosMaximas)); } catch (e) { setFalha(mensagemDeErro(e)); } finally { setPreparando(false); }
  }
  const recebidos = useRef(false);
  useEffect(() => {
    if (recebidos.current || !p.iniciais?.length) return;
    recebidos.current = true;
    void incluir(p.iniciais);
    // Só na abertura: depois disso quem inclui páginas são os botões daqui.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const escolhidos = (e: React.ChangeEvent<HTMLInputElement>) => { void incluir(Array.from(e.target.files ?? [])); e.target.value = ''; };
  const erro = falha || p.erro;

  return (
    <Secao titulo={p.titulo} descricao={p.descricao} acoes={<Botao pequeno onClick={p.aoFechar}>Fechar</Botao>}>
      <input ref={escolher} type="file" accept={ACEITA_NOTA} multiple hidden aria-label={p.rotulo} onChange={escolhidos} />
      <input ref={camera} type="file" accept="image/*" capture="environment" hidden aria-label="Foto da câmera" onChange={escolhidos} />
      <div style={{ display: 'flex', gap: 'var(--pf-3)', flexWrap: 'wrap', marginBottom: 'var(--pf-3)' }}>
        <span className={css.camera}><Botao primario={!fotos.length} desabilitado={cheio} onClick={() => camera.current?.click()}>Tirar foto</Botao></span>
        <Botao desabilitado={cheio} onClick={() => escolher.current?.click()}>{fotos.length ? 'Incluir outra página' : 'Escolher foto ou PDF'}</Botao>
        {fotos.length > 0 && <Botao primario desabilitado={parado} onClick={() => { setFalha(''); p.aoLer(); }}>{p.ocupado ? p.lendo : p.ler}</Botao>}
      </div>
      {erro && <Aviso tom="erro">{erro}</Aviso>}
      {fotos.length > 0 && (
        <div className={css.miniaturas}>
          {fotos.map((f, i) => (
            <div key={f.url.slice(-60) + i} className={css.miniatura}>
              {/* eslint-disable-next-line @next/next/no-img-element -- foto local, só na memória do aparelho */}
              <img src={f.url} alt={`Página ${i + 1}`} />
              <span>{`Página ${i + 1}`}</span>
              <Botao pequeno desabilitado={parado} onClick={() => p.aoMudar((x) => x.filter((_, k) => k !== i))}>Remover</Botao>
            </div>
          ))}
        </div>
      )}
      {preparando && <p role="status" style={{ fontSize: 13 }}>Preparando as páginas…</p>}
      {p.ocupado && <p role="status" style={{ fontSize: 13 }}>Pode levar até um minuto. Não feche esta tela.</p>}
      <p style={{ fontSize: 12, opacity: 0.7, marginBottom: 0 }}>{p.rodape}</p>
    </Secao>
  );
}

/** A foto enviada, sempre à vista durante a conferência. */
export function PainelFoto({ fotos, rotulo }: { fotos: Foto[]; rotulo: string }) {
  const [visivel, setVisivel] = useState(0);
  const [grande, setGrande] = useState(false);
  const foto = fotos[visivel] ?? fotos[0];
  return (
    <div className={css.foto}>
      <div style={{ display: 'flex', gap: 'var(--pf-2)', flexWrap: 'wrap' }}>
        {fotos.length > 1 && fotos.map((_, i) => <Botao key={i} pequeno primario={i === visivel} onClick={() => setVisivel(i)}>{`Página ${i + 1}`}</Botao>)}
        <Botao pequeno onClick={() => setGrande((g) => !g)}>{grande ? 'Ver a página inteira' : 'Aumentar a foto'}</Botao>
      </div>
      {/* eslint-disable-next-line @next/next/no-img-element -- foto local, só na memória do aparelho */}
      <div className={css.quadro} tabIndex={0} aria-label={rotulo}>{foto && <img src={foto.url} alt={rotulo} className={grande ? css.grande : undefined} />}</div>
    </div>
  );
}
