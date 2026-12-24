# Fly.io

The production server `mizan-ws` uses `fly.toml`, `Dockerfile` and `docker-entrypoint.sh` in the repository root, and the policy `config.json` in this folder. A push to `main` that changes any of them, or `src/`, deploys through `.github/workflows/deploy-fly.yml`. That needs the repository secret `FLY_API_TOKEN`. By hand:

```sh
fly deploy --remote-only --config fly.toml
```

## Your own server

1. In `fly.toml`, change `app` and `MIZAN_PUBLIC_URL`, and set `MIZAN_STATE_DIR` to `/state`.
2. Create the app, a volume and the admin password:

   ```sh
   fly apps create YOUR-APP
   fly volumes create mizan_data --size 1 --app YOUR-APP
   fly secrets set MIZAN_ADMIN_PASSWORD='a long random password' --app YOUR-APP
   fly deploy --remote-only --config fly.toml
   ```
3. Open `https://YOUR-APP.fly.dev/admin`, sign in and create an invite. Register with it, then add `https://YOUR-APP.fly.dev/mcp`, or the personal address that `/account` shows, to Claude or ChatGPT.

**Without a payment card, Fly stops every machine after five minutes**, whatever `fly.toml` says. The next request starts it again within seconds. Files, accounts and sign-ins survive; background jobs, schedules and open forms do not.

## Copying files to the server

`mizan_transfer_file` can copy from `/state/uploads` on the volume. Every account can read that folder. To put a file there:

```sh
fly ssh sftp put report.pdf /state/uploads/report.pdf --app YOUR-APP
```

One file can have up to 512 KB; `fs.maxWriteBytes` in `config.json` changes that, up to 16 MB.

## Installed programs

The image is Ubuntu 26.04 with common programs for shell commands: Git, Python with pandas and matplotlib, Node.js with pnpm, C and C++ compilers, database clients, ffmpeg, ImageMagick, pandoc and more. The full list is in the `Dockerfile`.

`pip install` and `npm install` work for every account. Only files in the workspace survive a restart of the machine, so install Python packages there: `python3 -m venv .venv && .venv/bin/pip install NAME`. `apt` does not, because commands never run as root. To add a program for everyone, put its name in the `Dockerfile` and deploy.

## The included policy

- Files, all commands and all public HTTPS hosts are allowed for every account. Registration needs an invite.
- Each account has its own workspace. Commands run in bubblewrap, which hides the other accounts' files.
- Changes made in `/admin` last until the next start, because the policy is part of the image. Edit `config.json` and deploy to keep them.
- `mizan-ws` keeps its data in `/state/state`. Another `MIZAN_STATE_DIR` makes existing accounts and files invisible. The first log lines show the folder and how many accounts it holds.
