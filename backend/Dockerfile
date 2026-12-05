FROM node:22-alpine
WORKDIR /app
RUN apk add --no-cache openssl libc6-compat
COPY package.json package-lock.json ./
# npm ci instala exatamente as versões do package-lock.json (igual ao CI).
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run prisma:generate
RUN npm run build
# Modo produção garantido na imagem (auditoria 05/12/2026): liga o HSTS, o 2FA obrigatório dos
# gerentes e os avisos de produção mesmo se a variável faltar no painel do Render. Fica DEPOIS do
# build de propósito: com NODE_ENV=production antes, o npm ci pularia o TypeScript.
ENV NODE_ENV=production
EXPOSE 4000
CMD ["npm", "start"]
