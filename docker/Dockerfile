# docker/Dockerfile
# 网易云 API 镜像：上游 API 服务（和桌面包同一个版本，打了来源 IP 的补丁），外加网页版模块 /_folia/web.mjs。
# Folia 的 Docker 网关把 /netease/ 反代到这个容器，网页版从 /netease/_folia/web.mjs 加载模块、向 /netease 发请求。
# 构建上下文是仓库根：docker build -f docker/Dockerfile .

FROM node:24-alpine AS web
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tools tools
COPY kit kit
COPY types types
COPY netease netease
RUN node tools/web.mjs

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000
ENV ENABLE_GENERAL_UNBLOCK=false

COPY docker/api/package.json docker/api/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY docker/patch-client-ip.mjs /usr/local/lib/folium-netease/patch-client-ip.mjs
RUN node /usr/local/lib/folium-netease/patch-client-ip.mjs
# 上游的 express.static 发 public/ 下的文件：模块放进去就在 /_folia/web.mjs（.mjs 按 text/javascript 发）。
COPY --from=web /src/dist/web/web.mjs node_modules/@neteasecloudmusicapienhanced/api/public/_folia/web.mjs

USER node
EXPOSE 3000

CMD ["node", "node_modules/@neteasecloudmusicapienhanced/api/app.js"]
