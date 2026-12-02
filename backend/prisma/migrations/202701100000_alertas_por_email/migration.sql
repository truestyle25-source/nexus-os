-- Fase 4 · 6 — alertas por e-mail (opção de cada usuário) e registro do envio em cada notificação. Só adição de colunas.
ALTER TABLE "Usuario" ADD COLUMN "alertasPorEmail" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Notificacao" ADD COLUMN "emailEnviadoEm" TIMESTAMP(3);
ALTER TABLE "Notificacao" ADD COLUMN "emailErro" TEXT;
ALTER TABLE "Notificacao" ADD COLUMN "emailTentativas" INTEGER NOT NULL DEFAULT 0;
