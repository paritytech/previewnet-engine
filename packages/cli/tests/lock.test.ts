// Tests for packages/cli/src/lib/lock.ts
// Run with: tsx --test tests/lock.test.ts
//
// The lock is what makes one version of the engine fetch the same bytes wherever it runs: a
// release must not lock a moving tag, and `ppn fetch` must reject a download that differs
// from what the release locked.

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { NetworkDef } from '@parity/ppn-network-config';
import { buildLock, verifyAsset, type ReleaseLock } from '../src/lib/lock.js';

const hash = (content: string) => crypto.createHash('sha256').update(content).digest('hex');

const RELEASES: Record<string, Record<string, string>> = {
  'org/sdk@weekly-w50': { polkadot: 'polkadot w50', 'polkadot-aarch64-apple-darwin': 'polkadot w50 mac' },
  'org/dub@v1.0.0': { 'dub-1.0.0.tar.gz': 'dub' },
};

const network = (name: string, releases: Record<string, { repo: string; tag: string }>) =>
  ({ name, releases }) as unknown as NetworkDef;

let realFetch: typeof fetch;
const requested: string[] = [];

before(() => {
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const [, repo, tag] = /repos\/(.+)\/releases\/tags\/(.+)$/.exec(url) ?? [];
    requested.push(`${repo}@${tag}`);
    const assets = RELEASES[`${repo}@${tag}`];
    if (!assets) return new Response('{}', { status: 404 });
    return Response.json({
      tag_name: tag,
      assets: Object.entries(assets).map(([name, content]) => ({ name, url: '', size: 1, digest: `sha256:${hash(content)}` })),
    });
  }) as typeof fetch;
});
after(() => {
  globalThis.fetch = realFetch;
});

describe('buildLock', () => {
  it('locks each release once, with every asset hash, for the networks and the toolchain', async () => {
    requested.length = 0;
    const sdk = { repo: 'org/sdk', tag: 'weekly-w50' };
    const lock = await buildLock(
      [network('previewnet', { 'polkadot-sdk': sdk }), network('devnet', { 'polkadot-sdk': sdk })],
      { DUB_REPO: 'org/dub', DUB_TAG: 'v1.0.0', PPN_REPO: 'org/engine', PPN_TAG: 'latest' },
      'token'
    );
    assert.deepEqual(lock.networks, { previewnet: { 'polkadot-sdk': sdk }, devnet: { 'polkadot-sdk': sdk } });
    assert.deepEqual(lock.toolchain, { dub: { repo: 'org/dub', tag: 'v1.0.0' } });
    assert.equal(lock.assets['org/sdk@weekly-w50']['polkadot-aarch64-apple-darwin'], hash('polkadot w50 mac'));
    assert.deepEqual(requested.sort(), ['org/dub@v1.0.0', 'org/sdk@weekly-w50']);
  });

  it('refuses a latest pin, naming where it is', async () => {
    await assert.rejects(
      buildLock([network('devnet', { 'polkadot-sdk': { repo: 'org/sdk', tag: 'latest' } })], {}, 'token'),
      /networks\/devnet\.json releases\.polkadot-sdk pins latest/
    );
  });
});

describe('verifyAsset', () => {
  let dir: string;
  const lock: ReleaseLock = {
    networks: {},
    toolchain: {},
    assets: { 'org/sdk@weekly-w50': { polkadot: hash('polkadot w50') } },
  };
  const pin = { repo: 'org/sdk', tag: 'weekly-w50' };
  const write = (content: string) => {
    const file = path.join(dir, 'polkadot');
    fs.writeFileSync(file, content);
    return file;
  };

  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppn-lock-'));
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('accepts the bytes the release locked', () => {
    assert.equal(verifyAsset(lock, pin, 'polkadot', write('polkadot w50')), true);
  });

  it('rejects an asset the upstream release replaced after the lock', () => {
    assert.throws(() => verifyAsset(lock, pin, 'polkadot', write('rebuilt')), /the upstream release changed/);
  });

  it('rejects an asset the locked release did not have', () => {
    assert.throws(() => verifyAsset(lock, pin, 'eth-rpc', write('eth-rpc')), /was not in org\/sdk@weekly-w50/);
  });

  it('leaves a release the lock does not cover unverified', () => {
    assert.equal(verifyAsset(lock, { repo: 'org/sdk', tag: 'weekly-w51' }, 'polkadot', write('w51')), false);
  });
});
