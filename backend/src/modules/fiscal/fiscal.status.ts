export type CadastroFiscalEmpresa = {
  cnpj: string | null;
  inscricaoEstadual: string | null;
  cep: string | null;
  endereco: string | null;
  cidade: string | null;
  estado: string | null;
};

export type CadastroFiscalFilial = {
  id: string;
  nome: string;
  cnpj: string | null;
  cidade: string | null;
  estado: string | null;
};

const CAMPOS_EMPRESA: Array<keyof CadastroFiscalEmpresa> = [
  'cnpj', 'inscricaoEstadual', 'cep', 'endereco', 'cidade', 'estado',
];
const CAMPOS_FILIAL: Array<keyof Omit<CadastroFiscalFilial, 'id' | 'nome'>> = [
  'cnpj', 'cidade', 'estado',
];

const ROTULOS: Record<string, string> = {
  cnpj: 'CNPJ', inscricaoEstadual: 'inscrição estadual', cep: 'CEP',
  endereco: 'endereço', cidade: 'cidade', estado: 'UF',
};

function ausentes<T extends Record<string, unknown>>(registro: T, campos: Array<keyof T>): string[] {
  return campos.filter((campo) => {
    const valor = registro[campo];
    return typeof valor !== 'string' || valor.trim().length === 0;
  }).map((campo) => ROTULOS[String(campo)] ?? String(campo));
}

/**
 * Produz apenas um diagnóstico do cadastro que já existe. Não valida
 * enquadramento tributário nem declara aptidão legal para emitir documentos.
 */
export function avaliarStatusFiscal(
  empresa: CadastroFiscalEmpresa,
  filiais: CadastroFiscalFilial[],
  // Fase 4 · plano 3: Focus NFe conectada na Central de Integrações (null = não conectada).
  conexao: { provedor: 'FOCUS_NFE'; ambiente: 'HOMOLOGACAO' | 'PRODUCAO'; emitirAutomatico: boolean } | null = null,
) {
  return {
    provedor: conexao?.provedor ?? null,
    ambiente: conexao?.ambiente ?? null,
    emitirAutomatico: conexao?.emitirAutomatico ?? false,
    integracaoConfigurada: !!conexao,
    emissaoHabilitada: !!conexao,
    motivoBloqueio: conexao ? null : 'PROVEDOR_FISCAL_NAO_CONECTADO',
    aviso: 'A conferência cadastral é informativa e não substitui validação fiscal/contábil.',
    cadastro: {
      empresa: { camposCadastraisAusentes: ausentes(empresa, CAMPOS_EMPRESA) },
      filiais: filiais.map((filial) => ({
        id: filial.id,
        nome: filial.nome,
        camposCadastraisAusentes: ausentes(filial, CAMPOS_FILIAL),
      })),
    },
    requisitosPendentes: [
      ...(conexao ? [] : ['Conectar a Focus NFe em Central de Integrações (token da API; comece em homologação).']),
      'Cadastrar no painel da Focus NFe, para cada CNPJ que emite: certificado A1, inscrição estadual e CSC da SEFAZ.',
      'Definir e validar os dados tributários da empresa, estabelecimentos e produtos com a contabilidade.',
    ],
  };
}
