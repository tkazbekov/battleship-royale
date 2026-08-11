FROM node:22-alpine AS build

ENV CI=true
RUN corepack enable && corepack prepare pnpm@10.32.1 --activate

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json packages/shared/
COPY packages/server/package.json packages/server/

RUN pnpm install --frozen-lockfile

COPY packages/shared/ packages/shared/
COPY packages/server/ packages/server/

RUN pnpm --filter @battleship/shared build && \
    pnpm --filter @battleship/server build

RUN pnpm --filter @battleship/server deploy --legacy --prod /app/pruned

# RUN cp -r packages/shared/dist /app/pruned/node_modules/@battleship/shared/dist && \
#     cp packages/shared/package.json /app/pruned/node_modules/@battleship/shared/package.json

# ---

FROM node:22-alpine

WORKDIR /app

COPY --from=build /app/pruned ./

ENV NODE_ENV=production
ENV PORT=3001
ENV LOG_DIR=/app/logs
EXPOSE 3001

# /app is root-owned from the COPY above, and the process runs unprivileged —
# without an owned log directory the file stream can't be created.
RUN mkdir -p /app/logs && chown node:node /app/logs
VOLUME ["/app/logs"]

USER node

CMD ["node", "--enable-source-maps", "dist/index.js"]
