'use client';
/** Plano da IA, Fase 3 — cadastra o produto que ainda não existe sem sair da conferência da nota. */
import { useState } from 'react';
import { api } from '@/lib/api';
import { Aviso, Botao, CampoSelecao, CampoTexto, Grade, Modal } from '@/components/produto/ui';
import { lerNumero, mensagemDeErro } from '@/lib/produto-ficha';
import { UNIDADES_DE_ESTOQUE, precoDigitado, unidadeDoProdutoNovo } from '@/lib/nota-pedido';

type ItemDaNota = { nItem: number; descricao: string; ean: string | null; ncm?: string | null; unidade: string; quantidade: number; valorProdutos: number; desconto: number };

export default function ProdutoNovoDaNota({ item, fornecedorId, aoFechar, aoCriar }: {
  item: ItemDaNota; fornecedorId: string | null; aoFechar: () => void; aoCriar: (p: { id: string; nome: string; unidade: string }, fator: string) => void;
}) {
  const embalagem = !UNIDADES_DE_ESTOQUE.includes(item.unidade.toUpperCase());
  const [nome, setNome] = useState(item.descricao);
  const [unidade, setUnidade] = useState(unidadeDoProdutoNovo(item.unidade));
  // O código da nota em caixa costuma ser o da caixa, não o da unidade: nesse caso a pessoa digita.
  const [codigo, setCodigo] = useState(embalagem ? '' : item.ean ?? '');
  const [fator, setFator] = useState(embalagem ? '' : '1');
  const [preco, setPreco] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState('');
  const mesma = unidade === item.unidade.toUpperCase();
  const f = mesma ? 1 : lerNumero(fator) ?? 0;
  const custo = f > 0 && item.quantidade > 0 ? Math.round(((item.valorProdutos - item.desconto) / item.quantidade / f) * 1e6) / 1e6 : 0;
  const venda = precoDigitado(preco);
  const pronto = nome.trim().length >= 2 && f > 0 && venda != null;

  async function criar() {
    if (!pronto || ocupado) return;
    setOcupado(true); setErro('');
    try {
      const { data } = await api.post<{ id: string; nome: string }>('/produtos', {
        nome: nome.trim(), unidade, custo, precoVenda: venda, ...(codigo.trim() ? { codigoBarras: codigo.trim() } : {}), ...(item.ncm ? { ncm: item.ncm } : {}), ...(fornecedorId ? { fornecedorId } : {}),
      });
      aoCriar({ id: data.id, nome: data.nome, unidade }, String(f).replace('.', ','));
    } catch (e) { setErro(mensagemDeErro(e)); setOcupado(false); }
  }

  return (
    <Modal titulo="Cadastrar produto da nota" aoFechar={aoFechar} acoes={<><Botao onClick={aoFechar}>Cancelar</Botao><Botao primario desabilitado={!pronto || ocupado} onClick={() => void criar()}>{ocupado ? 'Cadastrando…' : 'Cadastrar produto'}</Botao></>}>
      <Grade>
        <CampoTexto l={12} rotulo="Nome do produto" valor={nome} onChange={setNome} maxLength={200} />
        <CampoTexto l={6} rotulo="Código de barras" valor={codigo} onChange={setCodigo} maxLength={14} inputMode="numeric" ajuda={embalagem ? 'Use o código da unidade, não o da caixa.' : undefined} />
        <CampoSelecao l={6} rotulo="Unidade no estoque" valor={unidade} onChange={setUnidade} opcoes={UNIDADES_DE_ESTOQUE.map((u) => ({ valor: u, texto: u }))} />
        {!mesma && <CampoTexto l={6} numero rotulo={`Quantos ${unidade} vêm em 1 ${item.unidade}`} valor={fator} onChange={setFator} />}
        <CampoTexto l={6} numero rotulo="Preço de venda (R$)" valor={preco} onChange={setPreco} ajuda={custo > 0 ? `Custo nesta nota: R$ ${custo.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : undefined} />
      </Grade>
      {erro && <Aviso tom="erro">{erro}</Aviso>}
    </Modal>
  );
}
