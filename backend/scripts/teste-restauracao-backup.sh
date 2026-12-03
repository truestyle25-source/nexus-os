#!/usr/bin/env bash
# Teste mensal de restauração do backup GUARDADO (plano de melhoria, Fase 0.4).
#
# O backup diário já restaura o dump antes de cifrar. Este teste fecha o ciclo do jeito que
# uma recuperação real aconteceria: pega o arquivo que ficou GUARDADO (cifrado), decifra com a
# senha do cofre, confere o SHA-256, restaura num Postgres DESCARTÁVEL e compara com o relatório
# que o backup gravou no dia. Nunca se conecta à produção.
#
# Entradas:
#   BACKUP_DIR             pasta com <base>.dump.gpg, <base>.dump.sha256 e <base>.relatorio.json
#   BACKUP_PASSPHRASE      senha da cifragem
#   VERIFICACAO_ADMIN_URL  Postgres descartável (cria e apaga um banco)
# Opcional: IDADE_MAXIMA_HORAS (padrão 50): backup mais velho que isso reprova.
set -euo pipefail
: "${BACKUP_DIR:?defina BACKUP_DIR}"
: "${BACKUP_PASSPHRASE:?defina BACKUP_PASSPHRASE}"
: "${VERIFICACAO_ADMIN_URL:?defina VERIFICACAO_ADMIN_URL}"
IDADE_MAXIMA_HORAS="${IDADE_MAXIMA_HORAS:-50}"

for h in supabase.co supabase.com pooler.supabase; do
  if [[ "$VERIFICACAO_ADMIN_URL" == *"$h"* ]]; then echo "ERRO: o banco de verificação parece ser o Supabase. Recusado." >&2; exit 2; fi
done

CIFRADO=$(ls -1 "$BACKUP_DIR"/*.dump.gpg 2>/dev/null | sort | tail -1 || true)
[[ -n "$CIFRADO" ]] || { echo "ERRO: nenhum .dump.gpg em $BACKUP_DIR" >&2; exit 3; }
BASE=$(basename "$CIFRADO" .dump.gpg)
RELATORIO="$BACKUP_DIR/$BASE.relatorio.json"
SHAFILE="$BACKUP_DIR/$BASE.dump.sha256"
[[ -f "$RELATORIO" && -f "$SHAFILE" ]] || { echo "ERRO: faltam o relatório ou o SHA-256 de $BASE" >&2; exit 3; }

TRAB=$(mktemp -d)
BANCO="restteste_$(date -u +%Y%m%d%H%M%S)_$$"
url_com_banco() { sed -E "s#^(.*://[^/]+)/[^?]*#\1/$2#" <<<"$1"; }
URL="$(url_com_banco "$VERIFICACAO_ADMIN_URL" "$BANCO")"
limpar() { psql "$VERIFICACAO_ADMIN_URL" -qAt -c "DROP DATABASE IF EXISTS \"$BANCO\"" >/dev/null 2>&1 || true; rm -rf "$TRAB"; }
trap limpar EXIT
PROBLEMAS=()
inicio=$(date +%s)

echo "[1/5] idade do backup ($BASE)"
CARIMBO=$(jq -r '.geradoEm' "$RELATORIO")
GERADO_EPOCH=$(date -u -d "$(sed -E 's/T([0-9]{2})-([0-9]{2})-([0-9]{2})Z/ \1:\2:\3/' <<<"$CARIMBO")" +%s)
IDADE_H=$(( ( $(date -u +%s) - GERADO_EPOCH ) / 3600 ))
echo "  gerado em $CARIMBO ($IDADE_H h atrás)"
(( IDADE_H <= IDADE_MAXIMA_HORAS )) || PROBLEMAS+=("o backup mais recente tem $IDADE_H h (máximo $IDADE_MAXIMA_HORAS h)")
[[ "$(jq -r '.aprovado' "$RELATORIO")" == "true" ]] || PROBLEMAS+=("o próprio backup do dia foi reprovado")

echo "[2/5] decifrar com a senha do cofre"
printf '%s' "$BACKUP_PASSPHRASE" | gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 0 \
  -d -o "$TRAB/$BASE.dump" "$CIFRADO"

echo "[3/5] SHA-256"
ESPERADO=$(cut -d' ' -f1 "$SHAFILE")
OBTIDO=$(sha256sum "$TRAB/$BASE.dump" | cut -d' ' -f1)
[[ "$ESPERADO" == "$OBTIDO" ]] || PROBLEMAS+=("SHA-256 não confere (arquivo alterado ou corrompido)")

echo "[4/5] restaurar num banco descartável"
psql "$VERIFICACAO_ADMIN_URL" -qAt -c "CREATE DATABASE \"$BANCO\"" >/dev/null
psql "$URL" -qAt -c "CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public" >/dev/null
pg_restore --no-owner --no-acl -d "$URL" "$TRAB/$BASE.dump" 2> "$TRAB/restore.log" || true
ERROS=$(grep -c 'error:' "$TRAB/restore.log" || true)
ESPERADOS=$(grep -c 'schema "public" already exists' "$TRAB/restore.log" || true)
(( ERROS - ESPERADOS <= 0 )) || PROBLEMAS+=("$((ERROS - ESPERADOS)) erro(s) no pg_restore")

echo "[5/5] conferir contra o relatório do dia"
q() { psql "$URL" -qAt -v ON_ERROR_STOP=1 -c "$1"; }
TABELAS=$(q "SELECT count(*) FROM pg_tables WHERE schemaname='public'")
FKS=$(q "SELECT count(*) FROM pg_constraint WHERE contype='f' AND connamespace='public'::regnamespace")
MIGRACOES=$(q "SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL")
LINHAS=0
while read -r t; do [[ -n "$t" ]] && LINHAS=$(( LINHAS + $(q "SELECT count(*) FROM public.\"$t\"") )); done < <(q "SELECT tablename FROM pg_tables WHERE schemaname='public'")
for par in "tabelas:$TABELAS" "chavesEstrangeiras:$FKS" "migracoesAplicadas:$MIGRACOES" "linhasRestauradas:$LINHAS"; do
  campo=${par%%:*}; valor=${par#*:}; esperado=$(jq -r ".$campo" "$RELATORIO")
  [[ "$valor" == "$esperado" ]] || PROBLEMAS+=("$campo: restaurado $valor, relatório do dia $esperado")
done
# Dados de negócio que precisam existir num backup de verdade.
EMPRESAS=$(q "SELECT count(*) FROM \"Empresa\"")
USUARIOS=$(q "SELECT count(*) FROM \"Usuario\"")
(( EMPRESAS > 0 )) || PROBLEMAS+=("nenhuma empresa no backup restaurado")
(( USUARIOS > 0 )) || PROBLEMAS+=("nenhum usuário no backup restaurado")
ULTIMA_VENDA=$(q "SELECT COALESCE(to_char(max(\"createdAt\"), 'YYYY-MM-DD HH24:MI'), 'nenhuma') FROM \"Venda\"")

APROVADO=true; [[ ${#PROBLEMAS[@]} -gt 0 ]] && APROVADO=false
LISTA="[]"; if [[ ${#PROBLEMAS[@]} -gt 0 ]]; then LISTA=$(printf '%s\n' "${PROBLEMAS[@]}" | jq -R . | jq -s .); fi
jq -n --arg arquivo "$BASE.dump.gpg" --arg geradoEm "$CARIMBO" --argjson idadeHoras "$IDADE_H" \
  --argjson tabelas "$TABELAS" --argjson chavesEstrangeiras "$FKS" --argjson migracoes "$MIGRACOES" \
  --argjson linhas "$LINHAS" --argjson empresas "$EMPRESAS" --argjson usuarios "$USUARIOS" --arg ultimaVenda "$ULTIMA_VENDA" \
  --argjson duracao "$(( $(date +%s) - inicio ))" --argjson aprovado "$APROVADO" --argjson problemas "$LISTA" \
  '{arquivo:$arquivo, geradoEm:$geradoEm, idadeHoras:$idadeHoras, tabelas:$tabelas, chavesEstrangeiras:$chavesEstrangeiras, migracoesAplicadas:$migracoes, linhasRestauradas:$linhas, empresas:$empresas, usuarios:$usuarios, ultimaVenda:$ultimaVenda, duracaoSegundos:$duracao, aprovado:$aprovado, problemas:$problemas}' \
  | tee "${RELATORIO_SAIDA:-/dev/null}"
[[ "$APROVADO" == "true" ]] || { echo "ERRO: teste de restauração REPROVADO" >&2; exit 4; }
echo "OK: o backup guardado abre, confere e restaura."
