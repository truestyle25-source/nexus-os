# Master Stress Lab: rodada final (Fase 10)

Data: 22/12/2026. Versão testada: main `a70cb4d` (Fases 1 a 9 no ar). Autorização: Samuel, 22/12 03:10Z.
Ambiente: laboratório local (Postgres 16 e backend real, papel `nexus_app` com RLS), 5 empresas fictícias, nenhum dado
real, nada feito em produção. Comparação com a auditoria de 16/12/2026 (commit `5d8bbf1`).

## 1. Resultado em uma frase

Dos 43 itens da auditoria de 16/12, **11 estavam reprovados e 6 aprovados com ressalva. Agora 37 estão aprovados,
4 aprovados com ressalva e 2 continuam bloqueados por dependência externa** (chaves, certificado A1 e CNPJ). Não
restou nenhum reprovado.

| Situação | 16/12 | 22/12 |
|---|---|---|
| Aprovado | 23 | **37** |
| Aprovado com ressalva | 6 | **4** |
| Reprovado | 11 | **0** |
| Bloqueado por dependência externa | 2 | 2 |
| Não testado | 1 | 0 |

## 2. O que foi rodado nesta fase

| Bloco | Comando | Resultado |
|---|---|---|
| Preparação | `prisma migrate deploy` no modelo do laboratório | O modelo tinha 111 de 113 migrações; recebeu as 2 que faltavam (férias e RLS otimizado). Laboratório recriado do zero |
| Dia 01 sozinho | `LAB_ATE_DIA=1 node servidor.mjs` + `scripts/conferir-dia01.mjs` | 571 operações, 0 erro, **55/55 conferências** |
| Mês completo (30 dias, 5 empresas) | `node servidor.mjs` do zero + `scripts/conferir-caixas.mjs` | 5.817 operações, **0 erro de servidor**, **3.086/3.086 conferências** (caixa, vendas = financeiro, estoque = inicial + comprado − vendido) |
| Provas dos achados | `bloco-e/prova-devolucao`, `prova-datas`, `prova-compra-kg`, `fase10/prova-saida-esquecida` | 5/5, 5/5, 3/3, 5/5 |
| Isolamento | `bloco-e/isolamento.mjs`, `fase4/rodar-tudo.sh` (+ filiais e gerente de filial) | 582/582 barrados; RLS direto no banco 27/27; varredura de todas as rotas sem vazamento; referências cruzadas 189/189 e 145 ligações sem cruzamento; filiais 174/174; gerente de filial 110/110 |
| Carga | `bloco-e/carga.mjs 10,25,50,100,250` | 0 erro em todos os níveis (tabela 4) |
| Resiliência | `fase8/c1-quedas.mjs banco`, `... backend`, `fase8/c3-falhas.mjs` | 0 venda duplicada, 0 venda pela metade, estoque exato; 6/6 cenários de falha |
| Backup e restauração | `backend/scripts/backup-producao.sh` contra o laboratório | 197 tabelas, 311 chaves, 113 migrações, 111.706 linhas, **0 tabela divergente**, RLS restaurado (196 tabelas, 203 políticas) e prova de isolamento: 0 linha de outra empresa, 0 sem contexto |
| Observabilidade | `fase9/verificar.mjs` | 19/19 |
| Suíte do servidor (com cobertura) | `c8 tsx --test` (papel `nexus_app`) | 1.017 testes: 975 ok, 41 pulados, **1 falha antiga** (`assinatura.test.ts`, precisa da InfinitePay real; o job do servidor no CI fica verde). Cobertura **84,2%** |
| Suíte das telas | `npm test` (frontend) | **125/125** |
| Lint | `eslint` | 0 erro (98 avisos no servidor, 375 nas telas) |
| Dependências | `npm audit` | Telas: 0. Servidor: 3 moderadas (seção 6) |

Evidências: `stress-lab/fase10/resultados/` (JSON e logs de cada rodada).

## 3. Matriz final (43 itens)

| Área | Item | 16/12 | 22/12 | Evidência de agora |
|---|---|---|---|---|
| Código | Typecheck e build | Aprovado | **Aprovado** | `tsc` limpo nos dois; CI 6/6 no PR 137 |
| Código | Lint (ESLint) | Reprovado (não existia) | **Aprovado com ressalva** | Existe e roda no CI; 0 erro, avisos a reduzir (Fase 3) |
| Código | Testes do servidor com RLS | Aprovado (913) | **Aprovado** | 1.017 testes; só a falha antiga que depende da InfinitePay real |
| Código | Testes das telas | Aprovado (108) | **Aprovado** | 125/125 |
| Código | Dependências | Com ressalva | **Aprovado com ressalva** | postcss alto resolvido (Fase 3); restam 3 moderadas no servidor |
| Código | Erros engolidos | Com ressalva (82) | **Aprovado** | 4 restantes, todos de propósito (tocar áudio, fechar porta da impressora, enviar o próprio relato de erro) |
| Segurança | Rotas sem login | Aprovado | **Aprovado** | Varredura da Fase 4 em todas as rotas |
| Segurança | RLS em todas as tabelas | Aprovado | **Aprovado** | 196 tabelas, 0 com `empresaId` sem RLS |
| Segurança | Isolamento entre empresas (API) | Aprovado | **Aprovado** | 582/582 + varredura + referências cruzadas |
| Segurança | Isolamento entre filiais | Aprovado | **Aprovado** | 174/174; gerente de filial 110/110 |
| Segurança | Permissões do caixa | Aprovado | **Aprovado** | Telas só mostram o que o cargo pode (Fase 5) |
| Cadastro | Abertura das 5 empresas | Aprovado | **Aprovado** | 571 operações, 55/55 |
| Caixas | Abrir, vender, sangria, suprimento, fechar | Aprovado | **Aprovado** | 3.086/3.086 |
| Caixas | Concorrência e últimas unidades | Aprovado | **Aprovado** | 777 vendas recusadas por estoque zerado, nenhum estoque negativo; 20 envios iguais = 1 venda |
| Caixas | Venda repetida (idempotência) | Aprovado | **Aprovado** | Quedas do banco e do servidor: 0 chave com duas vendas |
| Caixas | Divergência de fechamento | Aprovado | **Aprovado** | 10 fechamentos simultâneos = 1 aceito; queda no meio do fechamento sempre coerente |
| Vendas | Devolução de itens | **Reprovado** (só roupas) | **Aprovado** | 5 ramos: devolução 201, estoque volta, vale-troca, devolver a mais recusado |
| Vendas | Vendas = Financeiro | Aprovado | **Aprovado** | Conferência dos 30 dias |
| Estoque | Inicial + comprado − vendido | Aprovado | **Aprovado** | Conferência dos 30 dias |
| Compras | Pedido até conta a pagar | Aprovado | **Aprovado** | Dia 08 do mês |
| Compras | Compra por KG em empresa nova | **Reprovado** | **Aprovado** | 3/3 com HTTP 200 e unidade KG |
| Compras | Botão Duplicar | **Reprovado** | **Aprovado** | O app não manda mais `Content-Type` sem corpo (teste `api-content-type`; prova no navegador na Fase 1) |
| Financeiro | Lançar, pagar, estornar | Aprovado | **Aprovado** | Mês completo |
| Financeiro | Data 31/02 | **Reprovado** | **Aprovado** | 5/5 recusam 31/02, aceitam 28/02 |
| Financeiro | DRE, Dashboard, Fluxo | Aprovado | **Aprovado** | Mês completo |
| RH | Ponto (atraso, extra, duplicada, justificativa) | Aprovado | **Aprovado** | Atraso 40 min, extra 120 min, 5/5 |
| RH | Faltas automáticas | **Reprovado (crítico)** | **Aprovado** | Desligadas por padrão (decisão de 17/12); ligadas, respeitam férias, escala, suspensão e afastamento. "Quem está de férias não pode ganhar falta" 4/4 |
| RH | Férias | **Reprovado** | **Aprovado** | Status FÉRIAS 4/4; pedido, aprovação e recusa implementados (Fase 1) |
| RH | Suspensão | **Reprovado** | **Aprovado com ressalva** | Ponto recusado na suspensão (409). Não existe status "suspenso" no cadastro (exigiria migração) |
| RH | Saída esquecida | **Reprovado** | **Aprovado** | 5/5 marcados "Saída não registrada", sem virar falta |
| RH | Advertência, desligamento, histórico | Aprovado | **Aprovado** | Desligado bloqueado, histórico preservado |
| RH | Folha do mês | Com ressalva | **Aprovado** | Processa sem as faltas falsas do C-04 |
| Telas | Robô (38 telas, 4 perfis) | Com ressalva | **Aprovado** | Robô repetido na Fase 5 (403 do caixa 45→0); "Testes de tela" do CI verdes em `a70cb4d` |
| Telas | Botões de excluir | **Reprovado** (15/15) | **Aprovado** | Mesmo conserto do Duplicar |
| Telas | Telas de outro ramo e do caixa | Com ressalva | **Aprovado** | Fase 5: só aparece o que o plano e o cargo permitem |
| Estresse | Carga de 10 a 250 usuários | Com ressalva | **Aprovado** | 250 usuários: p95 2,9 s → **0,8 s**, 0 erro |
| Recuperação | Banco cai e volta | Aprovado | **Aprovado** | Pronto 49 ms depois de voltar; 1ª venda 172 ms |
| Recuperação | Monitor vê o banco fora | **Reprovado** | **Aprovado** | UptimeRobot em `/health/ready` (503 sem banco) + monitor interno de 5 min |
| Recuperação | Reinício do servidor | Aprovado | **Aprovado** | Pronto 828 ms, 1ª venda 1,3 s, sessões mantidas |
| Recuperação | Backup e restauração | Aprovado | **Aprovado com ressalva** | Restauração conferida com RLS; 2 backups por dia. Ressalva: o arquivo fica só no GitHub (30 dias) |
| Integrações | Cobrança Asaas | Bloqueado | **Bloqueado por dependência** | Só sandbox da plataforma; produção depende de CNPJ |
| Integrações | NFC-e/NF-e, maquininha, PIX dinâmico | Bloqueado | **Bloqueado por dependência** | Certificado A1, CNPJ e credenciais |
| IA | IA NEXUS | Não testado | **Aprovado** | Gemini homologado em produção (Fase 7) |

## 4. Carga: antes e depois (mesmo roteiro, mesma máquina)

| Usuários | Req/s 16/12 | Req/s 22/12 | p95 16/12 | p95 22/12 | Erros |
|---|---|---|---|---|---|
| 10 | 204 | 420 | 97 ms | 40 ms | 0 |
| 25 | 206 | 478 | 224 ms | 78 ms | 0 |
| 50 | 192 | 460 | 487 ms | 170 ms | 0 |
| 100 | 188 | 478 | 1.029 ms | 330 ms | 0 |
| 250 | 171 | 491 | 2.933 ms | 789 ms | 0 |

O servidor atende cerca de 2,6 vezes mais requisições por segundo e responde 3,7 vezes mais rápido com 250 usuários
(Fase 6: consultas menores e RLS lido uma vez por consulta).

## 5. As 957 "recusas" do mês completo

O roteiro do laboratório marca como "reprovada" toda resposta diferente da que ele esperava. Todas foram conferidas:

| Quantidade | O que é | Leitura |
|---|---|---|
| 777 | Venda recusada por estoque zerado | Certo: o NEXUS não deixa vender sem estoque (nenhum saldo negativo) |
| 151 | Operador desligado no Dia 05 tentando operar | Certo: acesso bloqueado |
| 15 | Excluir departamento, cargo e categoria "como o app fazia" | Roteiro antigo: manda `Content-Type` sem corpo, o que o app não faz mais desde a Fase 1 |
| 5 | Devolução feita pelo operador de caixa | Certo: devolução exige supervisor ou gerente |
| 5 | "Faltas marcadas no fechamento" (esperava 13) | Comportamento novo decidido em 17/12: não há falta só por falta de batida |
| 4 | Saída esquecida no roteiro do Dia 05 | O roteiro fecha o próprio dia (`data` = dia ainda aberto). Com a data certa, 5/5 (prova separada) |

Em 16/12 eram 1.091, com 15 do C-08, 9 do D-01 e 5 do C-02 que hoje não existem mais.

## 6. Ressalvas e pendências

**Ressalvas técnicas (não bloqueiam o uso):**
1. Lint: 473 avisos (nenhum erro). Reduzir aos poucos.
2. Servidor com 3 dependências de risco moderado: `semver` (vem do Fastify e do sharp; só lê versões internas, não texto do usuário) e `uuid` antigo dentro do `exceljs` (o problema só existe ao passar um buffer, o que o NEXUS não faz). Atualizar quando o `exceljs` publicar versão nova.
3. Depois de uma queda, a venda que estava no meio fica até 15 minutos "em processamento" antes de o caixa conseguir reenviar (proposta P-1 da Fase 8). Nenhuma venda se perde nem duplica.
4. Suspensão sem status próprio no cadastro.
5. Teste `assinatura.test.ts` depende da InfinitePay real: falha fora do CI.

**Dependem do dono:**
- Guardar o backup fora do GitHub (Supabase Storage grátis ou Cloudflare R2): pendência registrada em 22/12.
- Conferir o plano do Supabase (Database › Backups).
- Conferir `ALERTA_ERRO_EMAIL` no Render e o último deploy "Live".
- CNPJ e certificado A1 para nota fiscal, Asaas de produção e maquininha.
- Primeiro teste mensal de restauração agendado para 03/01.

## 7. O que não foi refeito nesta rodada (e por quê)

- **Robô completo das 38 telas:** cerca de 2 horas de navegador. Foi repetido na Fase 5, depois dos consertos de tela, e os testes de tela do CI (venda, mesa, troca, nota e todas as telas) passaram na versão `a70cb4d`.
- **Integrações reais (Asaas, Focus, maquininha):** sem chaves no laboratório, como em 16/12.

## 8. Status

**APROVADO COM RESSALVAS.** Nenhum item reprovado. As ressalvas estão na seção 6 e nenhuma impede a operação.
