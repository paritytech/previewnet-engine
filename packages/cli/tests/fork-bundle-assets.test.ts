import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { forkBundleAssets } from '../src/lib/fork-bundle-name.js';

// The nightly bite uploads a bundle over GitHub's 2 GiB asset limit as numbered parts; fetching
// must find them, in order, or a fork of a large network has no bundle to start from.
describe('fork bundle assets', () => {
  it('takes the whole archive when the release has it', () => {
    const published = ['fork-bundle-previewnet.tar.gz', 'fork-bundle-paseo-next-v2.tar.gz.part00'];
    assert.deepEqual(forkBundleAssets('previewnet', published), ['fork-bundle-previewnet.tar.gz']);
  });

  it('takes every part of a split archive, in order', () => {
    const published = [
      'fork-bundle-paseo-next-v2.tar.gz.part01',
      'fork-bundle-previewnet.tar.gz',
      'fork-bundle-paseo-next-v2.tar.gz.part00',
    ];
    assert.deepEqual(forkBundleAssets('paseo-next-v2', published), [
      'fork-bundle-paseo-next-v2.tar.gz.part00',
      'fork-bundle-paseo-next-v2.tar.gz.part01',
    ]);
  });

  it('finds nothing for a network the release has no bundle of', () => {
    assert.deepEqual(forkBundleAssets('westend', ['fork-bundle-previewnet.tar.gz']), []);
  });
});
