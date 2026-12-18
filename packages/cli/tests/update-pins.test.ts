// Tests for packages/cli/src/commands/update-pins.ts
// Run with: tsx --test tests/update-pins.test.ts
//
// The bump rewrites hand-formatted descriptors, so it must change one tag and nothing else, and
// it must not move a network to an upstream release that lacks a platform's build.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadDescriptorOnly, repoRoot } from '@parity/ppn-network-config';
import { changesetSummary, requiredAssets, setPinTag } from '../src/commands/update-pins.js';

describe('setPinTag', () => {
  it('changes only the tag line of the pin, in a descriptor JSON.stringify would reformat', () => {
    const text = fs.readFileSync(path.join(repoRoot(), 'networks', 'previewnet.json'), 'utf-8');
    const updated = setPinTag(text, 'individuality', 'v9.9.9');
    const changed = updated.split('\n').filter((line, i) => line !== text.split('\n')[i]);
    assert.deepEqual(changed, ['      "tag": "v9.9.9",']);
    assert.equal(JSON.parse(updated).releases['polkadot-sdk'].tag, JSON.parse(text).releases['polkadot-sdk'].tag);
  });

  it('fails rather than writing a pin it cannot find', () => {
    assert.throws(() => setPinTag('{"releases": {"sdk": {"repo": "org/sdk"}}}', 'sdk', 'v2'), /could not rewrite/);
  });
});

describe('requiredAssets', () => {
  it('asks for every platform build of each binary, the PVF workers, and the runtimes', () => {
    const net = loadDescriptorOnly('previewnet');
    const sdk = requiredAssets(net, 'polkadot-sdk', 'weekly-w51');
    const expected = ['polkadot', 'polkadot-aarch64-apple-darwin', 'polkadot-prepare-worker-aarch64-apple-darwin'];
    assert.deepEqual(expected.filter((asset) => !sdk.includes(asset)), []);
    assert.ok(requiredAssets(net, 'individuality', 'v9.9.9').includes('next_people_paseo_runtime.compact.compressed.wasm'));
  });
});

describe('changesetSummary', () => {
  it('lists one upstream move once, with every network it applies to', () => {
    const move = { key: 'polkadot-sdk', repo: 'org/sdk', previous: 'w50', tag: 'w51' };
    const summary = changesetSummary([
      { network: 'devnet', ...move },
      { network: 'previewnet', ...move },
    ]);
    assert.match(summary, /^- polkadot-sdk: \[`w51`\]\(https:\/\/github\.com\/org\/sdk\/releases\/tag\/w51\), was `w50` \(devnet, previewnet\)$/m);
    assert.equal(summary.match(/^- /gm)?.length, 1);
  });
});
