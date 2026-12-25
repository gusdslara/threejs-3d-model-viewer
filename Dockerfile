FROM oven/bun:1.4.5 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --ignore-scripts
COPY . .
RUN bun run build

FROM oven/bun:1.4.5-slim
WORKDIR /app
COPY scripts/serve.ts scripts/serve.ts
COPY --from=build /app/build build
ENV HOST=0.0.0.0 PORT=8080
USER bun
EXPOSE 8080
CMD ["bun", "scripts/serve.ts"]
