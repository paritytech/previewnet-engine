// `ppn service trinity-stack` — writes the network's Trinity stack descriptor.
//
// One zombienet custom_process. Once the chains answer, it writes into the data directory a
// light-client spec per chain and the descriptor that names them, then rewrites both every
// PPN_STACK_REFRESH_SECONDS. The descriptor is a file, not an API: a signature and a content
// hash cover exact bytes, and nginx, CI and the dashboard can all serve the same file. See
// docs/TRINITY-STACK.md.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  chainKey,
  dashboardModel,
  dotnsFromContracts,
  networkTld,
  trinityStackModel,
  trinityStackUrl,
  type ChainKey,
  type DashboardChain,
  type StackChainFacts,
  type StackFacts,
} from '@parity/ppn-network-config';
import { encodeLink, lightSpecGenesis, publicKey, publish, read, type Fetch, type Pointer } from '@parity/trinity-stack';
import { compactFromU8aLim, hexToU8a } from '@polkadot/util';
import type { ServiceContext } from './service-context.js';
import { rpc } from '../fork/rpc.js';
import { chainSpecNames } from '../lib/chain-specs.js';
import { foreignBootnodes, lightClientBootnodes, lightSpec } from '../lib/light-spec.js';
import { readSpawnStamp } from '../lib/spawn-stamp.js';
import { STACK_FILE, STACK_STATE_FILE, lightSpecFile, type StackStateFile } from '../lib/stack-files.js';

const RETRY_SECONDS = 30;
const DEFAULT_REFRESH_SECONDS = 6 * 3600;

const sleep = (seconds: number) => new Promise((r) => setTimeout(r, seconds * 1000));
const asHttp = (url: string) => url.replace(/^ws/, 'http');
const sha256 = (bytes: Uint8Array) => `0x${crypto.createHash('sha256').update(bytes).digest('hex')}`;

/** Replaces a file only when its bytes change, so a reader never sees a half-written one. */
function writeIfChanged(file: string, bytes: Uint8Array): void {
  if (fs.existsSync(file) && Buffer.from(bytes).equals(fs.readFileSync(file))) return;
  fs.writeFileSync(`${file}.tmp`, bytes);
  fs.renameSync(`${file}.tmp`, file);
}

/**
 * The relay checkpoint in a light spec this service wrote, with the number of its finalized
 * block and its GRANDPA set id, or undefined when the file doesn't contain one.
 */
function readCheckpoint(file: string): { checkpoint: unknown; block: number; setId: bigint } | undefined {
  try {
    const spec = JSON.parse(fs.readFileSync(file, 'utf-8')) as {
      lightSyncState?: { finalizedBlockHeader: string; grandpaAuthoritySet: string };
    };
    if (!spec.lightSyncState) return undefined;
    // SCALE: a header is the 32-byte parent hash, then the block number as a compact integer;
    // an authority set is the authorities, each a 32-byte key and a u64 weight, then the set id.
    const block = compactFromU8aLim(hexToU8a(spec.lightSyncState.finalizedBlockHeader).subarray(32))[1];
    const authoritySet = hexToU8a(spec.lightSyncState.grandpaAuthoritySet);
    const [lengthBytes, authorities] = compactFromU8aLim(authoritySet);
    const setId = Buffer.from(authoritySet).readBigUInt64LE(lengthBytes + authorities * 40);
    return { checkpoint: spec.lightSyncState, block, setId };
  } catch {
    return undefined;
  }
}

function readState(file: string): StackStateFile | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8')) as StackStateFile;
  } catch {
    return null;
  }
}

/** The first node of each chain: the relay's is alice, a parachain's its first collator. */
function chainNodes(chains: DashboardChain[]): [ChainKey, DashboardChain][] {
  const nodes = new Map<ChainKey, DashboardChain>();
  for (const c of chains) if (!nodes.has(chainKey(c.id))) nodes.set(chainKey(c.id), c);
  return [...nodes];
}

export interface Settings {
  /** JSON-RPC to a local node; a fake in tests. */
  call: typeof rpc;
  now: () => Date;
  baseUrl: string;
  dataDir: string;
  bootnodeHost: string;
  secret?: Uint8Array;
  faucet?: string;
  webGateway?: string;
  /** Asset Hub contracts by name deployed on this instance, from PPN_STACK_CONTRACTS. */
  contracts?: Record<string, string>;
  expiresAt?: number;
  validFor?: number;
  /** The dotNS deployment's contract addresses by contract name, from the dotns release. */
  dotnsContracts?: Record<string, string>;
  /** Fetches a fork's source descriptor; a fake in tests. */
  fetch: Fetch;
}

/**
 * The checkpoint for the relay's light spec, or undefined while the relay doesn't have one that
 * light clients accept.
 */
async function loadRelayCheckpoint(s: Settings, url: string, lightFile: string): Promise<unknown> {
  // smoldot accepts a checkpoint from the relay's third BABE epoch on, and block 2 × epoch
  // length + 1 is in that epoch or later, since each block takes a later slot than its parent.
  const babe = Buffer.from(hexToU8a(await s.call<string>(url, 'state_call', ['BabeApi_configuration', '0x'])));
  const firstUsableBlock = 2 * Number(babe.readBigUInt64LE(8)) + 1;
  // A light client warp-syncs with one proof per GRANDPA set change since the checkpoint, so the
  // one on disk is reused while the set is the same. A refresh or a restart then republishes the
  // same descriptor instead of a new one for every reader's copy.
  const diskCheckpoint = readCheckpoint(lightFile);
  if (diskCheckpoint && diskCheckpoint.block >= firstUsableBlock) {
    const { setId } = await s.call<{ setId: number }>(url, 'grandpa_roundState');
    if (BigInt(setId) === diskCheckpoint.setId) return diskCheckpoint.checkpoint;
  }

  // The finalized block comes first, because sync_state_genSyncSpec returns the whole raw spec:
  // 19 MB on previewnet.
  const finalHead = await s.call<string>(url, 'chain_getFinalizedHead');
  const finalBlock = parseInt((await s.call<{ number: string }>(url, 'chain_getHeader', [finalHead])).number, 16);
  if (finalBlock < firstUsableBlock) {
    console.warn(`trinity-stack: the relay finalized block ${finalBlock}, light clients accept a checkpoint from block ${firstUsableBlock}`);
    return undefined;
  }
  try {
    return (await s.call<{ lightSyncState?: unknown }>(url, 'sync_state_genSyncSpec', [true])).lightSyncState;
  } catch (err) {
    console.warn(`trinity-stack: no relay checkpoint yet (${(err as Error).message})`);
    return undefined;
  }
}

/** One chain's genesis, its light spec written to disk, and its specs' hashes. */
async function chainFacts(
  s: Settings,
  key: ChainKey,
  node: DashboardChain,
  specName: string | undefined,
  forkedAt: StackChainFacts['forkedAt']
): Promise<StackChainFacts> {
  const url = asHttp(node.directUrl);
  const genesisHash = await s.call<string>(url, 'chain_getBlockHash', [0]);
  if (!genesisHash) throw new Error(`${key}: no genesis block yet`);
  const facts: StackChainFacts = { genesisHash, ...(forkedAt && { forkedAt }) };
  if (!specName) return facts;

  const fullBytes = fs.readFileSync(path.join(s.dataDir, `${specName}.json`));
  const full = JSON.parse(fullBytes.toString('utf-8')) as Record<string, unknown> & { bootNodes?: string[] };
  const bootNodes = full.bootNodes ?? [];
  const foreign = foreignBootnodes(bootNodes, [s.bootnodeHost, '127.0.0.1']);
  if (foreign.length > 0) {
    throw new Error(`${specName}.json names nodes this network does not run: ${foreign.join(', ')}`);
  }
  if (foreignBootnodes(bootNodes, [s.bootnodeHost]).length > 0) {
    throw new Error(`${specName}.json: bootnodes not patched to ${s.bootnodeHost} yet`);
  }
  facts.fullSpec = { url: `${s.baseUrl}/chainspecs/${specName}.json`, sha256: sha256(fullBytes) };

  const header = await s.call<{ stateRoot: string }>(url, 'chain_getHeader', [genesisHash]);
  const peerId = await s.call<string>(url, 'system_localPeerId');
  const lightFile = path.join(s.dataDir, lightSpecFile(specName));
  let checkpoint: unknown;
  if (key === 'relay') {
    checkpoint = await loadRelayCheckpoint(s, url, lightFile);
    if (checkpoint === undefined) return facts;
  }
  const bootnodes = lightClientBootnodes(s.baseUrl, s.bootnodeHost, key, peerId);
  const lightBytes = new TextEncoder().encode(JSON.stringify(lightSpec(full, header.stateRoot, bootnodes, checkpoint)));
  const implied = lightSpecGenesis(lightBytes);
  if (implied !== genesisHash) throw new Error(`${specName}: light spec implies genesis ${implied}, chain has ${genesisHash}`);
  writeIfChanged(lightFile, lightBytes);
  facts.lightSpec = { url: `${s.baseUrl}/chainspecs/${lightSpecFile(specName)}`, sha256: sha256(lightBytes) };
  return facts;
}

/** The EVM chain id eth-rpc reports, or undefined while it is not up. */
async function ethChainId(s: Settings, directUrl: string): Promise<number | undefined> {
  try {
    return parseInt(await s.call<string>(directUrl, 'eth_chainId'), 16);
  } catch {
    return undefined;
  }
}

/** The selector of the dotNS protocol registry's `get(bytes32)`. */
const REGISTRY_GET = '0x8eaa6ac0';

/**
 * A fork's dotNS addresses: each key its source's descriptor lists, with the address the fork's
 * own registry returns for it, since a registry rewired after the bite differs from the source.
 * A key the registry does not hold, such as a release's Multicall3, keeps the source's address.
 * Incomplete while the source descriptor or the fork's eth-rpc does not answer.
 */
async function forkDotns(
  s: Settings,
  source: Pointer,
  ethUrl: string
): Promise<{ dotns?: Record<string, string>; complete: boolean }> {
  let listed: Record<string, string> | undefined;
  try {
    listed = (await read(source, { fetch: s.fetch })).descriptor.dotns;
  } catch {
    return { complete: false };
  }
  const registry = listed?.protocolRegistry;
  if (!listed || !registry) return { complete: true };

  const dotns: Record<string, string> = {};
  for (const [key, address] of Object.entries(listed)) {
    const data = REGISTRY_GET + Buffer.from(key).toString('hex').padEnd(64, '0');
    let word: string;
    try {
      word = await s.call<string>(ethUrl, 'eth_call', [{ to: registry, data }, 'latest']);
    } catch {
      return { complete: false };
    }
    const registered = `0x${word.slice(-40)}`.toLowerCase();
    dotns[key] = /^0x0{40}$/.test(registered) ? address.toLowerCase() : registered;
  }
  return { dotns, complete: true };
}

/**
 * Writes the light specs and the descriptor once. Returns what the dashboard shows, and whether
 * the descriptor is complete: the relay's light spec is left out until the relay finalizes a
 * block in its third BABE epoch, and eth-rpc until it answers.
 */
export async function writeStack(
  ctx: Pick<ServiceContext, 'net'>,
  s: Settings
): Promise<{ written: StackStateFile; complete: boolean }> {
  const model = dashboardModel(ctx.net, s.baseUrl);
  const spawn = readSpawnStamp(s.dataDir);
  const forked = spawn?.mode === 'fork';
  const bite = forked ? spawn.bite : null;
  const specs = chainSpecNames(s.dataDir, model.chains);

  const chains: StackFacts['chains'] = {};
  for (const [key, node] of chainNodes(model.chains)) {
    // The source's block, as the bite recorded it: the fork's own block at that height differs.
    const id = node.paraId === null ? 'relay' : String(node.paraId);
    const number = bite?.blocks[id];
    const hash = bite?.hashes?.[id];
    const forkedAt = number !== undefined && hash ? { number, hash } : undefined;
    chains[key] = await chainFacts(s, key, node, specs.get(node.id), forkedAt);
  }
  const eth = model.services.find((e) => e.id === 'eth-rpc');
  const chainId = eth && (await ethChainId(s, eth.directUrl));
  // A genesis network runs the release's dotNS; a fork runs whatever its source had at the bite.
  const source = ctx.net.stack?.pointer;
  const dotnsFacts =
    forked && source && eth
      ? await forkDotns(s, source, eth.directUrl)
      : { dotns: forked ? undefined : dotnsFromContracts(s.dotnsContracts), complete: true };
  const now = s.now();
  const stack = trinityStackModel(ctx.net, model, {
    chains,
    ethChainId: chainId,
    forked,
    forkAt: bite ? Math.floor(Date.parse(bite.at) / 1000) : undefined,
    faucet: s.faucet,
    webGateway: s.webGateway,
    contracts: s.contracts,
    dotns: dotnsFacts.dotns,
    expiresAt: s.expiresAt,
    validUntil: s.validFor ? Math.floor(now.getTime() / 1000) + s.validFor : undefined,
  });

  // The generation is minted with the data directory, so it changes exactly when the chains
  // restart from scratch: a wipe, or a fork started again from its bite.
  const stateFile = path.join(s.dataDir, STACK_STATE_FILE);
  const previous = readState(stateFile);
  const generation = previous?.generation ?? spawn?.spawnedAt ?? now.toISOString();
  // A descriptor signed with a stack's key is that stack, and a fork machine may hold its
  // source's key, so a fork is published unsigned.
  if (forked && s.secret) console.warn('trinity-stack: a fork is published unsigned; PPN_STACK_SECRET is ignored');
  const secret = forked ? undefined : s.secret;
  const published = await publish(stack, { generation, state: previous?.state, secret, now });
  writeIfChanged(path.join(s.dataDir, STACK_FILE), published.document);

  const pointer = { url: trinityStackUrl(s.baseUrl), ...(secret && { key: publicKey(secret) }) };
  const written: StackStateFile = { generation, state: published.state, pointer, link: encodeLink(pointer) };
  writeIfChanged(stateFile, new TextEncoder().encode(JSON.stringify(written, null, 2) + '\n'));
  const specsComplete = Object.values(chains).every((c) => !c?.fullSpec || c.lightSpec);
  return { written, complete: specsComplete && (!eth || chainId !== undefined) && dotnsFacts.complete };
}

/** The address list `ppn fetch` writes from the dotns release, or undefined when there is none. */
function readDotnsAddresses(binDir: string): Record<string, string> | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(binDir, 'dotns-addresses.json'), 'utf-8')) as Record<string, string>;
  } catch {
    return undefined;
  }
}

/**
 * PPN_STACK_CONTRACTS as a name-to-address map with lowercase addresses. Throws on an entry
 * that isn't name=0x<40 hex digits>.
 */
export function parseContracts(value: string | undefined): Record<string, string> | undefined {
  if (!value) return undefined;
  const contracts: Record<string, string> = {};
  for (const entry of value.split(',')) {
    const [name, address, extra] = entry.trim().split('=');
    if (!name || extra !== undefined || !/^0x[0-9a-fA-F]{40}$/.test(address ?? '')) {
      throw new Error(`PPN_STACK_CONTRACTS must be name=0x<40 hex digits>, comma-separated, not '${entry}'`);
    }
    contracts[name] = address.toLowerCase();
  }
  return contracts;
}

function hexSecret(value: string | undefined): Uint8Array | undefined {
  if (!value) return undefined;
  if (!/^0x[0-9a-fA-F]{64}$/.test(value)) throw new Error('PPN_STACK_SECRET must be 0x and 64 hex digits');
  return Uint8Array.from(Buffer.from(value.slice(2), 'hex'));
}

function optionalNumber(name: string, value: string | undefined): number | undefined {
  if (!value) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer`);
  return n;
}

export async function trinityStack(ctx: ServiceContext): Promise<void> {
  // zombienet hands custom processes no environment, so the deployment's settings arrive in
  // the ports files, which loadContext merged into process.env.
  const setting = (name: string) => process.env[name] || ctx.ports[name] || undefined;
  if (setting('PPN_EPHEMERAL') === '1') {
    console.log('trinity-stack: an ephemeral run has no data directory to publish from');
    return;
  }
  if (!networkTld(ctx.net)) {
    console.log(`trinity-stack: networks/${ctx.net.name}.json names no TLD, so there is no descriptor to write`);
    return;
  }
  const s: Settings = {
    call: rpc,
    fetch,
    now: () => new Date(),
    baseUrl: ctx.baseUrl,
    dataDir: ctx.dataDir,
    bootnodeHost: setting('BOOTNODE_HOSTNAME') || '127.0.0.1',
    secret: hexSecret(setting('PPN_STACK_SECRET')),
    faucet: setting('PPN_STACK_FAUCET_URL'),
    webGateway: setting('PPN_STACK_WEB_GATEWAY_URL'),
    contracts: parseContracts(setting('PPN_STACK_CONTRACTS')),
    expiresAt: optionalNumber('PPN_STACK_EXPIRES_AT', setting('PPN_STACK_EXPIRES_AT')),
    validFor: optionalNumber('PPN_STACK_VALID_FOR', setting('PPN_STACK_VALID_FOR')),
    // `ppn fetch` writes the release's list only for a genesis network, so on any other one a
    // file in bin/ is left over from another network. A fork reads its source's instead.
    dotnsContracts: ctx.net.genesis ? readDotnsAddresses(ctx.binDir) : undefined,
  };
  // A copy must be replaced before its validUntil, or readers show the stack as stale.
  const refresh = Math.min(
    optionalNumber('PPN_STACK_REFRESH_SECONDS', setting('PPN_STACK_REFRESH_SECONDS')) ?? DEFAULT_REFRESH_SECONDS,
    s.validFor ? Math.max(RETRY_SECONDS, Math.floor(s.validFor / 2)) : Infinity
  );

  for (;;) {
    try {
      const { written, complete } = await writeStack(ctx, s);
      console.log(`trinity-stack: sequence ${written.state.sequence}, ${written.link}`);
      await sleep(complete ? refresh : RETRY_SECONDS);
    } catch (err) {
      console.log(`trinity-stack: ${(err as Error).message}; retrying in ${RETRY_SECONDS}s`);
      await sleep(RETRY_SECONDS);
    }
  }
}
