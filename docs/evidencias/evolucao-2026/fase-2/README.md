# Fase 2 — Fiscal, reforma tributária, Focus revenda e financeiro (11/12/2026)

Branch: `claude/project-thread-keldcp`. Guia técnico: [`docs/FISCAL_SPED_REFORMA_FINANCEIRO.md`](../../../FISCAL_SPED_REFORMA_FINANCEIRO.md).
Migração nova (aditiva, **não aplicada em produção**): `202701280000_fiscal_completo`.

## O que foi feito

| Item | Resultado | Teste |
|---|---|---|
| 2.1 SPED EFD ICMS/IPI (leiaute 020) | `GET /fiscal/sped/icms-ipi/:mes`: blocos 0, C (NFC-e/NF-e de saída e notas de entrada do XML), E (apuração E110/E116), H (inventário opcional), 9. Cada registro é conferido (quantidade de campos, contagens do bloco 9). Pendência → 422 com a lista (o contador vê o que falta); `forcar=1` gera mesmo assim. | `fase2-tributos-sped`, `fase2-sped-revenda-financeiro` |
| 2.1 EFD-Contribuições (leiaute 006) | `GET /fiscal/sped/contribuicoes/:mes`, PIS/COFINS por CST, só para quem vê a empresa toda. | idem |
| 2.1 Apuração mensal e histórico | `GET /fiscal/apuracao/:mes` e `/fiscal/apuracoes` (cada geração fica guardada com o hash do arquivo). | idem |
| 2.2 NF-e de devolução e de transferência | Saem sozinhas depois da devolução (Roupas) e da transferência entre filiais (CFOP 1202/2202, 5152/6152), com reenvio pela tela de Atenção fiscal. Sem Focus ligada, nada muda. | `fase2-nfe-devolucao-transferencia` (2) |
| 2.3 IBS/CBS | Vigências 2026–2033 no código, campos por item só quando a empresa liga a reforma na Central (padrão desligado). Nada presumido: faltou dado → a nota não sai e a pendência aparece. | `fase2-tributos-sped` |
| 2.4 Focus revenda (A1 por empresa) | `POST /fiscal/certificado`: manda o A1 para a conta de revenda da Focus e guarda só os tokens da empresa criptografados. O certificado e a senha **não** são gravados. Precisa da conta de revenda (dono). | `fase2-sped-revenda-financeiro` (Focus local de teste) |
| 2.5 Financeiro | Histórico de baixas/estornos por conta, webhooks idempotentes (pagamento repetido = 1 baixa), estorno/chargeback Asaas e MP, valor divergente vai para a lista de divergências, contas recorrentes (6 em 6 h, sem duplicar a competência), conciliação cartão × extrato. | idem |

## Testes

- Novos: 11 (2 + 8 + 1), todos passando. Ajustado 1 teste antigo (`nfce-gorjeta-frete`): o produto de regime normal agora precisa das alíquotas (antes a nota saía sem ICMS destacado).
- Exemplos de arquivo gerados com dados de teste: [`exemplo-EFD-ICMS-IPI-dados-de-teste.txt`](exemplo-EFD-ICMS-IPI-dados-de-teste.txt), [`exemplo-EFD-CONTRIBUICOES-dados-de-teste.txt`](exemplo-EFD-CONTRIBUICOES-dados-de-teste.txt) (validação interna sem erros; **não** passaram no PVA da Receita, que só roda em Windows/Java).

## Prints

As telas (Fiscal › SPED e apuração, certificado A1, Financeiro › recorrentes/cartão/divergências) mudam o layout
e **esperam o ok do dono** antes de serem feitas. Até lá as funções estão no servidor, testadas.

## Notas (código)

| | Antes | Agora | Por quê |
|---|---|---|---|
| Fiscal | 7,5 | **9,0** | SPED dos dois arquivos, NF-e devolução/transferência, apuração; falta tela e validar no PVA com o contador |
| Reforma (IBS/CBS) | 3 | **8,5** | Pronto e travado; depende da regra final de 2027 e do contador |
| Financeiro | 7,5 | **9,0** | Idempotência, estorno, divergência, recorrência, cartão × extrato; falta tela |
| Geral | 8,6 | **8,8** | |

## Depende do dono

- Conta de revenda Focus (`FOCUS_REVENDA_TOKEN`) e o A1 de cada cliente.
- Contador validar um SPED gerado no PVA e informar perfil, códigos de receita e CST de devolução/transferência.
- Ok para as telas novas (layout) e para aplicar a migração em produção.
