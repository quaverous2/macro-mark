FROM node:22.23.2-bookworm AS build
WORKDIR /app
RUN npm install --global npm@12.1.0
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22.23.2-bookworm-slim
ENV NODE_ENV=production PORT=4300 DATA_FILE=/data/macro-mark.json
WORKDIR /app
COPY --from=build /app/dist/macro-mark/browser ./dist/macro-mark/browser
COPY --from=build /app/dist/server/main.mjs ./dist/server/main.mjs
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 4300
VOLUME /data
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD node -e "fetch('http://127.0.0.1:4300/api/document').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server/main.mjs"]
