// `ppn lock`: write config/release.lock.json for every network descriptor and the toolchain.
// See docs/RELEASES.md.

import fs from 'node:fs';
import path from 'node:path';
import { listNetworks, loadDescriptorOnly, readEnvFile, repoRoot } from '@parity/ppn-network-config';
import { githubToken } from '../lib/github.js';
import { buildLock, LOCK_FILE } from '../lib/lock.js';

export async function run(): Promise<void> {
  const root = repoRoot();
  const lock = await buildLock(
    listNetworks().map(loadDescriptorOnly),
    readEnvFile(path.join(root, 'config', 'versions.env')),
    githubToken()
  );
  fs.writeFileSync(path.join(root, LOCK_FILE), JSON.stringify(lock, null, 2) + '\n');
  const assets = Object.values(lock.assets).reduce((sum, release) => sum + Object.keys(release).length, 0);
  console.log(`${LOCK_FILE}: ${Object.keys(lock.assets).length} releases, ${assets} assets`);
}
