// The release lock: every GitHub release `ppn fetch` takes assets from, at its exact tag, with
// the sha256 GitHub reports for each asset. The release workflow writes it into config/, so the
// dist tarball, the npm package and the Docker image carry the same file.

import fs from 'node:fs';
import path from 'node:path';
import type { NetworkDef } from '@parity/ppn-network-config';
import { fetchRelease } from './github.js';
import { sha256 } from './provenance.js';

export const LOCK_FILE = path.join('config', 'release.lock.json');

export interface LockedPin {
  repo: string;
  tag: string;
}

export interface ReleaseLock {
  /** Network name, then the key of the descriptor's `releases` table. */
  networks: Record<string, Record<string, LockedPin>>;
  /** The GitHub releases config/versions.env pins, by name. */
  toolchain: Record<string, LockedPin>;
  /** `repo@tag`, then asset name, then the asset's sha256. */
  assets: Record<string, Record<string, string>>;
}

export function releaseId(pin: LockedPin): string {
  return `${pin.repo}@${pin.tag}`;
}

/**
 * The GitHub releases config/versions.env pins: each `<NAME>_REPO` with a `<NAME>_TAG` or
 * `<NAME>_VERSION`, keyed by the lowercased name. The engine's own releases (`PPN_`) are left
 * out: a release can't lock itself, and fork bundles live on a rolling tag.
 */
export function toolchainPins(versions: Record<string, string>): Record<string, LockedPin> {
  const pins: Record<string, LockedPin> = {};
  for (const [key, repo] of Object.entries(versions)) {
    const name = /^(.+)_REPO$/.exec(key)?.[1];
    if (!name || name === 'PPN') continue;
    const tag = versions[`${name}_TAG`] ?? versions[`${name}_VERSION`];
    if (tag) pins[name.toLowerCase().replace(/_/g, '-')] = { repo, tag };
  }
  return pins;
}

/** Fails on a `latest` pin, and on an asset GitHub reports no sha256 for. */
export async function buildLock(
  nets: NetworkDef[],
  versions: Record<string, string>,
  token: string
): Promise<ReleaseLock> {
  const lock: ReleaseLock = { networks: {}, toolchain: toolchainPins(versions), assets: {} };
  const sources: [string, LockedPin][] = Object.entries(lock.toolchain).map(([name, pin]) => [
    `config/versions.env ${name}`,
    pin,
  ]);
  for (const net of nets) {
    lock.networks[net.name] = {};
    for (const [key, { repo, tag }] of Object.entries(net.releases)) {
      lock.networks[net.name][key] = { repo, tag };
      sources.push([`networks/${net.name}.json releases.${key}`, { repo, tag }]);
    }
  }

  for (const [source, pin] of sources) {
    if (pin.tag === 'latest') throw new Error(`${source} pins latest; a release needs an exact tag`);
    const id = releaseId(pin);
    if (lock.assets[id]) continue;
    const release = await fetchRelease(pin.repo, pin.tag, token);
    lock.assets[id] = Object.fromEntries(
      release.assets
        .map((asset) => {
          const digest = /^sha256:([0-9a-f]{64})$/.exec(asset.digest ?? '')?.[1];
          if (!digest) throw new Error(`GitHub reports no sha256 for ${asset.name} in ${id}`);
          return [asset.name, digest] as const;
        })
        .sort(([a], [b]) => a.localeCompare(b))
    );
  }
  return lock;
}

export function readLock(root: string): ReleaseLock | null {
  const file = path.join(root, LOCK_FILE);
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf-8')) as ReleaseLock) : null;
}

/**
 * Checks a downloaded asset against the lock. Returns false when the lock doesn't cover its
 * release, which is the case for a pin overridden after the release, and throws when the
 * release no longer serves the asset as it was locked.
 */
export function verifyAsset(lock: ReleaseLock, pin: LockedPin, asset: string, file: string): boolean {
  const id = releaseId(pin);
  const assets = lock.assets[id];
  if (!assets) return false;
  const expected = assets[asset];
  if (!expected) throw new Error(`${asset} was not in ${id} when this version was released`);
  const actual = sha256(file);
  if (actual !== expected) {
    throw new Error(
      `${asset} from ${id} has sha256 ${actual}, but ${LOCK_FILE} has ${expected}: ` +
        'the upstream release changed after this version was released'
    );
  }
  return true;
}
