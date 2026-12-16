# NEXUS Stress Lab

Laboratório de homologação da auditoria "Master Stress Lab". Ferramenta separada do app: não muda nada no NEXUS.

- Fala só com o backend real em `localhost` (trava em `lib/api.mjs` e `lib/banco.mjs`); nunca com produção.
- Painel em `http://127.0.0.1:4400` (só na máquina local).
- Cada linha do LIVE OPERATIONS é uma chamada HTTP real, com status, tempo e id do registro. Os números dos cartões vêm de `SELECT` no banco de homologação, não de contadores.
- Cenários em `cenarios/diaNN-*.mjs`, executados em ordem (calendário virtual, sem mexer no relógio).
- Evidências em `saida/` (fora do git): `eventos.jsonl`, `estado.json`, conferências.

Pré-requisitos: Postgres local com `nexus_homolog` e o modelo vazio `nexus_homolog_base` (migrações + RLS), backend rodando com `NEXUS_AMBIENTE=homologacao` como papel `nexus_app`.

```
npm i
LAB_ATE_DIA=1 node servidor.mjs
node scripts/conferir-dia01.mjs   # confere no banco o que o Dia 01 criou
```
