FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh
# 7860 is the port a Hugging Face Docker Space expects; change PORT for other hosts.
ENV SEFORIM_DB=/data/seforim.db \
    PORT=7860
EXPOSE 7860
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
