import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validatePolicy } from '../src/policy.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configFile = path.join(root, 'deploy', 'fly', 'config.json');

test('Fly production policy keeps every workspace tool usable and registration invite-only', t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'mizan-fly-policy-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));

  const raw = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  const uploads = path.join(workspace, '..', `${path.basename(workspace)}-uploads`);
  fs.mkdirSync(uploads);
  t.after(() => fs.rmSync(uploads, { recursive: true, force: true }));
  const policy = validatePolicy({ ...raw, roots: [workspace], transfer: { sources: [uploads] } });

  assert.equal(policy.profile, 'open');
  assert.equal(policy.fs.allowWrite, true);
  assert.equal(policy.shell.enabled, true);
  assert.deepEqual(policy.shell.allowCommands, ['*']);
  assert.equal(policy.network.enabled, true);
  assert.deepEqual(policy.network.allowDomains, ['*']);
  assert.equal(policy.session.isolateWorkspaces, true);
  assert.equal(policy.oauth.localAccounts, true);
  assert.equal(policy.oauth.signup, 'invite');
  assert.equal(policy.admin.host, '0.0.0.0');
  assert.equal(policy.audit.failClosed, true);
  assert.equal(policy.guard.mode, 'off');
});

test('active Fly image includes the default policy at the configured path', () => {
  const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  const flyToml = fs.readFileSync(path.join(root, 'fly.toml'), 'utf8');

  assert.match(dockerfile, /COPY deploy\/fly\/config\.json \/config\/config\.json/);
  assert.match(flyToml, /MIZAN_CONFIG\s*=\s*"\/config\/config\.json"/);
  // Existing accounts and files are in this folder of the volume; another path starts an empty server.
  assert.match(flyToml, /MIZAN_STATE_DIR\s*=\s*"\/state\/state"/);
  // The server does not start when this folder is missing.
  const [uploads] = JSON.parse(fs.readFileSync(configFile, 'utf8')).transfer.sources;
  for (const text of [dockerfile, fs.readFileSync(path.join(root, 'docker-entrypoint.sh'), 'utf8')]) assert.ok(text.includes(`mkdir -p ${uploads} `));
  assert.match(flyToml, /MIZAN_CLIENT_IP_HEADER\s*=\s*"fly-client-ip"/);
});
