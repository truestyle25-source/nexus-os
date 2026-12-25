-- Aditiva (25/12/2026): resumo do dia no WhatsApp (plano da IA, Fase 4).
-- Só acrescenta colunas que aceitam vazio em "PainelEnvio" (que já tem RLS); nada é apagado nem alterado.
-- reservadoEm: trava do envio em andamento. ultimaMensagemId: mensagem aceita pela Meta ("WhatsappMensagem"."id"),
-- de onde a tela lê se foi entregue. avisoFalhaEm: último e-mail avisando que o resumo não chegou.
ALTER TABLE "PainelEnvio" ADD COLUMN IF NOT EXISTS "reservadoEm" TIMESTAMP(3);
ALTER TABLE "PainelEnvio" ADD COLUMN IF NOT EXISTS "ultimaMensagemId" TEXT;
ALTER TABLE "PainelEnvio" ADD COLUMN IF NOT EXISTS "avisoFalhaEm" TIMESTAMP(3);
