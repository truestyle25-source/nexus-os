# Fase 5 — Alimentação: impressão por setor, garçom no celular e cardápio por QR (11/12/2026)

Branch: `claude/project-thread-keldcp`. Migração nova (aditiva, **não aplicada em produção**): `202701310000_alimentacao_setores_qr`.

## O que foi feito

| Item | Resultado |
|---|---|
| Setores de produção | `/cozinha/setores`: Cozinha, Bar, Pizzaria... por produto ou por grupo (por produto vence), por filial ou todas. Impressão `NAVEGADOR` (a estação do setor imprime) ou `REDE` (impressora IP, porta 9100). |
| Impressão por setor | Cada item de preparo lançado na mesa gera um **ticket na fila do setor** (sem preço; mesa, hora, garçom, opções e observação; na largura da bobina). `GET /cozinha/impressao/pendentes` devolve o texto e os bytes **ESC/POS** (com corte). Confirmar impresso não volta; falhou volta para a fila (até 5 tentativas); reimprimir sai com "REIMPRESSÃO". A tela da cozinha filtra por setor (`?setorId=`). |
| Agente local | `tools/agente-impressao/agente.mjs`: roda num computador da loja (o servidor na nuvem não alcança a rede da loja), busca os tickets dos setores `REDE`, manda para a impressora e confirma. O token fica em variável de ambiente da máquina, nunca no repositório. |
| Garçom no celular | `GET /garcom/painel`: mesas abertas com total, tempo, o que está **pronto para levar** e o que está em preparo, mais os pedidos do QR esperando. |
| Cardápio por QR | `/cardapio/qr` gera um código por mesa (token aleatório). Página pública `GET /publico/cardapio/:token`: nome, descrição, foto, preço (com oferta) e opções, **sem custo, estoque ou ids da empresa**. Limite por mesa e IP (o Wi-Fi do restaurante sai por um IP só). |
| Pedido pelo QR | Se a mesa permite: `POST /publico/cardapio/:token/pedidos` entra como **aguardando**; o garçom aceita (abre a mesa se preciso, lança com o preço do servidor e manda para o setor) ou recusa com motivo. O cliente acompanha a situação. Não aceita duas vezes; no máx. 5 pedidos esperando por mesa. |
| Plano/ramo | `/cozinha`, `/cardapio`, `/garcom` no módulo Mesas (Alimentação). |

## Testes

`fase5-alimentacao.test.ts`: 2 testes (ticket/ESC-POS + fluxo com banco), passando, também junto com `alimentacao-comandas` (sem regressão) e rodando 2 vezes seguidas.

## Notas (código)

| | Antes | Agora | Por quê |
|---|---|---|---|
| Alimentação | 7,2 | **8,8** | Impressão por setor real, painel do garçom, QR com pedido aceito pelo garçom; falta tela, delivery/iFood e operação (Fase 7) |
| Geral | 9,1 | **9,2** | |

## Depende do dono

- Ok de layout: estação de impressão do setor, tela do garçom no celular, página pública do cardápio, cadastro de setores e QR.
- Testar numa impressora térmica real (ESC/POS) na loja piloto.
