// `ppn lock`: write config/release.lock.json for every network descriptor and the toolchain, or,
// with `--check`, fail when the committed lock doesn't match the pins. See docs/RELEASES.md.

import fs from 'node:fs';
import path from 'node:path';
import { listNetworks, loadDescriptorOnly, readEnvFile, repoRoot } from '@parity/ppn-network-config';
import { githubToken } from '../lib/github.js';
import { buildLock, lockDrift, lockedPins, readLock, LOCK_FILE } from '../lib/lock.js';

export async function run(opts: { check?: boolean }): Promise<void> {
  const root = repoRoot();
  const nets = listNetworks().map(loadDescriptorOnly);
  const versions = readEnvFile(path.join(root, 'config', 'versions.env'));

  if (opts.check) {
    const lock = readLock(root);
    if (!lock) throw new Error(`no ${LOCK_FILE}; run \`ppn lock\` and commit it`);
    const drift = lockDrift(lock, lockedPins(nets, versions));
    if (drift.length) {
      throw new Error(
        `${LOCK_FILE} doesn't match the pins:\n${drift.map((line) => `         - ${line}`).join('\n')}\n` +
          '       Run `ppn lock` and commit it.'
      );
    }
    console.log(`${LOCK_FILE} matches the pins`);
    return;
  }

  const lock = await buildLock(nets, versions, githubToken());
  fs.writeFileSync(path.join(root, LOCK_FILE), JSON.stringify(lock, null, 2) + '\n');
  const assets = Object.values(lock.assets).reduce((sum, release) => sum + Object.keys(release).length, 0);
  console.log(`${LOCK_FILE}: ${Object.keys(lock.assets).length} releases, ${assets} assets`);
}
