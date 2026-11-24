# Integrar · imagem de produção: site (Next.js) e worker no mesmo container.
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build && rm -rf .next/cache

FROM node:22-alpine
RUN mkdir /app && chown node:node /app
WORKDIR /app
USER node
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
# O worker e as migrações rodam com tsx, então as dependências de desenvolvimento ficam na imagem.
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/.next ./.next
COPY --from=build --chown=node:node /app/package.json /app/next.config.ts /app/tsconfig.json /app/tsconfig.build.json ./
COPY --from=build --chown=node:node /app/migrations ./migrations
COPY --from=build --chown=node:node /app/scripts ./scripts
COPY --from=build --chown=node:node /app/src ./src
ENV PORT=3005
EXPOSE 3005
CMD ["node", "scripts/start-container.mjs"]
