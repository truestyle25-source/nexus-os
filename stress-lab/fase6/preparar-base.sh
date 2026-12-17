#!/bin/bash
# Fase 6 — deixa a base do laboratório IGUAL antes de cada medição (só homologação local):
# apaga os clientes criados pelas rodadas de carga e completa cada empresa até 2.000 clientes
# "Cliente base NNNN (LAB)". Assim o "antes" e o "depois" medem a mesma quantidade de dados.
set -e
URL=${LAB_BANCO_URL:-postgresql://postgres@localhost:5432/nexus_homolog}
[[ "$URL" =~ @(localhost|127\.0\.0\.1)(:[0-9]+)?/ ]] || { echo "só banco local"; exit 1; }
psql "$URL" -v ON_ERROR_STOP=1 -q <<'SQL'
delete from "Cliente" c where c.nome like 'Cliente carga %(LAB)' and not exists (select 1 from "Venda" v where v."clienteId"=c.id);
insert into "Cliente" (id, "empresaId", nome, status, origem, "valorTotalComprado", "ticketMedio", frequencia, "createdAt", "updatedAt")
select 'f6base' || e.id || lpad(g::text, 5, '0'), e.id, 'Cliente base ' || lpad(g::text, 4, '0') || ' (LAB)', 'ATIVO', 'MANUAL', 0, 0, 0, now(), now()
from "Empresa" e cross join generate_series(1, 2000) g
where e.nome like '%(LAB)%'
  and g > (select count(*) from "Cliente" c where c."empresaId"=e.id and c.nome not like 'Cliente base %(LAB)')
  and not exists (select 1 from "Cliente" c2 where c2.id = 'f6base' || e.id || lpad(g::text, 5, '0'));
vacuum analyze "Cliente";
SQL
psql "$URL" -Atc "select e.nome, count(c.*) from \"Empresa\" e left join \"Cliente\" c on c.\"empresaId\"=e.id where e.nome like '%(LAB)%' group by 1 order by 1"
