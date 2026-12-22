FROM golang:1.23.12-alpine AS gateway-builder
WORKDIR /src/tools/web-gateway
COPY tools/web-gateway/ ./
RUN CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w -X main.version=0.2.0" -o /out/idc-gateway-linux-amd64 .

FROM node:22.23.5-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY . .
COPY --from=gateway-builder /out/idc-gateway-linux-amd64 /app/tools/web-gateway/idc-gateway-linux-amd64
RUN install -d -m 0750 -o node -g node /app/runtime
USER node
ENV HOST=0.0.0.0 PORT=4180 DB_DRIVER=sqlite DB_FILE=/app/runtime/db.sqlite
EXPOSE 4180
VOLUME ["/app/runtime"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 CMD node -e "fetch('http://127.0.0.1:4180/api/v1/session').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.mjs"]
