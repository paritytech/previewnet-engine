// Tests for packages/cli/src/commands/update-pins.ts
// Run with: tsx --test tests/update-pins.test.ts
//
// The bump rewrites hand-formatted descriptors, so it must change one tag and nothing else, and
// it must not move a network to an upstream release that lacks a platform's build.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadDescriptorOnly } from '@parity/ppn-network-config';
import { changesetSummary, requiredAssets, setPinTag } from '../src/commands/update-pins.js';

// Hand-formatted the way descriptors are: JSON.stringify would reflow the inline array and the note.
const DESCRIPTOR = `{
  "releases": {
    "polkadot-sdk": { "repo": "org/sdk", "tag": "w50", "updates": "latest" },
    "individuality": {
      "repo": "org/individuality",
      "_note": "kept as written",
      "tag": "v1.0.0",
      "updates": "latest"
    }
  },
  "validators": ["alice", "bob"]
}
`;

describe('setPinTag', () => {
  it('changes only the tag of the named pin, in a descriptor JSON.stringify would reformat', () => {
    assert.equal(setPinTag(DESCRIPTOR, 'polkadot-sdk', 'w51'), DESCRIPTOR.replace('"tag": "w50"', '"tag": "w51"'));
    assert.equal(setPinTag(DESCRIPTOR, 'individuality', 'v1.1.0'), DESCRIPTOR.replace('"tag": "v1.0.0"', '"tag": "v1.1.0"'));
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
