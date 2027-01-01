import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { assertInside, atomicWrite, isDeniedPath, isSensitivePath, isTrashPath, readRegular, resolveSafe, sha256, within } from './paths.js';
import { cut, isText, nameFilter } from './util.js';

/**
 * Workspace snapshots.
 *
 * Layout per account: `<id>/manifest.json` (signed) plus `objects/<sha256>`. File contents are stored once, so a
 * second backup of the same workspace costs only what changed. Format 1 snapshots (0.7.1 and older), which kept
 * their own copies in `<id>/data`, can still be listed, verified, restored and deleted.
 */
export const LIMITS = Object.freeze({ backups: 16, entries: 50_000, bytes: 512 * 1024 * 1024 });
const DISK_RESERVE = 32 * 1024 * 1024;
const IN_MEMORY = 1024 * 1024;
const GC_AGE_MS = 10 * 60_000;
const MAX_PINNED = 8;
const MANIFEST_BYTES = 32 * 1024 * 1024;
const ID_RE = /^[a-f0-9]{32}$/;
const HASH_RE = /^[a-f0-9]{64}$/;
export const DEPENDENCIES = new Set(['node_modules', '.venv', 'venv', '__pycache__']);
const READ = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
const ownerHash = owner => sha256(Buffer.from(String(owner))).slice(0, 32);
const rootHash = root => sha256(Buffer.from(path.resolve(root)));
const mb = bytes => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const sample = rows => rows.slice(0, 50);

// Backups, restores and clean-up of one account never overlap inside this process.
const queues = new Map();
function serial(key, work) {
  const run = (queues.get(key) ?? Promise.resolve()).then(work, work);
  const settled = run.catch(() => {});
  queues.set(key, settled);
  settled.then(() => { if (queues.get(key) === settled) queues.delete(key); });
  return run;
}
async function eachLimit(items, limit, work) {
  let next = 0, failure = null;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length && !failure) {
      const index = next++;
      try { await work(items[index], index); } catch (error) { failure ??= error; }
    }
  }));
  if (failure) throw failure;
}

function privateDirectory(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(dir);
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('backup_directory_unsafe');
  fs.chmodSync(dir, 0o700);
  return dir;
}
function safeRelative(value) {
  if (typeof value !== 'string' || !value || value.includes('\\') || value.includes('\0') || value.startsWith('/')) return false;
  const parts = value.split('/');
  return parts.every(part => part && part !== '.' && part !== '..') && !isTrashPath(value);
}
function signingKey(ownerDir) {
  const file = path.join(ownerDir, '.signing-key');
  try { fs.writeFileSync(file, crypto.randomBytes(32), { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const key = readRegular(file, 32);
  if (key.length !== 32) throw new Error('backup_signing_key_unsafe');
  return key;
}
const signature = (key, manifest) => crypto.createHmac('sha256', key).update(JSON.stringify(manifest)).digest('hex');
function writeExclusive(file, bytes) {
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0), 0o600);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
async function hashFile(file) {
  const hash = crypto.createHash('sha256'); let size = 0;
  for await (const chunk of fs.createReadStream(file, { flags: READ })) { hash.update(chunk); size += chunk.length; }
  return { sha256: hash.digest('hex'), size };
}

export class WorkspaceBackups {
  constructor(stateDir, owner, workspaceRoots = [], limits = {}) {
    this.base = path.join(path.resolve(stateDir), 'backups');
    this.workspaceRoots = [...workspaceRoots];
    this.owner = String(owner);
    this.ownerDir = path.join(this.base, ownerHash(owner));
    this.objects = path.join(this.ownerDir, 'objects');
    this.limits = { ...LIMITS, ...limits };
  }

  _prepare(roots) {
    for (const root of new Set([...this.workspaceRoots, ...roots])) if (within(root, this.base) || within(this.base, root)) throw new Error('backup_state_must_not_overlap_workspace');
    for (const dir of [this.base, this.ownerDir, this.objects]) privateDirectory(dir);
  }
  _ids() { return fs.readdirSync(this.ownerDir, { withFileTypes: true }).filter(x => x.isDirectory() && ID_RE.test(x.name)).map(x => x.name); }
  _objectFile(id, row) { return row.object ? path.join(this.ownerDir, id, 'data', row.object) : path.join(this.objects, row.sha256); }

  _manifest(id) {
    if (typeof id !== 'string' || !ID_RE.test(id)) throw new Error('invalid_backup_id');
    const dir = path.join(this.ownerDir, id);
    let st; try { st = fs.lstatSync(dir); } catch (error) { throw error.code === 'ENOENT' ? new Error('backup_not_found') : error; }
    if (!st.isDirectory()) throw new Error('backup_snapshot_unsafe');
    let manifest;
    try { manifest = JSON.parse(readRegular(path.join(dir, 'manifest.json'), MANIFEST_BYTES).toString('utf8')); } catch { throw new Error('backup_manifest_invalid'); }
    const expected = Buffer.from(signature(signingKey(this.ownerDir), manifest)), actual = Buffer.from(readRegular(path.join(dir, 'manifest.mac'), 128).toString('ascii').trim());
    if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) throw new Error('backup_manifest_signature_invalid');
    const seen = new Set(), unique = row => { if (!row || !safeRelative(row.path) || seen.has(row.path)) return false; seen.add(row.path); return true; };
    const validMode = row => row.mode === undefined || (Number.isInteger(row.mode) && row.mode >= 0 && row.mode <= 0o777);
    const fileOk = (row, index) => unique(row) && validMode(row) && Number.isSafeInteger(row.size) && row.size >= 0 && HASH_RE.test(row.sha256)
      && (manifest.format === 1 ? row.object === `${String(index).padStart(6, '0')}.bin` : row.object === undefined);
    const ok = [1, 2].includes(manifest.format) && manifest.id === id && manifest.owner_hash === ownerHash(this.owner) && HASH_RE.test(manifest.root_hash)
      && Number.isFinite(Date.parse(manifest.created_at)) && Array.isArray(manifest.files) && manifest.files.every(fileOk)
      && (manifest.dirs ?? []).every(row => unique(row) && validMode(row)) && (manifest.links ?? []).every(row => unique(row) && typeof row.target === 'string' && row.target)
      && manifest.files.reduce((n, row) => n + row.size, 0) === manifest.bytes;
    if (!ok) throw new Error('backup_manifest_invalid');
    return { dirs: [], links: [], kind: 'manual', ...manifest };
  }

  /** Backups that rotation leaves alone. Only the ids are stored, beside the signed manifests. */
  _pins() { try { const rows = JSON.parse(readRegular(path.join(this.ownerDir, 'pins.json'), 64 * 1024).toString('utf8')); return new Set(Array.isArray(rows) ? rows.filter(id => ID_RE.test(id)) : []); } catch { return new Set(); } }
  pin(roots, id, pinned = true) {
    this._prepare(roots); this._manifest(id);
    const pins = new Set([...this._pins()].filter(x => fs.existsSync(path.join(this.ownerDir, x))));
    if (pinned && !pins.has(id) && pins.size >= MAX_PINNED) throw new Error(`pinned_backup_limit: at most ${MAX_PINNED}`);
    if (pinned) pins.add(id); else pins.delete(id);
    const file = path.join(this.ownerDir, 'pins.json'); atomicWrite(file, Buffer.from(JSON.stringify([...pins])), { overwrite: fs.existsSync(file) });
    return { backup_id: id, pinned, pinned_total: pins.size };
  }
  list(roots) {
    this._prepare(roots); const pins = this._pins();
    return this._ids().map(id => {
      try { const m = this._manifest(id); return { backup_id: id, created_at: m.created_at, kind: m.kind, files: m.files.length, bytes: m.bytes, ...(m.note ? { note: m.note } : {}), ...(pins.has(id) ? { pinned: true } : {}), manifest_valid: true }; }
      catch (error) { return { backup_id: id, manifest_valid: false, error: error.message }; }
    }).sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));
  }

  /** Names of hidden files such as .env are counted, not shown: no tool can read them. */
  _shown(policy, row) { return !isTrashPath(row.path) && !isSensitivePath(row.path) && !isDeniedPath(policy, row.path, false); }
  files(policy, id, { pattern } = {}) {
    this._prepare(policy.roots); const m = this._manifest(id), matches = pattern ? nameFilter([pattern]) : () => true, rows = m.files.filter(row => this._shown(policy, row));
    return { created_at: m.created_at, hidden: m.files.length - rows.length, files: rows.filter(row => matches(row.path)).map(({ path: name, size }) => ({ path: name, bytes: size })).sort((a, b) => a.path < b.path ? -1 : 1) };
  }
  read(policy, id, relative) {
    this._prepare(policy.roots); const row = this._manifest(id).files.find(x => x.path === relative.replace(/^\.?\/+/, ''));
    if (!row || !this._shown(policy, row)) throw new Error('file_not_in_backup');
    const bytes = readRegular(this._objectFile(id, row), policy.fs.maxReadBytes); if (sha256(bytes) !== row.sha256) throw new Error('backup_content_hash_mismatch');
    return { path: row.path, sha256: row.sha256, bytes, text: isText(bytes) };
  }
  /** What changed in the workspace since a backup. */
  diff(policy, id, { restoreRoot = null } = {}) {
    this._prepare(policy.roots);
    return serial(this.ownerDir, async () => {
      const manifest = this._manifest(id), root = this._rootOf(policy, manifest, { explicitRoot: restoreRoot }), { missing, changed, unchanged } = await this._plan(policy, root, manifest), added = await this._extra(policy, root, manifest);
      const names = rows => rows.filter(row => this._shown(policy, row)).map(x => x.path).sort();
      return { backup_id: id, created_at: manifest.created_at, unchanged: unchanged.length, changed: names(changed), deleted: names(missing), added: added.sort() };
    });
  }
  _rootOf(policy, manifest, { explicitRoot = null } = {}) {
    if (explicitRoot !== null) {
      const root = path.resolve(explicitRoot);
      if (!policy.roots.some(candidate => path.resolve(candidate) === root)) throw new Error('root_must_match_configured_root');
      return root;
    }
    const root = policy.roots.find(candidate => rootHash(candidate) === manifest.root_hash);
    if (!root) throw new Error('backup_root_not_configured: the backup belongs to a different workspace root');
    return root;
  }
  /** Files of the workspace that the backup does not have, without those it left out on purpose. */
  async _extra(policy, root, manifest, { wanted = () => true } = {}) {
    const known = new Set([...manifest.files, ...manifest.links].map(x => x.path)), left = nameFilter(manifest.exclude), { files } = await this._scan(policy, root, { includeDependencies: Boolean(manifest.dependencies), only: null });
    return files.map(x => x.path).filter(name => !known.has(name) && !left(name) && this._shown(policy, { path: name }) && wanted(name));
  }

  /** Collects what to save. `only` limits the snapshot to those relative paths. */
  async _scan(policy, root, { includeDependencies, only, exclude }) {
    const left = nameFilter(exclude);
    const files = [], dirs = [], links = [], skipped = [], parents = new Set(); let seen = 0;
    for (const relative of only ?? []) for (let at = relative.indexOf('/'); at > 0; at = relative.indexOf('/', at + 1)) parents.add(relative.slice(0, at));
    const stack = [''];
    while (stack.length) {
      const base = stack.pop();
      const entries = await fsp.readdir(path.join(root, base), { withFileTypes: true });
      for (const entry of entries) {
        const relative = base ? `${base}/${entry.name}` : entry.name;
        if (isTrashPath(relative)) continue;
        if (left(relative)) { skipped.push({ path: relative, reason: 'excluded' }); continue; }
        if (only && !only.has(relative) && !parents.has(relative)) continue;
        if (++seen > this.limits.entries) throw new Error(`backup_too_many_files: more than ${this.limits.entries} entries; delete or move generated folders first`);
        if (isDeniedPath(policy, relative, false)) { skipped.push({ path: relative, reason: 'blocked by policy' }); continue; }
        if (!safeRelative(relative)) { skipped.push({ path: relative, reason: 'unsupported file name' }); continue; }
        let st; try { st = await fsp.lstat(path.join(root, relative)); } catch { continue; }
        const mode = st.mode & 0o777;
        if (st.isSymbolicLink()) { try { links.push({ path: relative, target: await fsp.readlink(path.join(root, relative)) }); } catch { /* removed meanwhile */ } }
        else if (st.isDirectory()) {
          if (!only && !includeDependencies && DEPENDENCIES.has(entry.name)) { skipped.push({ path: relative, reason: 'dependency folder; reinstall it, or pass include_dependencies:true' }); continue; }
          if (!only) dirs.push({ path: relative, mode });
          stack.push(relative);
        } else if (st.isFile()) files.push({ path: relative, mode, expected: st.size, links: st.nlink, inode: `${st.dev}:${st.ino}` });
        else skipped.push({ path: relative, reason: 'not a regular file' });
      }
    }
    // AI-assisted fix (Claude): hard links are kept when every name of the file is in this scan. A link that also
    // exists elsewhere (possibly outside the workspace) is left out. A partial scan (`only`) trusts its selection.
    const seenNames = new Map();
    for (const file of files) seenNames.set(file.inode, (seenNames.get(file.inode) ?? 0) + 1);
    const kept = files.filter(file => {
      if (only || file.links === seenNames.get(file.inode)) return true;
      skipped.push({ path: file.path, reason: 'hard-linked file' });
      return false;
    });
    const bytes = kept.reduce((n, x) => n + x.expected, 0);
    if (bytes > this.limits.bytes) throw new Error(`backup_too_large: the workspace holds ${mb(bytes)}, the limit is ${mb(this.limits.bytes)}`);
    return { files: kept, dirs, links, skipped };
  }

  async _store(root, relative, disk, links = 1) {
    const file = path.join(root, relative), handle = await fsp.open(file, READ), temp = path.join(this.objects, `.tmp-${crypto.randomBytes(12).toString('hex')}`);
    try {
      assertInside(handle.fd, root);
      const st = await handle.stat();
      if (!st.isFile() || st.nlink > links) throw new Error('backup_source_changed');
      const keep = async (digest, size, place) => {
        const target = path.join(this.objects, digest);
        // Reuse a stored content only while it is intact; otherwise the damage would spread into the new backup.
        try { if ((await hashFile(target)).sha256 === digest) { const now = new Date(); await fsp.utimes(target, now, now); return; } } catch (error) { if (error.code !== 'ENOENT') throw error; }
        await place(target); disk.free -= size;
      };
      const room = size => { if (size > disk.free - DISK_RESERVE) throw new Error(`backup_disk_full: ${mb(Math.max(0, disk.free))} free, ${mb(size)} needed for ${relative}`); };
      if (st.size <= IN_MEMORY) {
        const bytes = await handle.readFile(), digest = sha256(bytes);
        await keep(digest, bytes.length, async target => { room(bytes.length); await fsp.writeFile(temp, bytes, { flag: 'wx', mode: 0o600, flush: true }); await fsp.rename(temp, target); });
        return { size: bytes.length, sha256: digest };
      }
      room(st.size);
      const hash = crypto.createHash('sha256'); let size = 0;
      const output = await fsp.open(temp, 'wx', 0o600);
      try {
        for await (const chunk of handle.createReadStream({ autoClose: false, end: this.limits.bytes })) { hash.update(chunk); size += chunk.length; await output.writeFile(chunk); }
        await output.sync();
      } finally { await output.close(); }
      const digest = hash.digest('hex');
      await keep(digest, size, target => fsp.rename(temp, target));
      return { size, sha256: digest };
    } finally { await handle.close(); await fsp.rm(temp, { force: true }); }
  }

  async _create(policy, root, { includeDependencies = false, only = null, kind = 'manual', protect = [], exclude, note } = {}) {
    const { files, dirs, links, skipped } = await this._scan(policy, root, { includeDependencies, only, exclude });
    if (!files.length && !links.length) throw new Error('workspace_is_empty: there is nothing to back up');
    const space = await fsp.statfs(this.ownerDir), disk = { free: space.bavail * space.bsize }, rows = [];
    await eachLimit(files, 8, async ({ path: relative, mode, links: names }, index) => {
      try { rows[index] = { path: relative, mode, ...await this._store(root, relative, disk, names) }; }
      catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ELOOP') return; // deleted or replaced while the backup ran
        if (error.code === 'EACCES' || error.code === 'EPERM') { skipped.push({ path: relative, reason: 'not readable' }); return; }
        throw error;
      }
    });
    const saved = rows.filter(Boolean), bytes = saved.reduce((n, row) => n + row.size, 0), id = crypto.randomBytes(16).toString('hex');
    const manifest = { format: 2, id, kind, owner_hash: ownerHash(this.owner), root_hash: rootHash(root), created_at: new Date().toISOString(), files: saved, dirs, links, bytes, ...(includeDependencies ? { dependencies: true } : {}), ...(exclude ? { exclude } : {}), ...(note ? { note: cut(note, 200) } : {}) };
    const temp = path.join(this.ownerDir, `.tmp-${id}`);
    fs.mkdirSync(temp, { mode: 0o700 });
    try {
      writeExclusive(path.join(temp, 'manifest.json'), Buffer.from(JSON.stringify(manifest) + '\n'));
      writeExclusive(path.join(temp, 'manifest.mac'), Buffer.from(signature(signingKey(this.ownerDir), manifest) + '\n'));
      fs.renameSync(temp, path.join(this.ownerDir, id));
    } finally { fs.rmSync(temp, { recursive: true, force: true }); }
    const removed = this._rotate(new Set([id, ...protect]));
    return { backup_id: id, root, created_at: manifest.created_at, files: saved.length, folders: dirs.length, links: links.length, bytes, skipped_count: skipped.length, skipped: sample(skipped), ...(removed.length ? { removed_oldest: removed } : {}) };
  }

  create(policy, root = policy.roots[0], options = {}) {
    if (!policy.fs.allowWrite) throw new Error('write_disabled');
    if (!policy.roots.includes(root)) throw new Error('root_must_match_configured_root');
    this._prepare(policy.roots);
    return serial(this.ownerDir, () => this._create(policy, root, options));
  }

  _created(id) { try { return Date.parse(this._manifest(id).created_at); } catch { return fs.statSync(path.join(this.ownerDir, id)).mtimeMs; } }
  _rotate(protect) {
    const pins = this._pins(), removed = [], ids = this._ids().map(id => ({ id, at: this._created(id) })).sort((a, b) => a.at - b.at);
    let excess = ids.length - this.limits.backups;
    for (const { id } of ids) { if (excess <= 0) break; if (protect.has(id) || pins.has(id)) continue; fs.rmSync(path.join(this.ownerDir, id), { recursive: true, force: true }); removed.push(id); excess--; }
    this._collect();
    return removed;
  }
  /** Removes stored contents no snapshot needs. Recent ones stay: another process may be writing their manifest. */
  _collect() {
    const used = new Set();
    for (const id of this._ids()) try { for (const row of this._manifest(id).files) if (!row.object) used.add(row.sha256); } catch { return 0; } // never delete data of a snapshot that cannot be read
    let freed = 0;
    for (const name of fs.readdirSync(this.objects)) {
      if (used.has(name)) continue;
      const file = path.join(this.objects, name); let st; try { st = fs.lstatSync(file); } catch { continue; }
      if (Date.now() - st.mtimeMs < GC_AGE_MS) continue;
      fs.rmSync(file, { force: true }); freed += st.size;
    }
    return freed;
  }
  delete(roots, id) {
    this._prepare(roots);
    if (typeof id !== 'string' || !ID_RE.test(id)) throw new Error('invalid_backup_id');
    return serial(this.ownerDir, () => {
      const dir = path.join(this.ownerDir, id);
      if (!fs.existsSync(dir)) throw new Error('backup_not_found');
      fs.rmSync(dir, { recursive: true, force: true }); this._collect();
      return { deleted: id, remaining: this._ids().length };
    });
  }

  async _verify(id) {
    const manifest = this._manifest(id), damaged = [];
    await eachLimit(manifest.files, 8, async row => {
      let actual = null; try { actual = await hashFile(this._objectFile(id, row)); } catch { /* reported below */ }
      if (!actual || actual.size !== row.size || actual.sha256 !== row.sha256) damaged.push(row.path);
    });
    if (damaged.length) throw new Error(`backup_content_hash_mismatch: ${damaged.length} damaged file(s): ${damaged.slice(0, 5).join(', ')}`);
    return manifest;
  }
  verify(roots, id) {
    this._prepare(roots);
    return serial(this.ownerDir, async () => { const m = await this._verify(id); return { backup_id: id, created_at: m.created_at, kind: m.kind, files: m.files.length, bytes: m.bytes, verified: true }; });
  }

  /** What is at `relative` now, without following links below the root. */
  _inspect(root, relative) {
    const parts = relative.split('/'); let cursor = root;
    for (const [index, part] of parts.entries()) {
      cursor = path.join(cursor, part);
      let st; try { st = fs.lstatSync(cursor); } catch (error) { if (error.code === 'ENOENT') return { type: 'missing' }; throw error; }
      if (index < parts.length - 1) { if (!st.isDirectory()) return { type: 'blocked' }; continue; }
      return { type: st.isSymbolicLink() ? 'link' : st.isDirectory() ? 'dir' : st.isFile() ? 'file' : 'other', size: st.size, mode: st.mode & 0o777 };
    }
  }
  // AI-assisted fix (Claude): a backup of this workspace brings back its own hidden files (.env, .git) as documented.
  // Deny rules, the trash, links on the way and the client/Mizan config files stay off limits.
  _restorePathError(policy, root, relative, write, { link = false } = {}) {
    try {
      if (isTrashPath(relative) || (write && /(^|\/)\.mizan(\/|$)|(^|\/)\.mcp\.json$/i.test(relative))) return new Error('protected_path');
      // A link is judged by its folder: the link itself may already be there.
      const target = path.join(root, link ? path.dirname(relative) : relative);
      const checked = resolveSafe(policy, target, { write, allowMissing: true, allowRoot: link, allowSensitive: true, allowLocked: true });
      if (link && isDeniedPath(policy, relative, write)) return new Error(write ? 'denied_write_path' : 'denied_read_path');
      return checked.root === root ? null : new Error('restore_destination_root_mismatch');
    } catch (error) { return error; }
  }
  async _plan(policy, root, manifest) {
    const plan = { missing: [], changed: [], unchanged: [], blocked: [] };
    await eachLimit(manifest.files, 8, async row => {
      const policyError = this._restorePathError(policy, root, row.path, true);
      if (policyError) { plan.blocked.push({ path: row.path, reason: policyError.message, policy: true }); return; }
      const now = this._inspect(root, row.path);
      if (now.type === 'missing') plan.missing.push(row);
      else if (now.type !== 'file') plan.blocked.push({ path: row.path, reason: `a ${now.type === 'dir' ? 'folder' : now.type === 'link' ? 'symlink' : 'different item'} is in the way` });
      else if (now.size === row.size && (await hashFile(path.join(root, row.path))).sha256 === row.sha256) plan.unchanged.push({ row, mode: now.mode });
      else plan.changed.push(row);
    });
    return plan;
  }
  _ensureDir(root, relative, mode = 0o700) {
    let cursor = root;
    for (const part of relative.split('/').filter(Boolean)) {
      cursor = path.join(cursor, part);
      try { fs.mkdirSync(cursor, { mode }); fs.chmodSync(cursor, mode); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      if (!fs.lstatSync(cursor).isDirectory()) throw new Error(`restore_parent_unsafe: ${relative}`);
    }
  }
  async _place(source, root, row, overwrite, policy) {
    const refused = this._restorePathError(policy, root, row.path, true);
    if (refused) throw refused;
    this._ensureDir(root, path.posix.dirname(row.path) === '.' ? '' : path.posix.dirname(row.path));
    const target = path.join(root, row.path), dir = await fsp.open(path.dirname(target), fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY ?? 0));
    const base = process.platform === 'linux' ? `/proc/self/fd/${dir.fd}` : path.dirname(target), temp = path.join(base, `.mizan-${crypto.randomBytes(8).toString('hex')}.tmp`);
    try {
      assertInside(dir.fd, root);
      await fsp.copyFile(source, temp, fs.constants.COPYFILE_EXCL);
      await fsp.chmod(temp, row.mode ?? 0o600);
      if (overwrite) await fsp.rename(temp, path.join(base, path.basename(target))); else { await fsp.link(temp, path.join(base, path.basename(target))); }
    } finally { await fsp.rm(temp, { force: true }).catch(() => {}); await dir.close(); }
  }

  restore(policy, id, { confirm = false, onlyMissing = false, paths, exclude, to, keepNewer = false, trashExtra = false, list = false, restoreRoot = null } = {}) {
    if (!policy.fs.allowWrite) throw new Error('write_disabled');
    this._prepare(policy.roots);
    return serial(this.ownerDir, async () => {
      const whole = await this._verify(id), root = this._rootOf(policy, whole, { explicitRoot: restoreRoot }), wanted = paths ? nameFilter(paths) : () => true, left = nameFilter(exclude), chosen = row => wanted(row.path) && !left(row.path);
      let prefix = '';
      if (to !== undefined) {
        if (typeof to !== 'string' || !to) throw new Error('invalid_restore_destination');
        const destination = resolveSafe(policy, path.isAbsolute(to) ? to : path.join(root, to), { write: true, allowMissing: true, allowRoot: true });
        if (destination.root !== root) throw new Error('restore_destination_root_mismatch');
        const st = fs.lstatSync(destination.absolute, { throwIfNoEntry: false });
        if (st && !st.isDirectory()) throw new Error('not_a_directory');
        prefix = destination.relative === '.' ? '' : destination.relative;
      }
      const selected = rows => rows.filter(chosen).map(source => ({ source, row: to === undefined ? source : { ...source, path: path.posix.join(prefix, source.path) } }));
      const rawFiles = selected(whole.files), rawDirs = selected(whole.dirs), rawLinks = selected(whole.links);
      if (paths && !rawFiles.length && !rawLinks.length) throw new Error('nothing_in_the_backup_matches');
      const blocked = [], policyViolation = error => /^(?:sensitive_path|protected_path|denied_|outside_roots|root_operation_refused|restore_destination_root_mismatch)/.test(error?.message || '');
      // A signed backup is data, not permission to write a path that the
      // current policy forbids. Check both its source and its destination.
      const keep = (entries, options) => entries.flatMap(({ source, row }) => {
        const sourceError = this._restorePathError(policy, root, source.path, false, options), destinationError = this._restorePathError(policy, root, row.path, true, options), error = destinationError || sourceError;
        if (error) { blocked.push({ path: row.path, reason: error.message, ...(policyViolation(error) ? { policy: true } : {}) }); return []; }
        return [{ source, row }];
      });
      const fileEntries = keep(rawFiles), dirEntries = keep(rawDirs), linkEntries = keep(rawLinks, { link: true });
      const manifest = { ...whole, files: fileEntries.map(x => x.row), dirs: dirEntries.map(x => x.row), links: linkEntries.map(x => x.row) };
      const { missing, changed, unchanged, blocked: plannedBlocked } = await this._plan(policy, root, manifest);
      blocked.push(...plannedBlocked);
      const newer = keepNewer ? changed.filter(row => (fs.lstatSync(path.join(root, row.path), { throwIfNoEntry: false })?.mtimeMs ?? 0) > Date.parse(whole.created_at)) : [], extra = trashExtra && to === undefined ? await this._extra(policy, root, whole, { wanted: name => wanted(name) && !left(name) }) : null;
      const names = rows => { const all = rows.map(x => x.path ?? x); return list ? all.slice(0, 500) : sample(all); };
      const facts = { backup_id: id, restore_root: root, files: manifest.files.length, unchanged: unchanged.length, ...(keepNewer ? { kept_newer: names(newer) } : {}), ...(extra ? { extra: extra.length, extra_paths: confirm ? extra : names(extra) } : {}), blocked: sample(blocked) };
      if (!confirm) return { ...facts, preview: true, missing: missing.length, ...(list ? { missing_paths: names(missing) } : {}), changed: changed.length, changed_paths: names(changed), next: 'Call again with confirm:true to bring back missing files and replace changed ones. The replaced versions are saved in a new backup first. Files that are not in the backup stay. only_missing:true leaves changed files alone.' };
      const replace = onlyMissing ? [] : changed.filter(row => !newer.includes(row));
      const safety = replace.length ? await this._create(policy, root, { only: new Set(replace.map(x => x.path)), kind: 'before_restore', protect: [id] }) : null;
      let restored = 0, replaced = 0;
      for (const row of manifest.dirs) {
        try { if (this._inspect(root, row.path).type === 'missing' && !this._restorePathError(policy, root, row.path, true)) this._ensureDir(root, row.path); }
        catch (error) { blocked.push({ path: row.path, reason: error.message }); }
      }
      await eachLimit([...missing.map(row => [row, false]), ...replace.map(row => [row, true])], 4, async ([row, overwrite]) => {
        try { await this._place(this._objectFile(id, row), root, row, overwrite, policy); if (overwrite) replaced++; else restored++; }
        catch (error) { blocked.push({ path: row.path, reason: error.code === 'EEXIST' ? 'created by someone else during the restore' : error.message }); }
      });
      for (const { row, mode } of unchanged) if (row.mode !== undefined && row.mode !== mode && this._inspect(root, row.path).type === 'file') fs.chmodSync(path.join(root, row.path), row.mode);
      for (const row of manifest.links) {
        const error = this._restorePathError(policy, root, row.path, true, { link: true });
        if (error || this._inspect(root, row.path).type !== 'missing') { if (error) blocked.push({ path: row.path, reason: error.message, ...(policyViolation(error) ? { policy: true } : {}) }); continue; }
        try { this._ensureDir(root, path.posix.dirname(row.path) === '.' ? '' : path.posix.dirname(row.path)); fs.symlinkSync(row.target, path.join(root, row.path)); }
        catch (error) { blocked.push({ path: row.path, reason: error.message }); }
      }
      for (const row of [...manifest.dirs].reverse()) if (row.mode !== undefined && this._inspect(root, row.path).type === 'dir') fs.chmodSync(path.join(root, row.path), row.mode);
      return { ...facts, blocked: sample(blocked), preview: false, restored, replaced, kept_changed: changed.length - replaced, ...(safety ? { previous_versions_backup_id: safety.backup_id } : {}) };
    });
  }
}
