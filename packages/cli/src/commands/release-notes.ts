// `ppn release-notes <version>`: the GitHub release notes for a version: the CHANGELOG entries
// of both packages, then each upstream release pin that differs from the previous release's
// lock. See docs/RELEASES.md.

import fs from 'node:fs';
import path from 'node:path';
import { repoRoot } from '@parity/ppn-network-config';
import { LOCK_FILE, flattenPins, readLock, releaseId, type RepoTag, type ReleaseLock } from '../lib/lock.js';

const CHANGELOGS = ['packages/cli/CHANGELOG.md', 'packages/network-config/CHANGELOG.md'];
const HEADINGS = ['Major Changes', 'Minor Changes', 'Patch Changes'];

// What `changeset version` writes for a dependency bump: `- Updated dependencies [abc1234]`,
// or `- @parity/ppn-network-config@0.21.0` when the dependency moved only with its fixed group.
const DEPENDENCY_BUMP = /^- (?:Updated dependencies\b|\S+@\d+\.\d+\.\d+\S*$)/;

/**
 * The entries under `## <version>`, by `###` heading, without the dependency bumps. With
 * `since`, also those of every older version down to `since`, so a version that never got a
 * release of its own still appears in the notes.
 */
export function parseChangelog(changelog: string, version: string, since?: string): Map<string, string[]> {
  const sections = new Map<string, string[]>();
  const lines = changelog.split('\n');
  const start = lines.indexOf(`## ${version}`);
  if (start === -1) return sections;
  let entries: string[] | undefined;
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('## ')) {
      if (!since || since === version || line === `## ${since}`) break;
      entries = undefined;
    } else if (line.startsWith('### ')) {
      const heading = line.slice('### '.length);
      entries = sections.get(heading) ?? [];
      sections.set(heading, entries);
    } else if (line.startsWith('- ')) {
      entries?.push(line);
    } else if (entries?.length && (line === '' || /^\s/.test(line))) {
      entries[entries.length - 1] += `\n${line}`;
    }
  }
  for (const [heading, list] of sections) {
    sections.set(heading, list.map((entry) => entry.trimEnd()).filter((entry) => !DEPENDENCY_BUMP.test(entry.split('\n')[0])));
  }
  return sections;
}

export interface PinRow {
  name: string;
  repo: string;
  /** The networks that pin it, or `toolchain` for config/versions.env. */
  scopes: string[];
  previous?: string;
  tag?: string;
}

/** The pins that differ between the two locks, one row per change, with every scope it applies to. */
export function diffPins(lock: ReleaseLock, previous: ReleaseLock | null): PinRow[] {
  const before = previous ? flattenPins(previous) : new Map<string, RepoTag>();
  const after = flattenPins(lock);
  const rows = new Map<string, PinRow>();
  for (const key of new Set([...after.keys(), ...before.keys()])) {
    const [scope, name] = key.split(' ');
    const old = before.get(key);
    const pin = after.get(key);
    if (old && pin && releaseId(old) === releaseId(pin)) continue;
    const repo = (pin ?? old)!.repo;
    const previousTag = old && (old.repo === repo ? old.tag : releaseId(old));
    const id = [name, repo, previousTag, pin?.tag].join(' ');
    const existing = rows.get(id);
    if (existing) existing.scopes.push(scope);
    else rows.set(id, { name, repo, scopes: [scope], previous: previousTag, tag: pin?.tag });
  }
  return [...rows.values()];
}

export interface NotesInput {
  version: string;
  /** The previous release's version. */
  since?: string;
  changelogs: string[];
  lock: ReleaseLock;
  /** The previous release's lock, when it has one. */
  previous: ReleaseLock | null;
}

export function renderReleaseNotes({ version, since, changelogs, lock, previous }: NotesInput): string {
  const sections = new Map<string, string[]>();
  for (const changelog of changelogs) {
    for (const [heading, entries] of parseChangelog(changelog, version, since)) {
      const list = sections.get(heading) ?? [];
      sections.set(heading, list);
      // A changeset that lists both packages appears in both CHANGELOGs.
      for (const entry of entries) if (!list.includes(entry)) list.push(entry);
    }
  }
  const rank = (heading: string) => {
    const index = HEADINGS.indexOf(heading);
    return index === -1 ? HEADINGS.length : index;
  };
  const changes = [...sections].filter(([, entries]) => entries.length).sort(([a], [b]) => rank(a) - rank(b));

  const out = ['## Changes', ''];
  if (changes.length === 0) out.push(`The CHANGELOG doesn't have an entry for ${version}`, '');
  for (const [heading, entries] of changes) out.push(`### ${heading}`, '', ...entries, '');

  out.push('## Upstream releases', '');
  if (!previous) out.push('The previous release doesn\'t have a `release.lock.json`, so this lists every pin', '');
  const rows = diffPins(lock, previous);
  if (rows.length === 0) {
    out.push('Every pin is the same as in the previous release', '');
  } else {
    out.push('| Pin | Used by | Previous | This release |', '| --- | --- | --- | --- |');
    for (const row of rows) {
      const tag = row.tag ? `[\`${row.tag}\`](https://github.com/${row.repo}/releases/tag/${row.tag})` : 'removed';
      out.push(`| ${row.name} | ${row.scopes.join(', ')} | ${row.previous ? `\`${row.previous}\`` : '-'} | ${tag} |`);
    }
    out.push('');
  }
  out.push('`release.lock.json` below lists every pin and the sha256 of each asset');
  return `${out.join('\n')}\n`;
}

export function run(version: string, opts: { since?: string; previousLock?: string }): void {
  const root = repoRoot();
  const lock = readLock(root);
  if (!lock) throw new Error(`${LOCK_FILE} doesn't exist; run \`ppn lock\` first`);
  const previous = opts.previousLock
    ? (JSON.parse(fs.readFileSync(opts.previousLock, 'utf-8')) as ReleaseLock)
    : null;
  const changelogs = CHANGELOGS.map((file) => path.join(root, file))
    .filter((file) => fs.existsSync(file))
    .map((file) => fs.readFileSync(file, 'utf-8'));
  process.stdout.write(renderReleaseNotes({ version, since: opts.since, changelogs, lock, previous }));
}
