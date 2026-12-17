-- Volta as policies à forma anterior à migração 202701390000 (função lida por linha).
-- Uso só em caso de necessidade (ou no laboratório, para medir antes/depois). Mesma regra, só a forma.
DO $$
DECLARE p record; u text; c text; sql text;
BEGIN
  FOR p IN
    SELECT pol.polname, cl.relname, pg_get_expr(pol.polqual, pol.polrelid) AS usando, pg_get_expr(pol.polwithcheck, pol.polrelid) AS checando
    FROM pg_policy pol JOIN pg_class cl ON cl.oid = pol.polrelid JOIN pg_namespace n ON n.oid = cl.relnamespace
    WHERE n.nspname = 'public'
  LOOP
    u := regexp_replace(p.usando, '\( SELECT (app_empresa_id|app_escopo_sistema|app_consumidor_id)\(\) AS [a-z_]+\)', '\1()', 'g');
    c := regexp_replace(p.checando, '\( SELECT (app_empresa_id|app_escopo_sistema|app_consumidor_id)\(\) AS [a-z_]+\)', '\1()', 'g');
    IF u IS DISTINCT FROM p.usando OR c IS DISTINCT FROM p.checando THEN
      sql := format('ALTER POLICY %I ON public.%I', p.polname, p.relname);
      IF u IS NOT NULL THEN sql := sql || format(' USING (%s)', u); END IF;
      IF c IS NOT NULL THEN sql := sql || format(' WITH CHECK (%s)', c); END IF;
      EXECUTE sql;
    END IF;
  END LOOP;
END $$;
