-- Fase 4 · 5b — o desconto geral do membro soma (ou não) com a promoção, escolhido por produto. Só adição de coluna.
ALTER TABLE "Produto" ADD COLUMN "clubeSomaPromocao" BOOLEAN NOT NULL DEFAULT false;
