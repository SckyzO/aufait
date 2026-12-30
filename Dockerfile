# The image people run. ./devctl uses config/docker/Dockerfile.dev for everything else.

# Pinned by digest: tags move. The same one as the development image.
FROM node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS build
# pnpm itself comes from the version package.json pins.
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN npm install -g corepack@0.36.0 && corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY index.html vite.config.ts ./
COPY src ./src
RUN pnpm build

FROM build AS dependencies
RUN rm -rf node_modules && pnpm install --prod --frozen-lockfile

FROM node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e
ENV NODE_ENV=production
# The server installs nothing. npm and its hundred modules would only give scanners something to report.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx
# A new volume takes the owner of the folder it covers.
RUN install -d -o node -g node -m 700 /data
WORKDIR /app
# Owned by root: the server has no reason to change its own files.
COPY package.json LICENSE ./
COPY --from=dependencies /app/node_modules ./node_modules
COPY --from=build /app/dist/web ./dist/web
COPY src/shared ./src/shared
COPY src/rules ./src/rules
COPY src/demo ./src/demo
COPY src/server ./src/server
USER node
VOLUME /data
EXPOSE 8080
# Node, because the image has neither curl nor wget.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=1s \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT || 8080}/healthz`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "src/server/main.ts"]
