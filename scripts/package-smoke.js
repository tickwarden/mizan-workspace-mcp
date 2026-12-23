import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'mizan-package-smoke-'));

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    shell: process.platform === 'win32',
    ...options
  });
  if (result.error || result.status !== 0) {
    throw new Error([
      `Command failed: ${command} ${args.join(' ')}`,
      result.error?.message,
      result.stdout,
      result.stderr
    ].filter(Boolean).join('\n'));
  }
  return result.stdout;
}

try {
  run('npm', ['pack', '--pack-destination', temp]);
  const tarball = path.join(temp, `${pkg.name}-${pkg.version}.tgz`);
  if (!fs.existsSync(tarball)) throw new Error('npm pack did not create the expected tarball');

  const prefix = path.join(temp, 'prefix');
  run('npm', ['install', '--global', '--prefix', prefix, '--ignore-scripts', tarball], { cwd: temp });

  const binary = process.platform === 'win32'
    ? path.join(prefix, 'mizan.cmd')
    : path.join(prefix, 'bin', 'mizan');
  const output = run(binary, ['--help'], { cwd: temp });
  if (!output.includes('mizan serve --http')) throw new Error('Installed CLI did not print its usage information');

  console.log(`Package install smoke test passed: ${pkg.name}@${pkg.version}`);
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
