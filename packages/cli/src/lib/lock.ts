// The release lock: every GitHub release the descriptors and config/versions.env pin, at its exact
// tag, with the sha256 GitHub reports for each asset. It is committed, so CI fetches against the
// same file the dist tarball, the npm package and the Docker image ship.

import fs from 'node:fs';
import path from 'node:path';
import type { NetworkDef } from '@parity/ppn-network-config';
import { downloadAsset, fetchRelease, type Release } from './github.js';
import { sha256 } from './provenance.js';

export const LOCK_FILE = path.join('config', 'release.lock.json');

export interface RepoTag {
  repo: string;
  tag: string;
}

export interface LockPins {
  /** Network name, then the key of the descriptor's `releases` table, or `bite.doppelganger`. */
  networks: Record<string, Record<string, RepoTag>>;
  /** The GitHub releases config/versions.env pins, by name. */
  toolchain: Record<string, RepoTag>;
}

export interface ReleaseLock extends LockPins {
  /** `repo@tag`, then asset name, then the asset's sha256. */
  assets: Record<string, Record<string, string>>;
}

export function releaseId(pin: RepoTag): string {
  return `${pin.repo}@${pin.tag}`;
}

/**
 * The GitHub releases config/versions.env pins: each `<NAME>_REPO` with a `<NAME>_TAG` or
 * `<NAME>_VERSION`, keyed by the lowercased name. The engine's own releases (`PPN_`) are left
 * out: a release can't lock itself, and fork bundles live on a rolling tag.
 */
export function toolchainPins(versions: Record<string, string>): Record<string, RepoTag> {
  const pins: Record<string, RepoTag> = {};
  for (const [key, repo] of Object.entries(versions)) {
    const name = /^(.+)_REPO$/.exec(key)?.[1];
    if (!name || name === 'PPN') continue;
    const tag = versions[`${name}_TAG`] ?? versions[`${name}_VERSION`];
    if (tag) pins[name.toLowerCase().replace(/_/g, '-')] = { repo, tag };
  }
  return pins;
}

/** The pins a lock records for these networks and this toolchain. Fails on a `latest` pin. */
export function collectPins(nets: NetworkDef[], versions: Record<string, string>): LockPins {
  const exact = (where: string, { repo, tag }: RepoTag): RepoTag => {
    if (tag === 'latest') throw new Error(`${where} pins latest; a pin must be an exact tag`);
    return { repo, tag };
  };
  const pins: LockPins = { networks: {}, toolchain: {} };
  for (const [name, pin] of Object.entries(toolchainPins(versions))) {
    pins.toolchain[name] = exact(`config/versions.env ${name}`, pin);
  }
  for (const net of nets) {
    const releases: Record<string, RepoTag> = {};
    for (const [key, pin] of Object.entries(net.releases)) {
      releases[key] = exact(`networks/${net.name}.json releases.${key}`, pin);
    }
    const doppelganger = net.bite.doppelganger;
    if (doppelganger) releases['bite.doppelganger'] = exact(`networks/${net.name}.json bite.doppelganger`, doppelganger);
    pins.networks[net.name] = releases;
  }
  return pins;
}

/** Every pin as `<network> <key>` or `toolchain <name>`. */
export function flattenPins(pins: LockPins): Map<string, RepoTag> {
  const flat = new Map<string, RepoTag>();
  for (const [network, releases] of Object.entries(pins.networks)) {
    for (const [key, pin] of Object.entries(releases)) flat.set(`${network} ${key}`, pin);
  }
  for (const [name, pin] of Object.entries(pins.toolchain)) flat.set(`toolchain ${name}`, pin);
  return flat;
}

/**
 * The lock for these pins. A release `previous` already locked retains its hashes, so an
 * upstream release that replaced an asset since is caught rather than relocked. Fails on a
 * `latest` pin, and on an asset GitHub reports no sha256 for.
 */
export async function buildLock(
  nets: NetworkDef[],
  versions: Record<string, string>,
  token: string,
  previous: ReleaseLock | null
): Promise<ReleaseLock> {
  const lock: ReleaseLock = { ...collectPins(nets, versions), assets: {} };
  for (const pin of flattenPins(lock).values()) {
    const id = releaseId(pin);
    if (lock.assets[id]) continue;
    if (previous?.assets[id]) {
      lock.assets[id] = previous.assets[id];
      continue;
    }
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

/** How `lock` differs from `pins`, one line per pin; empty when the lock covers exactly them. */
export function diffLock(lock: ReleaseLock, pins: LockPins): string[] {
  const pinsByKey = flattenPins(pins);
  const lockByKey = flattenPins(lock);
  const drift: string[] = [];
  for (const key of new Set([...pinsByKey.keys(), ...lockByKey.keys()])) {
    const pin = pinsByKey.get(key);
    const lockPin = lockByKey.get(key);
    if (pin && lockPin && releaseId(pin) === releaseId(lockPin)) continue;
    drift.push(`${key}: pinned ${pin ? releaseId(pin) : 'nowhere'}, locked ${lockPin ? releaseId(lockPin) : 'nowhere'}`);
  }
  for (const id of new Set([...pinsByKey.values()].map(releaseId))) {
    if (!lock.assets[id]) drift.push(`${id}: the lock doesn't have its asset hashes`);
  }
  return drift;
}

/** The locked sha256 of each asset of `pin`'s release, or undefined when the lock doesn't cover it. */
export function assetHashes(lock: ReleaseLock | null, pin: RepoTag): Record<string, string> | undefined {
  return lock?.assets[releaseId(pin)];
}

export function readLock(root: string): ReleaseLock | null {
  const file = path.join(root, LOCK_FILE);
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf-8')) as ReleaseLock) : null;
}

/**
 * Checks a downloaded asset against the lock. Returns false when the lock doesn't cover its
 * release, which is the case for a pin overridden after the lock was written, and throws when
 * the release no longer serves the asset as it was locked.
 */
export function verifyAsset(lock: ReleaseLock, pin: RepoTag, asset: string, file: string): boolean {
  const id = releaseId(pin);
  const assets = assetHashes(lock, pin);
  if (!assets) return false;
  const lockHash = assets[asset];
  if (!lockHash) throw new Error(`${asset} was not in ${id} when ${LOCK_FILE} was written`);
  const actual = sha256(file);
  if (actual !== lockHash) {
    throw new Error(
      `${asset} from ${id} has sha256 ${actual}, but ${LOCK_FILE} has ${lockHash}: ` +
        'the upstream release changed after the lock was written. When the new bytes are ' +
        `expected, run \`ppn lock --refresh ${id}\` in a checkout and release again.`
    );
  }
  return true;
}

export type Download = (release: Release, asset: string, dest: string) => Promise<boolean>;

/**
 * Downloads release assets to `dest`, each checked against `lock` when there is one. A download
 * that fails the check throws and leaves whatever was at `dest` in place.
 */
export function createDownloader(lock: ReleaseLock | null, token: string): Download {
  const releasesWithoutLock = new Set<string>();
  return async (release, asset, dest) => {
    const partial = `${dest}.partial`;
    if (!(await downloadAsset(release, asset, partial, token))) return false;
    try {
      if (lock && !verifyAsset(lock, release, asset, partial) && !releasesWithoutLock.has(releaseId(release))) {
        releasesWithoutLock.add(releaseId(release));
        console.log(`  ! ${releaseId(release)} is not in ${LOCK_FILE}, so its assets are not verified`);
      }
    } catch (err) {
      fs.rmSync(partial, { force: true });
      throw err;
    }
    fs.renameSync(partial, dest);
    return true;
  };
}
