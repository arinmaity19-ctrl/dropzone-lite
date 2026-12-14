import express from 'express';
import multer from 'multer';
import cookieParser from 'cookie-parser';
import path from 'node:path';
import fsp from 'node:fs/promises';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { Store } from './store.js';
import {
  SESSION_COOKIE,
  SESSION_MAX_AGE_MS,
  createSession,
  hashPassword,
  verifyPassword,
  verifySession,
} from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const USERNAME_RE = /^[a-zA-Z0-9_.-]{3,32}$/;

function publicUser(user) {
  return { id: user.id, username: user.username, createdAt: user.createdAt };
}

function hashIp(ip) {
  return crypto.createHash('sha256').update(String(ip)).digest('hex').slice(0, 16);
}

/** Very small fixed-window rate limiter, keyed by IP hash. */
function rateLimit({ windowMs, max }) {
  const hits = new Map();
  return (req, res, next) => {
    const key = hashIp(req.ip);
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    entry.count += 1;
    if (entry.count > max) {
      res.set('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
      return res.status(429).json({ error: 'Too many attempts. Try again later.' });
    }
    return next();
  };
}

export async function createApp(options = {}) {
  const isProd = (options.env || process.env.NODE_ENV) === 'production';
  const dataDir = options.dataDir || process.env.DATA_DIR || path.join(process.cwd(), 'data');
  const secret = options.secret || process.env.SESSION_SECRET;

  if (!secret) {
    if (isProd) {
      throw new Error('SESSION_SECRET must be set in production.');
    }
    console.warn('[warn] SESSION_SECRET not set; using a random one (sessions reset on restart).');
  }
  const sessionSecret = secret || crypto.randomBytes(32).toString('hex');

  const maxFileBytes = Number(options.maxFileBytes || process.env.MAX_FILE_MB || 25) * 1024 * 1024;
  const quotaBytes = Number(options.quotaBytes || process.env.QUOTA_MB || 500) * 1024 * 1024;

  const store = new Store(dataDir);
  await store.init();

  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, store.uploadDir),
      filename: (_req, _file, cb) => cb(null, crypto.randomUUID()),
    }),
    limits: { fileSize: maxFileBytes, files: 1 },
  });

  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'DENY');
    res.set('Referrer-Policy', 'same-origin');
    next();
  });

  app.use(cookieParser());
  app.use(express.json({ limit: '16kb' }));
  app.use(express.static(PUBLIC_DIR, { index: 'index.html', maxAge: isProd ? '1h' : 0 }));

  // Block cross-origin state-changing requests (basic CSRF guard on top of
  // SameSite=Lax cookies). Proxies such as Cloudflare Tunnel or CodeSandbox may
  // rewrite Host, so also trust X-Forwarded-Host, PUBLIC_URL, and the browser's
  // own same-origin signal.
  app.use((req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();

    // Sec-Fetch-Site is set by the browser and cannot be forged by page
    // scripts, so a same-origin request is safe even if a proxy rewrote Host.
    if (req.headers['sec-fetch-site'] === 'same-origin') return next();

    const origin = req.headers.origin;
    if (!origin) return next();

    let originHost;
    try {
      originHost = new URL(origin).host;
    } catch {
      return res.status(403).json({ error: 'Bad Origin header.' });
    }

    const allowed = new Set();
    if (req.headers.host) allowed.add(req.headers.host);
    const forwardedHost = req.headers['x-forwarded-host'];
    if (forwardedHost) {
      const first = String(forwardedHost).split(',')[0].trim();
      if (first) allowed.add(first);
    }
    if (process.env.PUBLIC_URL) {
      try {
        allowed.add(new URL(process.env.PUBLIC_URL).host);
      } catch {
        /* ignore malformed PUBLIC_URL */
      }
    }

    if (!allowed.has(originHost)) {
      return res.status(403).json({ error: 'Cross-origin request blocked.' });
    }
    return next();
  });

  function requireAuth(req, res, next) {
    const payload = verifySession(req.cookies?.[SESSION_COOKIE], sessionSecret);
    const user = payload ? store.findUserById(payload.uid) : null;
    if (!user) return res.status(401).json({ error: 'Not signed in.' });
    req.user = user;
    return next();
  }

  function setSession(res, user) {
    res.cookie(SESSION_COOKIE, createSession(user.id, sessionSecret), {
      httpOnly: true,
      sameSite: 'lax',
      secure: isProd,
      path: '/',
      maxAge: SESSION_MAX_AGE_MS,
    });
  }

  function shareBase(req) {
    const configured = process.env.PUBLIC_URL?.trim().replace(/\/+$/, '');
    return configured || `${req.protocol}://${req.get('host')}`;
  }

  function ownFileJson(file, base) {
    return {
      id: file.id,
      name: file.name,
      size: file.size,
      mime: file.mime,
      createdAt: file.createdAt,
      shareToken: file.shareToken || null,
      shareUrl: file.shareToken && base ? `${base}/s/${file.shareToken}` : null,
      sharedWith: (file.sharedWith || [])
        .map((uid) => store.findUserById(uid))
        .filter(Boolean)
        .map((u) => ({ id: u.id, username: u.username })),
    };
  }

  function canAccessFile(file, userId) {
    return file.userId === userId || (file.sharedWith || []).includes(userId);
  }

  const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30 });

  // --- auth ----------------------------------------------------------------

  app.post('/api/auth/register', authLimiter, async (req, res, next) => {
    try {
      const username = String(req.body?.username ?? '').trim();
      const password = String(req.body?.password ?? '');

      if (!USERNAME_RE.test(username)) {
        return res.status(400).json({
          error: 'Username must be 3-32 characters: letters, numbers, dot, dash or underscore.',
        });
      }
      if (password.length < 8 || password.length > 200) {
        return res.status(400).json({ error: 'Password must be 8-200 characters.' });
      }
      if (store.findUserByUsername(username)) {
        return res.status(409).json({ error: 'That username is taken.' });
      }

      const user = await store.createUser({
        username,
        passwordHash: await hashPassword(password),
      });
      setSession(res, user);
      return res.status(201).json({ user: publicUser(user) });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/auth/login', authLimiter, async (req, res, next) => {
    try {
      const username = String(req.body?.username ?? '').trim();
      const password = String(req.body?.password ?? '');
      const user = store.findUserByUsername(username);

      // Always run a hash comparison to keep timing roughly constant.
      const ok = user
        ? await verifyPassword(password, user.passwordHash)
        : await verifyPassword(password, 'scrypt$16384$8$1$AAAA$AAAA');

      if (!user || !ok) {
        return res.status(401).json({ error: 'Wrong username or password.' });
      }
      setSession(res, user);
      return res.json({ user: publicUser(user) });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/auth/logout', (_req, res) => {
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.status(204).end();
  });

  app.get('/api/me', (req, res) => {
    const payload = verifySession(req.cookies?.[SESSION_COOKIE], sessionSecret);
    const user = payload ? store.findUserById(payload.uid) : null;
    res.json({ user: user ? publicUser(user) : null });
  });

  // --- files ---------------------------------------------------------------

  app.get('/api/files', requireAuth, (req, res) => {
    const base = shareBase(req);
    const files = store.listFiles(req.user.id).map((f) => ownFileJson(f, base));
    const shared = store.listSharedWithMe(req.user.id).map((f) => {
      const owner = store.findUserById(f.userId);
      return {
        id: f.id,
        name: f.name,
        size: f.size,
        mime: f.mime,
        createdAt: f.createdAt,
        owner: owner ? owner.username : 'unknown',
      };
    });
    res.json({
      files,
      shared,
      usage: { used: store.usedBytes(req.user.id), quota: quotaBytes },
    });
  });

  app.post('/api/files', requireAuth, (req, res, next) => {
    upload.single('file')(req, res, async (err) => {
      if (err) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return res.status(413).json({ error: `File is larger than ${Math.round(maxFileBytes / 1024 / 1024)} MB.` });
        }
        return next(err);
      }
      if (!req.file) return res.status(400).json({ error: 'No file was uploaded.' });

      try {
        const used = store.usedBytes(req.user.id);
        if (used + req.file.size > quotaBytes) {
          await fsp.unlink(req.file.path).catch(() => {});
          return res.status(413).json({
            error: `Storage quota exceeded (${Math.round(quotaBytes / 1024 / 1024)} MB total).`,
          });
        }

        // Keep only a sane, display-safe name; bytes live under the random id.
        const original = path.basename(req.file.originalname || 'file').slice(0, 200) || 'file';

        const file = await store.addFile({
          id: req.file.filename,
          userId: req.user.id,
          name: original,
          size: req.file.size,
          mime: req.file.mimetype,
        });

        return res.status(201).json({
          file: { id: file.id, name: file.name, size: file.size, mime: file.mime, createdAt: file.createdAt },
          usage: { used: store.usedBytes(req.user.id), quota: quotaBytes },
        });
      } catch (e) {
        return next(e);
      }
    });
  });

  app.get('/api/files/:id/download', requireAuth, (req, res, next) => {
    const file = store.getFile(req.params.id);
    if (!file || !canAccessFile(file, req.user.id)) {
      return res.status(404).json({ error: 'File not found.' });
    }

    res.type('application/octet-stream');
    return res.download(path.join(store.uploadDir, file.id), file.name, (err) => {
      if (err && !res.headersSent) next(err);
    });
  });

  app.delete('/api/files/:id', requireAuth, async (req, res, next) => {
    try {
      const file = store.getFile(req.params.id);
      if (!file || file.userId !== req.user.id) {
        return res.status(404).json({ error: 'File not found.' });
      }
      await store.removeFile(file.id);
      return res.status(204).end();
    } catch (err) {
      return next(err);
    }
  });

  // --- sharing -------------------------------------------------------------

  app.post('/api/files/:id/share/link', requireAuth, async (req, res, next) => {
    try {
      const file = store.getFile(req.params.id);
      if (!file || file.userId !== req.user.id) {
        return res.status(404).json({ error: 'File not found.' });
      }
      let token = file.shareToken;
      if (!token) {
        token = crypto.randomBytes(24).toString('base64url');
        await store.setShareToken(file.id, token);
      }
      return res.json({
        token,
        url: `${shareBase(req)}/s/${token}`,
      });
    } catch (err) {
      return next(err);
    }
  });

  app.delete('/api/files/:id/share/link', requireAuth, async (req, res, next) => {
    try {
      const file = store.getFile(req.params.id);
      if (!file || file.userId !== req.user.id) {
        return res.status(404).json({ error: 'File not found.' });
      }
      await store.setShareToken(file.id, null);
      return res.status(204).end();
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/files/:id/share', requireAuth, async (req, res, next) => {
    try {
      const file = store.getFile(req.params.id);
      if (!file || file.userId !== req.user.id) {
        return res.status(404).json({ error: 'File not found.' });
      }

      const username = String(req.body?.username ?? '').trim();
      if (!username) {
        return res.status(400).json({ error: 'Enter a username.' });
      }

      const target = store.findUserByUsername(username);
      if (!target) {
        return res.status(404).json({ error: 'No account with that username.' });
      }
      if (target.id === req.user.id) {
        return res.status(400).json({ error: 'You already own this file.' });
      }

      const updated = await store.addSharedUser(file.id, target.id);
      return res.status(201).json({ sharedWith: ownFileJson(updated, shareBase(req)).sharedWith });
    } catch (err) {
      return next(err);
    }
  });

  app.delete('/api/files/:id/share/:userId', requireAuth, async (req, res, next) => {
    try {
      const file = store.getFile(req.params.id);
      if (!file || file.userId !== req.user.id) {
        return res.status(404).json({ error: 'File not found.' });
      }
      await store.removeSharedUser(file.id, req.params.userId);
      return res.status(204).end();
    } catch (err) {
      return next(err);
    }
  });

  // Share links require a signed-in account: anonymous visitors are sent to
  // the app with the token preserved so they can sign in or register first.
  app.get('/s/:token', (req, res, next) => {
    const file = store.findByShareToken(req.params.token);
    if (!file) {
      return res
        .status(404)
        .type('html')
        .send(
          '<!doctype html><meta charset="utf-8"><title>Link not found</title>' +
            '<body style="font-family:system-ui;background:#0b0f16;color:#e7edf7;padding:48px">' +
            '<h1>Link not found</h1><p>This share link was revoked or never existed.</p>' +
            '<p><a style="color:#5eead4" href="/">Go to Dropzone Lite</a></p></body>',
        );
    }

    const payload = verifySession(req.cookies?.[SESSION_COOKIE], sessionSecret);
    const user = payload ? store.findUserById(payload.uid) : null;
    if (!user) {
      return res.redirect(302, `/?share=${encodeURIComponent(file.shareToken)}`);
    }

    res.type('application/octet-stream');
    return res.download(path.join(store.uploadDir, file.id), file.name, (err) => {
      if (err && !res.headersSent) next(err);
    });
  });

  // --- errors --------------------------------------------------------------

  app.use((err, _req, res, _next) => {
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Invalid JSON body.' });
    }
    console.error(err);
    return res.status(500).json({ error: 'Something went wrong.' });
  });

  app.locals.store = store;
  return app;
}
