'use client';
// Assistente de importação (10/12/2026): Excel ou CSV de outro sistema →
// escolher qual coluna é qual → conferir (nada é gravado) → importar.
// Cada linha é tratada sozinha: uma linha com problema não trava as outras.
// 16/12/2026: além de produtos, importa e exporta funcionários e fornecedores.
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import api, { getToken } from '@/lib/api';
import { mensagemDeErro } from '@/lib/produto-ficha';
import { Alternador, Aviso, Botao, CampoSelecao, Grade, Metrica, Secao, Selo, Tabela, estilos as s, type Coluna } from '@/components/produto/ui';
import { falhaIgnorada } from '@/lib/falha-ignorada';

type Campo = string;
type DefCampo = { campo: Campo; rotulo: string; obrigatorio?: boolean; ajuda?: string };
type Tipo = 'produtos' | 'funcionarios' | 'fornecedores';
const CAMPOS_PRODUTOS: DefCampo[] = [
  { campo: 'nome', rotulo: 'Nome do produto', obrigatorio: true },
  { campo: 'precoVenda', rotulo: 'Preço de venda', obrigatorio: true },
  { campo: 'sku', rotulo: 'Código interno (SKU)', ajuda: 'O código do produto no sistema antigo.' },
  { campo: 'codigoBarras', rotulo: 'Código de barras (EAN)' },
  { campo: 'custo', rotulo: 'Custo' },
  { campo: 'estoque', rotulo: 'Estoque atual', ajuda: 'Entra como estoque inicial dos produtos novos.' },
  { campo: 'categoria', rotulo: 'Categoria / grupo' },
  { campo: 'marca', rotulo: 'Marca' },
  { campo: 'unidade', rotulo: 'Unidade (UN, KG…)' },
  { campo: 'ncm', rotulo: 'NCM' },
  { campo: 'estoqueMinimo', rotulo: 'Estoque mínimo' },
  { campo: 'estoqueMaximo', rotulo: 'Estoque máximo' },
  { campo: 'local', rotulo: 'Local / prateleira' },
  { campo: 'descricao', rotulo: 'Descrição longa' },
];

const CAMPOS_FUNCIONARIOS: DefCampo[] = [
  { campo: 'nome', rotulo: 'Nome do funcionário', obrigatorio: true },
  { campo: 'cpf', rotulo: 'CPF', ajuda: 'Usado para achar quem já está cadastrado.' },
  { campo: 'cargo', rotulo: 'Cargo / função' },
  { campo: 'setor', rotulo: 'Setor / departamento' },
  { campo: 'dataAdmissao', rotulo: 'Data de admissão' },
  { campo: 'salario', rotulo: 'Salário base' },
  { campo: 'tipoContrato', rotulo: 'Contrato (CLT, PJ…)' },
  { campo: 'email', rotulo: 'E-mail' },
  { campo: 'telefone', rotulo: 'Telefone' },
  { campo: 'matricula', rotulo: 'Matrícula' },
  { campo: 'pis', rotulo: 'PIS' },
  { campo: 'rg', rotulo: 'RG' },
  { campo: 'dataNascimento', rotulo: 'Data de nascimento' },
  { campo: 'endereco', rotulo: 'Endereço' },
  { campo: 'cep', rotulo: 'CEP' },
];
const CAMPOS_FORNECEDORES: DefCampo[] = [
  { campo: 'nome', rotulo: 'Nome / razão social', obrigatorio: true },
  { campo: 'cnpj', rotulo: 'CNPJ ou CPF', ajuda: 'Usado para achar quem já está cadastrado.' },
  { campo: 'contato', rotulo: 'Contato / vendedor' },
  { campo: 'telefone', rotulo: 'Telefone' },
  { campo: 'whatsapp', rotulo: 'WhatsApp' },
  { campo: 'email', rotulo: 'E-mail' },
  { campo: 'categoria', rotulo: 'Categoria', ajuda: 'Sem categoria, entra como Outros.' },
  { campo: 'produtos', rotulo: 'Produtos que fornece' },
  { campo: 'condicaoPagamento', rotulo: 'Condição de pagamento' },
  { campo: 'observacoes', rotulo: 'Observações' },
];

const TIPOS: Record<Tipo, {
  aba: string; titulo: string; subtitulo: string; item: string; campos: DefCampo[]; lote: number;
  ler: string; processar: string; link: string; linkTexto: string; modelo: string; dicas: string[]; limite: string;
}> = {
  produtos: {
    aba: 'Produtos', titulo: 'Importar produtos', item: 'produto(s)', campos: CAMPOS_PRODUTOS, lote: 1000,
    subtitulo: 'Traga todos os produtos e códigos do sistema antigo de uma vez, por planilha do Excel ou CSV.',
    ler: '/produtos/importacao/ler', processar: '/produtos/importacao/processar', link: '/produtos', linkTexto: 'Ver produtos',
    modelo: [
      'Nome;SKU;Código de barras;Categoria;Marca;Custo;Preço de venda;Estoque;Unidade;NCM',
      'Arroz Tipo 1 5kg;ARZ5;7896006716112;Mercearia;Camil;18,50;27,90;40;UN;10063021',
      'Refrigerante Cola 2L;REF2;;Bebidas;;6,10;9,99;24;UN;22021000',
    ].join('\r\n') + '\r\n',
    limite: 'até 50 mil produtos',
    dicas: [
      'Só são obrigatórios o nome e o preço de venda. O resto (código, código de barras, custo, estoque, categoria…) entra se existir.',
      'Preço pode vir como 27,90, 27.90 ou R$ 1.234,56. Acentos do CSV do Excel são reconhecidos.',
      'Produto que já existe (mesmo código ou código de barras) pode ser atualizado em vez de duplicado.',
      'Para exportar os produtos, use o botão Exportar na tela Produtos (sai no mesmo formato desta importação).',
    ],
  },
  funcionarios: {
    aba: 'Funcionários', titulo: 'Importar funcionários', item: 'funcionário(s)', campos: CAMPOS_FUNCIONARIOS, lote: 500,
    subtitulo: 'Traga a equipe do sistema antigo ou da contabilidade por planilha, ou exporte a equipe atual para o Excel.',
    ler: '/importacao/funcionarios/ler', processar: '/importacao/funcionarios/processar', link: '/rh', linkTexto: 'Ver no RH',
    modelo: [
      'Nome;CPF;Cargo;Setor;Admissão;Salário;Contrato;E-mail;Telefone',
      'Maria da Silva;123.456.789-09;Operadora de caixa;Frente de loja;03/02/2025;1.950,00;CLT;maria@email.com;(43) 99999-0000',
    ].join('\r\n') + '\r\n',
    limite: 'até 5 mil funcionários',
    dicas: [
      'Só o nome é obrigatório. CPF, cargo, setor, admissão, salário e contato entram se existirem.',
      'Quem já está cadastrado (mesmo CPF ou mesmo nome) pode ser atualizado em vez de duplicado.',
      'Datas como 03/02/2025 ou 2025-02-03; salário como 1.950,00 ou 1950.',
    ],
  },
  fornecedores: {
    aba: 'Fornecedores', titulo: 'Importar fornecedores', item: 'fornecedor(es)', campos: CAMPOS_FORNECEDORES, lote: 500,
    subtitulo: 'Traga os fornecedores do sistema antigo por planilha, ou exporte os atuais para o Excel.',
    ler: '/importacao/fornecedores/ler', processar: '/importacao/fornecedores/processar', link: '/fornecedores', linkTexto: 'Ver fornecedores',
    modelo: [
      'Nome;CNPJ;Contato;Telefone;WhatsApp;E-mail;Categoria;Produtos;Condição de pagamento',
      'Distribuidora Exemplo Ltda;12.345.678/0001-90;João;(43) 3333-0000;(43) 99999-0000;vendas@exemplo.com;Alimentos;Arroz, feijão;28 dias',
    ].join('\r\n') + '\r\n',
    limite: 'até 5 mil fornecedores',
    dicas: [
      'Só o nome é obrigatório. CNPJ, contato, telefone, WhatsApp, e-mail e categoria entram se existirem.',
      'Quem já está cadastrado (mesmo CNPJ ou mesmo nome) pode ser atualizado em vez de duplicado.',
      'Categoria que o NEXUS não conhece entra como Outros (aparece um aviso na conferência).',
    ],
  },
};
const ehTipo = (v: string | null): v is Tipo => v === 'produtos' || v === 'funcionarios' || v === 'fornecedores';

type Lido = { colunas: string[]; linhas: Array<{ linha: number; valores: string[] }>; sugestao: Partial<Record<Campo, number>>; formato: string };
type Acao = 'CRIAR' | 'ATUALIZAR' | 'JA_EXISTE' | 'ERRO';
type Resultado = { linha: number; nome: string; acao: Acao; mensagem?: string; avisos: string[] };
type Totais = { criar: number; atualizar: number; jaExiste: number; erro: number; avisos: number };
type Etapa = 'arquivo' | 'colunas' | 'conferir' | 'pronto';

const ETAPAS: Array<[Etapa, string]> = [['arquivo', '1. Arquivo'], ['colunas', '2. Colunas'], ['conferir', '3. Conferir'], ['pronto', '4. Importar']];
const ROTULO_ACAO: Record<Acao, string> = { CRIAR: 'Novo', ATUALIZAR: 'Atualizar', JA_EXISTE: 'Já cadastrado', ERRO: 'Erro' };
const TOM_ACAO: Record<Acao, 'ok' | 'alerta' | 'erro' | undefined> = { CRIAR: 'ok', ATUALIZAR: 'ok', JA_EXISTE: undefined, ERRO: 'erro' };

function somar(lista: Resultado[]): Totais {
  const c = (a: Acao) => lista.filter((r) => r.acao === a).length;
  return { criar: c('CRIAR'), atualizar: c('ATUALIZAR'), jaExiste: c('JA_EXISTE'), erro: c('ERRO'), avisos: lista.filter((r) => r.avisos.length).length };
}

function baixarTexto(nome: string, texto: string) {
  const url = URL.createObjectURL(new Blob(['﻿' + texto], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = nome; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
const celula = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;

function baixarBase64(nome: string, base64: string) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const a = document.createElement('a');
  a.href = url; a.download = nome; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export default function Importacao() {
  return <Suspense fallback={null}><ImportacaoConteudo /></Suspense>;
}

function ImportacaoConteudo() {
  const router = useRouter();
  const busca = useSearchParams();
  const [tipo, setTipo] = useState<Tipo>(() => (ehTipo(busca.get('tipo')) ? (busca.get('tipo') as Tipo) : 'produtos'));
  const cfg = TIPOS[tipo];
  const CAMPOS = cfg.campos;
  const LOTE = cfg.lote;
  const entrada = useRef<HTMLInputElement>(null);
  const [etapa, setEtapa] = useState<Etapa>('arquivo');
  const [arquivo, setArquivo] = useState('');
  const [lido, setLido] = useState<Lido | null>(null);
  const [mapa, setMapa] = useState<Partial<Record<Campo, number>>>({});
  const [atualizar, setAtualizar] = useState(true);
  const [criarCategorias, setCriarCategorias] = useState(true);
  const [filiais, setFiliais] = useState<Array<{ id: string; nome: string }>>([]);
  const [filialId, setFilialId] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [progresso, setProgresso] = useState<{ feito: number; total: number } | null>(null);
  const [erro, setErro] = useState('');
  const [conferencia, setConferencia] = useState<Resultado[]>([]);
  const [final, setFinal] = useState<Resultado[]>([]);
  const [filtro, setFiltro] = useState<'problemas' | 'todos'>('problemas');
  const [arrastando, setArrastando] = useState(false);

  useEffect(() => { if (!getToken()) router.replace('/'); }, [router]);
  useEffect(() => {
    api.get<{ filiais: Array<{ id: string; nome: string; status?: string }> } | Array<{ id: string; nome: string; status?: string }>>('/filiais')
      .then(({ data }) => {
        const l = (Array.isArray(data) ? data : data?.filiais ?? []).filter((f) => !f.status || f.status === 'ATIVO');
        setFiliais(l);
        if (l.length === 1) setFilialId(l[0].id);
      })
      .catch(falhaIgnorada('importacao/page'));
  }, []);

  async function abrirArquivo(f: File | undefined) {
    if (!f) return;
    setErro('');
    if (f.size > 15 * 1024 * 1024) { setErro('Arquivo maior que 15 MB. Divida a planilha em partes.'); return; }
    setOcupado(true);
    try {
      const base64 = await new Promise<string>((ok, falha) => {
        const r = new FileReader();
        r.onload = () => ok(String(r.result).split(',')[1] ?? '');
        r.onerror = () => falha(new Error('Não foi possível ler o arquivo.'));
        r.readAsDataURL(f);
      });
      const { data } = await api.post<Lido>(cfg.ler, { nomeArquivo: f.name, base64 });
      setArquivo(f.name); setLido(data); setMapa(data.sugestao ?? {}); setConferencia([]); setFinal([]);
      setEtapa('colunas');
    } catch (e) {
      setErro(mensagemDeErro(e));
    } finally {
      setOcupado(false);
      if (entrada.current) entrada.current.value = '';
    }
  }

  const linhasParaEnviar = useMemo(() => {
    if (!lido) return [];
    return lido.linhas.map((l) => ({
      linha: l.linha,
      campos: Object.fromEntries(Object.entries(mapa).filter(([, i]) => i !== undefined && i >= 0).map(([c, i]) => [c, l.valores[i as number] ?? ''])),
    }));
  }, [lido, mapa]);

  const faltaObrigatorio = CAMPOS.filter((c) => c.obrigatorio && (mapa[c.campo] === undefined || mapa[c.campo]! < 0));
  const precisaFilial = tipo === 'produtos' && filiais.length > 1 && mapa.estoque !== undefined && mapa.estoque >= 0 && !filialId;

  async function processar(simular: boolean): Promise<Resultado[] | null> {
    setErro('');
    setOcupado(true);
    const todos: Resultado[] = [];
    try {
      for (let i = 0; i < linhasParaEnviar.length; i += LOTE) {
        setProgresso({ feito: i, total: linhasParaEnviar.length });
        const linhas = linhasParaEnviar.slice(i, i + LOTE);
        const { data } = await api.post<{ resultados: Resultado[] }>(cfg.processar, tipo === 'produtos'
          ? { simular, opcoes: { atualizarExistentes: atualizar, criarCategorias, filialId: filialId || null }, linhas }
          : { simular, atualizarExistentes: atualizar, linhas });
        todos.push(...data.resultados);
      }
      setProgresso({ feito: linhasParaEnviar.length, total: linhasParaEnviar.length });
      return todos;
    } catch (e) {
      setErro(`${mensagemDeErro(e)}${todos.length ? ` (${todos.length} linha(s) já processadas antes do problema)` : ''}`);
      return todos.length ? todos : null;
    } finally {
      setOcupado(false);
    }
  }

  async function conferir() {
    const r = await processar(true);
    if (r) { setConferencia(r); setFiltro('problemas'); setEtapa('conferir'); }
  }
  async function importar() {
    setEtapa('pronto');
    const r = await processar(false);
    if (r) { setFinal(r); setFiltro('problemas'); }
  }

  function baixarProblemas(lista: Resultado[]) {
    const linhas = lista.filter((r) => r.acao === 'ERRO' || r.avisos.length);
    const csv = [`Linha;${tipo === 'produtos' ? 'Produto' : 'Nome'};Situação;Motivo`, ...linhas.map((r) => [r.linha, r.nome, ROTULO_ACAO[r.acao], [r.mensagem, ...r.avisos].filter(Boolean).join(' | ')].map(celula).join(';'))].join('\r\n');
    baixarTexto('linhas-com-problema.csv', csv);
  }

  async function exportarCadastro() {
    setErro('');
    setOcupado(true);
    try {
      const { data } = await api.get<{ nome: string; base64: string }>(`/importacao/${tipo}/exportar`);
      baixarBase64(data.nome, data.base64);
    } catch (e) {
      setErro(mensagemDeErro(e));
    } finally {
      setOcupado(false);
    }
  }

  function trocarTipo(t: Tipo) {
    if (t === tipo || ocupado) return;
    recomecar();
    setTipo(t);
    router.replace(t === 'produtos' ? '/importacao' : `/importacao?tipo=${t}`);
  }

  function recomecar() {
    setEtapa('arquivo'); setLido(null); setArquivo(''); setMapa({}); setConferencia([]); setFinal([]); setProgresso(null); setErro('');
  }

  const opcoesColuna = (lido?.colunas ?? []).map((c, i) => {
    const exemplo = lido?.linhas.find((l) => l.valores[i])?.valores[i] ?? '';
    return { valor: String(i), texto: `${c}${exemplo ? ` (ex.: ${exemplo.slice(0, 24)})` : ''}` };
  });

  const lista = etapa === 'pronto' ? final : conferencia;
  const totais = somar(lista);
  const visiveis = filtro === 'todos' ? lista : lista.filter((r) => r.acao === 'ERRO' || r.avisos.length);
  const colunasResultado: Array<Coluna<Resultado>> = [
    { chave: 'linha', titulo: 'Linha', num: true, render: (r) => r.linha, ordenar: (r) => r.linha },
    { chave: 'nome', titulo: tipo === 'produtos' ? 'Produto' : 'Nome', render: (r) => r.nome || '—', ordenar: (r) => r.nome },
    { chave: 'acao', titulo: 'Situação', render: (r) => <Selo tom={r.acao === 'ERRO' ? 'erro' : r.avisos.length ? 'alerta' : TOM_ACAO[r.acao]}>{ROTULO_ACAO[r.acao]}</Selo>, ordenar: (r) => r.acao },
    { chave: 'motivo', titulo: 'Motivo / aviso', render: (r) => [r.mensagem, ...r.avisos].filter(Boolean).join(' · ') || '—' },
  ];

  const previa = lido?.linhas.slice(0, 5) ?? [];
  const camposUsados = CAMPOS.filter((c) => mapa[c.campo] !== undefined && mapa[c.campo]! >= 0);
  const gravaveis = totais.criar + totais.atualizar;

  return (
    <div className={s.ficha}>
      <div className={s.cabecalho}>
        <div>
          <h1 className={s.titulo}>{cfg.titulo}</h1>
          <div className={s.subtitulo}>{cfg.subtitulo}</div>
        </div>
        <div className={s.acoes}>
          {tipo !== 'produtos' && <Botao onClick={exportarCadastro} desabilitado={ocupado}>Exportar cadastro atual (Excel)</Botao>}
          <Botao onClick={() => baixarTexto(`modelo-${tipo}-nexus.csv`, cfg.modelo)}>Baixar planilha modelo</Botao>
          {etapa !== 'arquivo' && <Botao onClick={recomecar} desabilitado={ocupado}>Outro arquivo</Botao>}
        </div>
      </div>

      <div className={s.subabas} role="tablist" aria-label="O que importar">
        {(Object.keys(TIPOS) as Tipo[]).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tipo === t} className={`${s.subaba} ${tipo === t ? s.subabaAtiva : ''}`} onClick={() => trocarTipo(t)} disabled={ocupado}>
            {TIPOS[t].aba}
          </button>
        ))}
      </div>

      <div className={s.subabas} role="list" aria-label="Etapas">
        {ETAPAS.map(([e, rotulo]) => (
          <span key={e} role="listitem" className={`${s.subaba} ${etapa === e ? s.subabaAtiva : ''}`} aria-current={etapa === e ? 'step' : undefined}>{rotulo}</span>
        ))}
      </div>

      {erro && <Aviso tom="erro">{erro}</Aviso>}
      {ocupado && progresso && progresso.total > LOTE && (
        <Aviso>Processando {Math.min(progresso.feito + LOTE, progresso.total)} de {progresso.total} linhas…</Aviso>
      )}

      {etapa === 'arquivo' && (
        <Secao titulo="Escolha o arquivo" descricao={`No sistema antigo, exporte a lista de ${tipo === 'produtos' ? 'produtos' : tipo === 'funcionarios' ? 'funcionários' : 'fornecedores'} para Excel ou CSV. Pode mandar do jeito que ele gera: no próximo passo você diz qual coluna é qual.`}>
          <label
            onDragOver={(e) => { e.preventDefault(); setArrastando(true); }}
            onDragLeave={() => setArrastando(false)}
            onDrop={(e) => { e.preventDefault(); setArrastando(false); abrirArquivo(e.dataTransfer.files?.[0]); }}
            style={{ display: 'block', border: `2px dashed ${arrastando ? 'var(--nx-accent)' : 'var(--nx-border)'}`, borderRadius: 14, padding: 40, textAlign: 'center', cursor: ocupado ? 'wait' : 'pointer', color: 'var(--nx-ink-2)' }}
          >
            <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--nx-ink)' }}>{ocupado ? 'Lendo o arquivo…' : 'Arraste o arquivo aqui ou clique para escolher'}</div>
            <div style={{ fontSize: 12, marginTop: 6 }}>Excel (.xlsx), CSV ou TXT · até 15 MB · {cfg.limite}</div>
            <input ref={entrada} type="file" accept=".xlsx,.csv,.txt,.xls" hidden disabled={ocupado} onChange={(e) => abrirArquivo(e.target.files?.[0])} />
          </label>
          <ul style={{ margin: '16px 0 0', paddingLeft: 18, color: 'var(--nx-ink-2)', fontSize: 12, lineHeight: 1.7 }}>
            {cfg.dicas.map((d) => <li key={d}>{d}</li>)}
            <li>Nada é gravado antes de você conferir.</li>
          </ul>
        </Secao>
      )}

      {etapa === 'colunas' && lido && (
        <>
          <Secao titulo={`Qual coluna é qual? · ${arquivo}`} descricao={`${lido.linhas.length} ${cfg.item} encontrados. Já ligamos as colunas que reconhecemos; confira e ajuste.`}>
            <Grade>
              {CAMPOS.map((c) => (
                <CampoSelecao
                  key={c.campo} l={4}
                  rotulo={`${c.rotulo}${c.obrigatorio ? ' *' : ''}`}
                  valor={mapa[c.campo] !== undefined ? String(mapa[c.campo]) : ''}
                  vazio="— não tem na planilha —"
                  opcoes={opcoesColuna}
                  ajuda={c.ajuda}
                  erro={c.obrigatorio && mapa[c.campo] === undefined ? 'Obrigatório' : undefined}
                  onChange={(v) => setMapa((m) => ({ ...m, [c.campo]: v === '' ? undefined : Number(v) }))}
                />
              ))}
            </Grade>
          </Secao>
          <Secao titulo="Opções">
            <Grade>
              <Alternador l={4} rotulo={`Atualizar ${tipo === 'produtos' ? 'produtos' : 'cadastros'} que já existem`} ligado={atualizar} onChange={setAtualizar} ajuda={tipo === 'produtos' ? 'Mesmo código ou código de barras: atualiza nome, preço, custo e cadastro. Desligado: deixa como está.' : `Mesmo ${tipo === 'funcionarios' ? 'CPF' : 'CNPJ'} ou mesmo nome: atualiza com o que veio na planilha (coluna vazia não apaga). Desligado: deixa como está.`} />
              {tipo === 'produtos' && <Alternador l={4} rotulo="Criar categorias que faltam" ligado={criarCategorias} onChange={setCriarCategorias} ajuda="Categoria da planilha que ainda não existe no NEXUS é criada." />}
              {tipo === 'produtos' && filiais.length > 1 && (
                <CampoSelecao l={4} rotulo="Filial do estoque inicial" valor={filialId} vazio="Escolha a filial" onChange={setFilialId} opcoes={filiais.map((f) => ({ valor: f.id, texto: f.nome }))} erro={precisaFilial ? 'Escolha onde entra o estoque' : undefined} />
              )}
            </Grade>
          </Secao>
          <Secao titulo="Prévia (5 primeiras linhas, como vão entrar)">
            <div className={s.tabelaCaixa}>
              <table className={s.tabela}>
                <thead><tr><th className={s.num}>Linha</th>{camposUsados.map((c) => <th key={c.campo}>{c.rotulo}</th>)}</tr></thead>
                <tbody>
                  {previa.map((l) => (
                    <tr key={l.linha}><td className={s.num}>{l.linha}</td>{camposUsados.map((c) => <td key={c.campo}>{l.valores[mapa[c.campo]!] || '—'}</td>)}</tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Secao>
          <div className={s.acoes} style={{ justifyContent: 'flex-end' }}>
            {faltaObrigatorio.length > 0 && <span style={{ color: 'var(--nx-ink-3)', fontSize: 12 }}>Falta escolher: {faltaObrigatorio.map((c) => c.rotulo).join(' e ')}</span>}
            <Botao primario onClick={conferir} desabilitado={ocupado || faltaObrigatorio.length > 0 || precisaFilial}>{ocupado ? 'Conferindo…' : `Conferir ${lido.linhas.length} linha(s)`}</Botao>
          </div>
        </>
      )}

      {(etapa === 'conferir' || etapa === 'pronto') && (
        <>
          {etapa === 'pronto' && ocupado && <Aviso>Importando… não feche esta página.</Aviso>}
          {etapa === 'pronto' && !ocupado && final.length > 0 && (
            <Aviso tom="ok">Importação concluída: {totais.criar} {cfg.item} novo(s) e {totais.atualizar} atualizado(s). {totais.erro ? `${totais.erro} linha(s) com erro ficaram de fora — baixe a lista, corrija e importe só elas de novo.` : ''}</Aviso>
          )}
          {etapa === 'conferir' && (
            <Aviso>Conferência feita, <b>nada foi gravado ainda</b>. As linhas com erro ficam de fora; as outras entram normalmente.</Aviso>
          )}
          <Grade>
            <div className={s.c3}><Metrica rotulo={etapa === 'pronto' ? 'Novos criados' : 'Novos'} valor={totais.criar} /></div>
            <div className={s.c3}><Metrica rotulo={etapa === 'pronto' ? 'Atualizados' : 'Serão atualizados'} valor={totais.atualizar} /></div>
            <div className={s.c3}><Metrica rotulo="Já cadastrados (sem mudança)" valor={totais.jaExiste} /></div>
            <div className={s.c3}><Metrica rotulo="Com erro (ficam de fora)" valor={totais.erro} ajuda={totais.avisos ? `${totais.avisos} com aviso` : undefined} /></div>
          </Grade>
          <Secao
            titulo={filtro === 'problemas' ? 'Linhas com erro ou aviso' : 'Todas as linhas'}
            acoes={<>
              <Botao pequeno onClick={() => setFiltro(filtro === 'problemas' ? 'todos' : 'problemas')}>{filtro === 'problemas' ? 'Ver todas' : 'Só problemas'}</Botao>
              {(totais.erro > 0 || totais.avisos > 0) && <Botao pequeno onClick={() => baixarProblemas(lista)}>Baixar lista (Excel/CSV)</Botao>}
            </>}
          >
            <Tabela colunas={colunasResultado} linhas={visiveis} chave={(r) => String(r.linha)} vazio={filtro === 'problemas' ? 'Nenhum problema encontrado.' : 'Nenhuma linha.'} pesquisa={(r) => `${r.linha} ${r.nome} ${r.mensagem ?? ''}`} />
          </Secao>
          <div className={s.acoes} style={{ justifyContent: 'flex-end' }}>
            {etapa === 'conferir' && <Botao onClick={() => setEtapa('colunas')} desabilitado={ocupado}>Voltar às colunas</Botao>}
            {etapa === 'conferir' && <Botao primario onClick={importar} desabilitado={ocupado || gravaveis === 0}>{`Importar ${gravaveis} ${cfg.item}`}</Botao>}
            {etapa === 'pronto' && !ocupado && <Link href={cfg.link} className={`${s.botao} ${s.botaoPrimario}`}>{cfg.linkTexto}</Link>}
          </div>
        </>
      )}
    </div>
  );
}
