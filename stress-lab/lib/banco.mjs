// Leitura direta do banco de HOMOLOGAÇÃO para os números do painel.
// Só SELECT. Os cartões mostram o que está gravado, não contadores do executor.
import pg from 'pg';

export const BANCO_URL = process.env.LAB_BANCO_URL || 'postgresql://postgres:postgres@localhost:5432/nexus_homolog';
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(BANCO_URL)) throw new Error('LAB_BANCO_URL precisa ser um banco local.');
export const pool = new pg.Pool({ connectionString: BANCO_URL, max: 3 });

const SQL_EMPRESAS = `
with e as (select id, nome from "Empresa" where nome like '%(LAB)%')
select e.id, e.nome,
  (select count(*) from "Funcionario" f where f."empresaId"=e.id and f.status='ATIVO') as ativos,
  (select count(*) from "Funcionario" f where f."empresaId"=e.id and f.status='FERIAS') as ferias,
  (select count(*) from "Funcionario" f where f."empresaId"=e.id and f.status='AFASTADO') as afastados,
  (select count(*) from "Funcionario" f where f."empresaId"=e.id and f.status in ('DESLIGADO','ARQUIVADO')) as desligados,
  (select count(*) from "Funcionario" f where f."empresaId"=e.id) as funcionarios,
  (select count(distinct s."funcionarioId") from "Suspensao" s where s."empresaId"=e.id and s."statusPedido"='APLICADA' and current_date between s.inicio and s.fim) as suspensos,
  (select count(*) from "Ponto" p where p."empresaId"=e.id and p.falta) as faltas,
  (select count(*) from "Caixa" c where c."empresaId"=e.id and c.status='ABERTO') as caixas_abertos,
  (select count(*) from "Caixa" c where c."empresaId"=e.id) as caixas_total,
  (select count(*) from "Venda" v where v."empresaId"=e.id) as vendas,
  (select coalesce(sum(v.total),0) from "Venda" v where v."empresaId"=e.id and v.status::text not in ('CANCELADA')) as faturamento,
  (select count(*) from "Compra" c where c."empresaId"=e.id) as compras,
  (select count(*) from "Produto" p where p."empresaId"=e.id) as produtos,
  (select coalesce(sum(es.quantidade),0) from "Estoque" es join "Produto" p on p.id=es."produtoId" where p."empresaId"=e.id) as unidades_estoque,
  (select count(*) from "EstoqueMovimentacao" m where m."empresaId"=e.id) as mov_estoque,
  (select count(*) from "Financeiro" fi where fi."empresaId"=e.id) as financeiro,
  (select count(*) from "Filial" fl where fl."empresaId"=e.id) as filiais,
  (select count(*) from "Usuario" u where u."empresaId"=e.id) as usuarios,
  (select count(*) from "Advertencia" a where a."empresaId"=e.id) as advertencias
from e order by e.nome`;

let colunasOk = null;
export async function resumoEmpresas() {
  try {
    const r = await pool.query(SQL_EMPRESAS);
    colunasOk = true;
    return r.rows.map((x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, k === 'id' || k === 'nome' ? v : Number(v)])));
  } catch (e) {
    colunasOk = false;
    return { erro: String(e.message) };
  }
}

export async function conexoesBanco() {
  const r = await pool.query(`select count(*)::int n, count(*) filter (where state='active')::int ativas from pg_stat_activity where datname = current_database()`);
  return r.rows[0];
}
