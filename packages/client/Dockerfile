FROM node:22-alpine AS build

ENV CI=true
RUN corepack enable && corepack prepare pnpm@10.32.1 --activate

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json packages/shared/
COPY packages/client/package.json packages/client/

RUN pnpm install --frozen-lockfile

COPY packages/shared/ packages/shared/
COPY packages/client/ packages/client/

RUN pnpm --filter @battleship/shared build && \
    pnpm --filter @battleship/client build

# ---

FROM nginx:alpine

COPY --from=build /app/packages/client/dist /usr/share/nginx/html
COPY packages/client/nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]
