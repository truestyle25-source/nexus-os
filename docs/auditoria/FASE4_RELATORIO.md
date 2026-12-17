# Fase 4 — Isolamento entre empresas e entre filiais (17/12/2026)

Base: main cebad8c (Fase 3 no ar). Branch `claude/project-thread-pevldx`. Sem migração, sem mudança de tela.
Tudo rodou no laboratório local (5 empresas fictícias, 30 dias simulados), com o servidor real ligado ao banco
pelo mesmo papel de produção (`nexus_app`, sem superusuário e sem passar por cima do RLS). Nada em produção.

## Resultado
| # | Cenário | Tentativas | Resultado |
|---|---|---|---|
| C1 | Ler pelo id um registro de outra empresa, em **todas as rotas da API com id** | 370 | 370 barradas |
| C2 | Alterar/apagar pelo id um registro de outra empresa (todas as rotas que alteram) + "impressão digital" das outras 4 empresas antes/depois | 1.015 | 0 alteração; dados das outras empresas idênticos (178 tabelas) |
| C3 | Listas e relatórios (todas as rotas de consulta) pedindo filial/empresa/cliente/produto de outra empresa no filtro e em 4 cabeçalhos | 1.095 | 0 dado de outra empresa |
| C4 | Criar registro mandando `empresaId` de outra empresa no corpo (8 cadastros) | 40 | 0 gravado na outra empresa |
| C5 | Ligar registro da minha empresa a um da outra (venda com produto/cliente de fora, compra com fornecedor de fora, estoque, transferência, RH, kit, adicionais, crediário…) + conferência no banco de **todas** as ligações entre tabelas | 151 + 145 ligações | todas recusadas; 0 ligação cruzada no banco |
| C6 | O banco sozinho (RLS): com a empresa A no contexto, ler/alterar/apagar/inserir dados das outras | 27 | 0 linha de fora visível; 0 alterada/apagada; inserção recusada pelo RLS; sem contexto = 0 linha |
| C7 | Usuário preso a uma filial (caixa do Norte, estoquista do Sul) consulta outra filial (27 telas/relatórios + 7 aberturas por id) | 122 | **falhou em Compras** → corrigido (F4-01) → 122 ok |
| C8 | Usuário preso a uma filial opera em outra (abrir caixa, vender, estoque, inventário, compra, receber, cancelar, devolver) | 22 | **falhou em Compras** → corrigido → 22 ok |
| C9 | Transferência Norte→Sul por quem pode | 11 | envio tira da origem, só o destino recebe, receber 2× recusado, só a origem cancela, total da rede conservado (372→372) |
| C10 | "Dia 25": 3 filiais vendendo ao mesmo tempo (36 vendas), 3 transferências e consultas juntas | 13 | 0 erro; cada venda na filial certa; estoque de 4 produtos × 3 filiais bate; relatório por filial = banco (36/36/36) |

Rotas fora da varredura (C1–C3), de propósito: login/cadastro, webhooks, páginas públicas por token, integrações que
chamariam serviços de terceiros (Mercado Livre, Shopee, iFood, WhatsApp, Asaas, Mercado Pago) e IA/voz.
85 rotas com parâmetro que não é id de registro (mês, ramo, provedor) contam como "não se aplica": agem só na própria empresa.
Tabelas que não tinham nenhum registro no laboratório receberam 1 registro mínimo (id começando com `f4seed`) para que
**toda** rota com id fosse atacada com um id real de outra empresa.

## F4-01 — Compras ignoravam a filial do usuário (corrigido)
- **Achado (C7/C8):** o estoquista preso à Filial Sul (com `compras:visualizar/criar/editar`, sem `compras:administrar`)
  via na lista os pedidos de compra das outras filiais, abria a ficha e o PDF de um pedido do Norte e **criava pedido
  de compra para o Norte**. PDV, vendas, estoque e relatórios já respeitavam a filial; Compras não tinha a regra.
  Era só dentro da mesma empresa (nunca entre empresas).
- **Correção:** a mesma regra das outras áreas (`src/modules/compras/escopo-compras.ts`):
  usuário com filial e sem `compras:administrar` vê e opera só os pedidos da sua filial; quem não tem filial ou tem
  `compras:administrar` continua vendo todas. Vale para as telas novas (`/api/v1/compras…`: painel, listas,
  recebimentos, notas, histórico, ficha, PDF, envio, ações, recebimento, notas fiscais, anexos, duplicar, XML)
  e as antigas (`/compras…`), e o histórico de compras na ficha do fornecedor.
  Pedido de outra filial responde **404** (a mesma resposta de "não existe"); pedir outra filial no filtro ou criar
  para ela responde **403**. No painel, a lista de filiais do limitado mostra só a dele.
- **Teste:** `backend/tests/f4-compras-escopo-filial.test.ts` — falha sem a correção e passa com ela.
  Os 38 testes de compras/fornecedores/XML seguem passando.

## Observações para decidir (não mudei nada)
1. **Gerente de filial vê todas as filiais.** O cargo "Gestor" vem com `administrar` em todos os módulos, e
   `administrar` libera todas as filiais (regra antiga e proposital). Para um gerente ver só a filial dele é preciso
   um perfil sem `administrar`. Pergunta: criar um perfil pronto "Gerente de filial"?
2. **Cadastros compartilhados mostram histórico de todas as filiais:** a ficha do cliente lista compras dele em todas
   as filiais e a ficha do produto mostra movimentações de todas. Cliente e produto são da empresa, então isso pode ser
   desejado (ex.: crediário). Pergunta: limitar também esse histórico à filial do usuário?
3. **Cotações** (Mercado) são da empresa (central de compras) e não seguem a filial. Fica como está, a menos que você queira.
4. O RLS protege contra erro de código, não contra o próprio servidor: o papel `nexus_app` pode ligar o "modo sistema"
   (tarefas agendadas usam isso). É o desenho atual e está correto; só registro.
5. Consulta de PIX de outra empresa não pôde ser exercitada de ponta a ponta (o laboratório não tem provedor PIX: a rota
   responde 503 antes). Pelo código, a busca é sempre por empresa e por filial.

## Como repetir
`stress-lab/fase4/rodar-tudo.sh` (servidor do laboratório em localhost:4333). Saídas em `stress-lab/fase4/saida/`
(cópia em project-files › missao-master-2/fase4/). A trava de `lib/api.mjs` e `lib/banco.mjs` impede apontar para produção.

## Suíte completa
- Servidor (laboratório, papel `nexus_app` com RLS): **997 testes: 955 passam, 41 pulados, 1 falha** — `assinatura.test.ts`,
  a mesma de sempre (precisa de `INFINITEPAY_CHECKOUT_URL`, que o CI define e o laboratório não). O teste novo entra na conta.
- TypeScript ok; ESLint sem aviso novo; gitleaks sem vazamento. App (telas) não mudou.
- Antes da correção, a rodada dos cenários tinha 10 reprovações em Compras (C7/C8). As 4 reprovações de C10 daquela
  rodada eram do meu script (contava o dia pela data de criação e não pela data operacional, como o relatório faz);
  corrigido o script, o relatório bate com o banco.
