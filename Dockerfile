# AI-assisted (Claude). Put a TLS proxy in front and set MIZAN_PUBLIC_URL and MIZAN_ADMIN_PASSWORD.
FROM node:22-trixie-slim AS node

FROM ubuntu:26.04
# bubblewrap hides the state directory and other accounts from shell commands where the host allows user namespaces.
# gosu starts the server as an ordinary user. The rest is for shell commands: accounts cannot use apt themselves.
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    bubblewrap gosu ca-certificates tzdata \
    curl wget gnupg openssl git git-lfs gh openssh-client rsync \
    less nano vim file tree tmux htop procps psmisc lsof strace jq yq ripgrep fd-find bat fzf \
    zip unzip bzip2 xz-utils zstd 7zip \
    iproute2 iputils-ping bind9-dnsutils netcat-openbsd \
    build-essential cmake ninja-build pkg-config gdb shellcheck \
    python3 python3-dev python3-pip python3-venv pipx \
    python3-requests python3-yaml python3-bs4 python3-lxml python3-openpyxl \
    python3-numpy python3-pandas python3-matplotlib python3-pil \
    sqlite3 postgresql-client mariadb-client redis-tools \
    ffmpeg imagemagick poppler-utils pandoc \
 && rm -rf /var/lib/apt/lists/* \
 && ln -s /usr/bin/fdfind /usr/local/bin/fd && ln -s /usr/bin/batcat /usr/local/bin/bat \
 # Lets "pip install" work without a virtual environment. It installs into the home folder of the account.
 && printf '[global]\nbreak-system-packages = true\n' > /etc/pip.conf
COPY --from=node /usr/local /usr/local
COPY --from=node /opt /opt
RUN npm install --global pnpm && rm -rf /root/.npm
# Files on existing volumes belong to user 1000, which is called "ubuntu" in the base image.
RUN userdel --remove ubuntu && groupadd --gid 1000 node && useradd --uid 1000 --gid node --create-home --shell /bin/bash node
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY deploy/fly/config.json /config/config.json
COPY docker-entrypoint.sh ./docker-entrypoint.sh
RUN chmod 755 ./docker-entrypoint.sh
RUN mkdir -p /state/uploads /workspace /config && chown -R node:node /state /workspace /config
ENV LANG=C.UTF-8 MIZAN_STATE_DIR=/state MIZAN_CONFIG=/config/config.json
EXPOSE 8787
ENTRYPOINT ["/app/docker-entrypoint.sh"]
CMD ["node","src/cli.js","serve","--http"]
