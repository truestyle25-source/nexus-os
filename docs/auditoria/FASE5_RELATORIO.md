# Fase 5 — Botões, permissões por cargo e telas por ramo (C-09 e C-10)

Data: 17/12/2026. Base: `main` 7dee45f (Gerente de filial no ar). Tudo no laboratório local
(Postgres + servidor em 127.0.0.1, dados fictícios das 5 empresas do Stress Lab). Nada em produção.

## Resultado: APROVADO COM RESSALVAS

- Caixa (perfil C-10), depois das correções: **recusas do servidor 45 → 0** e **falhas ao abrir telas 54 → 0**,
  sem perder nenhum botão que o caixa pode usar (funcionais 253 → 290: as telas que antes quebravam agora abrem limpas).
- Gerente de filial (cargo novo da Fase 4), depois: **recusas 50 → 0** e **falhas ao abrir telas 46 → 0**.
- C-09: tela de outro ramo aberta pelo endereço mostra "Tela fora do seu plano" (antes abria e o servidor recusava tudo).
- 2.958 cliques antes e 3.073 depois, classificados um a um (5 perfis; planilhas em `stress-lab/fase5/classificacao-*.csv`).
- Ressalvas: (1) 44 a 47 botões que o robô não alcançou (a tela ainda carregava quando ele foi clicar; ver "Como ler");
  (2) uma mudança visual que precisa do seu ok (Alertas, item "Para o dono decidir");
  (3) "Modo Voz" e "Ir para o pagamento" dependem de serviço externo que o laboratório não tem.

## A. O que foi encontrado

### Os números da auditoria (955 cliques de 16/12, refeitos hoje com 5 perfis e 2.958 cliques)
O robô de 16/12 só media se o tamanho da página mudava. Hoje cada clique "sem efeito" foi conferido de novo, lendo o
texto da tela, janelas de confirmação e downloads (`stress-lab/fase5/verificar.cjs`). Resultado por categoria
(código atual = antes das correções):

| Categoria | Caixa (Supermercado) | Gerente de filial (Rede) | Dono (Supermercado) | Dono (Roupas) | Dono (Restaurante) | Total |
|---|---:|---:|---:|---:|---:|---:|
| Funcional | 253 | 177 | 602 | 593 | 565 | 2190 |
| Informativo | 31 | 31 | 48 | 46 | 41 | 197 |
| Desabilitado intencionalmente | 8 | 11 | 34 | 35 | 34 | 122 |
| Dependente de configuração | 0 | 12 | 21 | 16 | 14 | 63 |
| Sem implementação → corrigido | 0 | 1 | 1 | 1 | 1 | 4 |
| Com defeito (corrigido na Fase 5) | 0 | 0 | 0 | 0 | 1 | 1 |
| Bloqueado por permissão (cargo) | 35 | 40 | 0 | 0 | 0 | 75 |
| Bloqueado por permissão (ramo/plano) | 10 | 10 | 10 | 7 | 6 | 43 |
| Dependente de integração externa | 2 | 1 | 3 | 3 | 4 | 13 |
| Dado de laboratório | 0 | 0 | 0 | 0 | 1 | 1 |
| Não alcançado pelo robô | 0 | 0 | 6 | 21 | 17 | 44 |
| Não clicado (proteção do teste) | 50 | 5 | 50 | 50 | 50 | 205 |
| **Total** | 389 | 288 | 775 | 772 | 734 | 2958 |

Como ler:
- **Funcional**: o servidor respondeu ou a tela mudou. Inclui o que o robô antigo achava "sem efeito" e não era:
  Exportar/Imprimir (baixa arquivo), Anexar (abre a escolha de arquivo), "mostrar salário" (o texto muda, mas fica do
  mesmo tamanho), Bloquear fornecedor (pede confirmação; o robô recusa confirmações), atalhos "R$ 50/100/500"
  (preenchem o campo), períodos do Início, Histórico/Ver da compra.
- **Informativo**: aba ou filtro que já estava selecionado, ou filtro sem dados diferentes no laboratório.
- **Desabilitado intencionalmente**: espera preencher ou escolher algo (ex.: "Enviar chamado" sem texto;
  Crédito/Débito "não configurado" no PDV sem maquininha).
- **Dependente de configuração**: categorias do PDV com o **caixa fechado** (o PDV só lista produtos com o caixa
  aberto, e a tela já avisa "Caixa fechado — abra o caixa").
- **Bloqueado por permissão (cargo)**: o cargo não pode e o botão aparecia (C-10). Eram do caixa e do gerente de filial.
- **Bloqueado por permissão (ramo/plano)**: aba/tela de outro ramo (C-09).
- **Dependente de integração externa**: Modo Voz (serviço de voz sem internet no laboratório), "Sincronizar ControlID"
  (relógio de ponto não existe no laboratório, 502), "Ir para o pagamento" da assinatura (cobrança não ligada, 503 com aviso).
- **Dado de laboratório**: "Pausar" um envio do Painel do dono criado pela Fase 4 com valores fictícios inválidos;
  o servidor recusou certo (400).
- **Não alcançado pelo robô**: botões de ícone no RH e 3 do Início em 2 empresas: ao reabrir a tela para clicar, ela
  ainda carregava e o botão não estava no lugar. Não é defeito da tela (os mesmos botões funcionaram no Supermercado).
- **Não clicado (proteção do teste)**: Excluir, Arquivar, Sair, Limpar etc. (48 dos 50 do caixa são "Arquivar" na lista
  de clientes). Não se clica para não apagar dados.

### C-10 — perfil caixa: o que aparecia e o servidor recusava
| Tela | O que acontecia | Exigência no servidor |
|---|---|---|
| Início | pedia Fluxo, DRE, ROI e RH; 4 cartões "Sem permissão" + caixa vermelha "Painéis sem carregar" | financeiro:visualizar, rh:visualizar |
| Telas sem acesso (Vendas, Compras, Financeiro, RH, Radar...) abertas pelo endereço | a tela começava a carregar e disparava chamadas antes de mostrar "Sem acesso" (54 recusas) | a do menu |
| Ponto | pedia a lista de funcionários e os relógios | rh:visualizar |
| Alertas | Executar automação, Verificar compras paradas, Nova regra, Resolver, Dispensar, Reabrir; lista de regras | automacao:criar / automacao:visualizar / alertas:editar |
| Configurações | pedia empresa, usuários, integrações e chaves de API ao abrir | empresa/usuarios/integracoes/api_publica:visualizar |
| Estoque | aba Curva ABC | vendas:visualizar |
| Gôndola | aba Sugestão de compra; Perdas pedia a quebra de caixa | compras:visualizar; relatorios:visualizar ou pdv:supervisor |
| Moda (loja de roupas) | Comissão, Vendedores, Crediário, Trocas (lista de vendas), curva de tamanhos | vendas:visualizar; financeiro:visualizar |
| Ajuda | pedia a lista de acessos do suporte | só o dono (Gestor) |

### C-10 — gerente de filial (mesmo problema, outras telas)
| Tela | O que acontecia | Exigência no servidor |
|---|---|---|
| Início | os mesmos 4 painéis do financeiro/RH; guia "Primeiros passos" com "Fechar guia" (403) | financeiro, rh; empresa:editar |
| Relatórios | abria no "Painel do dono" (403) e as abas Financeiro, DRE, Rentabilidade, RH e DISC davam 403 | financeiro:visualizar; rh:visualizar |
| Indicadores | pedia DRE e ROI e mostrava "Parte dos indicadores não pôde ser carregada" | financeiro:visualizar |
| Vendas | pedia a lista de usuários ao abrir | usuarios:visualizar |
| Alertas, Configurações, Ajuda, telas sem acesso | os mesmos do caixa | — |

### C-09 — telas e abas de outro ramo
- Pelo menu já sumiam; **pelo endereço** (/mesas num mercado, /moda num restaurante, /gondola numa loja de roupas)
  a tela abria inteira e cada aba dava 403 FORA_DO_PLANO.
- Compras › "Cotação de rede" aparecia em roupas e restaurante (é do varejo/mercado): 403.

### Achados novos
- **F5-01 (defeito, corrigido)**: Mesas › Garçom dava **erro 500** se um pedido do QR tivesse a lista de itens fora do
  formato. Um registro ruim derrubava o painel inteiro do garçom. O app sempre grava a lista certa; o registro ruim era
  do laboratório (Fase 4), mas o servidor não deve cair por um registro.
- **F5-02 (sem implementação, corrigido)**: Fornecedores › ANALISAR com o campo vazio não fazia nada.
- **F5-03 (corrigido)**: Gôndola num restaurante pedia a validade antes de saber o plano (403 ao abrir).
- **F5-04 (corrigido)**: NEXUS Admin (/plataforma) aberto pelo endereço por quem não é da plataforma pedia os dados de todos
  os clientes (o servidor recusava, 403). Agora mostra "Sem acesso" sem pedir nada.

## B. Arquivos alterados
- `frontend/lib/permissoes.ts` (novo): carrega as permissões do usuário uma vez (GET /auth/me) e `pode()`.
- `frontend/lib/acessoMenu.ts`: `exigePermissao()` (a tela que exige cargo espera as permissões antes de abrir).
- `frontend/app/(dashboard)/layout.tsx`: espera cargo/plano antes de abrir a tela; aviso "Tela fora do seu plano".
- `frontend/app/(dashboard)/page.tsx` (Início), `alertas/page.tsx`, `ponto/page.tsx`, `configuracoes/page.tsx`,
  `estoque/page.tsx`, `gondola/page.tsx`, `moda/page.tsx`, `compras/page.tsx`, `fornecedores/page.tsx`,
  `relatorios/page.tsx`, `indicadores/page.tsx`, `vendas/page.tsx`.
- `frontend/components/fases/mercado/Perdas.tsx`, `components/fases/moda/Reposicao.tsx`, `components/suporte/AcessoDoSuporte.tsx`,
  `components/assinatura/PrimeirosPassos.tsx`.
- `backend/src/modules/comandas/alimentacao.service.ts` (F5-01).
- Testes: `backend/tests/f5-permissoes-telas.test.ts`, `frontend/tests/permissoes-tela.test.ts` (novos).
- Laboratório: `stress-lab/robo/varrer-telas.cjs` (endereço e lista de telas configuráveis: ROBO_APP, ROBO_TELAS) e `stress-lab/fase5/` (matriz, classificador,
  conferência um a um, servidor de tokens, fotos).
- Sem migração. Sem mudança no banco. Sem mudança de permissão de ninguém.

## C. Como foi corrigido
- **Regra única**: a tela só pede ao servidor e só mostra botão/aba que o cargo pode usar. O servidor continua sendo
  quem barra (nada mudou nele); a tela só para de oferecer o que ele vai recusar.
- **Sem dar nada a ninguém**: nenhuma permissão foi criada ou ampliada. Se as permissões não carregarem (servidor fora),
  a tela não esconde nada e o servidor decide (como antes).
- **Início**: painel sem permissão não é pedido; aparece "Sem permissão" neutro (cinza) nas Fontes de dados e some
  da caixa vermelha "Painéis sem carregar" (que fica só para erro de verdade).
- **Telas que piscavam**: o menu lateral já sabia o cargo, mas a tela começava a carregar antes. Agora, nas telas que
  exigem cargo, a área da tela fica vazia por um instante até saber o cargo e então abre a tela ou "Sem acesso".
- **Outro ramo pelo endereço**: o mesmo cartão de "Sem acesso" (mesmo estilo), com o texto "Tela fora do seu plano"
  e o botão "Voltar ao início".
- **Abas**: Curva ABC, Sugestão de compra, Comissão, Vendedores, Crediário e Cotação de rede só aparecem para quem pode;
  Perdas, Reposição, Trocas e Ponto continuam, só sem pedir a parte proibida. Em Trocas, quem não consulta vendas vê o aviso
  "Seu cargo não consulta vendas... o vale-troca pode ser consultado aqui" (no lugar da mensagem de erro do servidor).
- **Ajuda › Acesso do suporte**: só o dono vê (antes o cartão sumia depois do 403; agora nem pede).
- **Relatórios**: abas do financeiro (Painel do dono, Financeiro, DRE, Rentabilidade) e do RH (RH, DISC) só para quem
  pode; sem o Painel do dono a tela abre na primeira aba liberada (Vendas).
- **Indicadores**: sem financeiro, DRE e ROI não são pedidos (os indicadores deles ficam "—", como já acontecia sem fonte).
- **Primeiros passos** (guia de implantação no Início): só para quem configura a empresa (empresa:editar).
- **F5-01**: itens do pedido do QR fora do formato contam como lista vazia; o painel abre.
- **F5-02**: ANALISAR com o campo vazio avisa "Escreva uma pergunta ou um pedido para a IA analisar".

## D. Testes (comandos e resultados reais)
| O quê | Comando | Resultado |
|---|---|---|
| Tipos (tela) | `cd frontend && npx tsc --noEmit` | sem erro |
| Testes da tela | `cd frontend && npm test` | 122 de 122 (eram 116; +6 de permissões) |
| ESLint (arquivos mexidos) | `npx eslint <arquivos>` | 0 erros; 52 avisos, os mesmos 52 do `main` |
| Build da tela | `NEXT_PUBLIC_API_URL=http://localhost:4333 npx next build` | ok |
| Testes novos do servidor | `npx tsx --test tests/f5-permissoes-telas.test.ts` | 4 de 4 |
| Suíte do servidor | `/root/lab/suite.sh` (1.002 testes) | 960 passam, 41 pulados pelo próprio teste, 1 falha: `assinatura.test` (antiga, precisa de INFINITEPAY_CHECKOUT_URL; igual no `main`) |
| Robô antes (main) | `node robo/varrer-telas.cjs <saída> SUPERMERCADO:caixa` etc. | 5 perfis, 2.958 cliques |
| Robô depois (correções) | `ROBO_APP=http://localhost:4301 node robo/varrer-telas.cjs ...` | 5 perfis, 3.073 cliques |
| Robô final nas telas mexidas por último | `ROBO_TELAS=compras,gondola,fornecedores,plataforma,relatorios,indicadores ...` (4 perfis) | 462 cliques; só 4 recusas: "Agendar" com o formulário vazio (400, validação mostrada) e "Pausar" do registro inválido do laboratório |
| Conferência um a um | `node stress-lab/fase5/verificar.cjs` | 53 botões "sem efeito" conferidos |
| Painel do garçom | GET /garcom/painel (caixa do Restaurante) | antes 500, depois 200 |

### Caixa do Supermercado, antes × depois (robô, mesmas telas)
| | Antes | Depois |
|---|---:|---:|
| Recusas do servidor ao clicar (403) | 45 | 0 |
| Falhas ao abrir telas | 54 | 0 |
| Erros 5xx | 2 (Modo Voz, sem internet) | 2 (iguais) |
| Funcionais | 253 | 290 |

Por tela, chamadas recusadas ao abrir (fotos): Início 4 → 0, Alertas 1 → 0, Configurações 4 → 0, Mesas 1 → 0.

### Todos os perfis, antes × depois (robô)
| Perfil | Recusas do servidor ao clicar (antes → depois) | Falhas ao abrir telas (antes → depois) | Erros 5xx (antes → depois) |
|---|---|---|---|
| Caixa (Supermercado) | 45 → 0 | 54 → 0 | 2 → 2 |
| Gerente de filial (Rede) | 50 → 0 | 46 → 0 | 1 → 1 |
| Dono (Supermercado) | 11 → 1 | 3 → 1 | 3 → 3 |
| Dono (Roupas) | 8 → 2 | 5 → 1 | 3 → 3 |
| Dono (Restaurante) | 8 → 3 | 2 → 2 | 5 → 4 |

O que sobrou nos donos (todos explicados, nenhum é defeito): "Agendar" envio do Painel do dono com o formulário vazio
(400 com a mensagem na tela), "Pausar" um envio inválido semeado pelo laboratório na Fase 4, e (só na 1ª rodada depois,
já corrigidos e conferidos na rodada final) "Cotação de rede" fora do mercado, Gôndola do restaurante e NEXUS Admin.
Os 5xx que sobraram são do serviço de voz e da cobrança, que não existem no laboratório.

### Classificação depois das correções
| Categoria | Caixa (Supermercado) | Gerente de filial (Rede) | Dono (Supermercado) | Dono (Roupas) | Dono (Restaurante) | Total |
|---|---:|---:|---:|---:|---:|---:|
| Funcional | 290 | 213 | 658 | 654 | 608 | 2423 |
| Informativo | 29 | 31 | 46 | 46 | 42 | 194 |
| Desabilitado intencionalmente | 8 | 11 | 34 | 35 | 34 | 122 |
| Dependente de configuração | 0 | 12 | 21 | 16 | 14 | 63 |
| Sem implementação → corrigido | 0 | 0 | 1 | 1 | 1 | 3 |
| Bloqueado por permissão (ramo/plano) | 0 | 0 | 0 | 1 | 1 | 2 |
| Dependente de integração externa | 2 | 1 | 3 | 3 | 4 | 13 |
| Dado de laboratório | 0 | 0 | 0 | 0 | 1 | 1 |
| Não alcançado pelo robô | 0 | 0 | 6 | 18 | 23 | 47 |
| Não clicado (proteção do teste) | 50 | 5 | 50 | 50 | 50 | 205 |
| **Total** | 379 | 273 | 819 | 824 | 778 | 3073 |

## E. Fotos
Em `/mnt/project-files/missao-master-2/fase5/fotos/` (laboratório, dados fictícios):
- `caixa-inicio-fontes-antes-x-depois.png`: caixa vermelha "Painéis sem carregar / Permissão negada" × fontes com "Sem permissão" neutro.
- `caixa-alertas-antes.png` × `caixa-alertas-depois.png`: sem Executar/Verificar/Nova regra/Reabrir e sem a coluna de regras.
- `caixa-configuracoes-antes/depois.png`: iguais na aparência (só deixou de pedir o que dava 403).
- `caixa-mesas-depois.png`: "Tela fora do seu plano" num mercado.
- Fotos de cada tela de cada perfil (antes e depois) ficam no laboratório (`/tmp/f5/antes|depois/*/fotos`), não no repositório.

## F. Segurança
- Servidor: **nenhuma** regra de permissão mudou; RLS e autenticação intactos. A única mudança no servidor é o painel do
  garçom não cair com um registro ruim.
- Nenhuma permissão foi dada a ninguém para passar teste; o teste novo do servidor prende o catálogo: caixa sem nenhuma
  das permissões que as telas exigem, gerente de filial sem financeiro/RH/automação/dono, dono com todas.
- Sem senhas, tokens ou dados reais. Os tokens do robô são de usuários fictícios do laboratório e não foram impressos.

## Matriz de permissões (gerada do código: `stress-lab/fase5/matriz.ts`)

### 1. Cargo × tela (menu e acesso pelo endereço)

| Tela | Caixa (Operador) | Supervisor | Financeiro/RH | Gerente de filial | Dono (Gestor) |
|---|---|---|---|---|---|
| `/` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `/ia` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `/pdv` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `/produtos` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `/estoque` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `/gondola` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `/moda` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `/mesas` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `/cozinha` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `/clientes` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `/metas` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `/ponto` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `/alertas` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `/vendas` | — | ✓ | ✓ | ✓ | ✓ |
| `/compras` | — | ✓ | ✓ | ✓ | ✓ |
| `/fornecedores` | — | ✓ | ✓ | ✓ | ✓ |
| `/chat` | — | ✓ | ✓ | ✓ | ✓ |
| `/fluxo` | — | ✓ | ✓ | ✓ | ✓ |
| `/relatorios` | — | ✓ | ✓ | ✓ | ✓ |
| `/indicadores` | — | ✓ | ✓ | ✓ | ✓ |
| `/financeiro` | — | — | ✓ | — | ✓ |
| `/dre` | — | — | ✓ | — | ✓ |
| `/rh` | — | — | ✓ | — | ✓ |
| `/radar-organizacional` | — | — | ✓ | — | ✓ |
| `/fiscal` | — | — | ✓ | ✓ | ✓ |
| `/importacao` | — | — | ✓ | — | ✓ |
| `/assinatura` | — | — | ✓ | — | ✓ |
| `/auditoria` | — | — | ✓ | — | ✓ |
| `/central-integracoes` | — | — | — | — | ✓ |
| `/plataforma` | — | — | — | — | ✓ |
| `/usuarios` | — | — | — | — | ✓ |
| `/admin` | — | — | — | — | ✓ |

Abas de Configurações por cargo:

- Caixa (Operador): nenhuma (só Preferências/Idioma)
- Supervisor: nenhuma (só Preferências/Idioma)
- Financeiro/RH: PIX / Recebimentos, Financeiro, RH
- Gerente de filial: nenhuma (só Preferências/Idioma)
- Dono (Gestor): Empresa, Usuários e Permissões, Segurança, PDV, PIX / Recebimentos, Estoque, Financeiro, RH, IA, App & API, Perfis de Acesso, Saúde e Ferramentas

### 2. Ramo × plano × módulo (o servidor recusa com FORA_DO_PLANO; a tela some do menu e, pelo endereço, mostra "Tela fora do seu plano")

| Módulo | MERCADO ESSENCIAL | MERCADO COMPLETO | MERCADO REDE | ROUPAS ESSENCIAL | ROUPAS COMPLETO | ROUPAS REDE | ALIMENTACAO ESSENCIAL | ALIMENTACAO COMPLETO | ALIMENTACAO REDE | OUTRO ESSENCIAL | OUTRO COMPLETO | OUTRO REDE |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| pdv | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| vendas | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| produtos | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| estoque | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| gondola | ✓ | ✓ | ✓ | — | — | — | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| varejo | ✓ | ✓ | ✓ | — | — | — | — | — | — | ✓ | ✓ | ✓ |
| compras | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| fornecedores | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| clientes | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| financeiro | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| fluxo | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| dre | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| fiscal | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| relatorios | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| importacao | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| alertas | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| ia | — | ✓ | ✓ | — | ✓ | ✓ | — | ✓ | ✓ | — | ✓ | ✓ |
| metas | — | ✓ | ✓ | — | ✓ | ✓ | — | ✓ | ✓ | — | ✓ | ✓ |
| indicadores | — | ✓ | ✓ | — | ✓ | ✓ | — | ✓ | ✓ | — | ✓ | ✓ |
| central-integracoes | — | ✓ | ✓ | — | ✓ | ✓ | — | ✓ | ✓ | — | ✓ | ✓ |
| rh | — | ✓ | ✓ | — | ✓ | ✓ | — | ✓ | ✓ | — | ✓ | ✓ |
| ponto | — | ✓ | ✓ | — | ✓ | ✓ | — | ✓ | ✓ | — | ✓ | ✓ |
| radar-organizacional | — | ✓ | ✓ | — | ✓ | ✓ | — | ✓ | ✓ | — | ✓ | ✓ |
| clube | — | ✓ | ✓ | — | ✓ | ✓ | — | ✓ | ✓ | — | ✓ | ✓ |
| moda | — | — | — | ✓ | ✓ | ✓ | — | — | — | — | — | — |
| mesas | — | — | — | — | — | — | ✓ | ✓ | ✓ | — | — | — |
| cozinha | — | — | — | — | — | — | ✓ | ✓ | ✓ | — | — | — |


### 3. Filial
- **Dono (Gestor)**: vê a rede inteira, mesmo com uma filial no cadastro.
- **Gerente de filial**: só a filial dele (vendas, caixas, estoque, inventário, compras, clientes e histórico, produtos,
  Início). Filial obrigatória no cadastro.
- **Caixa, estoquista e demais presos a uma filial**: Início e listas só da filial; o caixa abre/fecha só o próprio caixa.
- Isolamento entre empresas: 0 vazamento (Fase 4).

## Para o dono decidir (mudança visual, só com seu ok)
- **Alertas para quem não vê regras** (caixa) — APROVADO pelo dono 17/12 e FEITO: sem a coluna "Regras de automação", a lista ocupa a largura toda. Antes ficava na metade
  esquerda e a direita ficou vazia (foto `caixa-alertas-depois.png`). Proposta: a lista ocupar a largura toda quando a
  coluna de regras não aparece. Não fiz porque muda o desenho da tela.

## G. Status: APROVADO COM RESSALVAS
Ressalvas: botões não alcançados pelo robô (explicados acima), a decisão visual dos Alertas e os serviços externos
(voz e cobrança) que o laboratório não tem.
