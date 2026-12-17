# Fase 4 (complemento) — Gerente de filial e histórico por filial

Data: 17/12/2026. Base: `main` 3458e5d (Fase 4 no ar). Laboratório local (nunca produção).

## Decisões do dono (17/12, 10:48 BRT-3)
1. **O gerente de filial vê só a filial dele.**
2. **Sim, limitar o histórico de cliente e de produto à filial do usuário.**

## O que mudou
### 1. Novo cargo "Gerente de filial" (`GERENTE`)
- Por que um cargo novo e não mudar o Gestor: o cadastro inicial cria o dono como **Gestor com filial** (a primeira loja).
  Se "Gestor com filial" passasse a ver só a filial, o dono de toda empresa com 2+ lojas perderia a visão da rede.
- O gerente de filial faz tudo o que o Gestor faz **na operação** (PDV, vendas, estoque, compras, clientes, produtos,
  relatórios, caixas, metas, descontos de gerente), **mas só na filial dele**, mesmo tendo "administrar"
  (`lib/escopo-filial.ts` → `cargoPresoAFilial`).
- Fica de fora o que é da empresa inteira e ainda não se separa por filial: dados da empresa e filiais, usuários e acessos,
  assinatura, integrações, API pública, automações, importação, auditoria, financeiro, DRE, ROI e RH (salários).
  No ponto, só as próprias batidas. (Escolha minha, pode mudar: ver "Pontos para o dono".)
- A filial é obrigatória: cadastrar gerente sem filial, trocar para gerente quem não tem filial ou tirar a filial
  de um gerente dá 422 com mensagem.
- Caixas e Turnos (fluxo): o gerente vê e decide só os caixas da filial; não pode mudar o limite do gestor (403).
- Tela: a opção "Gerente de filial" aparece nos seletores de cargo (Configurações › Usuários e no RH, só exibição),
  com tradução em inglês e espanhol. Nenhuma outra mudança de tela.

### 2. Histórico por filial
- **Cliente:** ficha (`/clientes/:id`) e lista (`/clientes`): histórico de compras, total comprado, frequência,
  ticket médio e última compra contam só a filial de quem está preso a uma. O cadastro do cliente continua da empresa.
- **Produto:** movimentações (`/produtos/:id/movimentacoes` e exportar) só da filial. O saldo de cada filial continua
  visível na ficha (serve para pedir transferência).

### Achados novos, corrigidos junto
- **F4-02 — Painel do início somava a rede:** qualquer usuário preso a uma filial (operador de caixa, estoquista) via
  faturamento do mês, vendas de hoje, usuários e o gráfico da empresa inteira. Agora vê só a filial dele.
- **F4-03 — Inventário em qualquer filial:** quem tinha permissão de inventário abria, contava e fechava folha de outra
  filial, e via na lista as folhas de todas. Agora: abrir/grupos de outra filial = 403; abrir, contar e fechar folha de
  outra filial = 404; a lista traz só a filial. (A rodada C8 da Fase 4 não pegou porque o estoquista testado não tinha
  permissão de criar inventário; o gerente tem e pegou.)

## Provas
### Laboratório (Nexus Rede Comercial, gerente_filial2 = Filial Norte) — `stress-lab/fase4/gerente-filial.mjs`
**111 de 111 aprovados** (antes da correção do inventário: 1 reprovado, "abrir inventário em outra filial" = 200).
| Grupo | Verificações | Exemplo |
|---|---|---|
| G1 cargo e regras | 4 | sem filial → 422; tirar filial → 422; banco grava GERENTE + Norte |
| G2 consultas/operações em outra filial | 76 | as 27 telas de lista, abrir por id, vender/abrir caixa/estoque/compra/inventário em outra filial: tudo negado ou sem dado de outra filial |
| G3 opera na própria filial | 8 | entrada e saída de estoque na Norte (saldo 280→281→280), telas abrem |
| G4 empresa inteira fechada | 7 | financeiro, DRE, RH, usuários, auditoria = 403; não se promove a Gestor |
| G5 painel do início | 5 | gerente: R$ 6.484,51 = banco Norte; dono (Gestor com filial): R$ 21.702,87 = banco rede; caixa da Sul: R$ 7.146,04 = banco Sul |
| G6 históricos | 10 | cliente comprou 1× na Norte e 2× na Sul: gerente vê só a Norte (R$ 10,99, 1 compra); Gestor vê as duas; movimentos do produto: 126 = banco Norte |
No fim o cargo volta para Gestor (laboratório como estava).

### Rodada da Fase 4 depois da mudança — `filiais.mjs`: **168/168 aprovados** (C7–C10, inclui as checagens novas de inventário).

### Teste automático — `backend/tests/f4-gerente-filial.test.ts`
Empresa própria com 2 filiais: cargo sem módulos da empresa; gerente precisa de filial (422); painel, cliente, produto e
inventário só da filial A; Gestor com filial vê A + B. Falha sem a correção e passa com ela.

### Suíte completa
- Servidor: **998 testes: 956 passam, 41 pulados, 1 falha** (`assinatura.test.ts`, a mesma de sempre: precisa de
  `INFINITEPAY_CHECKOUT_URL`). TypeScript e ESLint sem erro.
- App: TypeScript ok, 116/116 testes, build ok.
- Foto: `project-files/missao-master-2/gerente-filial/cargo-gerente-de-filial.png` (lista de cargos aberta só para a foto).

## Pontos para o dono
1. O gerente de filial **não** vê Financeiro, DRE e RH porque esses módulos ainda são da empresa inteira (mostrariam as
   outras lojas e salários). Separar financeiro/RH por filial é trabalho maior; posso fazer depois se quiser.
2. Em Caixas e Turnos, o formulário "Limite do gestor" ainda aparece para o gerente, mas salvar é recusado (403).
   Esconder exige mexer na tela: só com seu ok.
3. IA NEXUS e busca rápida do topo ainda respondem com dados da empresa; cotações (Mercado) seguem da empresa.
4. Sem migração (o cargo é texto). Nada muda para quem já existe: ninguém vira gerente sozinho; o dono escolhe o cargo
   em Configurações › Usuários e Permissões.
