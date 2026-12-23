# AI-assisted (Claude). Put a TLS proxy in front and set MIZAN_PUBLIC_URL and MIZAN_ADMIN_PASSWORD.
# bubblewrap hides the state directory and other accounts from shell commands where the host allows user namespaces.
FROM node:22-alpine
WORKDIR /app
RUN apk add --no-cache su-exec bubblewrap
COPY package.json ./
COPY src ./src
COPY deploy/fly/config.json /config/config.json
COPY docker-entrypoint.sh ./docker-entrypoint.sh
RUN chmod 755 ./docker-entrypoint.sh
RUN mkdir -p /state/uploads /workspace /config && chown -R node:node /state /workspace /config
ENV MIZAN_STATE_DIR=/state MIZAN_CONFIG=/config/config.json
EXPOSE 8787
ENTRYPOINT ["/app/docker-entrypoint.sh"]
CMD ["node","src/cli.js","serve","--http"]
