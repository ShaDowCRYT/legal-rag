# legal-rag production image: ONE service that serves the API and the built web app.
# Build from the repo root:   docker build -t legalrag-api .
#
# Stages:
#   build      - installs ALL dependencies, compiles the server (TypeScript) and builds the web app
#   prod-deps  - reinstalls the server's PRODUCTION dependencies only (no TypeScript, Vitest, ESLint)
#   model      - downloads the embedding model (q8 weights) with the server's own code, at BUILD time
#   runtime    - Node 24 + compiled server + web/dist + the model; runs as the non-root "node" user
#
# No secrets are in the image: .env files are excluded by .dockerignore, and every secret
# (DATABASE_URL, DEEPSEEK_API_KEY, ...) is set in the Render dashboard at run time.

ARG NODE_IMAGE=node:24-bookworm-slim

# ---------------------------------------------------------------- build
FROM ${NODE_IMAGE} AS build
# onnxruntime-node (used by the embedding library) downloads CUDA/GPU libraries on Linux x64
# by default. The server runs on the CPU only, so that download is skipped.
# Slow or unstable networks: npm retries each download patiently, and the BuildKit cache
# mount (/root/.npm) keeps downloaded packages between builds. It is never part of the image.
ENV ONNXRUNTIME_NODE_INSTALL=skip \
    NPM_CONFIG_FETCH_RETRIES=6 \
    NPM_CONFIG_FETCH_RETRY_MINTIMEOUT=20000 \
    NPM_CONFIG_FETCH_RETRY_MAXTIMEOUT=180000 \
    NPM_CONFIG_FETCH_TIMEOUT=600000 \
    NPM_CONFIG_MAXSOCKETS=4 \
    NPM_CONFIG_UPDATE_NOTIFIER=false
WORKDIR /app
COPY server/package.json server/package-lock.json server/
RUN --mount=type=cache,target=/root/.npm npm ci --prefix server --no-audit --no-fund --prefer-offline
COPY web/package.json web/package-lock.json web/
RUN --mount=type=cache,target=/root/.npm npm ci --prefix web --no-audit --no-fund --prefer-offline
COPY server/ server/
COPY web/ web/
RUN npm run build --prefix server && npm run build --prefix web

# ---------------------------------------------------------------- production dependencies
FROM build AS prod-deps
WORKDIR /app/server
# Same package cache as above, so nothing is downloaded twice. Then remove what the server
# never loads (about 200 MB): onnxruntime-web is the BROWSER runtime (in Node, transformers.js
# uses onnxruntime-node; tested: identical embeddings without it), and onnxruntime-node ships
# CPU binaries for every platform, of which only Linux x64 is kept.
RUN --mount=type=cache,target=/root/.npm rm -rf node_modules \
 && npm ci --omit=dev --no-audit --no-fund --prefer-offline \
 && rm -rf node_modules/onnxruntime-web \
           node_modules/onnxruntime-node/bin/napi-v6/darwin \
           node_modules/onnxruntime-node/bin/napi-v6/win32 \
           node_modules/onnxruntime-node/bin/napi-v6/linux/arm64

# ---------------------------------------------------------------- embedding model (build time)
FROM prod-deps AS model
WORKDIR /app
ARG EMBEDDING_MODEL=Snowflake/snowflake-arctic-embed-s
# Loads the model exactly as the server does (TransformersEmbedder, q8), with the production
# dependencies only, so every file it needs lands in /app/.model-cache; then embeds one
# question as a check.
RUN node --input-type=module -e "\
  const { TransformersEmbedder } = await import('/app/server/dist/ingestion/model.js'); \
  const e = await TransformersEmbedder.create('${EMBEDDING_MODEL}', '/app/.model-cache', true); \
  const v = await e.embedQuery('build check'); \
  if (v.length !== 384) throw new Error('unexpected embedding size ' + v.length); \
  console.log('model cached, embedding size', v.length);"

# ---------------------------------------------------------------- runtime
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    PORT=3300 \
    INGESTION_WORKER=off \
    MODEL_CACHE_DIR=.model-cache \
    MODEL_ALLOW_DOWNLOAD=false \
    TRUST_PROXY_HOPS=1
WORKDIR /app
COPY --from=prod-deps --chown=node:node /app/server/node_modules server/node_modules
COPY --chown=node:node server/package.json server/package.json
COPY --from=build --chown=node:node /app/server/dist server/dist
COPY --from=build --chown=node:node /app/web/dist web/dist
COPY --from=model --chown=node:node /app/.model-cache .model-cache
USER node
EXPOSE 3300
CMD ["node", "server/dist/index.js"]
