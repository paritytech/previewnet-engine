// Tests for packages/cli/src/commands/release-notes.ts
// Run with: tsx --test tests/release-notes.test.ts
//
// The notes are what a reader of a release sees: each change once, under its bump, and every
// upstream release that moved since the previous version, without the pins that didn't.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { diffPins, renderReleaseNotes } from '../src/commands/release-notes.js';
import type { ReleaseLock } from '../src/lib/lock.js';

// The shape `changeset version` writes for a fixed group where one changeset lists both packages.
const CLI = `# @parity/ppn

## 0.21.0

### Patch Changes

- Updated dependencies [cd81f3d]
  - @parity/ppn-network-config@0.21.0
- 1a2b3c4: Shared fix

### Minor Changes

- cd81f3d: A release pins every upstream artifact

## 0.20.4

### Patch Changes

- 4d4d4d4: Released only with 0.21.0

## 0.20.3

### Patch Changes

- @parity/ppn-network-config@0.20.3

## 0.20.2

### Patch Changes

- 0f0f0f0: Older change
`;

const NETWORK_CONFIG = `# @parity/ppn-network-config

## 0.21.0

### Patch Changes

- 1a2b3c4: Shared fix
- 9e8d7c6: Loader accepts updates
${'  '}
  - detail one
  - detail two
`;

const sdk = (tag: string) => ({ repo: 'paritytech/release-automation', tag });
const lock = (tag: string, dub: string): ReleaseLock => ({
  networks: { devnet: { 'polkadot-sdk': sdk(tag) }, previewnet: { 'polkadot-sdk': sdk(tag) } },
  toolchain: { dub: { repo: 'org/dub', tag: dub } },
  assets: {},
});

describe('renderReleaseNotes', () => {
  const changesOf = (notes: string) => notes.slice(0, notes.indexOf('## Upstream releases'));

  it('lists each change once, majors first, without dependency bumps or older versions', () => {
    const notes = renderReleaseNotes({
      version: '0.21.0',
      changelogs: [CLI, NETWORK_CONFIG],
      lock: lock('w51', 'v1'),
      previous: lock('w50', 'v1'),
    });
    const changes = changesOf(notes);
    assert.equal(
      changes,
      [
        '## Changes',
        '',
        '### Minor Changes',
        '',
        '- cd81f3d: A release pins every upstream artifact',
        '',
        '### Patch Changes',
        '',
        '- 1a2b3c4: Shared fix',
        '- 9e8d7c6: Loader accepts updates',
        '  ',
        '  - detail one',
        '  - detail two',
        '',
        '',
      ].join('\n')
    );
  });

  it('carries the entries of a version that never got a release of its own', () => {
    const notes = (since: string) =>
      changesOf(renderReleaseNotes({ version: '0.21.0', since, changelogs: [CLI], lock: lock('w51', 'v1'), previous: null }));
    assert.match(notes('0.20.3'), /4d4d4d4/);
    assert.doesNotMatch(notes('0.20.3'), /0f0f0f0/);
    assert.doesNotMatch(notes('0.20.4'), /4d4d4d4/);
  });

  it('reports a version without a CHANGELOG entry', () => {
    const notes = renderReleaseNotes({ version: '0.22.0', changelogs: [CLI], lock: lock('w51', 'v1'), previous: lock('w51', 'v1') });
    assert.match(notes, /The CHANGELOG doesn't have an entry for 0\.22\.0/);
    assert.match(notes, /Every pin is the same as in the previous release/);
  });

  it('treats a version with only a fixed-group dependency bump as having no entry', () => {
    const notes = renderReleaseNotes({ version: '0.20.3', changelogs: [CLI], lock: lock('w51', 'v1'), previous: lock('w51', 'v1') });
    assert.match(notes, /The CHANGELOG doesn't have an entry for 0\.20\.3/);
  });

  it('links each moved pin to its new release', () => {
    const notes = renderReleaseNotes({ version: '0.21.0', changelogs: [CLI], lock: lock('w51', 'v1'), previous: lock('w50', 'v1') });
    assert.match(
      notes,
      /^\| polkadot-sdk \| devnet, previewnet \| `w50` \| \[`w51`\]\(https:\/\/github\.com\/paritytech\/release-automation\/releases\/tag\/w51\) \|$/m
    );
  });
});

describe('diffPins', () => {
  it('reports one upstream move once, with every network it applies to, and skips unchanged pins', () => {
    assert.deepEqual(diffPins(lock('w51', 'v1'), lock('w50', 'v1')), [
      { name: 'polkadot-sdk', repo: 'paritytech/release-automation', scopes: ['devnet', 'previewnet'], previous: 'w50', tag: 'w51' },
    ]);
  });

  it('lists every pin when the previous release has no lock', () => {
    assert.deepEqual(
      diffPins(lock('w51', 'v1'), null).map((row) => [row.name, row.scopes, row.previous]),
      [
        ['polkadot-sdk', ['devnet', 'previewnet'], undefined],
        ['dub', ['toolchain'], undefined],
      ]
    );
  });

  it('reports a pin the release dropped', () => {
    const previous = lock('w51', 'v1');
    const current = { ...previous, toolchain: {} };
    assert.deepEqual(diffPins(current, previous), [
      { name: 'dub', repo: 'org/dub', scopes: ['toolchain'], previous: 'v1', tag: undefined },
    ]);
  });
});
