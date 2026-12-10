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
ENV SEFORIM_DB=/data/seforim.db \
    PORT=3000
EXPOSE 3000
# Mount the database and its index: -v /path/on/host:/data
CMD ["node", "dist/index.js", "serve", "--http", "3000"]
