FROM node:22-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production PORT=7860 EMBEDDING_CACHE_DIR=/app/model

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*
COPY functions/package.json functions/package-lock.json ./functions/
RUN npm --prefix functions ci --omit=dev --ignore-scripts
COPY scripts/fetch-model.sh ./scripts/
RUN bash scripts/fetch-model.sh && chmod -R a+rX "$EMBEDDING_CACHE_DIR"
COPY --chown=node:node functions/*.cjs functions/vocabulary.txt functions/answer-pool.txt functions/concept-groups.txt functions/concept-relations.txt functions/concept-hierarchy.txt functions/dictionary-supplement.json functions/practice-examples.json ./functions/

USER node
EXPOSE 7860
CMD ["node", "functions/standalone.cjs"]
