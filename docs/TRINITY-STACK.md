# Trinity stack descriptor

Every running network writes a [Trinity stack descriptor](https://github.com/paritytech/trinity-user-agents/blob/main/docs/rfcs/trinity-stack-descriptor.md):
one JSON document with its chains, genesis hashes, RPC endpoints, chain specs and services.
Hosts and tools import a network from it, by a link or a QR code, instead of keeping their own
copy of those facts.

## What gets written

`ppn service trinity-stack` runs as a zombienet custom process in genesis and fork spawns.
Once the chains answer, it writes into the data directory:

| File | Served at | What it is |
| --- | --- | --- |
| `trinity-stack.json` | `/.well-known/trinity-stack.json` | The descriptor, signed when the deployment gives a key |
| `<spec>.smol.json` | `/chainspecs/<spec>.smol.json` | Each chain's light-client spec |
| `trinity-stack.state.json` | `/api/stack` | The publish state, the generation, and the pointer and link |

It is a file rather than an API: a signature and a content hash cover exact bytes, and nginx,
CI and the dashboard can all serve the same file. The dashboard serves all three and shows the
link and its QR code on the overview.

The service rewrites the files every `PPN_STACK_REFRESH_SECONDS` (6 hours by default), and at least twice per `PPN_STACK_VALID_FOR`, so no reader holds a copy past its `validUntil`. `sequence` rises only when the content changes. The relay's checkpoint is replaced only when the relay's GRANDPA authority set changes, so on the deployable profile, whose relay stays on one set while its validators stay the same, a refresh or a restart that keeps the chains publishes the same descriptor, and a project's build copies change only when the stack does. The local profile's relay changes its set every session, so there each refresh still publishes a new descriptor. `PPN_STACK_VALID_FOR` moves `validUntil` on every write, so with it set each refresh also publishes a new one.

The descriptor leaves out the relay's light spec until the relay has finalized a block in its third BABE epoch, because smoldot rejects an earlier checkpoint. That is about two hours after genesis on the deployable profile, whose epochs last an hour, and two minutes on the local one. It leaves out eth-rpc until eth-rpc answers. In both cases the service tries again every 30 seconds.

An `EPHEMERAL=1` run writes nothing: its chains live in a temp directory, so the data directory
holds an earlier run's files.

## Fields

The descriptor is built from the dashboard model, so its URLs are the ones the dashboard shows:

- `id`, `name`: the network's, or `<name>-fork` and `Fork of <displayName>` for a fork. A
  deployment names its instance with `PPN_DISPLAY_NAME` in `config/ports.env`, such as
  "Previewnet Staging", which replaces the display name here and in the dashboard.
- `network`: the relay's chain, such as `paseo`.
- `tld`: `stack.tld` in the network file, or `genesisConfig.networkSuffix`. A network with
  neither writes no descriptor.
- `generation`: minted with the data directory, so it changes when the chains restart from
  scratch: a wipe, or a fork started again from its bite.
- `chains`: each chain's genesis hash, its RPC URLs, and its full and light specs with their
  SHA-256.
- `services`: the DUB, TURN and STUN, the IPFS gateway, Bulletin as `hop`, eth-rpc with its
  chain id, the storage provider, and the faucet and web gateway a deployment configures.
- `assets` and `coinage`: `stack.assets` and `stack.coinage` in the network file, for a network
  whose runtime has them. Previewnet pays in pUSD (asset 50000413 on Asset Hub) and runs Coinage
  instance 0 on People.
- `contracts`: the Asset Hub contracts a deployment lists in `PPN_STACK_CONTRACTS`, by name, such
  as `accountDataStore`. A network file doesn't list them, because a contract deployed by hand
  exists in one instance's state only.
- `dotns`: the dotNS contract addresses by `DotnsConstants` key, such as `storeFactory`, plus
  `protocolRegistry` for the registry itself, so readers take them from the descriptor rather
  than read them from Asset Hub.
  - A genesis network takes them from `bin/dotns-addresses.json`, the address list `ppn fetch`
    takes from the dotns release. Contracts with no key, such as the store beacons, are left out.
  - A fork takes the keys from its source's descriptor, at `stack.pointer`, and each address from
    its own registry's `get(key)`, since the bite copied the source's registry. A key the registry
    does not hold, such as a release's `multicall3`, keeps the source's address. While the source
    descriptor or eth-rpc does not answer, the fork publishes no `dotns` and tries again in 30s.
- `fork` and each chain's `forkedAt`: on a fork whose spawn stamp records the bite and whose
  network file names the source's descriptor in `stack.pointer`. `forkedAt` is the source's
  block, whose hash `ppn bite` reads from the source and records as `biteHashes`: the fork's
  own block at that height differs, because the bite imports its overrides into it. A bundle
  bitten before that was recorded gives no `fork`. `ppn start --fork` records the
  bite itself. A deployment that spawns zombienet directly runs
  `ppn stamp-spawn --fork-manifest <bundle>/manifest.json`; without it the fork is still named
  as one, but carries no `fork`.

Once the live network signs its descriptor, its network file's `stack.pointer` needs the `key`,
so every fork of it names a signed source.

## Light specs

A light spec is the raw spec with its genesis storage replaced by the genesis state root, and the relay's also carries a sync checkpoint from `sync_state_genSyncSpec`. A light client warp-syncs from the checkpoint with one proof per GRANDPA authority set change since it was taken, so a checkpoint from the relay's current set is as good as a new one. Its bootnodes are the network's own nodes:

- the node's P2P WS port on `BOOTNODE_HOSTNAME`, which native smoldot dials;
- behind `https`, also nginx's TLS port for that chain (`*_P2P_WSS_PORT`), because a browser on
  an https page may only dial `wss`.

The relay's light spec names alice alone, because she is the only validator with a fixed P2P
port and a WSS port in front of it. While alice is down, light clients cannot reach the relay,
though the other validators keep it running.

Before writing, the service checks that the spec implies the chain's genesis hash, and refuses
a raw spec that names a node on any host other than `BOOTNODE_HOSTNAME`. A fork keeps its
source's genesis hash, so a spec that still lists one of the source's nodes would join the
source network, and nothing on the chain would show it.

## Settings

All optional. zombienet hands custom processes no environment, so a deployment patches them
into `config/ports.env`, where each has an empty default. The key goes in the secrets file.

| Setting | Effect |
| --- | --- |
| `PPN_STACK_SECRET` | `0x` and 64 hex digits, in the secrets file. Signs the descriptor, and the pointer carries its public key. Ignored on a fork, which is always published unsigned: a descriptor signed with its source's key would be the source. |
| `PPN_STACK_FAUCET_URL` | Adds a `faucet` service. |
| `PPN_STACK_WEB_GATEWAY_URL` | Adds a `web-gateway` service, published as written: its path ends in `/`, and a query may follow, as in `https://testnet.li/?network=previewnet`. Only the instance the gateway resolves names against sets it, so staging leaves it empty when the gateway serves production. |
| `PPN_STACK_CONTRACTS` | Publishes `contracts`: the Asset Hub contracts deployed on this instance, as `name=address` pairs separated by commas, such as `accountDataStore=0x18b7116d0c15c1fffe55469bc163a304f702e044` for the account data store hosts read. A contract exists only in the chain state it was deployed to, so each deployment sets its own. |
| `PPN_STACK_EXPIRES_AT` | Unix seconds when the network is torn down, for spawner instances. |
| `PPN_STACK_VALID_FOR` | Seconds a reader may use a copy before fetching it again. |
| `PPN_STACK_REFRESH_SECONDS` | How often the files are rewritten. |
