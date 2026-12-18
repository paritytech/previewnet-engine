// Tests for packages/cli/src/commands/release-notes.ts
// Run with: tsx --test tests/release-notes.test.ts
//
// The notes are what a reader of a release sees: each change once, under its bump, and every
// upstream release that moved since the previous version, without the pins that didn't.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { pinChanges, releaseNotes } from '../src/commands/release-notes.js';
import type { ReleaseLock } from '../src/lib/lock.js';

// The shape `changeset version` writes for a fixed group where one changeset names both packages.
const CLI = `# @parity/ppn

## 0.21.0

### Patch Changes

- Updated dependencies [cd81f3d]
  - @parity/ppn-network-config@0.21.0
- 1a2b3c4: Shared fix

### Minor Changes

- cd81f3d: A release pins every upstream artifact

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

describe('releaseNotes', () => {
  it('lists each change once, majors first, without dependency bumps or older versions', () => {
    const notes = releaseNotes('0.21.0', [CLI, NETWORK_CONFIG], lock('w51', 'v1'), lock('w50', 'v1'));
    const changes = notes.slice(0, notes.indexOf('## Upstream releases'));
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

  it('says so when the version has no CHANGELOG entry', () => {
    assert.match(releaseNotes('0.22.0', [CLI], lock('w51', 'v1'), lock('w51', 'v1')), /No CHANGELOG entry for 0\.22\.0/);
  });

  it('treats a version with only a fixed-group dependency bump as having no entry', () => {
    assert.match(releaseNotes('0.20.3', [CLI], lock('w51', 'v1'), lock('w51', 'v1')), /No CHANGELOG entry for 0\.20\.3/);
  });
});

describe('pinChanges', () => {
  it('reports one upstream move once, with every network it applies to, and skips unchanged pins', () => {
    assert.deepEqual(pinChanges(lock('w51', 'v1'), lock('w50', 'v1')), [
      { name: 'polkadot-sdk', repo: 'paritytech/release-automation', scopes: ['devnet', 'previewnet'], previous: 'w50', tag: 'w51' },
    ]);
  });

  it('lists every pin when the previous release has no lock', () => {
    assert.deepEqual(
      pinChanges(lock('w51', 'v1'), null).map((row) => [row.name, row.scopes, row.previous]),
      [
        ['polkadot-sdk', ['devnet', 'previewnet'], undefined],
        ['dub', ['toolchain'], undefined],
      ]
    );
  });

  it('reports a pin the release dropped', () => {
    const previous = lock('w51', 'v1');
    const current = { ...previous, toolchain: {} };
    assert.deepEqual(pinChanges(current, previous), [
      { name: 'dub', repo: 'org/dub', scopes: ['toolchain'], previous: 'v1', tag: undefined },
    ]);
  });
});
