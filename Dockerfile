# Build stage
FROM node:20-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

# Production stage
FROM node:20-alpine AS production
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
# Migrations run at startup; the test checkout page is served only when enabled.
COPY --from=build /app/drizzle ./drizzle
COPY --from=build /app/tools ./tools
EXPOSE 3000
CMD ["node", "dist/main"]
