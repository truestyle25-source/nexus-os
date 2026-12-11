-- Escala com 4 horários (entrada, saída p/ intervalo, volta do intervalo, saída).
-- Só acrescenta colunas que aceitam vazio: nada existente muda.
ALTER TABLE "JornadaTrabalho" ADD COLUMN IF NOT EXISTS "saidaIntervalo" TEXT;
ALTER TABLE "JornadaTrabalho" ADD COLUMN IF NOT EXISTS "voltaIntervalo" TEXT;
ALTER TABLE "EscalaDia" ADD COLUMN IF NOT EXISTS "saidaIntervalo" TEXT;
ALTER TABLE "EscalaDia" ADD COLUMN IF NOT EXISTS "voltaIntervalo" TEXT;
