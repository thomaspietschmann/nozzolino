# syntax=docker/dockerfile:1
# Multi-stage build for the bundled sync server (ADR-0009).
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json tsconfig.json ./
RUN npm install
COPY src ./src
RUN npm run build

FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
# The release tag; /api/health reports it.
ARG VERSION=
RUN if [ -n "$VERSION" ]; then npm pkg set version="$VERSION"; fi
EXPOSE 8080
VOLUME ["/data"]
# SYNC_TOKEN has no default on purpose: the server refuses to start without it.
ENV VAULT_DIR=/data PORT=8080
CMD ["node", "dist/index.js"]
