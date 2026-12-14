# Dropzone Lite

A small full-stack file-sharing web app: create an account, upload files, download them again.
Files are private to the account that uploaded them.

Built with Node.js + Express + a tiny JSON store, so there are no native dependencies and no
database to install.

## Features

- Username/password accounts with scrypt password hashing
- Signed, `HttpOnly`, `SameSite=Lax` session cookies (7 days)
- Drag & drop uploads with progress bar, per-file size limit and per-user storage quota
- Download and delete your own files; nobody else can see or touch them
- Rate limiting on login/registration, CSRF origin check, security headers
- Zero external services: metadata in `data/db.json`, files in `data/uploads/`
- Dockerfile, Render blueprint, and GitHub Actions CI included

## Quick start

```bash
npm install
cp .env.example .env        # Windows: copy .env.example .env
node --env-file=.env server.js
```

Then open <http://localhost:3000>.

On Windows you can also just double-click **`start.bat`** — it installs dependencies, creates
`.env` with a random secret if needed, opens the browser, and runs the server. Keep that window
open while you use the app; closing it stops the server.

> Node 20+ is required. `--env-file` is built into Node 20.6+, so you don't need dotenv.

Without a `.env` file:

```bash
npm start
```

The app will use port 3000, `./data` for storage, and a random session secret. That is fine for
local testing but **not** for production — sessions reset on restart.

## Configuration

| Variable         | Default  | Meaning                                                        |
| ---------------- | -------- | -------------------------------------------------------------- |
| `PORT`           | `3000`   | HTTP port                                                      |
| `SESSION_SECRET` | random   | HMAC key for session cookies. **Required** when `NODE_ENV=production`. |
| `DATA_DIR`       | `./data` | Where `db.json` and `uploads/` live. Mount a volume here.       |
| `MAX_FILE_MB`    | `25`     | Maximum size of one upload                                     |
| `QUOTA_MB`       | `500`    | Total storage per user                                         |
| `NODE_ENV`       | —        | Set to `production` behind HTTPS (secure cookies, strict secret) |

Generate a secret:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## API

All endpoints are JSON except the upload/download routes.

| Method   | Path                      | Auth | Description                          |
| -------- | ------------------------- | ---- | ------------------------------------ |
| `POST`   | `/api/auth/register`      | —    | `{ username, password }` → account   |
| `POST`   | `/api/auth/login`         | —    | `{ username, password }` → account   |
| `POST`   | `/api/auth/logout`        | —    | Clears the session cookie            |
| `GET`    | `/api/me`                 | —    | `{ user }` or `{ user: null }`       |
| `GET`    | `/api/files`              | ✓    | List files + usage                   |
| `POST`   | `/api/files`              | ✓    | multipart form field `file`          |
| `GET`    | `/api/files/:id/download` | ✓    | Download a file you own              |
| `DELETE` | `/api/files/:id`          | ✓    | Delete a file you own                |

## Tests

```bash
npm test
```

The integration tests boot the real server on a random port with a temporary data directory and
cover registration, login, upload, download, deletion, and cross-account isolation.

## Deploy

### Render (one click-ish)

1. Push this repo to GitHub.
2. In Render: **New → Blueprint**, pick the repo. `render.yaml` creates the web service,
   generates `SESSION_SECRET`, and mounts a 1 GB persistent disk at `/var/data`.
3. Deploy.

> Persistent disks require a paid instance type on Render. On the free tier you can remove the
> `disk` block, but uploaded files will be lost on every deploy/restart.

### Docker

```bash
docker build -t dropzone-lite .
docker run -p 3000:3000 -e SESSION_SECRET=change-me -v dropzone-data:/app/data dropzone-lite
```

### Any VPS / Fly / Railway

Set `NODE_ENV=production`, a strong `SESSION_SECRET`, and a persistent `DATA_DIR`, then run
`npm ci --omit=dev && npm start`.

## Project layout

```
server.js              entry point
src/app.js             Express app, routes, auth middleware
src/auth.js            scrypt hashing + signed session tokens
src/store.js           JSON persistence for users/files
public/                static frontend (HTML/CSS/JS, no build step)
test/app.test.js       node:test integration tests
render.yaml            Render blueprint
Dockerfile             container image
.github/workflows/     CI (Node 20 & 22)
```

## Security notes

- Passwords are hashed with scrypt (N=16384) and compared in constant time.
- Sessions are HMAC-SHA256 signed; cookies are `HttpOnly`, `SameSite=Lax`, and `Secure` in production.
- Uploaded bytes are stored under random UUID filenames, so user-supplied names never touch the filesystem path.
- Ownership is checked on every file operation; other users get a 404.
- State-changing requests with a foreign `Origin` are rejected.

This is a compact starter, not a hardened product. For real-world use add: email verification,
password reset, HTTPS termination, backups of `DATA_DIR`, antivirus scanning for uploads, and a
proper database/object store if you expect more than one instance.
