// `ppn update-pins`: move each release pin marked `"updates": "latest"` in networks/*.json to
// the release GitHub marks latest, when that release carries every asset the network fetches
// from it. See docs/RELEASES.md.

import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  loadDescriptorOnly,
  networkBinaries,
  repoRoot,
  type NetworkDef,
  type RuntimeRef,
} from '@parity/ppn-network-config';
import { fetchRelease, githubToken, type Release } from '../lib/github.js';
import { PLATFORMS, binaryFiles } from '../lib/platform.js';

export interface PinChange {
  network: string;
  key: string;
  repo: string;
  previous: string;
  tag: string;
}

function runtimeAssets(net: NetworkDef, key: string): string[] {
  if (!net.genesis) return [];
  const runtimes = [net.relay.runtime, net.relay.fastRuntime, ...net.parachains.map((p) => p.runtime)];
  return runtimes.filter((r): r is RuntimeRef => r?.release === key).map((r) => r.asset);
}

/** Every asset `ppn fetch` takes from `net.releases[key]` at `tag`, on every platform it supports. */
export function listAssets(net: NetworkDef, key: string, tag: string): string[] {
  const pin = net.releases[key];
  const binaries = networkBinaries(net).filter((b) => b.repo === pin.repo && b.tag === pin.tag);
  const assets = Object.values(PLATFORMS).flatMap((platform) =>
    binaries.flatMap((binary) => binaryFiles(binary, tag, platform).map(({ asset }) => asset))
  );
  return [...new Set([...assets, ...runtimeAssets(net, key)])];
}

/** `text` with `releases[key].tag` set to `tag`, every other byte unchanged. */
export function setPinTag(text: string, key: string, tag: string): string {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const entry = new RegExp(`("${escaped}"\\s*:\\s*\\{[^{}]*?"tag"\\s*:\\s*")[^"]*"`);
  const updated = text.replace(entry, (_, head: string) => `${head}${tag}"`);
  const expected = JSON.parse(text);
  expected.releases[key].tag = tag;
  if (!isDeepStrictEqual(JSON.parse(updated), expected)) {
    throw new Error(`could not rewrite releases.${key}.tag in place`);
  }
  return updated;
}

/**
 * The release note: which pins move. The tags go in the release notes' table of upstream
 * releases, which compares against the previous release rather than against each PR.
 */
export function formatChangeset(changes: PinChange[]): string {
  const keys = [...new Set(changes.map((change) => change.key))].sort();
  return `Pins that follow \`latest\` move to newer upstream releases: ${keys.join(', ')}`;
}

/** One line per upstream release a pin moves to, with the networks that move. */
export function formatMoves(changes: PinChange[]): string {
  const releases = new Map<string, { change: PinChange; networks: string[] }>();
  for (const change of changes) {
    const id = [change.key, change.repo, change.previous, change.tag].join(' ');
    const entry = releases.get(id) ?? { change, networks: [] };
    entry.networks.push(change.network);
    releases.set(id, entry);
  }
  const lines = [...releases.values()].map(({ change, networks }) =>
    `- ${change.key}: [\`${change.tag}\`](https://github.com/${change.repo}/releases/tag/${change.tag}), ` +
      `was \`${change.previous}\` (${networks.join(', ')})`
  );
  return lines.join('\n');
}

export async function run(opts: { changeset?: string; moves?: string }): Promise<void> {
  const token = githubToken();
  const dir = path.join(repoRoot(), 'networks');
  const latest = new Map<string, Release>();
  const changes: PinChange[] = [];
  let incompleteReleases = 0;

  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    const net = loadDescriptorOnly(file.slice(0, -'.json'.length));
    const original = fs.readFileSync(path.join(dir, file), 'utf-8');
    let text = original;
    for (const [key, pin] of Object.entries(net.releases)) {
      if (pin.updates !== 'latest') continue;
      if (!latest.has(pin.repo)) {
        // Runtime names pick the right release when the repo marks none latest, as in `ppn fetch`.
        latest.set(pin.repo, await fetchRelease(pin.repo, 'latest', token, runtimeAssets(net, key)));
      }
      const release = latest.get(pin.repo)!;
      if (release.tag === pin.tag) continue;
      const absent = listAssets(net, key, release.tag).filter(
        (asset) => !release.assets.some((a) => a.name === asset)
      );
      if (absent.length) {
        console.log(`${net.name}: ${pin.repo}@${release.tag} lacks ${absent.join(', ')}; releases.${key} stays at ${pin.tag}`);
        incompleteReleases++;
        continue;
      }
      text = setPinTag(text, key, release.tag);
      changes.push({ network: net.name, key, repo: pin.repo, previous: pin.tag, tag: release.tag });
      console.log(`${net.name}: releases.${key} ${pin.tag} -> ${release.tag}`);
    }
    if (text !== original) fs.writeFileSync(path.join(dir, file), text);
  }

  if (changes.length === 0) {
    console.log(
      incompleteReleases
        ? `Didn't move any pin: ${incompleteReleases} remain at their tag because the newer release is published partially`
        : 'Every pin is at its latest release'
    );
    return;
  }
  if (opts.changeset) {
    fs.writeFileSync(opts.changeset, `---\n"@parity/ppn": patch\n---\n\n${formatChangeset(changes)}\n`);
  }
  if (opts.moves) fs.writeFileSync(opts.moves, `${formatMoves(changes)}\n`);
}
