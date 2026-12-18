# Releases

One version covers the dist tarball, the Docker image `paritytech/previewnet-engine`, the npm packages `@parity/ppn` and `@parity/ppn-network-config`, and the GitHub release, which carries the tarball, `release.lock.json` and the release notes.

## Adding a changeset

A PR that changes what a release ships adds a changeset with `pnpm changeset`. Pick `@parity/ppn` (both packages share one version, so naming either bumps both), pick the bump, and write the line a user of the release reads. A change that needs no release note adds `pnpm changeset --empty`.

The `Changeset` check (`.github/workflows/changeset.yml`) fails a PR without one, unless the PR only changes `docs/`, `tests/`, package tests, `.github/`, Markdown files, `.gitignore` or `.dependency-cruiser.json`. It skips Dependabot PRs and the Version Packages PR. A maintainer adds a changeset to a Dependabot PR whose update users notice.

While the version is 0.x, a change to the deploy contract is a minor bump: the dist tarball layout, the keys in `config/ports.env`, the spawn environment exported as `@parity/ppn/spawn-env`, or the descriptor schema. Everything else is a patch.

## How a release goes out

1. Every push to `main` updates the Version Packages PR (`version-packages.yml`). It applies the pending changesets: the next version in both `package.json` files and the CHANGELOG entries. CI runs on it as on any PR, the release dry run included, so its notes show in that run's log.
2. Merging it releases that version (`release.yml`). The release runs only when `main` holds the files CI tested on the PR's last commit, and only when CI passed there.
3. The release packs the tarball, builds and pushes the image, publishes both npm packages, and creates the GitHub release last. Releases run one at a time, and a version older than the newest release publishes nothing, so it never moves a `latest` back.

The notes list the CHANGELOG entries of every version since the previous release, so a version that never got a release of its own still reaches them.

When a release fails after its PR merged, or shows as cancelled because another run queued behind the running one, fix the cause and run `Release` from the Actions tab on `main`. It releases the version in `packages/cli/package.json` once CI passed on that commit, and skips the npm publish when npm already has the version. It stops while `main` has pending changesets that bump a package, since `main` is then more than that version: the next Version Packages PR releases it instead.

## The release lock

`config/release.lock.json` records every GitHub release that a descriptor in `networks/` (its `releases` and its `bite.doppelganger`) or `config/versions.env` pins, at its tag, with the sha256 GitHub reports for each asset. It is committed: run `ppn lock` after changing a pin. `ppn lock` hashes only releases the lock doesn't have yet, so an upstream release that replaced an asset since is caught instead of relocked; `ppn lock --refresh <repo@tag>` hashes one again when the new bytes are expected. The `toml-drift-check` job runs `ppn lock --check`, which fails when the lock doesn't match the pins. `ppn lock` fails on a pin to `latest`, so every pin needs an exact tag.

CI fetches against the committed lock, and a release ships the same file inside the tarball, the image and `@parity/ppn`, and attaches it to the GitHub release.

`ppn fetch`, and `ppn bite` for the doppelganger, check every release asset they download against the lock. A download that differs from the locked sha256, or that was not in the locked release, fails and leaves the file that was there in place. A file from an earlier fetch is reused only when that fetch checked it against the same locked sha256, and `ppn fetch --if-needed` (what `make start` runs) fetches again any file stamped at another pin or not checked against the lock. A pin overridden with `--release`, `--binary` or a deployment overlay points at a release the lock doesn't cover: `ppn fetch` downloads it and prints that it is not verified.

The lock doesn't cover what isn't a GitHub release asset: eturnal from eturnal.net, the dotNS `deployments/expected.json` and the DUB API reference that `ppn fetch` reads from those repositories at the pinned tag, and the fork bundles on the rolling `bites` release.

## Upstream pins

Every pin names an exact tag. A pin with `"updates": "latest"` follows the release its repository marks latest: the `Update pins` workflow (`update-pins.yml`) runs `ppn update-pins` every day and opens a PR that moves those pins and locks the new releases. Its changeset names the pins; the release notes' table shows their tags against the previous release. It doesn't move a pin to a release that lacks an asset the network fetches from it on Linux x86_64 or macOS arm64, which happens when an upstream build is published partially. A newer set of moves closes the PR it replaces, and a PR a maintainer closed is not opened again until an upstream release moves again.

## What a release doesn't build

Node binaries and runtimes come from the upstream releases the descriptors pin, the dotNS genesis from the dotns release `config/versions.env` pins, and the `dub` binary, with all its roles, from the device-uniqueness-backend-community release it pins. Fork bundles are on the rolling `bites` pre-release that `nightly-bites.yml` refreshes, where `ppn fork fetch-bundle` reads them.

## Repository setup

The Version Packages and Update pins workflows open PRs with a GitHub App token, because CI doesn't run on a PR opened with `GITHUB_TOKEN`. They read the App's client ID and private key from the `RELEASE_BOT_CLIENT_ID` and `RELEASE_BOT_PRIVATE_KEY` secrets of a `main` environment that only the `main` branch can use. The App needs write access to contents, pull requests and workflows: the Version Packages workflow moves its PR branch onto the newest `main`, whose workflow files may have changed. Make `Changeset` a required check on `main`, so a PR can't merge without it.
