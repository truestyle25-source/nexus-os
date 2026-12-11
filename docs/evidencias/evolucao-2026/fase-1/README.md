# Fase 1 — Base comum, testes e segurança (11/12/2026)

Base: `main` a89c807. Branch: `claude/project-thread-keldcp`.

## O que foi feito

| Item | Resultado | Teste |
|---|---|---|
| 1.1 Testes de tela no CI | Job novo **"Testes de tela (venda, mesa, troca, nota e todas as telas)"** em `.github/workflows/ci.yml`: sobe Postgres vazio, backend e frontend de verdade e roda `frontend/tests/e2e-ci` (Playwright). Falhou = PR vermelho (entra na proteção da `main` em `docs/protecao-main.json`). | 8 de 8 ([resultado](resultado-testes-de-tela.txt)) |
| 1.1 Fluxos cobertos | Venda no PDV do mercado (estoque 50 → 49), mesa com pedido na cozinha e conta com 10% paga no caixa, troca de roupa com devolução em dinheiro (estoque volta), **NFC-e automática** com chave e QR no cupom, e **todas as telas do menu** dos 3 ramos sem tela de erro, sem 5xx e sem erro de JavaScript. Mais o teste da tela de login que já existia. | idem |
| 1.1 Defeito real achado | O teste da mesa achou: **a conta da mesa chegava ao caixa sem os itens** quando o catálogo do PDV ainda não tinha terminado de baixar (caixa recém-aberto ou aparelho novo). Corrigido em `frontend/app/(dashboard)/pdv/page.tsx`: o PDV baixa o catálogo antes de montar a conta. | `02-mesa-alimentacao` |
| 1.1 Teste instável do desconto | `backend/tests/pdv-fase2-venda.test.ts` escolhia o usuário sem ordem fixa e não desligava as permissões `desconto_supervisor`/`desconto_gerente`. Agora usa ordem fixa e a lista vem da própria tabela de alçadas. | suíte backend |
| 1.2 Homologação | `NEXUS_AMBIENTE=homologacao` trava no servidor: nenhuma integração em produção, nota sempre em homologação, cobrança sempre sandbox, `/health` diz o ambiente. Blueprint `infra/homologacao/render.yaml`, workflows **Migrar homologação** (para se o banco for o de produção) e **Validar homologação** (roda os testes de tela contra a homologação), guia `docs/HOMOLOGACAO.md`. Nada foi criado fora do repositório. | `ambiente-homologacao.test.ts` (4) |
| 1.3 Sessão em cookie HttpOnly | `backend/src/lib/sessao-cookie.ts`: cookie `HttpOnly`, `Secure`, `SameSite=Lax`, validade do token, logout revoga e apaga, proteção CSRF (`x-nexus-app`), compatível com `Authorization: Bearer`. **Desligado** (`SESSAO_COOKIE=0`) até a API ter o endereço `api.nexusos.app.br` (o iPhone recusa cookie de outro site). | `sessao-cookie.test.ts` (5) |

Para a nota no CI, o backend aponta a "homologação da Focus" para um servidor local
(`frontend/tests/e2e-ci/focus-homologacao-local.mjs`, variável `FOCUS_NFE_URL_HOMOLOGACAO`, aceita só fora
de produção e só `localhost`). Todo o caminho do NEXUS é o real: montagem da nota, envio, gravação e cupom.

## Prints (reais, tirados pelos próprios testes)

| Print | O que mostra |
|---|---|
| ![](1-1-mercado-venda-no-pdv.png) | Mercado: venda bipada pelo código de barras, paga em dinheiro, cupom e turno com 1 venda |
| ![](1-2-mesa-pedido-lancado.png) | Alimentação: mesa 7 com o prato lançado |
| ![](1-3-mesa-conta-no-caixa-com-10.png) | A conta da mesa no caixa: R$ 30,00 + 10% = R$ 33,00 (com a correção, os itens entram) |
| ![](1-4-roupas-troca-devolucao-em-dinheiro.png) | Roupas: troca de 1 camiseta, R$ 49,90 devolvidos em dinheiro, peça de volta ao estoque |
| ![](1-5-nota-nfce-autorizada-no-cupom.png) | NFC-e autorizada (homologação, sem valor fiscal) com chave, protocolo e QR no cupom |

## Testes

- Testes de tela: **8 passaram, 0 falharam**.
- Backend completo (local, Postgres 17 + pgvector): 860 testes, 837 ok, 22 pulados (dependem de chave externa), 1 falha
  que era do próprio teste novo (limite de cadastro por IP) e foi corrigida; rodado de novo: ok.
- Frontend: 106 testes, 0 falhas; TypeScript sem erro nos dois lados.

## Notas (código)

| | Antes | Agora | Por quê |
|---|---|---|---|
| Testes e qualidade | 8 | **9** | Fluxos de ponta a ponta no CI, bloqueando o PR; teste instável corrigido |
| Segurança | 9,5 | **9,7** | Cookie HttpOnly pronto e testado; vira 10 quando ligado |
| Operação | 7,5 | **8** | Homologação pronta em código com travas; falta criar os serviços |
| Mercado | 8,0 | **8,1** | Venda e nota cobertas por teste de tela |
| Roupas | 7,5 | **7,6** | Troca coberta por teste de tela |
| Alimentação | 7,0 | **7,2** | Defeito da conta da mesa corrigido + teste |
| Geral | 8,5 | **8,6** | |

## Depende do dono

- Aplicar a proteção da `main` com o novo check (comando em `docs/CI_CD_E_DEPLOY.md`).
- Criar Supabase/Render/Vercel de homologação (`docs/HOMOLOGACAO.md`).
- Para ligar o cookie: domínio `api.nexusos.app.br` no Render e `SESSAO_COOKIE=1`.
