import { promises as fs } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Tiny persistent JSON store. Good enough for a single-instance app and keeps
 * the project free of native dependencies. All writes are serialized and
 * atomic (write temp file, then rename).
 */
export class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.dbPath = path.join(dataDir, 'db.json');
    this.uploadDir = path.join(dataDir, 'uploads');
    this.db = { users: [], files: [] };
    this.writeQueue = Promise.resolve();
  }

  async init() {
    await fs.mkdir(this.uploadDir, { recursive: true });
    try {
      const raw = await fs.readFile(this.dbPath, 'utf8');
      const parsed = JSON.parse(raw);
      this.db.users = Array.isArray(parsed.users) ? parsed.users : [];
      this.db.files = Array.isArray(parsed.files) ? parsed.files : [];
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      await this._persist();
    }
  }

  async _persist() {
    const tmp = `${this.dbPath}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(this.db, null, 2), 'utf8');
    await fs.rename(tmp, this.dbPath);
  }

  save() {
    this.writeQueue = this.writeQueue.then(() => this._persist());
    return this.writeQueue;
  }

  // --- users ---------------------------------------------------------------

  findUserByUsername(username) {
    const needle = username.trim().toLowerCase();
    return this.db.users.find((u) => u.usernameLower === needle) || null;
  }

  findUserById(id) {
    return this.db.users.find((u) => u.id === id) || null;
  }

  async createUser({ username, passwordHash }) {
    const user = {
      id: crypto.randomUUID(),
      username,
      usernameLower: username.trim().toLowerCase(),
      passwordHash,
      createdAt: new Date().toISOString(),
    };
    this.db.users.push(user);
    await this.save();
    return user;
  }

  // --- files ---------------------------------------------------------------

  listFiles(userId) {
    return this.db.files
      .filter((f) => f.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  listSharedWithMe(userId) {
    return this.db.files
      .filter((f) => (f.sharedWith || []).includes(userId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  findByShareToken(token) {
    return this.db.files.find((f) => f.shareToken && f.shareToken === token) || null;
  }

  getFile(id) {
    return this.db.files.find((f) => f.id === id) || null;
  }

  usedBytes(userId) {
    return this.db.files
      .filter((f) => f.userId === userId)
      .reduce((sum, f) => sum + f.size, 0);
  }

  async addFile({ id, userId, name, size, mime }) {
    const file = {
      id,
      userId,
      name,
      size,
      mime: mime || 'application/octet-stream',
      createdAt: new Date().toISOString(),
      shareToken: null,
      sharedWith: [],
    };
    this.db.files.push(file);
    await this.save();
    return file;
  }

  async setShareToken(id, token) {
    const file = this.getFile(id);
    if (!file) return null;
    file.shareToken = token;
    await this.save();
    return file;
  }

  async addSharedUser(id, userId) {
    const file = this.getFile(id);
    if (!file) return null;
    file.sharedWith = [...new Set([...(file.sharedWith || []), userId])];
    await this.save();
    return file;
  }

  async removeSharedUser(id, userId) {
    const file = this.getFile(id);
    if (!file) return null;
    file.sharedWith = (file.sharedWith || []).filter((uid) => uid !== userId);
    await this.save();
    return file;
  }

  async removeFile(id) {
    const index = this.db.files.findIndex((f) => f.id === id);
    if (index === -1) return null;
    const [file] = this.db.files.splice(index, 1);
    await this.save();
    await fs.unlink(path.join(this.uploadDir, file.id)).catch(() => {});
    return file;
  }
}
