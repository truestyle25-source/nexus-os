-- Configurações nível ERP (04/12/2026). Aditiva: só cria tabelas novas e colunas opcionais.
-- Sem linha em "Parametro", cada regra usa o padrão do catálogo, que é o comportamento de hoje.
-- AlterTable
ALTER TABLE "Filial" ADD COLUMN     "cep" TEXT,
ADD COLUMN     "endereco" TEXT,
ADD COLUMN     "inscricaoEstadual" TEXT,
ADD COLUMN     "telefone" TEXT;

-- AlterTable
ALTER TABLE "Usuario" ADD COLUMN     "perfilAcessoId" TEXT,
ADD COLUMN     "senhaAlteradaEm" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "Parametro" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "filialId" TEXT NOT NULL DEFAULT '',
    "chave" TEXT NOT NULL,
    "valor" JSONB NOT NULL,
    "atualizadoPor" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Parametro_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ParametroHistorico" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "filialId" TEXT NOT NULL DEFAULT '',
    "chave" TEXT NOT NULL,
    "valorAnterior" JSONB,
    "valorNovo" JSONB,
    "usuarioId" TEXT,
    "usuarioNome" TEXT,
    "origem" TEXT NOT NULL DEFAULT 'MANUAL',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ParametroHistorico_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PerfilAcesso" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "nome" TEXT NOT NULL,
    "descricao" TEXT,
    "permissoes" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PerfilAcesso_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SessaoLogin" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "usuarioId" TEXT NOT NULL,
    "jti" TEXT NOT NULL,
    "ip" TEXT,
    "navegador" TEXT,
    "criadaEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiraEm" TIMESTAMP(3) NOT NULL,
    "encerradaEm" TIMESTAMP(3),

    CONSTRAINT "SessaoLogin_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Parametro_empresaId_idx" ON "Parametro"("empresaId");

-- CreateIndex
CREATE UNIQUE INDEX "Parametro_empresaId_filialId_chave_key" ON "Parametro"("empresaId", "filialId", "chave");

-- CreateIndex
CREATE INDEX "ParametroHistorico_empresaId_createdAt_idx" ON "ParametroHistorico"("empresaId", "createdAt");

-- CreateIndex
CREATE INDEX "PerfilAcesso_empresaId_idx" ON "PerfilAcesso"("empresaId");

-- CreateIndex
CREATE UNIQUE INDEX "PerfilAcesso_empresaId_nome_key" ON "PerfilAcesso"("empresaId", "nome");

-- CreateIndex
CREATE UNIQUE INDEX "SessaoLogin_jti_key" ON "SessaoLogin"("jti");

-- CreateIndex
CREATE INDEX "SessaoLogin_empresaId_usuarioId_idx" ON "SessaoLogin"("empresaId", "usuarioId");

-- CreateIndex
CREATE INDEX "SessaoLogin_usuarioId_expiraEm_idx" ON "SessaoLogin"("usuarioId", "expiraEm");

