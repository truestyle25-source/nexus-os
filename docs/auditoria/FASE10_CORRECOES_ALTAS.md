# Correções altas antes de liberar acessos (22/12/2026)

Base: branch `claude/project-thread-pevldx` sobre `main` a70cb4d, depois do relatório final da Fase 10.
Pedido do dono (22/12):
1. Dados bancários nas rotas de Compras: prioridade alta, corrigir antes de liberar esses acessos.
2. Escopo de filial na IA: prioridade alta, corrigir antes de liberar para gerentes de filial.

Status: **APROVADO** no laboratório. Sem migração. Sem mudança de tela.

## A. Dados bancários do fornecedor

**Achado (Fase 6, item H):** algumas rotas devolviam o cadastro inteiro do fornecedor, com PIX, banco, agência, conta e titular. Bastava ter só permissão de compras ou de ver fornecedores. A regra da ficha do fornecedor diz que esses dados só aparecem com `fornecedores.administrar`.

| Onde | Antes | Agora |
|---|---|---|
| `GET /compras` e `GET /compras/:id` | fornecedor inteiro | só identificação, contato e condições de compra (`FORNECEDOR_NA_COMPRA`) |
| `GET/POST/PUT/PATCH /fornecedores` (rotas antigas da tela de Compras) | fornecedor inteiro | dados bancários mascarados (`••••31`) para quem não tem `fornecedores.administrar`, como já faz a ficha nova |
| Automação "compras paradas" e alertas da IA | carregavam o fornecedor inteiro | só o nome |
| Busca rápida do topo (`/pesquisa-global`) | linhas inteiras de produto, cliente, funcionário (com salário), fornecedor (com banco) e venda para qualquer um com `pesquisa.visualizar` | só id e nome (venda: id e total); cada grupo exige a permissão do módulo dele; vendas seguem a filial do usuário |

A ficha da compra (`/api/v1/compras/:id/ficha`) já montava um fornecedor sem dados bancários e não mudou.

## B. Escopo de filial na IA NEXUS

**Achado (Fase 4, ponto 3 para o dono):** a IA NEXUS respondia com dados da empresa inteira. Isso valia também para o gerente de filial.

**Regra nova.** A IA usa a mesma regra dos relatórios. Fica preso à filial:
- o gerente de filial;
- quem tem filial definida e não tem `administrar` em relatórios, vendas ou PDV.

Para esse usuário:
- **Ferramentas da IA:** cada ferramenta agora declara como trata a filial.
  - As 26 ferramentas que filtram por filial usam sempre a dele. As 4 de memória e documentos não leem dados de loja. Pedir outra filial é recusado. Os saldos e totais também ficam só na filial dele, não somam as outras lojas.
  - As 8 ferramentas que só sabem responder pela empresa inteira são recusadas, com aviso. São elas: resumo financeiro, contas vencidas, fluxo de caixa, despesas por categoria, resultado (DRE), previsão de caixa, férias e ajuste de estoque mínimo.
  - Por segurança, uma ferramenta nova sem declaração já nasce recusada.
- **Detectar anomalias:** vendas e perdas mostram só a filial dele. O financeiro fica de fora.
- **Clientes inativos:** ficam de fora, porque usam o histórico da empresa inteira.
- **Alertas da IA (insights):** não aparecem, porque são calculados sobre a empresa inteira.
- **Investigações anteriores e propostas de aprovação:** ele vê e decide só as dele.
- **Instrução ao modelo:** o modelo recebe a ordem de não falar de outras filiais.
- **IA antiga:**
  - na Central de Inteligência, vendas, estoque e metas mostram só a filial dele, e o financeiro fica de fora;
  - em `/ia/perguntar`, os números de contexto são só da filial dele.

Quem vê todas as filiais (dono/gestor) continua exatamente como antes.

## C. Testes

| Teste | Código antigo | Agora |
|---|---|---|
| `tests/f10-dados-bancarios-compras.test.ts` | **falha** (`/compras` devolvia a chave PIX) | 1/1 |
| `tests/f10-ia-escopo-filial.test.ts`: vendas 100 (não 1.100), estoque 5 (não 55), compras 10 (não 510), outra filial recusada, financeiro recusado, alertas/investigações/propostas dos outros fora, Central de Inteligência só da filial | **falha** | 6/6 |
| Suíte completa do servidor | — | 1.024 testes: 982 ok, 1 falha (a antiga de assinatura, já conhecida), 41 pulados |
| TypeScript | — | 0 erro |
| ESLint dos arquivos mexidos | — | 0 erro |

## D. Para ir ao ar (precisa do seu ok)

Push, PR, CI e merge. Não há migração nem mudança de tela.
