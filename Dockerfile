# syntax=docker/dockerfile:1

# ---- Build stage -----------------------------------------------------------
FROM node:20-bookworm-slim AS builder

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci

COPY tsconfig.json tsconfig.build.json ./
COPY src ./src

RUN npm run build

# ---- Runtime stage ----------------------------------------------------------
FROM node:20-bookworm-slim AS runtime

# poppler-utils provides pdftoppm, used by the PDF renderer (invoked as a
# child process, never as a library dependency).
RUN apt-get update \
    && apt-get install -y --no-install-recommends poppler-utils \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev && npm cache clean --force

# dist already contains the compiled prompts (see "copy:assets" build script)
COPY --from=builder /app/dist ./dist

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.HTTP_PORT||3000)+'/health').then((r)=>{process.exit(r.ok?0:1);}).catch(()=>process.exit(1));"

CMD ["node", "dist/mcp/server.js"]
