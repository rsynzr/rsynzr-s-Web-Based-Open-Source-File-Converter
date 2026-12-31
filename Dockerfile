# syntax=docker/dockerfile:1
FROM node:26-bookworm-slim AS build
WORKDIR /app
COPY . .
RUN npm ci --ignore-scripts && npm run build

FROM node:26-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
RUN npm ci --omit=dev --ignore-scripts -w @omni/core -w @omni/api -w @omni/worker

FROM debian:bookworm-slim AS sandbox
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev linux-libc-dev
COPY sandbox/sandbox.c /src/
RUN gcc -O2 -Wall -Wextra -Werror -D_FORTIFY_SOURCE=2 -fstack-protector-strong -fPIE -pie -Wl,-z,relro,-z,now -o /omni-sandbox /src/sandbox.c

FROM node:26-bookworm-slim AS server
COPY --from=sandbox /omni-sandbox /usr/local/bin/omni-sandbox
RUN apt-get update && apt-get install -y --no-install-recommends libvips-tools ffmpeg wget libimage-exiftool-perl 7zip pandoc poppler-utils tesseract-ocr tesseract-ocr-ind libreoffice-writer-nogui libreoffice-calc-nogui libreoffice-impress-nogui fonts-dejavu fonts-liberation && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /data/jobs /data/users && chown -R node:node /data
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app ./
COPY --from=build /app/packages/core/dist packages/core/dist
COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=build /app/apps/worker/dist apps/worker/dist
COPY plugins plugins
USER node

FROM nginxinc/nginx-unprivileged:stable-alpine AS web
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
