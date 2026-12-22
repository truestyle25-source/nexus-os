psql -q -h /tmp -p 5433 -U postgres nexus -c "delete from \"RegraPromocional\" r using \"Empresa\" e where e.id=r.\"empresaId\" and e.nome='Mercado Vila Nova'"
