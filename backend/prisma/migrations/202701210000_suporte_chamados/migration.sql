-- Etapa F · S7: chamados de suporte (aditiva).
CREATE TABLE "ChamadoSuporte" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "usuarioId" TEXT NOT NULL,
    "categoria" TEXT NOT NULL,
    "assunto" TEXT NOT NULL,
    "mensagem" TEXT NOT NULL,
    "tela" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ABERTO',
    "resposta" TEXT,
    "respondidoEm" TIMESTAMP(3),
    "prazo" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ChamadoSuporte_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ChamadoSuporte_empresaId_createdAt_idx" ON "ChamadoSuporte"("empresaId", "createdAt");
CREATE INDEX "ChamadoSuporte_status_prazo_idx" ON "ChamadoSuporte"("status", "prazo");
ALTER TABLE "ChamadoSuporte" ADD CONSTRAINT "ChamadoSuporte_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
