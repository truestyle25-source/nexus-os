#!/bin/bash
# Fase 6 — uma medição completa nas mesmas condições: base igual, servidor recém-iniciado,
# carga 10→250 (mistura do Bloco E) e depois cada tela sozinha com 25 usuários.
# Uso: fase6/medir.sh <rotulo>
set -e
cd /home/user/nexus-os/stress-lab
R=$1
bash fase6/preparar-base.sh
pkill -f "dist/server.js" || true; sleep 2
(cd /home/user/nexus-os/backend && . /root/lab/env.sh && setsid nohup node dist/server.js > /root/lab/server.log 2>&1 &)
sleep 8; curl -sf localhost:4333/health/ready >/dev/null
psql postgresql://postgres@localhost:5432/nexus_homolog -qAtc "select pg_stat_statements_reset()" >/dev/null
node fase6/bench.mjs $R
psql postgresql://postgres@localhost:5432/nexus_homolog -Atc "select calls, round(total_exec_time::numeric) ms, rows, left(regexp_replace(query,'\s+',' ','g'),120) from pg_stat_statements order by total_exec_time desc limit 15" > fase6/resultados/$R-consultas.txt
bash fase6/preparar-base.sh >/dev/null
for r in /auth/me /dashboard/stats /estoque?resumo=1 /vendas?limite=50 /financeiro?limite=50 /produtos?limite=50 "/clientes?limite=50" "/clientes?status=ATIVO"; do
  sleep 31
  BENCH_SO_LEITURA=1 BENCH_LEITURAS="$r" CARGA_S=10 node fase6/bench.mjs $R-rota-$(echo $r | tr -dc a-zA-Z) 25 | grep usuarios | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);console.log(process.argv[1].padEnd(24),"rps",j.porSegundo,"p50",j.p50,"p95",j.p95,"cpu%",j.cpuServidorPct,"cpu ms/req",(j.cpuServidorPct*10/j.porSegundo).toFixed(1))}catch{console.log(process.argv[1],"FALHOU",s)}})' "$r"
done
