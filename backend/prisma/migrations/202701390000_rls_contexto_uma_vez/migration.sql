-- Fase 6 (desempenho), 17/12/2026 — RLS: contexto lido UMA vez por consulta, não uma vez por linha.
--
-- As policies comparavam cada linha com app_empresa_id() / app_escopo_sistema() / app_consumidor_id().
-- São funções STABLE, mas o PostgreSQL as avalia de novo em CADA linha lida (no laboratório:
-- 15 milhões de chamadas em 5 minutos de carga). Escritas como subconsulta, "(SELECT app_empresa_id())",
-- viram um InitPlan: o valor é lido uma vez no começo da consulta e reaproveitado.
--
-- A REGRA NÃO MUDA: mesmas funções, mesmas comparações, mesmas tabelas, mesmos comandos e papéis.
-- Só a forma de avaliar. Os valores vêm de set_config(..., true) feito antes da consulta, na mesma
-- transação, e não mudam durante uma consulta — por isso ler uma vez dá o mesmo resultado.
-- Nada é desligado: RLS continua ENABLE + FORCE em todas as tabelas (conferido pelo /health/ready).
--
-- Idempotente: chamadas que já estão dentro de "SELECT ..." não são embrulhadas de novo.
DO $$
DECLARE
  p record;
  novo_using text;
  novo_check text;
  sql text;
BEGIN
  FOR p IN
    SELECT pol.polname, c.relname,
           pg_get_expr(pol.polqual, pol.polrelid) AS usando,
           pg_get_expr(pol.polwithcheck, pol.polrelid) AS checando
    FROM pg_policy pol
    JOIN pg_class c ON c.oid = pol.polrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
  LOOP
    novo_using := p.usando;
    novo_check := p.checando;
    IF novo_using IS NOT NULL THEN
      novo_using := regexp_replace(novo_using, '(?<!SELECT )\m(app_empresa_id|app_escopo_sistema|app_consumidor_id)\(\)', '(SELECT \1())', 'g');
    END IF;
    IF novo_check IS NOT NULL THEN
      novo_check := regexp_replace(novo_check, '(?<!SELECT )\m(app_empresa_id|app_escopo_sistema|app_consumidor_id)\(\)', '(SELECT \1())', 'g');
    END IF;
    IF novo_using IS DISTINCT FROM p.usando OR novo_check IS DISTINCT FROM p.checando THEN
      sql := format('ALTER POLICY %I ON public.%I', p.polname, p.relname);
      IF novo_using IS NOT NULL THEN sql := sql || format(' USING (%s)', novo_using); END IF;
      IF novo_check IS NOT NULL THEN sql := sql || format(' WITH CHECK (%s)', novo_check); END IF;
      EXECUTE sql;
    END IF;
  END LOOP;
END
$$;
