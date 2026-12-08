FROM node:22-bookworm-slim AS build
WORKDIR /src
RUN npm install -g esbuild@0.28.2
COPY packages/bot /src/packages/bot
COPY src /src/src
RUN esbuild packages/bot/src/cli.ts --bundle --platform=node --target=node22 --format=cjs --outfile=/src/bot.cjs

FROM node:22-bookworm-slim
WORKDIR /app
COPY --from=build /src/bot.cjs /app/bot.cjs
COPY packages/bot/docker-entrypoint.cjs /app/docker-entrypoint.cjs
# Bind on every interface so Caddy can reach the bot. Directory and port stay unset
# here: the entrypoint defaults the directory to /data, and the process defaults the
# port to 4788.
ENV STREAMCLERIC_BOT_BIND=0.0.0.0
# The entrypoint starts as root only long enough to hand /data to the node user, then drops before the bot listens.
RUN mkdir -p /data && chown -R node:node /app /data
LABEL org.opencontainers.image.title="Stream Cleric bot"
VOLUME ["/data"]
EXPOSE 4788
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=5 \
  CMD node -e "const port=process.env.STREAMCLERIC_BOT_PORT||4788;fetch('http://127.0.0.1:'+port+'/healthz').then((res)=>process.exit(res.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["node", "/app/docker-entrypoint.cjs"]
