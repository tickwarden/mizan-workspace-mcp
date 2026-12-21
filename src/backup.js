import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { atomicWrite, isDeniedPath, isSensitivePath, readRegular, relativeFor, resolveSafe, sha256 } from './paths.js';

const MAX_BACKUPS = 16;
const MAX_FILES = 5_000;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const ID_RE = /^[a-f0-9]{32}$/;
const within = (root, target) => {
  const rel = path.relative(root, target);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};
const ownerHash = owner => sha256(Buffer.from(String(owner))).slice(0, 32);
const rootHash = root => sha256(Buffer.from(path.resolve(root)));

function privateDirectory(dir) {
  const absolute = path.resolve(dir);
  const parsed = path.parse(absolute);
  let cursor = parsed.root;
  for (const part of absolute.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, part);
    try {
      const st = fs.lstatSync(cursor);
      if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('backup_directory_unsafe');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      fs.mkdirSync(cursor, { mode: 0o700 });
    }
  }
  fs.chmodSync(absolute, 0o700);
  return absolute;
}

function safeFilePath(relative) {
  if (typeof relative !== 'string' || !relative || relative.includes('\\') || relative.includes('\0') || path.posix.isAbsolute(relative)) return false;
  const parts = relative.split('/');
  return parts.every(part => part && part !== '.' && part !== '..') && !isSensitivePath(relative);
}

function signingKey(ownerDir) {
  const file = path.join(ownerDir, '.signing-key');
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size !== 32) throw new Error('backup_signing_key_unsafe');
    fs.chmodSync(file, 0o600);
    return readRegular(file, 32);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const key = crypto.randomBytes(32);
  try { fs.writeFileSync(file, key, { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; return signingKey(ownerDir); }
  return key;
}

function signature(key, manifest) {
  return crypto.createHmac('sha256', key).update(JSON.stringify(manifest)).digest('hex');
}
function writeExclusive(file, bytes) {
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0), 0o600);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function ensureSafeParents(policy, root, relative) {
  let cursor = root;
  for (const part of relative.split('/').slice(0, -1)) {
    cursor = path.join(cursor, part);
    try { fs.mkdirSync(cursor, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    const st = fs.lstatSync(cursor);
    if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('restore_parent_unsafe');
    resolveSafe(policy, cursor, { write: true, allowMissing: true, allowRoot: true });
  }
}

function validateManifest(ownerDir, id, owner, { withContents = true } = {}) {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new Error('invalid_backup_id');
  const dir = path.join(ownerDir, id);
  const dirStat = fs.lstatSync(dir);
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) throw new Error('backup_snapshot_unsafe');
  const manifestBytes = readRegular(path.join(dir, 'manifest.json'), 2 * 1024 * 1024);
  const macBytes = readRegular(path.join(dir, 'manifest.mac'), 128);
  let manifest;
  try { manifest = JSON.parse(manifestBytes.toString('utf8')); } catch { throw new Error('backup_manifest_invalid'); }
  const key = signingKey(ownerDir);
  const expected = Buffer.from(signature(key, manifest));
  const actual = Buffer.from(macBytes.toString('ascii').trim());
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) throw new Error('backup_manifest_signature_invalid');
  if (manifest.format !== 1 || manifest.id !== id || manifest.owner_hash !== ownerHash(owner) || !Array.isArray(manifest.files) || !Number.isSafeInteger(manifest.bytes) || manifest.bytes < 0 || manifest.bytes > MAX_TOTAL_BYTES || manifest.files.length > MAX_FILES) throw new Error('backup_manifest_invalid');
  if (!/^[a-f0-9]{64}$/.test(manifest.root_hash) || typeof manifest.created_at !== 'string' || !Number.isFinite(Date.parse(manifest.created_at))) throw new Error('backup_manifest_invalid');
  const dataDir = path.join(dir, 'data');
  const dataStat = fs.lstatSync(dataDir);
  if (!dataStat.isDirectory() || dataStat.isSymbolicLink()) throw new Error('backup_data_directory_unsafe');
  const seen = new Set(); let total = 0;
  for (let index = 0; index < manifest.files.length; index++) {
    const row = manifest.files[index];
    if (!row || !safeFilePath(row.path) || seen.has(row.path) || row.object !== `${String(index).padStart(6, '0')}.bin` || !Number.isSafeInteger(row.size) || row.size < 0 || row.size > MAX_FILE_BYTES || !/^[a-f0-9]{64}$/.test(row.sha256)) throw new Error('backup_manifest_invalid');
    seen.add(row.path); total += row.size;
    if (total > MAX_TOTAL_BYTES) throw new Error('backup_manifest_invalid');
    if (withContents) {
      const bytes = readRegular(path.join(dir, 'data', row.object), MAX_FILE_BYTES);
      if (bytes.length !== row.size || sha256(bytes) !== row.sha256) throw new Error(`backup_content_hash_mismatch:${row.path}`);
    }
  }
  if (total !== manifest.bytes) throw new Error('backup_manifest_invalid');
  return { dir, manifest };
}

export class WorkspaceBackups {
  constructor(stateDir, owner, workspaceRoots = []) {
    this.base = path.join(path.resolve(stateDir), 'backups');
    this.workspaceRoots = [...workspaceRoots];
    this.owner = String(owner);
    this.ownerDir = path.join(this.base, ownerHash(owner));
  }

  _prepare(roots) {
    for (const root of new Set([...this.workspaceRoots, ...roots])) if (within(root, this.base) || within(this.base, root)) throw new Error('backup_state_must_not_overlap_workspace');
    privateDirectory(this.base);
    privateDirectory(this.ownerDir);
    return this.ownerDir;
  }

  list(roots) {
    const ownerDir = this._prepare(roots);
    return fs.readdirSync(ownerDir, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && ID_RE.test(entry.name))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(entry => {
        try {
          const { manifest } = validateManifest(ownerDir, entry.name, this.owner, { withContents: false });
          return { backup_id: entry.name, created_at: manifest.created_at, files: manifest.files.length, bytes: manifest.bytes, manifest_valid: true, content_checked: false };
        } catch { return { backup_id: entry.name, manifest_valid: false }; }
      });
  }

  create(policy, root = policy.roots[0]) {
    if (!policy.fs.allowWrite) throw new Error('write_disabled');
    if (!policy.roots.includes(root)) throw new Error('root_must_match_configured_root');
    const ownerDir = this._prepare(policy.roots);
    const existing = fs.readdirSync(ownerDir, { withFileTypes: true }).filter(x => x.isDirectory() && ID_RE.test(x.name));
    if (existing.length >= MAX_BACKUPS) throw new Error('backup_limit_reached');
    const id = crypto.randomBytes(16).toString('hex');
    const temp = path.join(ownerDir, `.tmp-${id}`);
    fs.mkdirSync(temp, { mode: 0o700 });
    try {
      const dataDir = path.join(temp, 'data');
      fs.mkdirSync(dataDir, { mode: 0o700 });
      const rows = []; let total = 0, inspected = 0;
      const stack = [root];
      while (stack.length) {
        const dir = stack.pop();
        const safeDir = resolveSafe(policy, dir, { allowRoot: true });
        const dirStat = fs.lstatSync(safeDir.absolute);
        if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) throw new Error('backup_source_directory_unsafe');
        const entries = fs.readdirSync(safeDir.absolute, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
          if (++inspected > Math.min(MAX_FILES, policy.fs.maxEntries)) throw new Error('backup_entry_limit_exceeded');
          const absolute = path.join(dir, entry.name);
          const relative = relativeFor(root, absolute);
          if (entry.isSymbolicLink() || relative.split('/').some(part => part === '.mizan-trash') || isSensitivePath(relative) || isDeniedPath(policy, relative, false)) continue;
          if (entry.isDirectory()) { stack.push(absolute); continue; }
          if (!entry.isFile()) continue;
          if (rows.length >= Math.min(MAX_FILES, policy.fs.maxEntries)) throw new Error('backup_file_limit_exceeded');
          const safe = resolveSafe(policy, absolute, { allowRoot: true });
          const sourceStat = fs.lstatSync(safe.absolute);
          if (!sourceStat.isFile() || sourceStat.isSymbolicLink() || sourceStat.nlink !== 1) continue;
          const bytes = readRegular(safe.absolute, MAX_FILE_BYTES);
          total += bytes.length;
          if (total > MAX_TOTAL_BYTES) throw new Error('backup_size_limit_exceeded');
          const object = `${String(rows.length).padStart(6, '0')}.bin`;
          writeExclusive(path.join(dataDir, object), bytes);
          rows.push({ path: relative, size: bytes.length, sha256: sha256(bytes), object });
        }
      }
      const manifest = { format: 1, id, owner_hash: ownerHash(this.owner), root_hash: rootHash(root), created_at: new Date().toISOString(), files: rows, bytes: total };
      const key = signingKey(ownerDir);
      writeExclusive(path.join(temp, 'manifest.json'), Buffer.from(JSON.stringify(manifest) + '\n'));
      writeExclusive(path.join(temp, 'manifest.mac'), Buffer.from(signature(key, manifest) + '\n'));
      fs.renameSync(temp, path.join(ownerDir, id));
      return { backup_id: id, root, files: rows.length, bytes: total, created_at: manifest.created_at, verified: true, excluded: 'symlinks, hard links, policy-denied paths, sensitive paths and .mizan-trash' };
    } catch (error) {
      fs.rmSync(temp, { recursive: true, force: true });
      throw error;
    }
  }

  verify(roots, id) {
    const ownerDir = this._prepare(roots);
    const { manifest } = validateManifest(ownerDir, id, this.owner, { withContents: true });
    return { backup_id: id, source_root_hash: manifest.root_hash, created_at: manifest.created_at, files: manifest.files.length, bytes: manifest.bytes, verified: true };
  }

  restore(policy, id, confirm = false) {
    if (!policy.fs.allowWrite) throw new Error('write_disabled');
    const ownerDir = this._prepare(policy.roots);
    const { dir, manifest } = validateManifest(ownerDir, id, this.owner, { withContents: true });
    const root = policy.roots.find(candidate => rootHash(candidate) === manifest.root_hash) || policy.roots[0];
    const plan = [];
    for (const row of manifest.files) {
      const target = resolveSafe(policy, path.join(root, ...row.path.split('/')), { write: true, allowMissing: true });
      let exists = false;
      try { const st = fs.lstatSync(target.absolute); if (st.isSymbolicLink() || !st.isFile() || st.nlink !== 1) throw new Error('restore_target_unsafe'); exists = true; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      plan.push({ row, target, exists });
    }
    const conflicts = plan.filter(item => item.exists).length;
    if (!confirm) return { backup_id: id, restore_root: root, preview: true, files: plan.length, bytes: manifest.bytes, conflicts, restoreable: plan.length - conflicts, warning: 'Set confirm:true to restore missing files. Existing files are never overwritten.' };
    let restored = 0; const skipped = [];
    for (const item of plan) {
      if (item.exists) { skipped.push(item.row.path); continue; }
      const bytes = readRegular(path.join(dir, 'data', item.row.object), MAX_FILE_BYTES);
      if (sha256(bytes) !== item.row.sha256) throw new Error('backup_content_changed_during_restore');
      ensureSafeParents(policy, root, item.row.path);
      const rechecked = resolveSafe(policy, item.target.absolute, { write: true, allowMissing: true });
      try { atomicWrite(rechecked.absolute, bytes, { overwrite: false }); restored++; }
      catch (error) { if (error.code === 'EEXIST' || error.code === 'ENOTEMPTY') skipped.push(item.row.path); else throw error; }
    }
    return { backup_id: id, restore_root: root, preview: false, restored, skipped, partial: skipped.length > 0 };
  }
}
