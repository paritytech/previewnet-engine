// Tests for packages/cli/src/lib/lock.ts
// Run with: tsx --test tests/lock.test.ts
//
// The lock is what makes one version of the engine fetch the same bytes wherever it runs: a
// release must not lock a moving tag, a lock that no longer matches the pins must be caught,
// and a download that differs from what the lock records must never replace a good file.

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { NetworkDef } from '@parity/ppn-network-config';
import {
  buildLock,
  createDownloader,
  diffLock,
  collectPins,
  verifyAsset,
  type ReleaseLock,
} from '../src/lib/lock.js';
import type { Release } from '../src/lib/github.js';

const hash = (content: string) => crypto.createHash('sha256').update(content).digest('hex');

// What the stubbed GitHub serves: release metadata by tag, and asset bytes by URL.
const RELEASES: Record<string, Record<string, string>> = {
  'org/sdk@weekly-w50': { polkadot: 'polkadot w50', 'polkadot-aarch64-apple-darwin': 'polkadot w50 mac' },
  'org/dub@v1.0.0': { 'dub-1.0.0.tar.gz': 'dub' },
  'org/dg@v0.2.1': { doppelganger: 'dg' },
};
const digests: Record<string, string | null> = {};
let assetBytes: Record<string, string> = {};

const network = (name: string, releases: Record<string, { repo: string; tag: string }>, bite = {}) =>
  ({ name, releases, bite }) as unknown as NetworkDef;

let realFetch: typeof fetch;
const requests: string[] = [];

before(() => {
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith('https://asset/')) {
      const name = url.slice('https://asset/'.length);
      return name in assetBytes ? new Response(assetBytes[name]) : new Response('', { status: 404 });
    }
    const [, repo, tag] = /repos\/(.+)\/releases\/tags\/(.+)$/.exec(url) ?? [];
    requests.push(`${repo}@${tag}`);
    const assets = RELEASES[`${repo}@${tag}`];
    if (!assets) return new Response('{}', { status: 404 });
    return Response.json({
      tag_name: tag,
      assets: Object.entries(assets).map(([name, content]) => ({
        name,
        url: '',
        size: 1,
        digest: name in digests ? digests[name] : `sha256:${hash(content)}`,
      })),
    });
  }) as typeof fetch;
});
after(() => {
  globalThis.fetch = realFetch;
});

describe('buildLock', () => {
  it('locks each release once, with every asset hash, for the networks, their bite tool and the toolchain', async () => {
    requests.length = 0;
    const sdk = { repo: 'org/sdk', tag: 'weekly-w50' };
    const dg = { repo: 'org/dg', tag: 'v0.2.1' };
    const lock = await buildLock(
      [network('previewnet', { 'polkadot-sdk': sdk }, { doppelganger: dg }), network('devnet', { 'polkadot-sdk': sdk })],
      { DUB_REPO: 'org/dub', DUB_TAG: 'v1.0.0', PPN_REPO: 'org/engine', PPN_TAG: 'latest' },
      'token'
    );
    assert.deepEqual(lock.networks, {
      previewnet: { 'polkadot-sdk': sdk, 'bite.doppelganger': dg },
      devnet: { 'polkadot-sdk': sdk },
    });
    assert.deepEqual(lock.toolchain, { dub: { repo: 'org/dub', tag: 'v1.0.0' } });
    assert.equal(lock.assets['org/sdk@weekly-w50']['polkadot-aarch64-apple-darwin'], hash('polkadot w50 mac'));
    assert.deepEqual(requests.sort(), ['org/dg@v0.2.1', 'org/dub@v1.0.0', 'org/sdk@weekly-w50']);
  });

  it('rejects a latest pin and points at where it is', async () => {
    await assert.rejects(
      buildLock([network('devnet', { 'polkadot-sdk': { repo: 'org/sdk', tag: 'latest' } })], {}, 'token'),
      /networks\/devnet\.json releases\.polkadot-sdk pins latest/
    );
  });

  it('rejects an asset GitHub reports no sha256 for', async () => {
    digests['polkadot-aarch64-apple-darwin'] = null;
    try {
      await assert.rejects(
        buildLock([network('devnet', { 'polkadot-sdk': { repo: 'org/sdk', tag: 'weekly-w50' } })], {}, 'token'),
        /no sha256 for polkadot-aarch64-apple-darwin in org\/sdk@weekly-w50/
      );
    } finally {
      delete digests['polkadot-aarch64-apple-darwin'];
    }
  });
});

describe('diffLock', () => {
  const lock: ReleaseLock = {
    networks: { devnet: { 'polkadot-sdk': { repo: 'org/sdk', tag: 'weekly-w50' } } },
    toolchain: {},
    assets: { 'org/sdk@weekly-w50': { polkadot: hash('polkadot w50') } },
  };

  it('accepts a lock that covers exactly the pins', () => {
    assert.deepEqual(diffLock(lock, collectPins([network('devnet', { 'polkadot-sdk': { repo: 'org/sdk', tag: 'weekly-w50' } })], {})), []);
  });

  it('reports a pin moved without relocking', () => {
    const pins = collectPins([network('devnet', { 'polkadot-sdk': { repo: 'org/sdk', tag: 'weekly-w51' } })], {});
    assert.deepEqual(diffLock(lock, pins), [
      'devnet polkadot-sdk: pinned org/sdk@weekly-w51, locked org/sdk@weekly-w50',
      "org/sdk@weekly-w51: the lock doesn't have its asset hashes",
    ]);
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

describe('createDownloader', () => {
  let dir: string;
  const lock: ReleaseLock = {
    networks: {},
    toolchain: {},
    assets: { 'org/sdk@weekly-w50': { polkadot: hash('polkadot w50') } },
  };
  const release = (tag: string): Release => ({
    repo: 'org/sdk',
    tag,
    assets: [{ name: 'polkadot', url: 'https://asset/polkadot', size: 1 }],
  });
  const dest = () => path.join(dir, 'polkadot');

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppn-download-'));
    fs.writeFileSync(dest(), 'polkadot w50');
  });

  it('leaves the file in place when the download differs from the lock', async () => {
    assetBytes = { polkadot: 'rebuilt' };
    await assert.rejects(createDownloader(lock, 'token')(release('weekly-w50'), 'polkadot', dest()), /the upstream release changed/);
    assert.equal(fs.readFileSync(dest(), 'utf-8'), 'polkadot w50');
    assert.deepEqual(fs.readdirSync(dir), ['polkadot']);
  });

  it('replaces the file with a download that matches the lock', async () => {
    assetBytes = { polkadot: 'polkadot w50' };
    fs.writeFileSync(dest(), 'older build');
    assert.equal(await createDownloader(lock, 'token')(release('weekly-w50'), 'polkadot', dest()), true);
    assert.equal(fs.readFileSync(dest(), 'utf-8'), 'polkadot w50');
  });

  it('downloads a release the lock does not cover, saying once that it is not verified', async () => {
    assetBytes = { polkadot: 'w51' };
    const lines: string[] = [];
    const log = console.log;
    console.log = (line: string) => lines.push(line);
    try {
      const download = createDownloader(lock, 'token');
      await download(release('weekly-w51'), 'polkadot', dest());
      await download(release('weekly-w51'), 'polkadot', dest());
    } finally {
      console.log = log;
    }
    assert.equal(fs.readFileSync(dest(), 'utf-8'), 'w51');
    assert.deepEqual(lines, ['  ! org/sdk@weekly-w51 is not in config/release.lock.json, so its assets are not verified']);
  });

  it('doesn\'t check downloads without a lock', async () => {
    assetBytes = { polkadot: 'anything' };
    assert.equal(await createDownloader(null, 'token')(release('weekly-w50'), 'polkadot', dest()), true);
    assert.equal(fs.readFileSync(dest(), 'utf-8'), 'anything');
  });
});
