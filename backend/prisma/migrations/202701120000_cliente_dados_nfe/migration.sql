-- Próxima fase · item 7 — NF-e para empresas (B2B): dados do destinatário no cadastro do cliente. Só adição.
ALTER TABLE "Cliente" ADD COLUMN "inscricaoEstadual" TEXT;
ALTER TABLE "Cliente" ADD COLUMN "indicadorIe" TEXT;
ALTER TABLE "Cliente" ADD COLUMN "cep" TEXT;
ALTER TABLE "Cliente" ADD COLUMN "logradouro" TEXT;
ALTER TABLE "Cliente" ADD COLUMN "numeroEndereco" TEXT;
ALTER TABLE "Cliente" ADD COLUMN "complemento" TEXT;
ALTER TABLE "Cliente" ADD COLUMN "bairro" TEXT;
ALTER TABLE "Cliente" ADD COLUMN "municipio" TEXT;
ALTER TABLE "Cliente" ADD COLUMN "uf" TEXT;
