# NotionYar

NotionYar is a Telegram bot and installable web app for Life Tracker, daily habits,
Salah and Quran records backed by Notion.

## Android app

The `android/` project is a small native Android shell around the same production
web app. This keeps the backend, web login, Telegram integration and offline outbox
in one place while providing an installable Android experience. Build it with
Android Studio or `android\gradlew.bat assembleDebug`. The resulting APK uses
`https://notionyar.rjbzmhd.ir/` by default and accepts `-PwebAppUrl=...` for staging.

## Web access

The same application can be opened directly from a browser. Telegram users are
authenticated with Telegram `initData`; direct web users sign in with a secure,
signed, `HttpOnly` session cookie.

1. Copy `.env.example` values into the existing `.env` and replace placeholders.
2. Set the domain and host variables:

   ```dotenv
   # Optional: these can also be set from Telegram -> /admin
   WEB_LOGIN_USERNAME=your_username
   WEBAPP_URL=https://notionyar.example.com
   ALLOWED_HOSTS=notionyar.example.com
   CORS_ORIGINS=https://notionyar.example.com
   WEB_COOKIE_SECURE=true
   ALLOW_DEV_BYPASS=false
   ```

3. Start exactly one application process:

   ```powershell
   .\venv\Scripts\python.exe main.py
   ```

Do not run multiple Uvicorn workers. Every process starts Telegram polling and the
nightly scheduler, so multiple workers would duplicate bot updates and reminders.

## Domain and HTTPS

### Railway

1. Open the deployed service and go to `Settings -> Networking -> Public Networking`.
2. Choose `Custom Domain`, enter the domain, and select the port used by `$PORT`.
3. Add both DNS records Railway displays: the routing `CNAME` (or flattened
   `CNAME`/`ALIAS`/`ANAME` for an apex domain) and the ownership verification `TXT`.
4. After Railway verifies the domain and provisions HTTPS, set these service variables:

   ```dotenv
   WEBAPP_URL=https://app.example.com
   ALLOWED_HOSTS=app.example.com
   CORS_ORIGINS=https://app.example.com
   WEB_COOKIE_SECURE=true
   WEB_CREDENTIALS_FILE=/app/data/web_credentials.json
   # WEB_SESSION_SECRET is optional; the app generates and persists it automatically.
   ```

5. Set `DATABASE_URL` to a PostgreSQL connection string (for example, Supabase Free Tier
   Session or Transaction Pooler). NotionYar automatically creates the `notionyar_app_state`
   table and stores reminder settings, web login credentials, and the web session key there
   so no Railway Volume is needed across deployments or account migrations. (If `DATABASE_URL`
   is not set, it falls back to local files in `/app/data`.)
6. Redeploy or restart the service. On startup, NotionYar updates Telegram's chat
   menu button to `WEBAPP_URL`, so the Mini App and browser use the same deployment.

The deployment health endpoint is `https://app.example.com/health` and should return
`{"status":"ok"}`. Use the exact public HTTP service port assigned to `$PORT` in
Railway's custom-domain target settings.

Railway does not publish a static IP for custom domains; do not create an `A` record
for it. If Cloudflare proxying is enabled, use `Full` SSL mode and keep the Railway
verification `TXT` record in place.

### Self-hosted server

For a server with a static IP, create an `A` or `AAAA` record for the chosen
subdomain. Keep the Python app bound to its internal port and place an HTTPS reverse
proxy in front of it. A minimal Caddy configuration is:

```caddyfile
notionyar.example.com {
    reverse_proxy 127.0.0.1:8000
}
```

Caddy provisions and renews HTTPS automatically. HTTPS is required for secure web
cookies, Telegram Mini Apps and service workers outside `localhost`.

## Offline behavior

After the first successful online visit, the PWA caches its shell and recently read
API data. Offline changes are confirmed after they are saved to IndexedDB. They
remain attached to the account across reloads and logout, and are replayed in order
when that account reconnects. The header badge shows the queue and can be pressed
to retry synchronization.

The database button in the header opens the JSON backup tools for the current
tab. Online copies collect server data, and offline copies include the cached
data and pending changes available on the device. The backup marks sections it
could not fetch. Imported copies can be viewed and downloaded from the same tab
after a reload. A restored copy is a local archive, with server records and the
live sync queue kept separate. Backups include note content and attachment links
where available. Keep a downloaded copy outside the browser to recover data after
the browser or device storage is cleared.

Web credentials can be created or changed from Telegram: open `/admin`, choose
`🔐 تنظیم ورود نسخه وب`, then send the username and password. The password message is
deleted after processing. The web admin panel can also change credentials later.
`WEB_SESSION_SECRET` is optional; if it is missing, a cryptographically random key is
created in `/app/data/web_session_secret.txt`. A Railway Volume mounted at `/app/data`
is required for that generated key and the credentials to survive a new deploy.
Password changes rotate the session version and invalidate older browser sessions.

Use the web logout button on shared devices. Logout clears cached API responses
and ends access to account-specific backups and pending changes until the next login.

## Markdown notes

The Notes dialog includes a live Markdown editor and safe preview. Saving converts
headings, lists, tasks, quotes, code fences, equations, dividers, tables and remote
images to native Notion blocks. Reader/editor preferences are stored per account on
the current device. Existing note blocks are only replaced when the Markdown content
itself has changed, so property-only edits keep unsupported Notion blocks intact.

## Local web-login test

For local HTTP only, use `WEB_COOKIE_SECURE=false`. Restore it to `true` before
deploying behind HTTPS. `ALLOW_DEV_BYPASS=true` is only for isolated local testing.
