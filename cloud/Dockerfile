FROM node:24-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit
COPY --chown=node:node . .
USER node
EXPOSE 8080
CMD ["node","cloud/worker.js"]
