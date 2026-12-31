# @parity/ppn

## 0.21.1

### Patch Changes

- b981966: Pins that follow `latest` move to newer upstream releases: polkadot-sdk
- @parity/ppn-network-config@0.21.1

## 0.21.0

### Minor Changes

- 0620170: `ppn fetch` and `ppn bite` check every release asset they download against the committed `config/release.lock.json`, which the tarball, the Docker image and the npm package ship, and fail when upstream changed an asset since it was locked. `ppn fetch --if-needed`, which `make start` runs, now fetches again any file stamped at another pin. Every descriptor pins exact upstream tags; `"updates": "latest"` marks a pin the daily `Update pins` PR moves forward
- 0620170: Release notes list each change from its changeset and every upstream release pin that moved since the previous release, and each GitHub release carries `release.lock.json`

### Patch Changes

- 500961c: `ppn upgrade` uses polkadot-api 3
- aef54ba: The relay's light-client checkpoint in a network's Trinity stack descriptor is replaced only when the relay's GRANDPA authority set changes, so on the deployable profile the 6-hourly refresh and a restart that keeps the chains publish the same descriptor and `sequence`. The relay's light spec is published from the relay's third BABE epoch on, since smoldot rejects an earlier checkpoint
- 500961c: devnet no longer lists Interweb's RPC endpoints among the alternates for the relay and People
- 93f9835: Pins that follow `latest` move to newer upstream releases: polkadot-sdk
- 500961c: `ppn start westend --fork`, and `ppn fork fetch-bundle` with `PPN_NETWORK=westend`, now download a nightly westend bundle from the `bites` pre-release. `ppn start --fork --upgrade` without `--fresh-bite` now fails before it downloads anything
- @parity/ppn-network-config@0.21.0
