-- Plano de melhoria 0.5: login em duas etapas (TOTP). Só ADICIONA colunas opcionais.
ALTER TABLE "Usuario" ADD COLUMN "doisFatoresSegredo" TEXT;
ALTER TABLE "Usuario" ADD COLUMN "doisFatoresAtivoEm" TIMESTAMP(3);
ALTER TABLE "Usuario" ADD COLUMN "doisFatoresRecuperacao" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Usuario" ADD COLUMN "doisFatoresUltimoPasso" INTEGER;
