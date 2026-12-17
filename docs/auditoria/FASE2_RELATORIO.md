# Fase 2 — Relatório (17/12/2026)

Branch `claude/project-thread-pevldx`, partindo do main `d9e171e`, onde a Fase 1 já está no ar. **Não há migração.** Os commits são locais: sem push, merge ou deploy.

## C-02: data que não existe no calendário era aceita
- **Problema.** Um vencimento em 31/02/2027 era gravado como 03/03/2027. O JavaScript "rola" o mês (`new Date('2027-02-31')` vira 03/03), e as validações olhavam só a máscara AAAA-MM-DD ou se o `new Date` dava erro.
- **Correção.** Criei um validador único, `src/lib/data-calendario.ts`, que confere o dia no calendário: 31/02, 30/02, 29/02 fora de ano bissexto e 31/04 são recusados.
  - Ele substitui a máscara, o `refine(new Date)` e o `z.coerce.date()` em cerca de 40 campos: financeiro (vencimento, baixa), fluxo de caixa, RH (cadastro, ponto, escala, folha, desligamento, treinamentos, liderança, plano de desenvolvimento), produtos (validade), fornecedores, compras, mercado, roupas, Clube, radar, estoque e plataforma.
  - No cadastro de funcionário, uma data inexistente agora responde 422 em vez de mudar o mês sem avisar.
- **Testes.**
  - `tests/data-calendario.test.ts`: regras e schemas.
  - `tests/c02-datas-calendario-rotas.test.ts`: rotas reais.
  - O mesmo teste rodado no código anterior falha: o servidor respondia **200** para 2027-02-31.
- **Laboratório, 5 empresas** (`fase2-c02-datas.txt`): 31/02 dá 400 com a mensagem; 28/02 dá 200 e grava 28/02.

## D-01: compra de produto por quilo em empresa nova
- **Causa.** A tela de compras não manda a unidade da compra, e `POST /compras` assumia "UN". Num produto em KG o servidor tentava converter UN em KG. A tabela de unidades nasce vazia, então dava "Unidade de origem UN não encontrada nesta empresa".
- **Correção, sem migração.**
  - **Unidade da compra.** Sem unidade informada, vale a unidade do próprio produto, como já fazia a ficha de compra.
  - **Busca da unidade.** Não diferencia maiúsculas: "KG" é igual a "kg".
  - **Catálogo padrão.** UN, kg, g, L, mL, CX, PCT e as outras unidades padrão passam a ser criadas na primeira vez que fazem falta. A criação pode repetir sem efeito e não sobrescreve nada. Por isso a migração prevista no baseline deixou de ser necessária.
  - **UN continua diferente de KG.** Sem fator cadastrado, a mensagem diz o que fazer: cadastrar o fator na ficha do produto ou comprar em KG.
- **Teste.** `tests/d01-compra-unidade.test.ts`. Ele reproduziu o erro antes da correção. Depois dela:
  - KG compra em KG;
  - 500 g viram 0,5 kg;
  - UN para KG é recusado com orientação.
- **Laboratório.** Supermercado, Restaurante e Padaria compraram 12,5 kg e receberam 200, base 12,5 (`fase2-d01-compra-kg.txt`).

## Testes
Suíte do servidor: 972 testes. A única falha que sobrou é a antiga `assinatura.test`, que precisa do `INFINITEPAY_CHECKOUT_URL` preenchido pelo CI.

Um teste quebrou com a primeira versão da correção: `produtos-ficha`. Ela usava a unidade de compra da ficha, CX com 12. Voltei para a unidade do produto, o que preserva o comportamento antigo, e o teste passou.

## Para ir ao ar
Basta push, PR e merge. Não há migração nem mudança de tela.

## Suíte completa final (17/12, 03:00 UTC)

972 testes: 928 passam, 41 pulados, 3 falhas em 2 arquivos, todas pré-existentes (falham igual no main d9e171e):

- `assinatura.test.ts`: precisa de INFINITEPAY_CHECKOUT_URL, que o CI define e o laboratório não.
- `rh-analise-correcoes.test.ts` (A4): o teste suspende a funcionária por 30 dias a partir de hoje e depois tenta bater o ponto dela hoje. Depois da meia-noite de Brasília, a suspensão cobre o dia e o servidor recusa (409), como deve. É um defeito do próprio teste, dependente do horário; fica registrado para a Fase 3 (testes).
