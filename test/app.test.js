import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../src/app.js';

let base;
let server;
let dataDir;

function cookieFrom(res) {
  const setCookies = res.headers.getSetCookie?.() ?? [];
  for (const cookie of setCookies) {
    const [pair] = cookie.split(';');
    if (pair.startsWith('sid=')) return pair;
  }
  return null;
}

async function call(pathname, { method = 'GET', body, cookie, form } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (body) headers['Content-Type'] = 'application/json';

  const res = await fetch(base + pathname, {
    method,
    headers,
    body: form ?? (body ? JSON.stringify(body) : undefined),
  });

  const type = res.headers.get('content-type') || '';
  const data = type.includes('application/json') ? await res.json() : await res.text();
  return { res, data, cookie: cookieFrom(res) };
}

async function register(username, password = 'password123') {
  const { res, data, cookie } = await call('/api/auth/register', {
    method: 'POST',
    body: { username, password },
  });
  assert.equal(res.status, 201, JSON.stringify(data));
  return { user: data.user, cookie };
}

test.before(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dropzone-test-'));
  const app = await createApp({ dataDir, secret: 'test-secret', env: 'test' });
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await fs.rm(dataDir, { recursive: true, force: true });
});

test('register, session and logout', async () => {
  const { user, cookie } = await register('alice');
  assert.equal(user.username, 'alice');
  assert.ok(cookie, 'expected a session cookie');

  const me = await call('/api/me', { cookie });
  assert.equal(me.data.user.username, 'alice');

  const out = await call('/api/auth/logout', { method: 'POST', cookie });
  assert.equal(out.res.status, 204);

  const anon = await call('/api/me');
  assert.equal(anon.data.user, null);
});

test('rejects bad input and duplicate usernames', async () => {
  const short = await call('/api/auth/register', {
    method: 'POST',
    body: { username: 'ab', password: 'password123' },
  });
  assert.equal(short.res.status, 400);

  const weak = await call('/api/auth/register', {
    method: 'POST',
    body: { username: 'weakling', password: 'short' },
  });
  assert.equal(weak.res.status, 400);

  const dup = await call('/api/auth/register', {
    method: 'POST',
    body: { username: 'ALICE', password: 'password123' },
  });
  assert.equal(dup.res.status, 409);
});

test('login rejects wrong password and accepts the right one', async () => {
  await register('bob', 'correct-horse');
  const wrong = await call('/api/auth/login', {
    method: 'POST',
    body: { username: 'bob', password: 'wrong-password' },
  });
  assert.equal(wrong.res.status, 401);

  const right = await call('/api/auth/login', {
    method: 'POST',
    body: { username: 'bob', password: 'correct-horse' },
  });
  assert.equal(right.res.status, 200);
  assert.ok(right.cookie);
});

test('upload, list, download and delete a file', async () => {
  const { cookie } = await register('carol');

  const form = new FormData();
  form.append('file', new Blob(['hello world']), 'hello.txt');

  const uploaded = await call('/api/files', { method: 'POST', cookie, form });
  assert.equal(uploaded.res.status, 201, JSON.stringify(uploaded.data));
  const file = uploaded.data.file;
  assert.equal(file.name, 'hello.txt');
  assert.equal(file.size, 11);

  const list = await call('/api/files', { cookie });
  assert.equal(list.data.files.length, 1);
  assert.equal(list.data.usage.used, 11);

  const download = await call(`/api/files/${file.id}/download`, { cookie });
  assert.equal(download.res.status, 200);
  assert.equal(download.data, 'hello world');
  assert.match(download.res.headers.get('content-disposition'), /attachment/);

  const removed = await call(`/api/files/${file.id}`, { method: 'DELETE', cookie });
  assert.equal(removed.res.status, 204);

  const empty = await call('/api/files', { cookie });
  assert.equal(empty.data.files.length, 0);
});

test('files are private to their owner', async () => {
  const alice = await register('dave');
  const mallory = await register('mallory');

  const form = new FormData();
  form.append('file', new Blob(['secret']), 'secret.txt');
  const uploaded = await call('/api/files', { method: 'POST', cookie: alice.cookie, form });
  assert.equal(uploaded.res.status, 201);
  const fileId = uploaded.data.file.id;

  const stolen = await call(`/api/files/${fileId}/download`, { cookie: mallory.cookie });
  assert.equal(stolen.res.status, 404);

  const malloryList = await call('/api/files', { cookie: mallory.cookie });
  assert.equal(malloryList.data.files.length, 0);

  const stolenDelete = await call(`/api/files/${fileId}`, {
    method: 'DELETE',
    cookie: mallory.cookie,
  });
  assert.equal(stolenDelete.res.status, 404);
});

test('api requires authentication', async () => {
  const list = await call('/api/files');
  assert.equal(list.res.status, 401);

  const upload = await call('/api/files', { method: 'POST' });
  assert.equal(upload.res.status, 401);
});

test('shares a file with another account, download only', async () => {
  const owner = await register('sharon');
  const friend = await register('victor');

  const form = new FormData();
  form.append('file', new Blob(['shared payload']), 'notes.txt');
  const uploaded = await call('/api/files', { method: 'POST', cookie: owner.cookie, form });
  const fileId = uploaded.data.file.id;

  const notYet = await call(`/api/files/${fileId}/download`, { cookie: friend.cookie });
  assert.equal(notYet.res.status, 404);

  const shared = await call(`/api/files/${fileId}/share`, {
    method: 'POST',
    cookie: owner.cookie,
    body: { username: 'victor' },
  });
  assert.equal(shared.res.status, 201, JSON.stringify(shared.data));
  assert.equal(shared.data.sharedWith[0].username, 'victor');
  assert.ok(shared.data.sharedWith[0].id);

  const friendList = await call('/api/files', { cookie: friend.cookie });
  assert.equal(friendList.data.shared.length, 1);
  assert.equal(friendList.data.shared[0].owner, 'sharon');
  assert.equal(friendList.data.files.length, 0);

  const download = await call(`/api/files/${fileId}/download`, { cookie: friend.cookie });
  assert.equal(download.res.status, 200);
  assert.equal(download.data, 'shared payload');

  const deleteAttempt = await call(`/api/files/${fileId}`, { method: 'DELETE', cookie: friend.cookie });
  assert.equal(deleteAttempt.res.status, 404);

  const removed = await call(`/api/files/${fileId}/share/${shared.data.sharedWith[0].id}`, {
    method: 'DELETE',
    cookie: owner.cookie,
  });
  assert.equal(removed.res.status, 204);

  const afterRemove = await call(`/api/files/${fileId}/download`, { cookie: friend.cookie });
  assert.equal(afterRemove.res.status, 404);
});

test('share links require sign-in and can be revoked', async () => {
  const owner = await register('wendy');
  const stranger = await register('xavier');

  const form = new FormData();
  form.append('file', new Blob(['link payload']), 'link.txt');
  const uploaded = await call('/api/files', { method: 'POST', cookie: owner.cookie, form });
  const fileId = uploaded.data.file.id;

  const link = await call(`/api/files/${fileId}/share/link`, { method: 'POST', cookie: owner.cookie });
  assert.equal(link.res.status, 200);
  assert.ok(link.data.token);
  assert.match(link.data.url, /\/s\/[A-Za-z0-9_-]+$/);

  const anon = await fetch(`${base}/s/${link.data.token}`, { redirect: 'manual' });
  assert.equal(anon.status, 302);
  assert.match(anon.headers.get('location'), /^\/\?share=/);

  const signedIn = await call(`/s/${link.data.token}`, { cookie: stranger.cookie });
  assert.equal(signedIn.res.status, 200);
  assert.equal(signedIn.data, 'link payload');

  const thief = await call(`/api/files/${fileId}/share/link`, { method: 'POST', cookie: stranger.cookie });
  assert.equal(thief.res.status, 404);

  const revoked = await call(`/api/files/${fileId}/share/link`, { method: 'DELETE', cookie: owner.cookie });
  assert.equal(revoked.res.status, 204);

  const dead = await call(`/s/${link.data.token}`, { cookie: stranger.cookie });
  assert.equal(dead.res.status, 404);
});

test('blocks cross-origin writes but allows same-origin', async () => {
  const evil = await fetch(`${base}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
    body: JSON.stringify({ username: 'csrf_victim', password: 'password123' }),
  });
  assert.equal(evil.status, 403);

  const same = await fetch(`${base}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ username: 'csrf_same_origin', password: 'password123' }),
  });
  assert.equal(same.status, 201);
});
