-- Aditiva: nome da meta digitado na tela (antes era descartado).
ALTER TABLE "Meta" ADD COLUMN IF NOT EXISTS "nome" TEXT;
