// `ppn lock`: write config/release.lock.json for every network descriptor and the toolchain, or,
// with `--check`, fail when the committed lock doesn't match the pins. See docs/RELEASES.md.

import fs from 'node:fs';
import path from 'node:path';
import { listNetworks, loadDescriptorOnly, readEnvFile, repoRoot } from '@parity/ppn-network-config';
import { githubToken } from '../lib/github.js';
import { buildLock, diffLock, collectPins, readLock, LOCK_FILE } from '../lib/lock.js';

export async function run(opts: { check?: boolean; refresh?: string[] }): Promise<void> {
  const root = repoRoot();
  const nets = listNetworks().map(loadDescriptorOnly);
  // The file's own pins: an exported DUB_TAG overrides a fetch, not what is committed.
  const versions = readEnvFile(path.join(root, 'config', 'versions.env'), {});
  const previous = readLock(root);

  if (opts.check) {
    if (!previous) throw new Error(`${LOCK_FILE} doesn't exist; run \`ppn lock\` and commit it`);
    const drift = diffLock(previous, collectPins(nets, versions));
    if (drift.length) {
      throw new Error(
        `${LOCK_FILE} doesn't match the pins:\n${drift.map((line) => `         - ${line}`).join('\n')}\n` +
          '       Run `ppn lock` and commit it.'
      );
    }
    console.log(`${LOCK_FILE} matches the pins`);
    return;
  }

  for (const id of opts.refresh ?? []) {
    if (!previous?.assets[id]) throw new Error(`--refresh ${id}: ${LOCK_FILE} doesn't contain that release`);
    delete previous.assets[id];
  }
  const lock = await buildLock(nets, versions, githubToken(), previous);
  fs.writeFileSync(path.join(root, LOCK_FILE), JSON.stringify(lock, null, 2) + '\n');
  const assets = Object.values(lock.assets).reduce((sum, release) => sum + Object.keys(release).length, 0);
  console.log(`${LOCK_FILE}: ${Object.keys(lock.assets).length} releases, ${assets} assets`);
}
