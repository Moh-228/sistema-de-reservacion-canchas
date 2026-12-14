# ---------- CanchaYa API · imagen de producción (F6) ----------
# Multi-stage: solo dependencias de producción, usuario sin privilegios y
# bundle de CA de RDS para validar TLS hacia la base de datos (F5).
FROM node:20-alpine AS deps
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

FROM node:20-alpine
ENV NODE_ENV=production \
    PORT=3000 \
    DB_SSL_CA=/app/certs/rds-global-bundle.pem
WORKDIR /app

# Certificados de RDS (cifrado en tránsito validado)
ADD --chmod=644 https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem /app/certs/rds-global-bundle.pem

COPY --from=deps /app/node_modules ./node_modules
COPY package.json openapi.yaml ./
COPY src ./src

# Hardening: sin shell de root, archivos de solo lectura para el proceso
# La carpeta certs necesita permiso de entrada: ADD --chmod puede crearla sin él
RUN chown -R root:root /app && chmod -R a-w /app && chmod 555 /app/certs
USER node

EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health || exit 1

CMD ["node", "src/server.js"]
