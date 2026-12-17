#!/bin/bash
# Fase 4 — roda os 10 cenários em ordem (laboratório local; backend em localhost:4333).
set -e
cd "$(dirname "$0")/.."
node fase4/rls-banco.mjs                # C6 primeiro: usa uma conexão do papel nexus_app (limite de 20, o servidor ocupa as outras sob carga)
node fase4/varredura-rotas.mjs          # C1, C2, C3
sleep 31                                # códigos de 2 etapas não podem repetir na mesma janela de 30 s
node fase4/referencias-cruzadas-api.mjs # C4, C5 (API)
sleep 31
node fase4/filiais.mjs                  # C7, C8, C9, C10
node fase4/referencias-cruzadas-banco.mjs # C5 (banco), por último: confere tudo o que as tentativas deixaram
sleep 31
node fase4/gerente-filial.mjs           # G1–G6: cargo "Gerente de filial" e históricos por filial (decisões de 17/12)
