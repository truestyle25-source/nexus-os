# Fase 2 (11/12/2026) — Fiscal completo e Financeiro

Tudo abaixo está no servidor e coberto por testes automáticos. As telas novas (Fiscal › SPED/apuração/certificado,
Financeiro › recorrências/cartão/divergências) **aguardam o ok do Samuel** antes de entrar no layout; até lá, as
funções ficam disponíveis pela API (e os campos de configuração aparecem na Central › Focus NFe › avançadas, que já
monta os campos sozinha).

## 1. Notas que não são de venda
| O quê | Como | Rota |
|---|---|---|
| NF-e de **devolução** (entrada) | tipo 0, finalidade 4, referencia a chave da NFC-e/NF-e da venda; CFOP 5102→1202, 6102→2202, 5405→1411 | `POST /fiscal/devolucoes/:id/nfe` (e automática depois da devolução, se "emitir automático" estiver ligado e a venda tiver nota) |
| NF-e de **transferência** entre lojas com CNPJ próprio | CFOP 5152/6152 pelo custo, sem ICMS (LC 204/2023) | `POST /fiscal/transferencias/:id/nfe` (e automática ao enviar a transferência) |

Os códigos (CSOSN/CST/PIS/COFINS) dessas notas têm padrão conservador e o contador troca em Central › Focus NFe › avançadas.
Falta de dado nunca vira imposto inventado: a nota fica em "Faltam dados" dizendo o quê.

## 2. Impostos por item (todas as notas)
`backend/src/modules/fiscal/tributos.ts`
- **Regime normal**: ICMS CST 00/20/90 com alíquota do cadastro (20 com redução de base); 10/30/70 (ST) → "faltam dados" (o NEXUS não calcula ST).
- **Simples**: 102/103/300/400/500 sem destaque (a nota de hoje não muda); 101 informa o crédito; 900 com alíquota destaca.
- **PIS/COFINS**: CST 01/02 calculados pela alíquota do cadastro.
- **IBS/CBS (reforma)**: só quando ligado (Central › Focus › avançadas › "Reforma tributária"). Alíquota do produto prevalece;
  sem ela, tabela de vigência: **2026 CBS 0,9% e IBS 0,1%** (teste, compensável); 2027–2028 IBS 0,05% UF + 0,05% município e
  CBS só pelo cadastro (a alíquota de referência ainda será fixada). CST e cClassTrib do produto ou padrões da Central. Totais no grupo da nota.
- A cópia exata do que foi enviado fica em `FiscalDocumento.dadosNota` (base do SPED e da apuração, sem recalcular).

## 3. SPED
| Arquivo | Leiaute | Rota |
|---|---|---|
| EFD ICMS/IPI (por estabelecimento/IE) | 020 (2026): 0000–0200, B, C100/C170/C190, D, E100/E110/E116, G, H (inventário opcional), K, 1010, bloco 9 | `GET /fiscal/sped/icms-ipi/AAAA-MM?filialId=&inventario=1` |
| EFD-Contribuições (empresa) | 006: 0000/0110/0140, C010/C100/C170/C175, M200/M210/M600/M610, bloco 9 | `GET /fiscal/sped/contribuicoes/AAAA-MM` |
| Apuração mensal simplificada | ICMS débito × crédito, PIS/COFINS, IBS/CBS informativo e créditos das devoluções, totais por CFOP | `GET /fiscal/apuracao/AAAA-MM` |
| Histórico de gerações | hash do arquivo, linhas, pendências, quem gerou | `GET /fiscal/apuracoes` |
| Dados do SPED | contador (0100), código IBGE, perfil | `PUT /fiscal/configuracao-sped` |

- Cada registro é conferido contra o número de campos do leiaute e as contagens do bloco 9 antes de sair.
- Com pendência (falta contador, IBGE, código de receita…) a rota responde 422 com a lista; `forcar=1` baixa mesmo assim para conferir no PVA.
- Entradas vêm do XML do fornecedor (os impostos por item passam a ser guardados na importação). Notas antigas, sem a cópia fiscal, aparecem como pendência.
- Saldo credor do ICMS passa de um mês para o outro pelo histórico.
- **Sempre validar no PVA da Receita antes de transmitir**; o contador assina e transmite.
- Simples Nacional: em regra dispensado da EFD ICMS/IPI e da EFD-Contribuições (aviso no arquivo).
- Não coberto (documentado): ICMS-ST, DIFAL, créditos de PIS/COFINS do Lucro Real (M100/M500), Bloco K de indústria.

## 4. Focus NFe como revenda (pronto para 2027)
`backend/src/modules/fiscal/focus-revenda.service.ts` — `POST /fiscal/certificado` e `GET /fiscal/certificado`.
- Cada cliente envia o **próprio A1**; o NEXUS cadastra/renova a empresa na conta de revenda (`POST/PUT /v2/empresas`) e liga a Central com os tokens devolvidos.
- O arquivo .pfx e a senha **não são gravados** (nem banco, nem log, nem auditoria) — teste automático confere. Ficam só validade, CNPJ e id na Focus; tokens cifrados.
- Sem `FOCUS_REVENDA_TOKEN` no servidor nada é enviado. Em homologação, só o token de homologação é usado.
- Situação do certificado (OK / vence em ≤30 dias / vencido).

## 5. Financeiro (2.4)
| O quê | Detalhe | Rota |
|---|---|---|
| Boleto/PIX Asaas com baixa automática | já existia (C2); agora também **estorno e chargeback** reabrem o título | webhook Asaas (eventos de estorno incluídos) |
| Histórico de baixas e estornos | manual e do provedor, com quem e quando | `GET /financeiro/:id/historico` |
| Cobrança paga duas vezes / valor diferente | registrado como divergência, sem baixar de novo | `GET /financeiro/divergencias` |
| Webhooks idempotentes | chave única por evento (`ASAAS:pay_x:BAIXA`) | — |
| Contas recorrentes | mensal/trimestral/anual, gera até o mês seguinte, uma vez por competência (a cada 6 h) | `GET/POST/PUT /financeiro/recorrencias` |
| Cartão × extrato | venda no cartão − taxa da adquirente, na data do prazo, contra o extrato importado (±1 dia, ±1%) | `GET /financeiro/conciliacao-cartao` |

## Migração
`202701280000_fiscal_completo` — **só aditiva** (colunas opcionais, 3 tabelas novas com RLS por empresa, índices). Aplicar em produção só com ok do Samuel e Backup diário verde.

## Variáveis novas (servidor)
- `FOCUS_REVENDA_TOKEN` (segredo; só quando houver a conta de revenda — 2027).
- `RECORRENCIAS_AGENDADAS=false` desliga o gerador de contas recorrentes.
