# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commit conventions

Do not add `Co-Authored-By: Claude` (or any other AI attribution) lines to commit messages.

## Project Overview

Product Preview Network (PPN) is infrastructure tooling for spinning up a local Polkadot ecosystem with Zombienet. It provides pre-built binaries, WASM runtimes, and configuration for:

- **Relay Chain**: Paseo (8 validators: alice, bob, charlie, dave, eve, ferdie, one, two)
- **Parachains**:
  - Asset Hub (ID 1500) - port 10020 - **2-second blocks** via elastic scaling
  - People/Individuality Chain (ID 1502) - port 10010 - **2-second blocks** via elastic scaling
  - Bulletin Chain (ID 1501) - port 10030
  - Web3 Storage Chain (ID 1600) - port 10040

## Commands

### Quick Start

```bash
make start   # Downloads, generates, and starts (all-in-one)
```

### All Commands

```bash
make start              # Start network (fetches/generates if needed)
make fresh              # Clean, fetch, generate, and start
make fetch              # Download binaries and runtimes
make generate           # Generate chain spec files
make generate-toml      # Regenerate local-dev.toml from @parity/ppn-network-config
make show-network       # What a network is made of (NETWORK=<name>)
make kill               # Stop running network
make pin-design-families # Pin design families to IPFS (also runs automatically via zombienet)
make test               # Run integration tests (spawns a network)
make test-unit          # Run workspace unit tests (config generators, fork/bite)
make bite               # Bite the live network into a fork bundle (no start)
make runtime-upgrade    # Upgrade a running chain: CHAIN=<chain> WASM=<path> (see docs/RUNTIME-UPGRADE.md)
make doctor             # Check prerequisites
make clean              # Remove bin/, data/, and design-families/
make clean-bin          # Remove only bin/ (keeps chain data)
make clean-data         # Remove only data/ (keeps binaries)
make clean-chainspecs   # Remove generated chain specs + data/ (keeps binaries)
make clean-design-families # Remove only design-families/
make help               # Show help with examples
```

### Options

Options can be combined with any command:

```bash
DOCKER=1 make start           # Run in Docker (linux/amd64)
make start EPHEMERAL=1        # No persistence (data lost on stop)
make start CLEAN=1            # Wipe chain data before starting
make start REGENERATE=1       # Regenerate chain specs before starting
DATA_DIR=<path> make start    # Custom data directory (default: ./data)
make start FORK=1             # Start from production previewnet state, not genesis
make start FORK=1 NETWORK=devnet  # Fork a different network (networks/*.json)
make start FORK=1 FRESH_BITE=1  # Fork, biting production now instead of using a bundle
make start FORK=1 CLEAN=1       # Fork, back at its bite block (a stopped fork otherwise resumes)
make bite NETWORK=polkadot UPGRADES="people=<wasm>"  # Bite with a runtime authorized at import (no-sudo networks)
make start FORK=1 FRESH_BITE=1 CORES=people=3 COLLATORS=people=5  # Bite with People on 3 cores and 5 collators
```

`CORES`/`COLLATORS` are bite-time: the authority sets and the core layout are state inside the
bundle, so they need a fresh bite, and the relay grows to one validator per core (max 10).

Fork mode continues from a real block rather than resetting to genesis, so contracts,
registrations and balances are already present. A fork that is started again resumes where it
stopped, as long as the data came from the bundle being spawned. See `docs/FORK.md`.

Only previewnet can start from genesis. Every other network (paseo-next-v2, devnet, kusama,
polkadot, westend) is fork-only, defined by a descriptor in `networks/<name>.json` —
see `networks/README.md` for the schema and per-network status. Polkadot forks relay, Asset Hub,
People and Bulletin with the fellowship's runtimes authorized at bite time; `docs/POLKADOT-FORK.md`
is the runbook for a dedicated machine. Westend forks relay, Asset Hub and People from a bundle CI bites nightly: the relay and Asset Hub have sudo and People doesn't, so a People runtime under test needs a fresh bite that authorizes it.

A descriptor states, explicitly, which binary each chain runs and from which release,
which runtime it starts from (genesis networks), its services, tools and bite tool.
`config/versions.env` holds only the shared toolchain (zombienet, kubo, postgres,
the backend, design families) that has no per-network dimension. `make show-network`
prints what resolves.

### Prerequisites

- **GitHub auth**: Required for fetch - `gh auth login` or set `GITHUB_TOKEN`
- **Node.js 24+**: Required for tests and startup helper scripts
- **eturnal (macOS only)**: `brew tap processone/eturnal https://github.com/processone/eturnal && brew install processone/eturnal/eturnal`. Linux gets it from `make fetch` (see `docs/TURN.md`)

**Mac Users (Apple Silicon)**: Disable IPv6 due to [known bug](https://github.com/paritytech/polkadot-sdk/issues/8918):

```bash
sudo networksetup -setv6off Wi-Fi
```

## Architecture

```tree
Dockerfile                    # Docker image for running PPN
Makefile                      # make targets wrap the `ppn` CLI (bin/ppn.mjs)
bin/ppn.mjs                   # CLI launcher; the rest of bin/ is downloaded (gitignored)

packages/                     # pnpm workspace (boundaries enforced by dependency-cruiser)
├── network-config/           # @parity/ppn-network-config: descriptor loading, ports, config generators
│   └── src/                  # toml-generator, fork-toml, networks loader, dub env, nginx routes
├── cli/                      # @parity/ppn: the `ppn` CLI
│   ├── src/commands/         # One file per command: fetch, generate, start, bite, fork, upgrade, dist, ...
│   ├── src/fork/             # Bite logic: chains, SCALE codec, overrides, manifest, verify
│   ├── src/upgrade/          # Live runtime upgrade of a running chain (make runtime-upgrade)
│   └── tests/                # Unit tests, incl. the publish-surface guard for both tarballs
└── dashboard-ui/             # Svelte dashboard, vite-built into packages/cli/web/ (never committed)

networks/                     # Network descriptors (see networks/README.md)
├── previewnet.json           # The default; the only genesis-spawnable network
├── paseo-next-v2.json        # Fork-only: paseo relay, previewnet para-id band
├── devnet.json               # Fork-only: paseo relay, system-chain para ids (1000+)
├── kusama.json               # Fork-only, no sudo, on-the-fly bite: relay + Asset Hub
├── polkadot.json             # Fork-only, no sudo, on-the-fly bite: relay + Asset Hub + People + Bulletin
└── westend.json              # Fork-only, bitten nightly: relay + Asset Hub (sudo) + People (no sudo)

config/
├── ports.env                 # Port configuration for all services
├── release.lock.json         # Every pinned upstream release with its assets' sha256 (`ppn lock`)
└── versions.env              # Shared toolchain versions (zombienet, kubo, postgres, design families)

docs/
├── ARCHITECTURE.md           # Workspace layout: packages, boundaries, publish surface
├── DASHBOARD.md              # The dashboard: one live status UI for every environment
├── DEPLOYING-YOUR-OWN.md     # Run your own deployment
├── DEVICE-UNIQUENESS-BACKEND.md # dub roles, env, endpoints
├── FORK.md                   # Fork mode: spawn from production state
├── POLKADOT-FORK.md          # Runbook: fork Polkadot with the fellowship runtimes on a dedicated machine
├── PROFILES.md               # dev/prod profiles: funded accounts, sudo, signing keys
├── RELEASES.md               # Changesets, how a release goes out, the release lock, pin updates
├── RUNTIME-UPGRADE.md        # Upgrade the runtime of a running chain
├── TRINITY-STACK.md          # The network's Trinity stack descriptor and light specs
└── TURN.md                   # TURN/STUN relay (eturnal) behind DUB's turn-api

bin/                          # Output directory (gitignored except ppn.mjs)
├── polkadot                  # Relay chain binary (+ execute/prepare PVF workers)
├── polkadot-omni-node        # Universal parachain collator binary
├── chain-spec-builder        # Chain spec generation tool
├── eth-rpc                   # Ethereum RPC compatibility binary
├── ipfs                      # IPFS binary (Kubo)
├── *.wasm                    # Runtime WASM blobs
└── *.json                    # Generated chain specs

design-families/              # Proof of Ink design families (fetched, gitignored)

scripts/                      # Shell launchers zombienet execs; the logic lives in the CLI
├── lib/workspace.sh          # Workspace resolution, sourced by every launcher
├── lib/safe-rpc.sh           # safeRpc argument rewrite, sourced by the node launchers
├── omni-node.sh              # Collator wrapper: forces libp2p on the relay-chain side
├── polkadot.sh               # Relay launcher under safeRpc
├── assign-cores.sh           # Elastic scaling core assignment
├── eth-rpc.sh                # eth-rpc launcher
├── ipfs-daemon.sh            # IPFS daemon launcher
├── ipfs-swarm.sh             # IPFS swarm connection
├── dashboard.sh              # Launcher over `ppn service dashboard`
├── turn.sh                   # Launcher over `ppn service turn`: eturnal TURN/STUN relay
├── storage-provider-node.sh  # Launcher over `ppn service storage-provider-node`
├── set-dispatcher-address.sh # Launcher over `ppn service set-dispatcher-address`
├── pin-design-families.sh    # Pins design families to IPFS
├── pin-bulletin-products.sh  # Launcher over `ppn service pin-bulletin-products`
├── force-open-hrmp.sh        # Force-open HRMP channels
├── patch-bootnodes.sh        # Patch bootnode addresses
├── trinity-stack.sh          # Launcher over `ppn service trinity-stack`: descriptor and light specs
├── enact-upgrades.sh         # Launcher over `ppn service enact-upgrades`: applies what a bite authorized
├── grant-invites.sh          # Grants the backend's inviter account ProofOfInk invites
├── increase-people-lite-attestation-allowance.sh # Attestation allowance config
├── increase-dotns-attestation-allowance.sh # The same attester's DotnsGateway allowance on Asset Hub
├── docker-entrypoint.sh      # Docker container entrypoint
├── ensure-dot-cli.sh         # Installs dot CLI tool
├── install.sh                # Installation script
├── require-free-ports.sh     # Refuse ports something already listens on (never kills)
├── validate-ports.sh         # Port configuration validator
├── run-tests.sh              # Integration test runner
└── dub/                      # device-uniqueness-backend (see docs/DEVICE-UNIQUENESS-BACKEND.md)
    ├── postgres.sh           # Postgres cluster: initdb, create databases, run
    └── service.sh            # Runs one role of dub: secrets, wait-for-db, restart

tests/
├── 00-network-health.zndsl   # Basic health checks for all nodes
├── 01-asset-hub-revive.zndsl # Asset Hub pallet-revive tests
├── 02-bulletin-storage.zndsl # Bulletin Chain transactionStorage tests
├── 03-people-chain.zndsl     # People Chain individuality pallet tests
├── 04-xcm-channels.zndsl     # XCM channel tests
├── 05-dotns-contracts.zndsl  # DotNS genesis contract tests
├── 06-evm-genesis-balances.zndsl # EVM genesis balance tests
├── 07-web3-storage.zndsl     # Web3 Storage Chain smoke tests
├── 08-dub.zndsl              # device-uniqueness-backend smoke tests
├── 09-dub-registration.zndsl # dub registration flow
├── 10-network-suffix.zndsl   # Genesis set the product-context namespace on both chains
├── 11-turn.zndsl             # TURN relay: STUN, DUB credentials, authenticated Allocate
├── 13-runtime-upgrade.zndsl  # Live runtime upgrade on Asset Hub
└── scripts/                  # Custom TS test scripts the .zndsl suites call

zombienet-configs/
└── local-dev.toml            # Checked-in reference copy (auto-updated by make generate-toml)

.changeset/                   # Pending release notes, one file per change (see docs/RELEASES.md)

.github/workflows/
├── release.yml               # Stable semver release on merge of the Version Packages PR
├── version-packages.yml      # Keeps the Version Packages PR current with the pending changesets
├── changeset.yml             # PR gate: a change to what ships needs a changeset
├── update-pins.yml           # Daily PR moving `"updates": "latest"` pins to new upstream releases
├── nightly-bites.yml         # Nightly bite → the rolling `bites` pre-release (bundles only)
├── bite-network.yml          # Bite one network on demand (artifact, not a release)
└── zombienet-tests.yml       # PR gates: lint, drift, npm smoke, integration, fork-e2e
```

## Network Endpoints (local)

| Node | WebSocket | Parachain ID |
|------|-----------|--------------|
| Relay Alice | `ws://127.0.0.1:10000` | - |
| Relay Bob | `ws://127.0.0.1:10001` | - |
| Relay Charlie | `ws://127.0.0.1:10002` | - |
| Relay Dave | `ws://127.0.0.1:10003` | - |
| Relay Eve | `ws://127.0.0.1:10004` | - |
| Relay Ferdie | `ws://127.0.0.1:10005` | - |
| Asset Hub | `ws://127.0.0.1:10020` | 1500 |
| People Chain | `ws://127.0.0.1:10010` | 1502 |
| Bulletin | `ws://127.0.0.1:10030` | 1501 |
| Web3 Storage | `ws://127.0.0.1:10040` | 1600 |

### Auxiliary Services (local)

| Service | URL | Description |
| --- | --- | --- |
| Ethereum RPC | `http://127.0.0.1:8545` | JSON-RPC (connected to Asset Hub) |
| IPFS Gateway | `http://127.0.0.1:8080` | IPFS content gateway |
| IPFS API | `http://127.0.0.1:5001` | IPFS RPC API |
| IPFS Swarm | `127.0.0.1:4001` | P2P swarm port |
| Web3 Storage Provider | `http://127.0.0.1:3333` | HTTP API connected to Web3 Storage Chain |
| Device Uniqueness Backend | `http://127.0.0.1:8092` | Auth, usernames, tickets, TURN, notify (one origin, all services) |
| DUB API Reference | `http://127.0.0.1:8092/docs` | Generated OpenAPI reference |
| TURN/STUN (eturnal) | `stun:127.0.0.1:3478`, `turn:127.0.0.1:3478` | Relay for p2p clients; credentials from DUB `/api/v1/turn/issue` (see `docs/TURN.md`) |

## Elastic Scaling (Asset Hub, People)

Asset Hub and People run with 2-second block times on three cores each (`parachains[].cores` in
the descriptor):
- 8 validators for 8 cores (one per core, or a core has no group to back its blocks)
- The genesis TOML adds the extra cores; `ppn service assign-cores` (a custom process) hands
  them out, and on a kept chain assigns only cores that have a validator group and no assignment

## Testing

```bash
make test                              # Run all tests
make test ARGS=00-network-health.zndsl # Run specific test
```

### Test Logs

```bash
ls -la /tmp/zombie-*/                           # Find zombienet temp dirs
cat /tmp/zombie-*/alice-paseo-validator.log    # View specific node logs
```

## CI/CD

### Release (`.github/workflows/release.yml`)

- Runs when the Version Packages PR merges, and releases the version it set, only if `main` holds the files CI passed on that PR. A run from the Actions tab releases `main`'s version again after a failure. Also called by `zombienet-tests.yml` as a PR dry run
- Checks that the committed `config/release.lock.json` matches the pins (`ppn lock --check`), packs the deployable dist tarball, builds and pushes `paritytech/previewnet-engine`
- Publishes `@parity/ppn-network-config` and `@parity/ppn` at the same version
- Cuts a GitHub release with the CHANGELOG entries and the changed upstream pins as notes (`ppn release-notes`), and the lock as an asset; stable releases own `latest`
- All-or-nothing: the release is cut last and only if npm published, so a failed publish
  leaves no tag and the same version can be re-run

### Changesets (`changeset.yml`, `version-packages.yml`)

- A PR that changes what a release ships adds a changeset (`pnpm changeset`, or `pnpm changeset --empty`); the `Changeset` check fails it otherwise
- Every push to `main` updates the Version Packages PR, which turns the pending changesets into the next version and CHANGELOG entries. See `docs/RELEASES.md`

### Update pins (`.github/workflows/update-pins.yml`)

- Daily: `ppn update-pins` moves each pin marked `"updates": "latest"` to the release its repository marks latest, skipping a release that lacks an asset, and opens a PR with a changeset

### Nightly bites (`.github/workflows/nightly-bites.yml`)

- Cron 18:30 UTC and manual dispatch only — never from a pull request, because these jobs
  use self-hosted runners and read production endpoints
- Bites the live networks and refreshes ONE rolling pre-release tagged `bites`, carrying only
  fork bundles. `ppn fork fetch-bundle` reads that tag (`PPN_BITE_TAG` in
  `config/versions.env`), so bundles churn nightly without moving what a deploy resolves

### Integration tests (`.github/workflows/zombienet-tests.yml`)

- On every PR and push to main: `workflow-lint`, `toml-drift-check`, `npm-install-smoke-test`,
  `integration-tests` (spawns the full network and runs `tests/*.zndsl`), `fork-e2e` for each
  pre-bitten network, plus the release dry run

### npm (the `npm-check` and `publish-npm` jobs in `release.yml`)

- Jobs inside the release, not a workflow of their own. `Release` is the only runnable release
  workflow, so there is nothing to pick between and no way to publish while believing you cut
  a release
- `npm-check` skips publishing when the registry already serves the version, which is what
  makes re-running `Release` for the same version safe. Half published is a hard error: npm
  versions are immutable, so the missing half can never be filled in and the fix is a new
  version
- Packs `@parity/ppn-network-config` and `@parity/ppn` with pnpm (which rewrites
  `workspace:*` to concrete versions), hands them to `npm_publish_automation`, then waits for
  the registry to serve the version. That wait is the only proof of success: the handover is a
  fire-and-forget dispatch to another repo
- The engine must be listed in `npm_publish_automation`'s `packages.ts`, keyed by repo name,
  and both packages must list `npm_publish_automation` as a trusted publisher on npm.
  Otherwise the publish fails

### On-demand bite (`.github/workflows/bite-network.yml`)

- Manual dispatch for a single network, uploading the bundle as a workflow artifact rather
  than publishing it

## Deployment

Not in this repo. Parity's preview network is deployed from a separate private repo that
installs the dist tarball this engine releases and overlays its own server tooling; the
engine's side of that contract is the tarball layout, `config/ports.env` key names and the
spawn-environment contract exported at `@parity/ppn/spawn-env`. For your own deployment see
`docs/DEPLOYING-YOUR-OWN.md`.
