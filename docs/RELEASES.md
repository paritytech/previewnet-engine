# Releases

One version covers the dist tarball, the Docker image `paritytech/previewnet-engine`, the npm packages `@parity/ppn` and `@parity/ppn-network-config`, and the GitHub release, which carries the tarball, `release.lock.json` and the release notes.

## Adding a changeset

A PR that changes what a release ships adds a changeset with `pnpm changeset`. Pick `@parity/ppn` (both packages share one version, so naming either bumps both), pick the bump, and write the line a user of the release reads. A change that needs no release note adds `pnpm changeset --empty`.

The `Changeset` check (`.github/workflows/changeset.yml`) fails a PR without one, unless the PR only changes `docs/`, `tests/`, package tests, `.github/`, Markdown files, `.gitignore` or `.dependency-cruiser.json`. It skips Dependabot PRs and the Version Packages PR. A maintainer adds a changeset to a Dependabot PR whose update users notice.

While the version is 0.x, a change to the deploy contract is a minor bump: the dist tarball layout, the keys in `config/ports.env`, the spawn environment exported as `@parity/ppn/spawn-env`, or the descriptor schema. Everything else is a patch.

## How a release goes out

1. Every push to `main` updates the Version Packages PR (`version-packages.yml`). It applies the pending changesets: the next version in both `package.json` files and the CHANGELOG entries. CI runs on it as on any PR, the release dry run included, so its notes show in that run's log.
2. Merging it releases that version (`release.yml`). The release runs only when `main` holds the files CI tested on the PR's last commit, and only when CI passed there.
3. The release locks the upstream releases, packs the tarball, builds and pushes the image, publishes both npm packages, and creates the GitHub release last.

When a release fails after its PR merged, fix the cause and run `Release` from the Actions tab on `main`. It releases the version in `packages/cli/package.json` once CI passed on that commit, and skips the npm publish when npm already has the version.

## The release lock

`ppn lock` writes `config/release.lock.json`: every GitHub release that a descriptor in `networks/` or `config/versions.env` pins, at its tag, with the sha256 GitHub reports for each asset. A release writes it once, ships it inside the tarball, the image and `@parity/ppn`, and attaches it to the GitHub release. It fails on a pin to `latest`, so a release, and the release dry run on every PR, needs exact tags.

`ppn fetch` checks every release asset it downloads against the lock when the install has one. It fails when an asset differs from the locked sha256 or was not in the locked release, and deletes the download. A pin overridden after the release (`--release`, `--binary` or a deployment overlay) points at a release the lock doesn't cover: `ppn fetch` downloads it and prints that it is not verified. A checkout has no lock, so `ppn fetch` checks nothing there.

The lock doesn't cover what isn't a GitHub release asset: eturnal from eturnal.net, the dotNS `deployments/expected.json` and the DUB API reference that `ppn fetch` reads from those repositories at the pinned tag, and the fork bundles on the rolling `bites` release.

## Upstream pins

Every pin names an exact tag. A pin with `"updates": "latest"` follows the release its repository marks latest: the `Update pins` workflow (`update-pins.yml`) runs `ppn update-pins` every day and opens a PR that moves those pins, with a changeset that lists the moves. It doesn't move a pin to a release that lacks an asset the network fetches from it on Linux x86_64 or macOS arm64, which happens when an upstream build is published partially. A newer set of moves closes the PR it replaces, and a PR a maintainer closed is not opened again until an upstream release moves again.

## What a release doesn't build

Node binaries and runtimes come from the upstream releases the descriptors pin, the dotNS genesis from the dotns release `config/versions.env` pins, and the `dub` binary, with all its roles, from the device-uniqueness-backend-community release it pins. Fork bundles are on the rolling `bites` pre-release that `nightly-bites.yml` refreshes, where `ppn fork fetch-bundle` reads them.

## Repository setup

The Version Packages and Update pins workflows open PRs with a GitHub App token, because CI doesn't run on a PR opened with `GITHUB_TOKEN`. They read the App's ID from the `RELEASE_APP_ID` variable and its private key from the `RELEASE_APP_PRIVATE_KEY` secret, and the App needs read and write access to contents and pull requests. Make `Changeset` a required check on `main`, so a PR can't merge without it.
