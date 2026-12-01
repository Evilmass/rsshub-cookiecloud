# RSSHub Config Updater / CookieCloud Sync Service

[简体中文](/README.md) | English

A [easychen/CookieCloud](https://github.com/easychen/CookieCloud)-based cookie sync and extraction utility designed to simplify refreshing short-lived website cookies without manually editing environment variables and restarting services.

It supports two deployment modes with **zero external npm dependencies** (built purely on Node.js native `node:crypto` and `node:http`, supporting both CookieCloud `legacy` and `aes-128-cbc-fixed` end-to-end encryption formats):

- **Standalone HTTP API Mode (Recommended)**: Runs completely independently of RSSHub. Periodically fetches, decrypts, and resolves cookies using rules in `libs/cookies/*.js`, serving them over a token-authenticated HTTP API for any downstream service (check-in scripts, crawlers, internal tools, etc.).
- **Legacy RSSHub In-Process Mode**: Mounts into an RSSHub container to hot-reload RSSHub's in-memory configuration.

> **Note**: Not all websites are supported yet. Feel free to open an issue or follow [Contributing](#contributing) to add a new rule under `libs/cookies/` and open a PR.

---

## How It Works

When a cookie expires, log in again in your browser and push encrypted cookies to [easychen/CookieCloud](https://github.com/easychen/CookieCloud) via the browser extension. This service periodically fetches and decrypts the payload locally, filters non-expired cookies by domain/name/path rules in `libs/cookies/*.js`, and exposes the resolved key-value pairs via HTTP API or directly into RSSHub.

---

## Standalone Deployment (Recommended, Without RSSHub)

### 1. Quick Start (Docker Compose with Official Self-Hosted CookieCloud)

This repository includes [Dockerfile](/Dockerfile) and [docker-compose.yaml](/docker-compose.yaml), which launch the official `easychen/cookiecloud:latest` server alongside the standalone `cookiecloud-sync` service by default:

1. Copy the environment template, configure your secrets, and ensure the `cookiecloud-data` mount directory exists (required on NAS environments such as Synology DSM that do not auto-create bind mount directories):
   ```bash
   cp .env.example .env
   mkdir -p cookiecloud-data
   ```
   Set at least `COOKIE_CLOUD_UUID`, `COOKIE_CLOUD_PASSWORD`, and a strong random `SYNC_API_TOKEN` (e.g., via `openssl rand -hex 24`).
   > The repository includes `cookiecloud-data/.gitkeep` out of the box. If you copy `docker-compose.yaml` standalone or hit `Bind mount failed: '.../cookiecloud-data' does not exist`, create `cookiecloud-data` manually and ensure the container has read/write permission to it.
2. Build and start the stack:
   ```bash
   docker compose up -d --build
   ```
3. Point your browser's CookieCloud extension to `http://<your-server>:8088` with the matching UUID and password, then trigger an upload.
4. Verify the service and API:
   ```bash
   curl http://127.0.0.1:8089/health
   curl -H "Authorization: Bearer $SYNC_API_TOKEN" http://127.0.0.1:8089/cookies
   ```

> **Using an existing external CookieCloud server**: Set `COOKIE_CLOUD_HOST` in `.env` to your external URL (e.g., `https://your-cookiecloud.example.com`) and start only the sync service:
> ```bash
> docker compose up -d --build --no-deps cookiecloud-sync
> ```

### 2. Running Locally with Node.js (No `npm install` Needed)

Requires Node.js `>= 18`:

```bash
export COOKIE_CLOUD_HOST="http://127.0.0.1:8088"
export COOKIE_CLOUD_UUID="your-uuid"
export COOKIE_CLOUD_PASSWORD="your-password"
export SYNC_API_TOKEN="your-secret-token"
npm start
```

### 3. Standalone Environment Variables

See [.env.example](/.env.example) for the complete template:

| Variable Name | Description | Example | Default (blank if required) |
| --- | --- | --- | --- |
| `COOKIE_CLOUD_HOST` | CookieCloud server URL (also accepts `COOKIE_CLOUD_URL`) | `http://cookiecloud:8088` | Compose default: `http://cookiecloud:8088` |
| `COOKIE_CLOUD_UUID` | CookieCloud user key (UUID) | `your-uuid` | Required |
| `COOKIE_CLOUD_PASSWORD` | CookieCloud end-to-end encryption password | `your-password` | Required |
| `COOKIE_CLOUD_INTERVAL` | Sync interval in seconds (minimum `1`) | `1800` | Code default: `3600` / Compose default: `1800` |
| `COOKIE_CLOUD_DEBUG` | Set to `true` to log resolved cookie values | `false` | `false` |
| `COOKIE_CLOUD_PORT` | Host port mapped to self-hosted CookieCloud | `8088` | `8088` |
| `SYNC_HOST` | Bind address inside the standalone process | `0.0.0.0` | `0.0.0.0` |
| `SYNC_BIND_ADDRESS` | Host bind address in Docker Compose | `127.0.0.1` | `127.0.0.1` |
| `SYNC_PORT` | HTTP API port | `8089` | `8089` |
| `SYNC_API_TOKEN` | Bearer/header token protecting API endpoints | `random-hex-token` | Required in Compose (warns if empty locally) |

### 4. HTTP API Reference

- **Authentication**: All endpoints except `GET /health` require `SYNC_API_TOKEN` (verified with constant-time comparison) via either header:
  - `Authorization: Bearer <SYNC_API_TOKEN>`
  - `X-API-Token: <SYNC_API_TOKEN>`
- **Security & Resilience**:
  - Every response sets `Cache-Control: no-store` to prevent proxy caching of sensitive cookies.
  - On upstream fetch/decrypt failure, the service **retains the last known good cookie cache** and marks `/health` as `degraded`.
  - Concurrent `POST /sync` or `?refresh=1` requests are deduplicated into a single in-flight upstream fetch.

#### Endpoints

| Method & Path | Auth | Query Params | Description |
| --- | --- | --- | --- |
| `GET /health` | No | None | Health check returning status, `syncedAt`, and `keyCount` only (never exposes cookie values) |
| `GET /cookies` | Yes | `refresh=1` (or `remote=1`) | Returns all resolved keys as JSON; pass `refresh=1` to sync before responding |
| `GET /cookies/:key` | Yes | `format=text`, `refresh=1` | Returns a single key as JSON, or raw plain text with `format=text` |
| `POST /sync` | Yes | None | Immediately triggers a fetch, decryption, and rule resolution from CookieCloud |

#### Example Responses

- `GET /health` (`200`)
  ```json
  {
    "status": "ok",
    "syncedAt": "2026-12-01T06:30:00.000Z",
    "keyCount": 3,
    "hasError": false
  }
  ```
  > `status` values: `waiting` (initial sync not yet completed), `ok` (healthy), `degraded` (latest sync failed; serving cached values).

- `GET /cookies` (`200`)
  ```json
  {
    "syncedAt": "2026-12-01T06:30:00.000Z",
    "cookies": {
      "ANYROUTER_SESSION": "...",
      "ANYROUTER_REFRESH_TOKEN": "...",
      "ANYROUTER_COOKIES": "new_api_refresh=...; session=...; new_api_has_session=1;"
    }
  }
  ```

- `GET /cookies/:key` (`200` JSON, or raw string when `?format=text`)
  ```json
  {
    "key": "ANYROUTER_REFRESH_TOKEN",
    "value": "...",
    "syncedAt": "2026-12-01T06:30:00.000Z"
  }
  ```

- `POST /sync` (`200` on success / `502` on upstream failure)
  ```json
  {
    "ok": true,
    "syncedAt": "2026-12-01T06:30:00.000Z",
    "keys": ["ANYROUTER_SESSION", "ANYROUTER_REFRESH_TOKEN", "ANYROUTER_COOKIES"],
    "changedKeys": ["ANYROUTER_REFRESH_TOKEN"]
  }
  ```

- Common error status codes: `400` (malformed URL encoding), `401` (missing or invalid token), `404` (unknown route or key), `405` (method not allowed), `502` (upstream CookieCloud request or decryption failed).

#### Usage Examples

```bash
# Fetch all resolved cookies (JSON)
curl -H "Authorization: Bearer $SYNC_API_TOKEN" \
  "http://127.0.0.1:8089/cookies"

# Fetch a single key as raw text (handy for shell scripts)
curl -H "Authorization: Bearer $SYNC_API_TOKEN" \
  "http://127.0.0.1:8089/cookies/ANYROUTER_REFRESH_TOKEN?format=text"

# Force refresh before reading
curl -H "X-API-Token: $SYNC_API_TOKEN" \
  "http://127.0.0.1:8089/cookies/ANYROUTER_COOKIES?refresh=1&format=text"

# Trigger an immediate sync
curl -X POST -H "Authorization: Bearer $SYNC_API_TOKEN" \
  "http://127.0.0.1:8089/sync"
```

#### Cross-Container Access Over Docker Network

`docker-compose.yaml` defines a shared bridge network named `cookie-net`. Other containers can attach to it as an external network and query `http://cookiecloud-sync:8089` internally without exposing port `8089` publicly:

```yaml
services:
  my-worker:
    image: your-service:latest
    environment:
      COOKIE_API_URL: http://cookiecloud-sync:8089
      COOKIE_API_TOKEN: ${SYNC_API_TOKEN}
    networks:
      - cookie-net

networks:
  cookie-net:
    external: true
```

### 5. Security & Operations Tips

- **Network exposure**: `cookiecloud-sync` binds to `127.0.0.1:8089` on the host by default—avoid exposing it directly to the public internet. If your browser syncs to self-hosted CookieCloud (`8088`) over the internet, place it behind an HTTPS reverse proxy (e.g., Nginx/Caddy).
- **Updating rules without rebuilding**: `docker-compose.yaml` bind-mounts `./libs/cookies` read-only into `/app/libs/cookies`. After adding or editing a rule file, simply run `docker compose restart cookiecloud-sync`.

---

## Built-in Site Rules

The following rules are included under `libs/cookies/` (expired cookies are automatically skipped):

| Rule File | Domain | Output Keys | Notes |
| --- | --- | --- | --- |
| [anyrouter.js](/libs/cookies/anyrouter.js) | `anyrouter.top` | `ANYROUTER_SESSION`, `ANYROUTER_REFRESH_TOKEN`, `ANYROUTER_COOKIES` | Enforces cookie paths and excludes short-lived WAF cookies |
| [bilibili.js](/libs/cookies/bilibili.js) | `bilibili.com` | `BILIBILI_COOKIE_<DedeUserID>` | Dynamically names the key using `DedeUserID` |
| [javdb.js](/libs/cookies/javdb.js) | `javdb.com` | `JAVDB_SESSION` | Extracts `_jdb_session` |
| [weibo.js](/libs/cookies/weibo.js) | `weibo.cn` | `WEIBO_COOKIE` | Collects all valid cookies on the domain |
| [xiaohongshu.js](/libs/cookies/xiaohongshu.js) | `xiaohongshu.com` | `XIAOHONGSHU_COOKIE` | Collects all valid cookies on the domain |
| [zhihu.js](/libs/cookies/zhihu.js) | `zhihu.com` | `ZHIHU_COOKIES` | Combines `z_c0`, `__zse_ck`, and `d_c0` |

---

## AnyRouter Auth Cookie Sync

[libs/cookies/anyrouter.js](/libs/cookies/anyrouter.js) maps non-expired authentication cookies for `anyrouter.top` to the following keys (excluding short-lived WAF cookies such as `acw_tc`, `cdn_sec_tc`, and `acw_sc__v2`):

- `ANYROUTER_SESSION`: legacy `session` cookie on `path: "/"` (kept for backward compatibility)
- `ANYROUTER_REFRESH_TOKEN`: New-API `new_api_refresh` cookie on `path: "/api/user/auth"`
- `ANYROUTER_COOKIES`: combined cookie string containing `session`, `new_api_refresh`, and `new_api_has_session`

> **Note**: Upgraded `anyrouter.top` authenticates API requests with a short-lived Bearer JWT (`Authorization: Bearer ...`) rotated via `POST /api/user/auth/refresh` using `new_api_refresh`. This repository only syncs raw cookies from CookieCloud and **never calls the refresh endpoint**, avoiding refresh-token rotation that would invalidate the browser session.

When integrating with `anyrouter-check-in`, you can either:
1. **Query the standalone HTTP API**: Call `GET http://cookiecloud-sync:8089/cookies/ANYROUTER_REFRESH_TOKEN?format=text` or `GET /cookies/ANYROUTER_COOKIES` so check-in clients do not need to duplicate decryption or rule logic.
2. **Pull from CookieCloud directly**: Configure the same `COOKIE_CLOUD_HOST`, `COOKIE_CLOUD_UUID`, and `COOKIE_CLOUD_PASSWORD` in the check-in service.

---

## Legacy RSSHub In-Process Mode

If you still want to run this repository directly inside the RSSHub container to hot-reload RSSHub's in-memory configuration:

1. Deploy [easychen/CookieCloud](https://github.com/easychen/CookieCloud) yourself.
2. Map the root directory of this repository to `/app/cookiecloud` in the RSSHub container.
3. Add the following environment variables:

   | Variable Name | Description | Example | Default (blank if required) |
   | --- | --- | --- | --- |
   | `COOKIE_CLOUD_HOST` | CookieCloud server address | `http://cookiecloud:8088` | |
   | `COOKIE_CLOUD_UUID` | User key · UUID | `uuid` | |
   | `COOKIE_CLOUD_PASSWORD` | End-to-end encryption password | `password` | |
   | `COOKIE_CLOUD_INTERVAL` | Update interval in seconds | `3600` | `3600` |
   | `COOKIE_CLOUD_DEBUG` | Set to `true` to allow `/cookiecloud/:keys?` to return config values | `true` | `false` |
4. Change the RSSHub container command to `node /app/cookiecloud/index.js`.
5. The log message `CookieCloud loaded.` indicates a successful load.

Example:

```yaml
services:
  rsshub:
    image: diygod/rsshub:chromium-bundled
    restart: always
    ports:
      - 1200:1200
      - 4651:4651
    env_file: stack.env
    volumes:
      - ./cookiecloud:/app/cookiecloud
    environment:
      COOKIE_CLOUD_HOST: 'http://cookiecloud:8088'
      COOKIE_CLOUD_UUID: 'rsshub'
      COOKIE_CLOUD_PASSWORD: 'rsshub-pwd'
      COOKIE_CLOUD_INTERVAL: 3600
    command: ["node", "/app/cookiecloud/index.js"]
  cookiecloud:
    image: easychen/cookiecloud:latest
    volumes:
      - ./cookiecloud-data:/data/api/data
    restart: always
```

---

## Local Testing

The project uses Node.js's built-in test runner (`node:test`) with zero external dependencies:

```bash
npm test
```

---

## Contributing

To add a synchronization rule for a new website, create a `.js` file under [libs/cookies](/libs/cookies).

### Examples

- [Xiaohongshu](https://docs.rsshub.app/zh/routes/social-media#%E5%B0%8F%E7%BA%A2%E4%B9%A6)
  ```js
  export default {
      "XIAOHONGSHU_COOKIE": [
          {
              "domain": "xiaohongshu.com"
          }
      ]
  };
  ```
- [javdb.com](https://docs.rsshub.app/zh/routes/multimedia#javdb)
  ```js
  export default {
      "JAVDB_SESSION": [
          {
              "domain": "javdb.com",
              "name": "_jdb_session"
          }
      ]
  };
  ```

### Rule Field Reference

- Each JS file exports a default object where each key is the target environment variable / API key name and each value is an array of matching rules.
- Rules are evaluated sequentially; unless `keyName` is specified, matching stops after the first matching rule. Each rule supports:

| Name | Type | Optional | Description | Example |
| --- | --- | --- | --- | --- |
| `domain` | `string` | No | Cookie domain (matches the exact domain and its subdomains; rejects lookalike suffixes) | `xiaohongshu.com` |
| `name` | `string \| string[]` | Yes | Cookie name: exact match returning raw value for a string, or collects matching cookies for an array; omit to collect all valid cookies on the domain | `_jdb_session`, `["z_c0", "__zse_ck", "d_c0"]` |
| `path` | `string` | Yes | Exact cookie path filter; omit to match any path | `/`, `/api/user/auth` |
| `keyName` | `(queryCookie) => string` | Yes | Function to compute the output key dynamically (see [libs/cookies/bilibili.js](/libs/cookies/bilibili.js)) | `(query) => \`BILIBILI_COOKIE_${uid}\`` |
