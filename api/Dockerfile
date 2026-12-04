FROM node:24-slim

# Build tools let argon2 compile if no prebuilt binary matches the platform.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /srv

COPY package.json package-lock.json* ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src

ENV NODE_ENV=production
EXPOSE 3000
# TypeScript executed directly (cahier section 3.1) — no build step to drift.
CMD ["tsx", "src/server.ts"]
