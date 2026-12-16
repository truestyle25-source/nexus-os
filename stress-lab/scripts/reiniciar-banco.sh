#!/bin/bash
# Recria o banco de homologação a partir do modelo vazio (só local).
set -e
psql -U postgres -h localhost -q -c "select pg_terminate_backend(pid) from pg_stat_activity where datname='nexus_homolog' and pid<>pg_backend_pid()" >/dev/null
psql -U postgres -h localhost -q -c "drop database if exists nexus_homolog" -c "create database nexus_homolog template nexus_homolog_base"
# o backend guarda conexões antigas: reinicia o processo para não falhar a primeira chamada
pkill -f "node dist/server.js" || true
sleep 1
(cd /home/user/nexus-os/backend && . /root/lab/env.sh && setsid nohup node dist/server.js > /root/lab/server.log 2>&1 < /dev/null &)
for i in $(seq 1 30); do curl -sf localhost:4333/health/ready >/dev/null && break; sleep 1; done
