# syntax=docker/dockerfile:1
# Multi-stage build for the bundled sync server (ADR-0009).
# Dependabot updates the digest (.github/dependabot.yml).
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS build
WORKDIR /app
COPY package*.json tsconfig.json ./
RUN npm ci
COPY src ./src
RUN npm run build

FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
# The release tag; /api/health reports it.
ARG VERSION=
RUN if [ -n "$VERSION" ]; then npm pkg set version="$VERSION"; fi
EXPOSE 8080
# A new volume takes over this owner. For a folder of the host, see --user in the README.
RUN mkdir /data && chown node:node /data
USER node
VOLUME ["/data"]
# SYNC_TOKEN has no default on purpose: the server refuses to start without it.
ENV VAULT_DIR=/data PORT=8080
CMD ["node", "dist/index.js"]
