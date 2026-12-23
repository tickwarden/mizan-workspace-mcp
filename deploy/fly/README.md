# Fly.io deployment (AI-written)

Run from the repository root. Edit `app` in `fly.toml` first.

```bash
fly apps create YOUR-APP
fly volumes create mizan_data --size 1 --region ams -a YOUR-APP
fly secrets set MIZAN_ADMIN_PASSWORD="$(openssl rand -base64 24)" MIZAN_PUBLIC_URL=https://YOUR-APP.fly.dev -a YOUR-APP
fly deploy . --config deploy/fly/fly.toml --dockerfile deploy/fly/Dockerfile -a YOUR-APP
fly ssh console -a YOUR-APP -C "su-exec node node /app/src/cli.js account invite"
```

Set your own admin password if you want to use `/admin`; the generated one is not shown again.
