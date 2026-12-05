FROM node:24.16.0-bookworm-slim
ENV NODE_ENV=production PORT=3000 BIND_HOST=0.0.0.0
WORKDIR /app
COPY --chown=node:node package.json server.js ./
COPY --chown=node:node src ./src
COPY --chown=node:node public ./public
RUN mkdir -p /app/data && chown node:node /app/data
USER node
EXPOSE 3000
CMD ["node","server.js"]
