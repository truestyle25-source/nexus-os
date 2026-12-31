# Backup e recuperação de desastres — NEXUS OS

Atualizado em 2026-12-25 (cópia só no Supabase). Segredos não aparecem neste documento.

## 1. Situação

| Item | Antes (auditoria de 21/11) | Agora |
|---|---|---|
| Backup automático diário | Não existia | `.github/workflows/backup.yml`, duas tentativas por dia: 06:17 e 18:17 UTC (03:17 e 15:17 em Brasília). O GitHub costuma atrasar horas (ver seção 9) |
| Onde roda | Só manual, na máquina local | GitHub Actions: fora do Render, do Supabase e da máquina local |
| Teste de restauração | Manual, eventual | **A cada backup**: restaura num Postgres descartável e confere tabela a tabela e o **RLS** (prova de isolamento com papel sem privilégios, desde a Fase 8) |
| Integridade | Não verificada | `pg_restore --list` + SHA-256 do dump |
| Criptografia | Nenhuma (arquivo em claro no OneDrive) | AES-256 (gpg simétrico) antes de sair do executor |
| Armazenamento | Disco local + OneDrive | Só S3-compatível: bucket privado no Supabase (30 dias). Nada fica no GitHub |
| Retenção | 30 dias só no script local | 30 dias no armazenamento externo |
| Alerta de falha | Nenhum | Execução vermelha = e-mail do GitHub ao dono do repositório |
| Restauração acidental na produção | **Possível**: o script restaurava em `DATABASE_URL` com `--clean` | Recusada: destino obrigatório e explícito, bloqueio de produção e do Supabase |

**Prova (21/11, contra a produção, só leitura):** dump de 360 KB, 828 objetos, restaurado num banco
descartável com **86 tabelas, 163 chaves estrangeiras e 52 migrações, 0 tabelas com contagem divergente**.
Cifrado com 57 KB; decifrado com o SHA-256 conferindo; senha errada recusada.

## 2. Como ativar (pendência sua: os segredos)

O workflow **falha de propósito** enquanto os segredos não existem, e é essa falha que gera o alerta.

1. **Gerar a senha da cifragem** e guardar no gerenciador de senhas. **Sem ela, nenhum backup pode ser aberto.**
   ```powershell
   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
   ```
2. **Cadastrar os segredos no GitHub.** Os comandos leem o valor do arquivo local sem exibi-lo. Rode-os na raiz do repositório:
   ```powershell
   (Get-Content backend\.env.seguranca.local | Select-String '^DIRECT_URL=').Line.Split('=',2)[1].Trim('"') | gh secret set BACKUP_DATABASE_URL
   ```
   ```powershell
   gh secret set BACKUP_PASSPHRASE
   ```
   O segundo comando pede o valor: cole a senha do passo 1.
3. **Armazenamento externo (recomendado):** crie um bucket **privado** e cadastre `BACKUP_S3_BUCKET`,
   `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`, `BACKUP_S3_ENDPOINT` e, para AWS, `BACKUP_S3_REGION`.
   A chave de acesso deve ter permissão **só** nesse bucket.
4. **Segunda cópia, em outro provedor:** crie um bucket privado no R2 (ou B2) com trava de exclusão de 30 dias e
   regra que apaga depois de 35. Cadastre `BACKUP2_S3_BUCKET`, `BACKUP2_S3_ACCESS_KEY_ID`, `BACKUP2_S3_SECRET_ACCESS_KEY`,
   `BACKUP2_S3_ENDPOINT` e, no B2, `BACKUP2_S3_REGION`. Sem esses segredos o workflow só avisa; com parte deles, falha.
5. Rode uma vez à mão: **Actions → Backup diário → Run workflow** e confira o resumo.

### Comparação do armazenamento externo
Preços aproximados por GB por mês, que devem ser conferidos no site de cada provedor antes de contratar.

| Opção | Custo de armazenamento | Saída (download) | Observação |
|---|---|---|---|
| **Cloudflare R2** (recomendado) | ~US$ 0,0185/GB; 10 GB grátis | Grátis | API S3; o volume atual (~325 KB por cópia cifrada) cabe com folga no gratuito |
| Backblaze B2 | ~US$ 0,007/GB; 10 GB grátis | Grátis até 3× o armazenado | O mais barato para volumes grandes |
| AWS S3 Standard | ~US$ 0,023/GB | Pago | Versionamento e Object Lock maduros |

Para todos: bucket privado, chave com escopo restrito, versionamento ligado e, se disponível, Object Lock,
para que um invasor com a chave não apague os backups.

### Por que não há cópia no GitHub
Com o repositório público, qualquer usuário logado no GitHub consegue baixar artefatos. Desde 25/12/2026 o
backup vai só para o armazenamento externo e, sem ele configurado, a execução falha. **Risco que fica:** o
bucket está no mesmo projeto Supabase do banco; se o projeto for perdido, perdem-se os dois. Recomendado
ter uma segunda cópia fora do Supabase antes do primeiro cliente.

## 3. Retenção
- **Diária**, por 30 dias, no armazenamento externo (`vars.BACKUP_RETENCAO_DIAS` muda o valor).
- Recomendado para quando houver clientes pagantes: uma cópia **mensal** guardada por 12 meses (regra de
  ciclo de vida do bucket, prefixo `mensal/`).

## 4. Restauração (`npm run backup:restaurar`)
```powershell
gpg -d -o nexus.dump nexus_AAAA-MM-DDTHH-MM-SSZ.dump.gpg
```
```powershell
npm run backup:restaurar -- nexus.dump --destino "postgresql://usuario:senha@host:5432/banco_vazio"
```
Travas do script (`backend/src/scripts/restaurar-backup.ts`, coberto em `tests/pilares-infra.test.ts`):
1. Destino **obrigatório**; `DATABASE_URL` e `DIRECT_URL` nunca são usadas como destino.
2. Recusa o mesmo banco da `DATABASE_URL`/`DIRECT_URL` e qualquer host do Supabase. Sobrescrever a produção
   exige `--sobrescrever-producao=<nome-do-banco>`, só em desastre e com autorização.
3. Valida o arquivo **antes** (`pg_restore --list`).
4. Exige destino vazio; `--limpar` só se for intencional.
5. Depois confere tabelas, FKs validadas, migrações do Prisma e contagens, e grava `<dump>.restauracao.json`.

## 5. Teste periódico de restauração
| Item | Definição |
|---|---|
| Automático | **Diário**, dentro do próprio backup (passo 3 do script). Falha = workflow vermelho |
| Automático do arquivo GUARDADO | **Mensal**, dia 3: `.github/workflows/teste-restauracao-backup.yml` baixa o backup cifrado mais recente do armazenamento S3, decifra com a senha do cofre, confere o SHA-256, restaura num Postgres descartável e compara tabelas, chaves, migrações e total de linhas com o relatório do dia. Também reprova backup com mais de 50 h. Nunca conecta na produção. Rodar à mão: Actions → Teste de restauração do backup → Run workflow |
| Manual (ensaio completo) | **Semestral** (o mensal virou automático): subir o backend apontando para o banco restaurado, fazer login e abrir 3 telas |
| Responsável | Dono da conta (hoje: o fundador) |
| Procedimento | Baixar o backup do dia → decifrar → `npm run backup:restaurar -- ... --destino <banco local>` → subir o backend apontando para ele → login e abrir 3 telas |
| Aprovação | `aprovado: true` no relatório, 0 FKs inválidas, migrações iguais às da produção e login funcionando |
| Registro | Uma linha na seção 8 deste documento: data, arquivo, resultado e tempo gasto |

## 6. Plano de recuperação (RPO e RTO)
- **RPO (perda máxima de dados):** meta de 24 horas. **Medido de 22/11 a 21/12: até 31,5 horas**, porque o GitHub
  atrasou e uma vez pulou a execução agendada. Com as duas tentativas por dia (Fase 8) o intervalo esperado fica
  abaixo de 24 h; confirmar com o histórico de execuções depois de 2 semanas.
- **RTO (tempo até voltar a funcionar): 2 a 4 horas**, que é restaurar, apontar o backend e validar. A parte técnica
  é curta (restaurar o dump de hoje leva menos de 3 min; o backend volta em segundos quando o banco volta); o
  tempo maior é humano: decidir, criar o projeto novo, trocar as variáveis no Render e conferir.
- **Quedas curtas não precisam de backup:** o banco caindo e voltando, ou o servidor reiniciando, não perde
  venda nem deixa venda pela metade (seção 9).
- Para reduzir: o Supabase Pro faz backup diário gerenciado; o add-on de PITR baixa o RPO para minutos.
  **Ainda não verificado qual plano o projeto usa**: veja a pendência na seção 7.

| Cenário | Ação |
|---|---|
| Exclusão acidental de dados | Restaurar o backup mais recente num banco **separado**, extrair só as linhas perdidas e reinserir com o `nexus_migrator`. Nunca restaurar por cima da produção |
| Corrupção de dados | Identificar desde quando (log `reqId`/Auditoria); restaurar o backup anterior em banco separado; comparar e corrigir |
| Falha do Supabase (região/projeto) | Criar um projeto novo (mesma região) → `prisma/seguranca/02_papeis.sql` → restaurar o backup → `01_rls_policies.sql` → trocar `DATABASE_URL`/`DIRECT_URL` no Render |
| Falha do Render | Redeploy do commit anterior no painel; se o serviço inteiro cair, criar outro Web Service Docker a partir do repositório (`backend/`) com as mesmas variáveis |
| Credenciais comprometidas | Trocar no Supabase as senhas de `nexus_app`, `nexus_migrator` e `postgres`; trocar o `JWT_SECRET` (desloga todo mundo), a `GEMINI_API_KEY`, a `RESEND_API_KEY` e a service role do Supabase; atualizar Render e GitHub Secrets. A `CREDENTIALS_ENCRYPTION_KEY` só pode ser trocada com o recifrador (`recifrar-credenciais.ts`) |
| Indisponibilidade total | O monitor (`monitor.yml`) alerta; seguir os cenários acima conforme a camada |

## 7. Pendências
- **Supabase: verificar o plano e os backups nativos** (painel → Database → Backups). Não presumir backup diário nem PITR.
- Segredos BACKUP_DATABASE_URL e BACKUP_PASSPHRASE: **cadastrados** (backups verdes desde 22/11).
- **Segunda cópia fora do Supabase**: hoje o único destino é o bucket do mesmo projeto do banco (seção 2).
- Teste mensal do arquivo guardado: só rodou à mão (16/12, verde). A primeira execução agendada é em 03/01.
- Opcional e recomendado: um papel `nexus_backup` só de leitura (com `BYPASSRLS`) no lugar do `nexus_migrator`
  para o backup. Exige operação administrativa no Supabase, com sua autorização.

## 8. Registro de testes de restauração
| Data | Arquivo | Resultado | Duração |
|---|---|---|---|
| 2026-11-20 | prod-antes-seguranca-20261120.dump | Aprovado (85 tabelas) | manual |
| 2026-11-20 | prod-antes-fk-20261120.dump | Aprovado | manual |
| 2026-11-21 | prod-antes-indices-20261121.dump | Aprovado (86 tabelas, 51 migrações) | manual |
| 2026-11-21 | nexus_2026-11-21T10-05-06Z.dump.gpg (script novo) | Aprovado: 86 tabelas, 163 FKs, 52 migrações, 0 divergências | 138 s |
| 2026-12-21 | Backup diário de produção (execução 50837083107) | Aprovado: 197 tabelas, 3.640 linhas, 0 divergências | 130 s |
| 2026-12-22 | Laboratório (nexus_homolog, 10 MB) com a verificação de RLS nova | Aprovado: 197 tabelas, 311 FKs, 111 migrações, 148.875 linhas, 196 tabelas com RLS, 203 políticas, 0 linha de outra empresa visível | 17 s |
| 2026-12-22 | Laboratório, cópia com RLS desligado em Venda (teste negativo) | **Reprovado como deveria**: 6.945 linhas de outra empresa visíveis | 17 s |

## 9. Fase 8 (22/12/2026): resiliência medida no laboratório

Ambiente: laboratório local (Postgres 16, backend do commit da Fase 7), 5 empresas, 17 caixas vendendo ao mesmo
tempo. Scripts em `stress-lab/fase8/`, resultados em `stress-lab/fase8/resultados/`. Números do laboratório: não
valem como tempo do Render ou do Supabase.

| Situação | Resultado |
|---|---|
| Banco desligado 10 s com 17 caixas vendendo | Pedidos durante a queda recebem erro em até 0,3 s (sem travar); banco de volta → servidor pronto em 0,07 s e primeira venda em 0,2 s. 1.917 vendas gravadas, **0 duplicada, 0 sem itens, 0 sem receita, estoque exato** |
| Servidor morto (SIGKILL) 10 s no meio das vendas | Pronto 0,8 s depois de reiniciado; 1.749 vendas, **0 duplicada, estoque exato**; quem estava logado continuou logado |
| Erro do banco no último passo da venda | Venda inteira desfeita (0 venda, 0 estoque mexido); reenvio com a mesma chave grava 1 venda só |
| Conexão cortada após 1 a 80 ms | O servidor termina a venda; o caixa consulta pela chave (CONFIRMADA) e o reenvio devolve a mesma venda |
| Mesma venda enviada 20 vezes ao mesmo tempo | 1 venda (1 × 201, 19 × 409) |
| Erro no meio do fechamento de caixa | Caixa continua ABERTO, nada gravado; refazer fecha 1 vez; segundo fechamento recusado |
| Servidor morto 0 a 25 ms depois de pedir o fechamento | Sempre coerente: ou ABERTO sem nada gravado, ou FECHADO completo; refazer conclui sem duplicar |
| 10 fechamentos simultâneos do mesmo caixa | 1 fechamento (1 × 200, 9 × 422) |
| Webhooks repetidos | Cobertos por testes: 5 avisos simultâneos = 1 baixa (`integracoes-fase-c2`), aviso repetido não baixa 2 vezes (`f7-webhook-reenvio`), WhatsApp com wamid único, fila do Mercado Livre com dedupe |
| Falha na sincronização com marketplaces | Coberta por testes: fila e backoff do Mercado Livre (`mercadolivre-agendador`, `mercadolivre-sync`), importação das lojas com backoff até 6 h |

**Ponto conhecido (não alterado, por segurança):** uma venda que estava sendo gravada no instante exato da queda
deixa a chave "em processamento" por até 15 min (`TTL_PROCESSANDO_MS`). Nada é gravado pela metade; o PDV
reenvia sozinho com a mesma chave e ela entra depois desse prazo. Encurtar o prazo exigiria mudar a forma como a
chave é retomada e foi deixado como proposta.

**Defeito corrigido (F8-01):** o PDV desistia da venda depois de 5 falhas passageiras (cerca de 30 s de queda) e a
marcava como DIVERGENCIA, sem novo envio nem tela para resolver. Agora só recusa definitiva (4xx) diverge; falha
passageira continua na fila com a mesma chave.
