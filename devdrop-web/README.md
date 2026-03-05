# DevDrop Web

Web UI for DevDrop file sharing. Runs locally and connects to either local or deployed API.

## Run

```bash
# From project root
cd devdrop-web
npm install
npm run dev
```

Open http://localhost:5173

## API URL

- **Local backend**: `http://localhost:8787` (default)
- **Deployed backend**: `https://devdrop-api.<your-subdomain>.workers.dev`

Enter the API URL in the config section and click Save. The value is stored in localStorage.

## Flow

1. Enter API URL (or use default localhost)
2. Choose a file
3. Select expiry (1 hour, 24 hours, 7 days)
4. Click "Create & Upload"
5. Copy the share link
