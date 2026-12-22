# AI-assisted (Claude). Put a TLS proxy in front and set MIZAN_PUBLIC_URL and MIZAN_ADMIN_PASSWORD.
FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
RUN mkdir -p /state /workspace && chown node:node /state /workspace
USER node
ENV MIZAN_STATE_DIR=/state MIZAN_CONFIG=/config/config.json
EXPOSE 8787
CMD ["node","src/cli.js","serve","--http"]
