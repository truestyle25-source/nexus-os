/**
 * Catálogo da Central de Integrações — UMA fonte de verdade sobre o que cada card
 * realmente oferece. Nada aqui sugere conexão: o status vem sempre do banco.
 *
 * `disponibilidade`:
 *  - OAUTH_PLATAFORMA: autorização oficial com o aplicativo do NEXUS OS (Client ID/Secret ficam
 *    no servidor, nunca por empresa). Mercado Livre e Shopee — fluxos já existentes, reaproveitados.
 *  - CREDENCIAIS: a empresa informa a credencial; o backend testa com uma LEITURA oficial do
 *    provedor antes de marcar CONECTADO (adaptador em `adaptadores.ts`).
 *  - BLOQUEIO_EXTERNO: depende de aplicativo aprovado, contrato ou licença junto ao provedor;
 *    o motivo é mostrado no card e nenhuma conexão é oferecida.
 *  - PLANEJADA: implementação prevista nas próximas fases; o card informa isso, sem botão falso.
 */

export type Disponibilidade = 'OAUTH_PLATAFORMA' | 'CREDENCIAIS' | 'BLOQUEIO_EXTERNO' | 'PLANEJADA';

export interface CampoProvedor {
  chave: string;
  rotulo: string;
  tipo: 'texto' | 'segredo' | 'selecao' | 'url';
  obrigatorio: boolean;
  /** Segredos são cifrados no banco e NUNCA voltam ao navegador (só a máscara). */
  secreto: boolean;
  opcoes?: { valor: string; rotulo: string }[];
  ajuda?: string;
  /** Campos da seção "Configurações Avançadas". */
  avancado?: boolean;
}

export interface DefinicaoProvedor {
  id: string;
  /** Valor de IntegracaoExterno.tipo (único por empresa). */
  tipo: string;
  nome: string;
  autenticacao: string;
  disponibilidade: Disponibilidade;
  campos: CampoProvedor[];
  /** Motivo exibido quando BLOQUEIO_EXTERNO/PLANEJADA. */
  pendencia?: string;
  documentacao?: string;
}

export const PROVEDORES: readonly DefinicaoProvedor[] = [
  { id: 'mercadolivre', tipo: 'MERCADO_LIVRE', nome: 'Mercado Livre', autenticacao: 'OAuth 2.0 (aplicativo do NEXUS OS)', disponibilidade: 'OAUTH_PLATAFORMA', campos: [], documentacao: 'https://developers.mercadolivre.com.br/pt_br/autenticacao-e-autorizacao' },
  { id: 'shopee', tipo: 'SHOPEE', nome: 'Shopee', autenticacao: 'Open Platform v2 (assinatura HMAC + autorização da loja)', disponibilidade: 'OAUTH_PLATAFORMA', campos: [], documentacao: 'https://open.shopee.com/developer-guide/20' },
  {
    id: 'asaas', tipo: 'ASAAS', nome: 'Asaas', autenticacao: 'Chave de API (cabeçalho access_token)', disponibilidade: 'CREDENCIAIS',
    documentacao: 'https://docs.asaas.com/docs/autentica%C3%A7%C3%A3o-1',
    campos: [
      { chave: 'ambiente', rotulo: 'Ambiente', tipo: 'selecao', obrigatorio: true, secreto: false, opcoes: [{ valor: 'PRODUCAO', rotulo: 'Produção' }, { valor: 'SANDBOX', rotulo: 'Sandbox (testes)' }], ajuda: 'Chaves de produção e de sandbox são diferentes e não se misturam.' },
      { chave: 'apiKey', rotulo: 'Chave de API', tipo: 'segredo', obrigatorio: true, secreto: true, ajuda: 'Gerada em Integrações › Chaves de API no painel do Asaas. Começa com $aact_prod_ (produção) ou $aact_hmlg_ (sandbox).' },
      { chave: 'webhookToken', rotulo: 'Token do webhook', tipo: 'segredo', obrigatorio: false, secreto: true, avancado: true, ajuda: 'Texto de 32 a 255 caracteres, sem espaços, que você repete ao cadastrar o webhook no Asaas (Integrações › Webhooks, eventos de cobrança). Sem ele, a baixa automática fica desligada.' },
    ],
  },
  {
    id: 'woocommerce', tipo: 'WOOCOMMERCE', nome: 'WooCommerce', autenticacao: 'REST API (Consumer Key e Consumer Secret, HTTPS)', disponibilidade: 'CREDENCIAIS',
    documentacao: 'https://woocommerce.github.io/woocommerce-rest-api-docs/#authentication',
    campos: [
      { chave: 'urlLoja', rotulo: 'Endereço da loja', tipo: 'url', obrigatorio: true, secreto: false, ajuda: 'Ex.: https://minhaloja.com.br — precisa ser HTTPS.' },
      { chave: 'consumerKey', rotulo: 'Consumer Key', tipo: 'segredo', obrigatorio: true, secreto: true, ajuda: 'WooCommerce › Configurações › Avançado › REST API › Adicionar chave (permissão Leitura ou Leitura/Escrita).' },
      { chave: 'consumerSecret', rotulo: 'Consumer Secret', tipo: 'segredo', obrigatorio: true, secreto: true },
      { chave: 'importarAutomatico', rotulo: 'Importar pedidos automaticamente', tipo: 'selecao', obrigatorio: false, secreto: false, avancado: true, opcoes: [{ valor: 'NAO', rotulo: 'Não (só manual)' }, { valor: 'SIM', rotulo: 'Sim, a cada 15 minutos' }] },
      { chave: 'filialPedidos', rotulo: 'Filial dos pedidos automáticos (ID)', tipo: 'texto', obrigatorio: false, secreto: false, avancado: true, ajuda: 'Filial onde o estoque baixa nos pedidos importados automaticamente. Escolha pela aba Sincronização.' },
    ],
  },
  {
    id: 'mercadopago', tipo: 'MERCADO_PAGO', nome: 'Mercado Pago', autenticacao: 'Access Token (Authorization: Bearer)', disponibilidade: 'CREDENCIAIS',
    documentacao: 'https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-preferences/additional-content/credentials',
    campos: [
      { chave: 'accessToken', rotulo: 'Access Token', tipo: 'segredo', obrigatorio: true, secreto: true, ajuda: 'Suas integrações › Credenciais. Use o token de teste para homologar e o de produção para receber de verdade.' },
      { chave: 'webhookSecret', rotulo: 'Assinatura secreta do webhook', tipo: 'segredo', obrigatorio: false, secreto: true, avancado: true, ajuda: 'Suas integrações › Webhooks › Assinatura secreta. Com ela preenchida, o NEXUS só aceita avisos de pagamento assinados pelo Mercado Pago.' },
      { chave: 'pointDeviceId', rotulo: 'Maquininha Point (ID do terminal)', tipo: 'texto', obrigatorio: false, secreto: false, avancado: true, ajuda: 'Para cobrar cartão no caixa. É o ID da maquininha Point em modo integrado (PDV), no formato MODELO__SERIAL, por exemplo PAX_A910__SMARTPOS1234567890.' },
    ],
  },
  {
    // Fase 4 · plano 3 — NFC-e pela Focus NFe. O certificado A1, a inscrição estadual e o CSC ficam
    // cadastrados no painel da Focus (por CNPJ); aqui só o token da API, cifrado como os demais.
    id: 'focusnfe', tipo: 'FOCUS_NFE', nome: 'Focus NFe', autenticacao: 'Token da API (HTTP Basic)', disponibilidade: 'CREDENCIAIS',
    documentacao: 'https://focusnfe.com.br/doc/',
    campos: [
      { chave: 'ambiente', rotulo: 'Ambiente', tipo: 'selecao', obrigatorio: true, secreto: false, opcoes: [{ valor: 'HOMOLOGACAO', rotulo: 'Homologação (sem validade fiscal)' }, { valor: 'PRODUCAO', rotulo: 'Produção' }], ajuda: 'Comece em homologação. Produção só com o aval do contador: a nota passa a ter validade fiscal.' },
      { chave: 'token', rotulo: 'Token da API', tipo: 'segredo', obrigatorio: true, secreto: true, ajuda: 'Painel da Focus NFe › Minha conta › Tokens. O token de homologação é diferente do de produção.' },
      { chave: 'emitirAutomatico', rotulo: 'Emitir NFC-e ao finalizar a venda do PDV', tipo: 'selecao', obrigatorio: false, secreto: false, avancado: true, opcoes: [{ valor: 'NAO', rotulo: 'Não (só manual, na tela Fiscal)' }, { valor: 'SIM', rotulo: 'Sim, automaticamente' }] },
      // Entrega e gorjeta na nota (orientação fiscal de 04/12/2026): a taxa de entrega vai SEMPRE no
      // frete da nota (vFrete) e a gorjeta das mesas é item separado com o CFOP da refeição. Os códigos
      // abaixo vêm com o padrão da orientação e ficam aqui para o contador validar por empresa.
      { chave: 'modalidadeFreteEntrega', rotulo: 'Entrega: modalidade do frete', tipo: 'selecao', obrigatorio: false, secreto: false, avancado: true, opcoes: [{ valor: '3', rotulo: '3 · Transporte próprio da loja (padrão)' }, { valor: '0', rotulo: '0 · Frete contratado pela loja (terceiro)' }], ajuda: 'A taxa de entrega entra no frete da nota e na base do ICMS. Use 0 quando a loja paga um entregador terceirizado. Confirme com o contador.' },
      { chave: 'gorjetaCstIcms', rotulo: 'Gorjeta (10% da mesa): CST do ICMS', tipo: 'selecao', obrigatorio: false, secreto: false, avancado: true, opcoes: [{ valor: '40', rotulo: '40 · Isenta (padrão, Consulta SEFA-PR 35/2026)' }, { valor: '41', rotulo: '41 · Não tributada' }, { valor: '90', rotulo: '90 · Outras' }], ajuda: 'Empresas fora do Simples. A gorjeta sai como item separado, com o mesmo CFOP da refeição. Confirme com o contador.' },
      { chave: 'gorjetaCsosn', rotulo: 'Gorjeta (10% da mesa): CSOSN (Simples Nacional)', tipo: 'selecao', obrigatorio: false, secreto: false, avancado: true, opcoes: [{ valor: '400', rotulo: '400 · Não tributada pelo Simples (padrão)' }, { valor: '300', rotulo: '300 · Imune' }, { valor: '102', rotulo: '102 · Tributada sem crédito' }], ajuda: 'Empresas do Simples Nacional. Confirme com o contador.' },
      { chave: 'gorjetaCstPisCofins', rotulo: 'Gorjeta (10% da mesa): CST do PIS e da COFINS', tipo: 'selecao', obrigatorio: false, secreto: false, avancado: true, opcoes: [{ valor: '49', rotulo: '49 · Outras operações de saída (padrão)' }, { valor: '99', rotulo: '99 · Outras operações' }, { valor: '08', rotulo: '08 · Sem incidência' }, { valor: '09', rotulo: '09 · Com suspensão' }], ajuda: 'A gorjeta não é receita da loja. Confirme com o contador.' },
      // Fase 2 (11/12/2026): NF-e de devolução e de transferência, reforma tributária e SPED.
      { chave: 'devolucaoCsosn', rotulo: 'Devolução de cliente: CSOSN (Simples Nacional)', tipo: 'selecao', obrigatorio: false, secreto: false, avancado: true, opcoes: [{ valor: '900', rotulo: '900 · Outros (padrão)' }, { valor: '102', rotulo: '102 · Tributada sem crédito' }], ajuda: 'NF-e de entrada que a loja emite quando o cliente devolve a mercadoria. Confirme com o contador.' },
      { chave: 'devolucaoCstPisCofins', rotulo: 'Devolução de cliente: CST do PIS e da COFINS', tipo: 'selecao', obrigatorio: false, secreto: false, avancado: true, opcoes: [{ valor: '98', rotulo: '98 · Outras operações de entrada (padrão)' }, { valor: '99', rotulo: '99 · Outras operações' }, { valor: '70', rotulo: '70 · Aquisição sem crédito' }], ajuda: 'Confirme com o contador.' },
      { chave: 'transferenciaCsosn', rotulo: 'Transferência entre lojas: CSOSN (Simples Nacional)', tipo: 'selecao', obrigatorio: false, secreto: false, avancado: true, opcoes: [{ valor: '400', rotulo: '400 · Não tributada (padrão)' }, { valor: '900', rotulo: '900 · Outros' }], ajuda: 'Transferência entre estabelecimentos do mesmo titular não tem ICMS (LC 204/2023). Confirme com o contador.' },
      { chave: 'transferenciaCstIcms', rotulo: 'Transferência entre lojas: CST do ICMS', tipo: 'selecao', obrigatorio: false, secreto: false, avancado: true, opcoes: [{ valor: '41', rotulo: '41 · Não tributada (padrão)' }, { valor: '90', rotulo: '90 · Outras' }], ajuda: 'Empresas fora do Simples. Confirme com o contador.' },
      { chave: 'transferenciaCstPisCofins', rotulo: 'Transferência entre lojas: CST do PIS e da COFINS', tipo: 'selecao', obrigatorio: false, secreto: false, avancado: true, opcoes: [{ valor: '49', rotulo: '49 · Outras operações de saída (padrão)' }, { valor: '08', rotulo: '08 · Sem incidência' }], ajuda: 'Confirme com o contador.' },
      { chave: 'reformaIbsCbs', rotulo: 'Reforma tributária: destacar IBS e CBS nas notas', tipo: 'selecao', obrigatorio: false, secreto: false, avancado: true, opcoes: [{ valor: 'NAO', rotulo: 'Não (padrão)' }, { valor: 'SIM', rotulo: 'Sim' }], ajuda: 'Em 2026 é o ano de teste (CBS 0,9% e IBS 0,1%). Ligue quando o contador orientar. O CST e o cClassTrib vêm do cadastro do produto ou dos padrões abaixo.' },
      { chave: 'ibsCbsCstPadrao', rotulo: 'IBS/CBS: CST padrão (3 dígitos)', tipo: 'texto', obrigatorio: false, secreto: false, avancado: true, ajuda: 'Usado quando o produto não tem CST do IBS/CBS no cadastro. Ex.: 000 (tributação integral). Confirme com o contador.' },
      { chave: 'ibsCbsClassTribPadrao', rotulo: 'IBS/CBS: classificação tributária padrão (cClassTrib, 6 dígitos)', tipo: 'texto', obrigatorio: false, secreto: false, avancado: true, ajuda: 'Usado quando o produto não tem cClassTrib no cadastro. Ex.: 000001. Confirme com o contador.' },
      { chave: 'regimePisCofins', rotulo: 'SPED: regime do PIS/COFINS', tipo: 'selecao', obrigatorio: false, secreto: false, avancado: true, opcoes: [{ valor: 'CUMULATIVO', rotulo: 'Cumulativo · Lucro Presumido (padrão)' }, { valor: 'NAO_CUMULATIVO', rotulo: 'Não cumulativo · Lucro Real' }], ajuda: 'Usado na EFD-Contribuições. Empresas do Simples não entregam esse arquivo.' },
      { chave: 'icmsCodigoReceita', rotulo: 'SPED: código de receita do ICMS (guia do estado)', tipo: 'texto', obrigatorio: false, secreto: false, avancado: true, ajuda: 'Vai no registro E116 da EFD ICMS/IPI quando há ICMS a recolher. Código da tabela do seu estado; o contador informa.' },
      { chave: 'icmsDiaVencimento', rotulo: 'SPED: dia do vencimento do ICMS (mês seguinte)', tipo: 'texto', obrigatorio: false, secreto: false, avancado: true, ajuda: 'Ex.: 10. Usado no registro E116.' },
    ],
  },
  {
    // Loja do NEXUS CLUB — taxa de entrega por distância pela rua (Geocoding API + Routes API).
    id: 'google-maps', tipo: 'GOOGLE_MAPS', nome: 'Google Maps', autenticacao: 'Chave de API do Google Cloud (Geocoding API + Routes API)', disponibilidade: 'CREDENCIAIS',
    documentacao: 'https://developers.google.com/maps/documentation/routes/get-api-key',
    campos: [
      { chave: 'apiKey', rotulo: 'Chave de API', tipo: 'segredo', obrigatorio: true, secreto: true, ajuda: 'Google Cloud › APIs e serviços › Credenciais › Criar chave de API. Ative a "Geocoding API" e a "Routes API" no projeto e restrinja a chave a essas duas APIs. Usada para cobrar a entrega da loja do Clube por km.' },
    ],
  },
  {
    id: 'whatsapp', tipo: 'WHATSAPP', nome: 'WhatsApp Business', autenticacao: 'WhatsApp Cloud API (Meta) — Access Token', disponibilidade: 'CREDENCIAIS',
    documentacao: 'https://developers.facebook.com/docs/whatsapp/cloud-api',
    campos: [
      { chave: 'phoneNumberId', rotulo: 'Phone Number ID', tipo: 'texto', obrigatorio: true, secreto: false, ajuda: 'Painel do app na Meta › WhatsApp › Configuração da API.' },
      { chave: 'wabaId', rotulo: 'WhatsApp Business Account ID (WABA ID)', tipo: 'texto', obrigatorio: true, secreto: false },
      { chave: 'appId', rotulo: 'Meta App ID', tipo: 'texto', obrigatorio: false, secreto: false },
      { chave: 'accessToken', rotulo: 'Access Token', tipo: 'segredo', obrigatorio: true, secreto: true, ajuda: 'Use um token permanente de usuário do sistema (System User). Tokens temporários expiram em 24 h.' },
      { chave: 'appSecret', rotulo: 'Meta App Secret', tipo: 'segredo', obrigatorio: false, secreto: true, avancado: true, ajuda: 'Obrigatório para receber webhooks: valida a assinatura X-Hub-Signature-256 de cada evento.' },
      { chave: 'verifyToken', rotulo: 'Webhook Verify Token', tipo: 'segredo', obrigatorio: false, secreto: true, avancado: true, ajuda: 'Texto que você inventa e repete no painel da Meta ao cadastrar o webhook.' },
      { chave: 'versaoApi', rotulo: 'Versão da Graph API', tipo: 'texto', obrigatorio: false, secreto: false, avancado: true, ajuda: 'Padrão v23.0. Formato vNN.N.' },
      { chave: 'modeloDocumento', rotulo: 'Modelo para documentos (PDF)', tipo: 'texto', obrigatorio: false, secreto: false, avancado: true, ajuda: 'Nome de um modelo APROVADO com cabeçalho de documento e 1 variável no corpo. Usado para enviar pedidos de compra fora da janela de 24 h.' },
      { chave: 'modeloConversa', rotulo: 'Modelo para chamar fornecedor (Chat)', tipo: 'texto', obrigatorio: false, secreto: false, avancado: true, ajuda: 'Nome de um modelo APROVADO usado no Chat com fornecedor quando ele não escreveu nas últimas 24 h. Ex.: um modelo "Olá! {{1}}" com 1 variável (vai o texto digitado).' },
      { chave: 'modeloConversaVariavel', rotulo: 'O modelo do Chat tem variável?', tipo: 'selecao', obrigatorio: false, secreto: false, avancado: true, opcoes: [{ valor: '1', rotulo: 'Sim, 1 variável com o texto digitado (padrão)' }, { valor: '0', rotulo: 'Não (texto fixo, ex.: hello_world)' }] },
      { chave: 'modeloCrediario', rotulo: 'Modelo para lembrete de parcela (Crediário)', tipo: 'texto', obrigatorio: false, secreto: false, avancado: true, ajuda: 'Nome de um modelo APROVADO (categoria Utilidade) com 3 variáveis: nome do cliente, valor e vencimento. Só vai para clientes que autorizaram avisos no cadastro do crediário.' },
      { chave: 'modeloResumoDia', rotulo: 'Modelo para o resumo do dia', tipo: 'texto', obrigatorio: false, secreto: false, avancado: true, ajuda: 'Nome de um modelo APROVADO (categoria Utilidade) com 4 variáveis: loja, vendas, estoque acabando e contas a pagar.' },
      { chave: 'idiomaModelo', rotulo: 'Idioma do modelo', tipo: 'texto', obrigatorio: false, secreto: false, avancado: true, ajuda: 'Ex.: pt_BR' },
      { chave: 'retencaoDias', rotulo: 'Guardar mensagens por', tipo: 'selecao', obrigatorio: false, secreto: false, avancado: true, opcoes: [{ valor: '90', rotulo: '90 dias' }, { valor: '180', rotulo: '180 dias' }, { valor: '365', rotulo: '1 ano (padrão)' }, { valor: '730', rotulo: '2 anos' }], ajuda: 'LGPD: depois do prazo, conteúdo, nome e telefone das mensagens são apagados (ficam só data e status).' },
    ],
  },
  {
    id: 'email-conta', tipo: 'EMAIL', nome: 'E-mail da empresa', autenticacao: 'SMTP com TLS para envio · IMAP opcional para recebimento', disponibilidade: 'CREDENCIAIS',
    documentacao: 'https://nodemailer.com/smtp/',
    campos: [
      { chave: 'modoEnvio', rotulo: 'Como enviar', tipo: 'selecao', obrigatorio: false, secreto: false, opcoes: [{ valor: 'NEXUS', rotulo: 'Pelo NEXUS (sem senha, recomendado)' }, { valor: 'SMTP', rotulo: 'Pelo servidor da minha conta (SMTP)' }], ajuda: 'Pelo NEXUS: os e-mails saem do endereço do NEXUS com o nome da sua empresa, e as respostas chegam no e-mail abaixo. SMTP: saem da sua própria conta, mas exigem servidor com as portas de e-mail liberadas (o plano grátis do Render bloqueia).' },
      { chave: 'emailRemetente', rotulo: 'E-mail da empresa (recebe as respostas)', tipo: 'texto', obrigatorio: true, secreto: false },
      { chave: 'nomeExibicao', rotulo: 'Nome de exibição', tipo: 'texto', obrigatorio: false, secreto: false, ajuda: 'Ex.: Padaria Central — aparece como remetente.' },
      { chave: 'smtpHost', rotulo: 'Servidor SMTP', tipo: 'texto', obrigatorio: false, secreto: false, ajuda: 'Só no modo SMTP. Gmail: smtp.gmail.com · Outlook: smtp.office365.com' },
      { chave: 'smtpPorta', rotulo: 'Porta SMTP', tipo: 'selecao', obrigatorio: false, secreto: false, opcoes: [{ valor: '587', rotulo: '587 (STARTTLS)' }, { valor: '465', rotulo: '465 (SSL/TLS)' }, { valor: '2525', rotulo: '2525' }, { valor: '25', rotulo: '25' }] },
      { chave: 'smtpSeguranca', rotulo: 'Segurança SMTP', tipo: 'selecao', obrigatorio: false, secreto: false, opcoes: [{ valor: 'STARTTLS', rotulo: 'STARTTLS (587)' }, { valor: 'SSL_TLS', rotulo: 'SSL/TLS (465)' }] },
      { chave: 'usuario', rotulo: 'Usuário', tipo: 'texto', obrigatorio: false, secreto: false, ajuda: 'Vazio = o próprio e-mail do remetente.' },
      { chave: 'senha', rotulo: 'Senha de app', tipo: 'segredo', obrigatorio: false, secreto: true, ajuda: 'Só no modo SMTP (ou para receber por IMAP). Gmail e Outlook exigem senha de app (com verificação em duas etapas). Nunca use a senha principal da conta.' },
      { chave: 'receber', rotulo: 'Receber e-mails (IMAP)', tipo: 'selecao', obrigatorio: false, secreto: false, avancado: true, opcoes: [{ valor: 'NAO', rotulo: 'Não' }, { valor: 'SIM', rotulo: 'Sim' }] },
      { chave: 'imapHost', rotulo: 'Servidor IMAP', tipo: 'texto', obrigatorio: false, secreto: false, avancado: true, ajuda: 'Gmail: imap.gmail.com · Outlook: outlook.office365.com' },
      { chave: 'imapPorta', rotulo: 'Porta IMAP', tipo: 'selecao', obrigatorio: false, secreto: false, avancado: true, opcoes: [{ valor: '993', rotulo: '993 (SSL/TLS)' }, { valor: '143', rotulo: '143 (STARTTLS)' }] },
      { chave: 'retencaoDias', rotulo: 'Guardar histórico de envios por', tipo: 'selecao', obrigatorio: false, secreto: false, avancado: true, opcoes: [{ valor: '90', rotulo: '90 dias' }, { valor: '180', rotulo: '180 dias' }, { valor: '365', rotulo: '1 ano (padrão)' }, { valor: '730', rotulo: '2 anos' }], ajuda: 'LGPD: depois do prazo, destinatários e assunto são apagados.' },
      { chave: 'imapSeguranca', rotulo: 'Segurança IMAP', tipo: 'selecao', obrigatorio: false, secreto: false, avancado: true, opcoes: [{ valor: 'SSL_TLS', rotulo: 'SSL/TLS (993)' }, { valor: 'STARTTLS', rotulo: 'STARTTLS (143)' }] },
    ],
    pendencia: 'Login com Google/Microsoft (OAuth) exige um aplicativo do NEXUS OS aprovado no Google Cloud e no Microsoft Entra; até lá, use senha de app.',
  },
  {
    // Sem app do NEXUS em portal de parceiros: o lojista cria o app na própria loja (Dev Dashboard)
    // e cola Client ID + Client Secret; lojas com app personalizado antigo podem usar o token shpat_.
    id: 'shopify', tipo: 'SHOPIFY', nome: 'Shopify', autenticacao: 'App da própria loja (Dev Dashboard): Client ID + Client Secret', disponibilidade: 'CREDENCIAIS',
    documentacao: 'https://shopify.dev/docs/apps/build/dev-dashboard/get-api-access-tokens',
    campos: [
      { chave: 'loja', rotulo: 'Endereço da loja', tipo: 'texto', obrigatorio: true, secreto: false, ajuda: 'O endereço .myshopify.com da loja, por exemplo minhaloja.myshopify.com (aparece em Configurações › Domínios).' },
      { chave: 'clientId', rotulo: 'Client ID', tipo: 'texto', obrigatorio: false, secreto: false, ajuda: 'No Shopify: Configurações › Apps › Desenvolver apps › Criar app no Dev Dashboard. Em Acessos, marque read_orders, read_products e read_inventory, instale o app na loja e copie o Client ID em Configurações do app.' },
      { chave: 'clientSecret', rotulo: 'Client Secret', tipo: 'segredo', obrigatorio: false, secreto: true, ajuda: 'Na mesma tela do Client ID. O NEXUS troca por um token de 24 h sozinho, sem você precisar renovar.' },
      { chave: 'accessToken', rotulo: 'Token de acesso (app antigo)', tipo: 'segredo', obrigatorio: false, secreto: true, avancado: true, ajuda: 'Só para lojas que já têm um app personalizado criado antes de 2026 (token começa com shpat_). Com ele, Client ID e Secret não são necessários.' },
      { chave: 'importarAutomatico', rotulo: 'Importar pedidos automaticamente', tipo: 'selecao', obrigatorio: false, secreto: false, avancado: true, opcoes: [{ valor: 'NAO', rotulo: 'Não (só manual)' }, { valor: 'SIM', rotulo: 'Sim, a cada 15 minutos' }] },
      { chave: 'filialPedidos', rotulo: 'Filial dos pedidos automáticos (ID)', tipo: 'texto', obrigatorio: false, secreto: false, avancado: true, ajuda: 'Escolha pela aba Sincronização.' },
    ],
  },
  {
    id: 'nuvemshop', tipo: 'NUVEMSHOP', nome: 'Nuvemshop', autenticacao: 'Aplicativo sob medida da loja (token de acesso)', disponibilidade: 'CREDENCIAIS',
    documentacao: 'https://atendimento.nuvemshop.com.br/pt_BR/aplicativos/como-criar-aplicativos-sob-medida-e-gerar-tokens-para-minha-loja-nuvemshop',
    campos: [
      { chave: 'lojaId', rotulo: 'ID da loja', tipo: 'texto', obrigatorio: true, secreto: false, ajuda: 'Número da loja na Nuvemshop (aparece no painel em Minha conta › Dados da loja, ou no endereço do painel depois de /admin/).' },
      { chave: 'accessToken', rotulo: 'Token de acesso', tipo: 'segredo', obrigatorio: true, secreto: true, ajuda: 'Painel da Nuvemshop › Aplicativos › Aplicativos sob medida › Criar aplicativo. Em Perfis de acesso, dê leitura de Pedidos e Produtos (evite Acesso total), salve, clique em Revelar e copie o token. Ele só aparece uma vez.' },
      { chave: 'importarAutomatico', rotulo: 'Importar pedidos automaticamente', tipo: 'selecao', obrigatorio: false, secreto: false, avancado: true, opcoes: [{ valor: 'NAO', rotulo: 'Não (só manual)' }, { valor: 'SIM', rotulo: 'Sim, a cada 15 minutos' }] },
      { chave: 'filialPedidos', rotulo: 'Filial dos pedidos automáticos (ID)', tipo: 'texto', obrigatorio: false, secreto: false, avancado: true, ajuda: 'Escolha pela aba Sincronização.' },
    ],
  },
  {
    id: 'ifood', tipo: 'IFOOD', nome: 'iFood', autenticacao: 'API de Parceiros do iFood (aplicativo centralizado: Client ID e Client Secret)', disponibilidade: 'CREDENCIAIS',
    documentacao: 'https://developer.ifood.com.br/pt-BR/docs/getting-started',
    campos: [
      { chave: 'clientId', rotulo: 'Client ID', tipo: 'texto', obrigatorio: true, secreto: false, ajuda: 'Liberado pelo iFood no credenciamento do aplicativo (Portal do Desenvolvedor).' },
      { chave: 'clientSecret', rotulo: 'Client Secret', tipo: 'segredo', obrigatorio: true, secreto: true, ajuda: 'Fica só aqui, guardado criptografado. Nunca envie por mensagem.' },
      { chave: 'merchantId', rotulo: 'ID da loja no iFood (merchantId)', tipo: 'texto', obrigatorio: true, secreto: false, ajuda: 'Portal do Parceiro › Perfil da loja. A loja precisa autorizar o aplicativo.' },
      { chave: 'filialPedidos', rotulo: 'Filial que recebe os pedidos (ID)', tipo: 'texto', obrigatorio: false, secreto: false, avancado: true },
      { chave: 'receberAutomatico', rotulo: 'Receber pedidos automaticamente', tipo: 'selecao', obrigatorio: false, secreto: false, avancado: true, opcoes: [{ valor: 'NAO', rotulo: 'Não' }, { valor: 'SIM', rotulo: 'Sim, a cada 30 segundos' }] },
      { chave: 'confirmarAutomatico', rotulo: 'Confirmar pedidos ao receber', tipo: 'selecao', obrigatorio: false, secreto: false, avancado: true, opcoes: [{ valor: 'NAO', rotulo: 'Não (a loja confirma)' }, { valor: 'SIM', rotulo: 'Sim' }] },
    ],
  },
  {
    id: 'melhor-envio', tipo: 'MELHOR_ENVIO', nome: 'Melhor Envio', autenticacao: 'Token gerado no painel do Melhor Envio (Bearer)', disponibilidade: 'CREDENCIAIS',
    documentacao: 'https://docs.melhorenvio.com.br/',
    campos: [
      { chave: 'ambiente', rotulo: 'Ambiente', tipo: 'selecao', obrigatorio: true, secreto: false, opcoes: [{ valor: 'PRODUCAO', rotulo: 'Produção' }, { valor: 'SANDBOX', rotulo: 'Sandbox (testes)' }], ajuda: 'O sandbox tem conta e token próprios, em sandbox.melhorenvio.com.br.' },
      { chave: 'token', rotulo: 'Token', tipo: 'segredo', obrigatorio: true, secreto: true, ajuda: 'Melhor Envio › Integrações › Permissões de acesso › Gerar novo token. Marque ao menos "shipping-calculate" (cotação).' },
      { chave: 'cepOrigem', rotulo: 'CEP de origem (de onde sai o pacote)', tipo: 'texto', obrigatorio: false, secreto: false, ajuda: 'Usado como padrão na cotação. Só números.' },
    ],
  },
  { id: 'correios', tipo: 'CORREIOS', nome: 'Correios', autenticacao: 'Token do contrato (API Correios / CWS)', disponibilidade: 'BLOQUEIO_EXTERNO', campos: [], pendencia: 'Exige contrato comercial com os Correios e código de acesso gerado no portal CWS. Sem contrato, cote PAC e SEDEX pelo card Melhor Envio.' },
  { id: 'jadlog', tipo: 'JADLOG', nome: 'Jadlog', autenticacao: 'Token do contrato', disponibilidade: 'BLOQUEIO_EXTERNO', campos: [], pendencia: 'Exige contrato com a Jadlog para liberar o token da API. Sem contrato, cote Jadlog pelo card Melhor Envio.' },
  { id: 'open-banking', tipo: 'OPEN_BANKING', nome: 'Bancos Open Banking', autenticacao: 'Consentimento via agregador autorizado', disponibilidade: 'BLOQUEIO_EXTERNO', campos: [], pendencia: 'Exige contrato do NEXUS OS com um agregador autorizado pelo Banco Central (ex.: Pluggy, Belvo). O NEXUS OS nunca pede senha bancária. Enquanto isso, importe o extrato do banco (OFX ou CSV) no Fluxo de Caixa.' },
  { id: 'ahgora', tipo: 'AHGORA', nome: 'Ahgora', autenticacao: 'Token de integração liberado pela Ahgora', disponibilidade: 'BLOQUEIO_EXTERNO', campos: [], pendencia: 'Exige contrato com a Ahgora para liberar o acesso à API. Hoje o NEXUS lê as batidas direto do relógio Control iD (RH › Ponto).' },
  { id: 'pontotel', tipo: 'PONTOTEL', nome: 'Pontotel', autenticacao: 'Token de integração liberado pela Pontotel', disponibilidade: 'BLOQUEIO_EXTERNO', campos: [], pendencia: 'Exige contrato com a Pontotel para liberar o acesso à API. Hoje o NEXUS lê as batidas direto do relógio Control iD (RH › Ponto).' },
  { id: 'solides', tipo: 'SOLIDES', nome: 'Sólides', autenticacao: 'Token de integração liberado pela Sólides', disponibilidade: 'BLOQUEIO_EXTERNO', campos: [], pendencia: 'Exige contrato com a Sólides para liberar o acesso à API. Hoje o NEXUS lê as batidas direto do relógio Control iD (RH › Ponto).' },
];

export function provedorPorId(id: string): DefinicaoProvedor | undefined {
  return PROVEDORES.find((p) => p.id === id);
}

/** Visão pública do catálogo (sem nada sensível — só metadados dos campos). */
export function catalogoPublico() {
  return PROVEDORES.map(({ id, nome, autenticacao, disponibilidade, campos, pendencia, documentacao }) => ({ id, nome, autenticacao, disponibilidade, campos, pendencia: pendencia ?? null, documentacao: documentacao ?? null }));
}
