import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validatePolicy } from '../src/policy.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configFile = path.join(root, 'deploy', 'fly', 'config.json');

test('Fly production policy is strict, writable only for workspace files, and invite-only', t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'mizan-fly-policy-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));

  const raw = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  const policy = validatePolicy({ ...raw, roots: [workspace] });

  assert.equal(policy.profile, 'strict');
  assert.equal(policy.fs.allowWrite, true);
  assert.equal(policy.shell.enabled, false);
  assert.equal(policy.network.enabled, false);
  assert.equal(policy.session.isolateWorkspaces, true);
  assert.equal(policy.oauth.localAccounts, true);
  assert.equal(policy.oauth.signup, 'invite');
  assert.equal(policy.admin.host, '0.0.0.0');
  assert.equal(policy.admin.lockPolicy, true);
  assert.equal(policy.audit.failClosed, true);
  assert.equal(policy.guard.mode, 'external');
});

test('active Fly image includes the default policy at the configured path', () => {
  const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  const flyToml = fs.readFileSync(path.join(root, 'fly.toml'), 'utf8');

  assert.match(dockerfile, /COPY deploy\/fly\/config\.json \/config\/config\.json/);
  assert.match(flyToml, /MIZAN_CONFIG\s*=\s*"\/config\/config\.json"/);
});
