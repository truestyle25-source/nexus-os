-- Aditiva (17/12/2026): pedido, aprovação e recusa de férias.
-- Só acrescenta colunas que aceitam vazio em "Ferias"; nada é apagado nem alterado.
-- Status passam a ser: SOLICITADA, RECUSADA, AGENDADA (aprovada), EM_ANDAMENTO, CONCLUIDA, CANCELADA.
-- As férias já lançadas continuam AGENDADA (= aprovadas pelo RH ao lançar).
ALTER TABLE "Ferias" ADD COLUMN IF NOT EXISTS "solicitadoPorId" TEXT;
ALTER TABLE "Ferias" ADD COLUMN IF NOT EXISTS "solicitadoEm" TIMESTAMP(3);
ALTER TABLE "Ferias" ADD COLUMN IF NOT EXISTS "observacao" TEXT;
ALTER TABLE "Ferias" ADD COLUMN IF NOT EXISTS "decididoPorId" TEXT;
ALTER TABLE "Ferias" ADD COLUMN IF NOT EXISTS "decididoEm" TIMESTAMP(3);
ALTER TABLE "Ferias" ADD COLUMN IF NOT EXISTS "motivoRecusa" TEXT;
CREATE INDEX IF NOT EXISTS "Ferias_funcionarioId_status_idx" ON "Ferias"("funcionarioId", "status");
