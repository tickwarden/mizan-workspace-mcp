# AI-written (Claude). Build context is the repository root.
FROM node:22-alpine
RUN apk add --no-cache su-exec
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY deploy/fly/config.json /config/config.json
COPY deploy/fly/entrypoint.sh /entrypoint.sh
ENV MIZAN_STATE_DIR=/data/state MIZAN_CONFIG=/config/config.json
EXPOSE 8787
ENTRYPOINT ["sh","/entrypoint.sh"]
CMD ["node","src/cli.js","serve","--http"]
