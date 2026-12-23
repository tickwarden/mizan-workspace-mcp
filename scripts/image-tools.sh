#!/bin/sh
# Runs inside the production image, as the user of the server: the programs shell commands rely on must start.
set -eu
. /etc/os-release
test "$ID" = ubuntu
test "$(id -u):$(id -un)" = 1000:node
missing=""
for program in bwrap gosu bash curl wget gpg openssl git git-lfs gh ssh rsync less nano vim file tree tmux htop ps killall lsof strace \
  jq yq rg fd bat fzf zip unzip bzip2 xz zstd 7z ip ping dig nc gcc g++ make cmake ninja pkg-config gdb shellcheck python3 pip pipx \
  node npm npx pnpm yarn sqlite3 psql mariadb redis-cli ffmpeg convert pdftotext pandoc; do
  command -v "$program" >/dev/null || missing="$missing $program"
done
test -z "$missing" || { echo "Missing:$missing"; exit 1; }
cd "$(mktemp -d)"
printf '#include <iostream>\nint main(){std::cout<<"c++ works\\n";}\n' > a.cpp && g++ a.cpp -o a && ./a
python3 -c 'import requests,yaml,bs4,lxml,openpyxl,numpy,pandas,matplotlib,PIL; print("python works")'
pip install --quiet --disable-pip-version-check cowsay && python3 -c 'import cowsay; print("pip works")'
ffmpeg -loglevel error -f lavfi -i color=red:s=16x16 -frames:v 1 a.png && convert a.png a.jpg && file a.jpg | grep -q JPEG && echo 'ffmpeg and imagemagick work'
echo '# x' | pandoc -t html | grep -q '<h1' && node -e 'console.log("node", process.version)' && pnpm --version
