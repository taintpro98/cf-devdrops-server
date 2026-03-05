# DevDrop

Minimal file sharing service built on the Cloudflare stack. Upload a file, get a share link that expires.

## Architecture

```
┌─────────────┐     ┌─────────────┐     ┌─────────────┐
│ api-worker  │────▶│   Queue     │────▶│event-consumer│
│  (Hono)    │     │download-events│    │  (batch)    │
└─────┬──────┘     └─────────────┘     └──────┬──────┘
      │                                        │
      ▼                                        ▼
┌─────────────┐     ┌─────────────┐     ┌─────────────┐
│     D1     │     │     R2      │     │     KV      │
│  (metadata)│     │  (files)    │     │  (cache)    │
└─────────────┘     └──────┬──────┘     └─────────────┘
                          │
      ┌───────────────────┘
      ▼
┌─────────────┐
│cleanup-worker│  (cron every 5 min)
└─────────────┘
```

## Folder Structure

```
cf-devdrops-server/
├── package.json
├── tsconfig.json
├── .dev.vars.example
├── .gitignore
├── README.md
├── devdrop-web/          # Web UI (local only)
│   ├── package.json
│   ├── src/
│   │   ├── main.ts
│   │   └── main.css
│   └── index.html
├── workers/
│   ├── api-worker/
│   │   ├── wrangler.toml
│   │   ├── migrations/
│   │   │   └── 0001_init.sql
│   │   └── src/
│   │       └── index.ts
│   ├── event-consumer/
│   │   ├── wrangler.toml
│   │   └── src/
│   │       └── index.ts
│   └── cleanup-worker/
│       ├── wrangler.toml
│       └── src/
│           └── index.ts
```

## Prerequisites

- Node.js 18+
- Wrangler CLI: `npm install -g wrangler`
- Cloudflare account (login: `wrangler login`)

## Deployment Steps

### 1. Install dependencies

```bash
npm install
```

### 2. Create Cloudflare resources

```bash
# D1 database
wrangler d1 create devdrop-db

# R2 bucket
wrangler r2 bucket create devdrop-files

# KV namespace
wrangler kv namespace create DEVDROP_CACHE

# Queue
wrangler queues create download-events
```

### 3. Update wrangler configs with IDs

After creating resources, copy the IDs into the wrangler files:

- **api-worker/wrangler.toml**: Replace `YOUR_D1_DATABASE_ID` and `YOUR_KV_NAMESPACE_ID`
- **event-consumer/wrangler.toml**: Replace `YOUR_D1_DATABASE_ID`
- **cleanup-worker/wrangler.toml**: Replace `YOUR_D1_DATABASE_ID`

For KV, use the **id** from `wrangler kv namespace create` output (not the preview id).

### 4. Run migrations

```bash
# Local (for dev)
npm run db:migrate

# Remote (for production)
npm run db:migrate:remote
```

### 5. Set secrets

```bash
cd workers/api-worker
wrangler secret put ADMIN_SECRET -c wrangler.toml
# Enter your admin secret when prompted
```

### 6. Deploy workers

```bash
npm run deploy
```

Or deploy individually:

```bash
npm run deploy:api
npm run deploy:consumer
npm run deploy:cleanup
```

## Local Development

### 1. Setup

```bash
npm install
cp .dev.vars.example .dev.vars
# Edit .dev.vars and set ADMIN_SECRET
```

### 2. Create local resources (first time)

```bash
# D1 - creates local DB
wrangler d1 create devdrop-db -c workers/api-worker/wrangler.toml

# R2 - creates local bucket
wrangler r2 bucket create devdrop-files -c workers/api-worker/wrangler.toml

# KV - creates local namespace
wrangler kv namespace create DEVDROP_CACHE -c workers/api-worker/wrangler.toml

# Queue
wrangler queues create download-events
```

Update the wrangler configs with the returned IDs.

### 3. Run migrations (local)

```bash
npm run db:migrate
```

### 4. Start API worker

```bash
npm run dev
```

API runs at `http://localhost:8787`.

For queue consumer testing, run in another terminal:

```bash
npm run dev:consumer
```

Note: Cron (cleanup-worker) does not run in local dev. Use `wrangler dev` with `--test-scheduled` to trigger manually, or deploy to test.

### 5. Web UI (optional)

```bash
npm run web
```

Opens http://localhost:5173. Configure API URL (local or cloud) in the UI. See `devdrop-web/README.md`.

## Example curl Commands

Replace `BASE_URL` with your deployed URL (e.g. `https://devdrop-api.<your-subdomain>.workers.dev`) or `http://localhost:8787` for local.

### 1. Create a drop

```bash
BASE_URL="http://localhost:8787"

curl -X POST "$BASE_URL/drops" \
  -H "Content-Type: application/json" \
  -d '{
    "filename": "hello.txt",
    "contentType": "text/plain",
    "expiresInSeconds": 3600
  }'
```

Response:
```json
{
  "id": "uuid-here",
  "token": "abc123xyz",
  "uploadUrl": "http://localhost:8787/upload/uuid-here",
  "shareUrl": "http://localhost:8787/d/abc123xyz",
  "expiresAt": 1234567890
}
```

### 2. Upload file

```bash
# Use id and uploadUrl from step 1
DROP_ID="<id-from-response>"

echo "Hello from DevDrop!" > hello.txt

curl -X PUT "$BASE_URL/upload/$DROP_ID" \
  -H "Content-Type: text/plain" \
  -H "Content-Length: $(wc -c < hello.txt)" \
  --data-binary @hello.txt
```

### 3. Download file (public)

```bash
# Use token from step 1
TOKEN="<token-from-response>"

curl -O -J "$BASE_URL/d/$TOKEN"
```

### 4. Get top 10 stats (cached 60s)

```bash
curl "$BASE_URL/stats/top"
```

### 5. Soft delete (admin only)

```bash
ADMIN_SECRET="your-admin-secret"
DROP_ID="<id-to-delete>"

curl -X DELETE "$BASE_URL/drops/$DROP_ID" \
  -H "Authorization: Bearer $ADMIN_SECRET"
```

### Full flow example

```bash
#!/bin/bash
BASE_URL="http://localhost:8787"

# 1. Create drop
RESP=$(curl -s -X POST "$BASE_URL/drops" \
  -H "Content-Type: application/json" \
  -d '{"filename":"test.txt","contentType":"text/plain","expiresInSeconds":86400}')

ID=$(echo $RESP | jq -r '.id')
TOKEN=$(echo $RESP | jq -r '.token')
UPLOAD_URL=$(echo $RESP | jq -r '.uploadUrl')
SHARE_URL=$(echo $RESP | jq -r '.shareUrl')

echo "Created: $SHARE_URL"

# 2. Upload
echo "Hello World" > /tmp/test.txt
curl -s -X PUT "$UPLOAD_URL" -H "Content-Type: text/plain" --data-binary @/tmp/test.txt

# 3. Download
curl -s -O -J "$SHARE_URL"
cat test.txt
```

## API Reference

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | /drops | Create drop, returns upload + share URLs |
| PUT | /upload/:id | Upload file to R2 (max 10MB) |
| GET | /d/:token | Public download (streams from R2) |
| DELETE | /drops/:id | Soft delete (requires `Authorization: Bearer ADMIN_SECRET`) |
| GET | /stats/top | Top 10 downloaded files (KV cached 60s) |

## Limits

- Max file size: 10MB
- Default expiry: 24 hours
- Stats cache TTL: 60 seconds
- Cleanup cron: every 5 minutes
