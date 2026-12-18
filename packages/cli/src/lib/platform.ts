// The platforms `ppn fetch` installs for, and the release asset names each one takes.

export interface Platform {
  /** Suffix on polkadot-sdk-style release assets; empty on Linux x86_64. */
  suffix: string;
  /** Rust target triple, for archives whose name embeds it. */
  triple: string;
  zombienet: string;
  kubo: string;
}

export const PLATFORMS: Record<string, Platform> = {
  'darwin-arm64': {
    suffix: '-aarch64-apple-darwin',
    triple: 'aarch64-apple-darwin',
    zombienet: 'zombie-cli-aarch64-apple-darwin',
    kubo: 'darwin-arm64',
  },
  'linux-x64': {
    suffix: '',
    triple: 'x86_64-unknown-linux-gnu',
    zombienet: 'zombie-cli-x86_64-unknown-linux-gnu',
    kubo: 'linux-amd64',
  },
};

export function currentPlatform(): Platform {
  const key = `${process.platform}-${process.arch}`;
  const found = PLATFORMS[key];
  if (!found) throw new Error(`unsupported platform: ${key} (PPN builds for ${Object.keys(PLATFORMS).join(' and ')})`);
  return found;
}

/**
 * The binaries that must come from the same build as `name`: polkadot validates PVFs only
 * with its two workers, and rejects a worker from another build at spawn.
 */
export function companionBinaries(name: string): string[] {
  return name === 'polkadot' ? ['polkadot-execute-worker', 'polkadot-prepare-worker'] : [];
}

/** The archive asset of a binary that ships inside one, for release `tag` on `platform`. */
export function archiveAsset(archive: string, tag: string, platform: Platform): string {
  return archive.replace('{tag}', tag).replace('{triple}', platform.triple);
}

/**
 * The files a binary installs on `platform`, each with the release asset it comes from: the
 * binary from its archive or its bare asset, and each companion from its own bare asset.
 */
export function binaryFiles(
  binary: { name: string; archive?: string },
  tag: string,
  platform: Platform
): { file: string; asset: string }[] {
  return [binary.name, ...companionBinaries(binary.name)].map((file) => ({
    file,
    asset: file === binary.name && binary.archive ? archiveAsset(binary.archive, tag, platform) : `${file}${platform.suffix}`,
  }));
}
