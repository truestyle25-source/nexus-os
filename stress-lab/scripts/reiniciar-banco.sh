#!/bin/bash
# Recria o banco de homologação a partir do modelo vazio (só local).
set -e
psql -U postgres -h localhost -q -c "select pg_terminate_backend(pid) from pg_stat_activity where datname='nexus_homolog' and pid<>pg_backend_pid()" >/dev/null
psql -U postgres -h localhost -q -c "drop database if exists nexus_homolog" -c "create database nexus_homolog template nexus_homolog_base"
