// The `ppn` command surface (bin/ppn.mjs is only a launcher for this).
//
// Everything reads networks/<name>.json through @parity/ppn-network-config, which validates it.
//
// Every command here is a verb: it does a job and owns its decisions. There was a period
// when this file also carried ten look-up commands that printed one descriptor value each,
// because the workflows were shell scripts that needed values handed to them. They are all
// gone — each went with the workflow that stopped needing it. If one reappears, a decision
// has leaked back into the shell.
//
// See docs/ARCHITECTURE.md.

import { Command, Option } from 'commander';
import {
  listNetworks,
  loadNetwork,
  currentNetworkName,
  networkBinaries,
  networkRuntimes,
  networkChains,
  relayRuntime,
  parseOverride,
  mergeOverrides,
  overriddenKeys,
  effectiveOverrides,
  type NetworkDef,
  type OverrideSet,
} from '@parity/ppn-network-config';
import { shortVersion } from './lib/version.js';

function die(message: string): never {
  console.error(`ppn: ${message}`);
  process.exit(1);
}

function net(name?: string): NetworkDef {
  try {
    return loadNetwork(name || currentNetworkName());
  } catch (err) {
    die(err instanceof Error ? err.message : String(err));
  }
}

/**
 * Publish --release/--binary into the environment the loader already consults, rather than
 * threading an argument through every command. One mechanism instead of two, and it reaches
 * places a flag cannot: `loadCurrentNetwork()` deep inside a service, and the child processes
 * zombienet spawns, which inherit env but take no arguments.
 */
function exportOverrides(opts: { release?: string[]; binary?: string[]; runtime?: string[] }): void {
  const merge = (envVar: string, flags: string[]) => {
    if (flags.length === 0) return;
    const existing = process.env[envVar];
    // Flags last: mergeOverrides keeps the final entry for a key, so a flag beats the env.
    process.env[envVar] = [existing, ...flags].filter(Boolean).join(',');
  };
  try {
    // Parse the flags first, under their own names, so a typo is reported as `--binary "..."`
    // rather than as a PPN_BINARIES entry the caller never set. Then parse the merged result,
    // which also validates whatever arrived through the environment.
    for (const spec of opts.release ?? []) parseOverride(spec, '--release');
    for (const spec of opts.binary ?? []) parseOverride(spec, '--binary');
    for (const spec of opts.runtime ?? []) parseOverride(spec, '--runtime');
    merge('PPN_RELEASES', opts.release ?? []);
    merge('PPN_BINARIES', opts.binary ?? []);
    merge('PPN_RUNTIMES', opts.runtime ?? []);
    effectiveOverrides();
  } catch (err) {
    die(err instanceof Error ? err.message : String(err));
  }
}

/** Attach the override flags to any command whose behaviour depends on where artifacts come from. */
function withOverrides(cmd: import('commander').Command): import('commander').Command {
  return cmd
    .option(
      '--release <key=owner/repo@tag>',
      'repoint a whole release, moving every binary and runtime on it; repeatable (env: PPN_RELEASES)',
      collect,
      []
    )
    .option(
      '--binary <name=owner/repo@tag>',
      'repoint one binary only; repeatable; also accepts name=file:/path (env: PPN_BINARIES)',
      collect,
      []
    )
    .option(
      '--runtime <chain=owner/repo@tag>',
      'repoint one chain\'s runtime; repeatable; also accepts chain=file:/path, which is how a\n' +
        '                            wasm built in CI is fed in without publishing it (env: PPN_RUNTIMES)',
      collect,
      []
    );
}

const collect = (value: string, previous: string[]): string[] => [...previous, value];

// ---------------------------------------------------------------------------
// Verbs
// ---------------------------------------------------------------------------

/**
 * The resolved network as data, for consumers that would otherwise mirror this mapping in
 * their own repo — which is how two sources of truth for "which binary does this chain run"
 * get created. Shape is the contract: keep additive.
 */
function showJson(name?: string): void {
  const d = net(name);
  const overridden = overriddenKeys(effectiveOverrides());
  const pin = (key: string) => ({
    release: key,
    repo: d.releases[key].repo,
    tag: d.releases[key].tag,
    ...(overridden.has(key) ? { overridden: true } : {}),
  });

  console.log(
    JSON.stringify(
      {
        network: d.name,
        displayName: d.displayName,
        genesis: d.genesis,
        sudo: d.sudo,
        source: d.bite.source,
        binDir: d.name === 'previewnet' ? 'bin' : `bin/${d.name}`,
        chains: networkChains(d).map((c) => {
          const r = c.key === 'relay' ? relayRuntime(d.relay) : c.runtime;
          return {
            key: c.key,
            paraId: c.paraId,
            spec: c.spec,
            // Which binary file this chain execs — the fact consumers were copying by hand.
            binary: { name: c.binary.name, ...pin(c.binary.release) },
            ...(r ? { runtime: { file: r.file, asset: r.asset, ...pin(r.release) } } : {}),
          };
        }),
        services: Object.fromEntries(
          Object.entries(d.services).map(([svc, cfg]) => [
            svc,
            cfg === false
              ? { enabled: false }
              : {
                  enabled: true,
                  ...(cfg && typeof cfg === 'object' && cfg.binary
                    ? { binary: { name: cfg.binary.name, ...pin(cfg.binary.release) } }
                    : {}),
                },
          ])
        ),
        tools: Object.fromEntries(
          Object.entries(d.tools).map(([t, ref]) => [t, { name: ref.name, ...pin(ref.release) }])
        ),
        // `archive` and `asset` are part of the resolution: a consumer that mirrors or
        // re-downloads these artifacts needs the *source* asset name, not just the local one.
        binaries: networkBinaries(d).map((b) => ({
          name: b.name,
          repo: b.repo,
          tag: b.tag,
          ...(b.archive ? { archive: b.archive } : {}),
        })),
        runtimes: networkRuntimes(d).map((r) => ({
          chain: r.chain,
          asset: r.asset,
          file: r.file,
          repo: r.repo,
          tag: r.tag,
        })),
        releases: Object.fromEntries(Object.keys(d.releases).map((k) => [k, pin(k)])),
        todos: d.todos,
      },
      null,
      2
    )
  );
}

function show(name?: string): void {
  const d = net(name);
  const overridden = overriddenKeys(effectiveOverrides());
  const rel = (key: string) =>
    `${d.releases[key].repo}@${d.releases[key].tag}` + (overridden.has(key) ? '  (overridden)' : '');
  const rows: string[][] = [];
  const add = (
    what: string,
    binary: { name: string; release: string },
    runtime?: { file: string; release: string }
  ) => {
    rows.push([what, binary.name, rel(binary.release)]);
    if (runtime) rows.push(['', `↳ ${runtime.file}`, rel(runtime.release)]);
  };

  console.log(`${d.displayName} (${d.name}) — ${d.genesis ? 'genesis + fork' : 'fork-only'}`);
  console.log(`source:  ${d.bite.source}`);
  console.log(`bin:     bin${d.name === 'previewnet' ? '' : '/' + d.name}\n`);

  add('relay', d.relay.binary, relayRuntime(d.relay));
  for (const p of d.parachains) add(`${p.key} (${p.paraId})`, p.binary, p.runtime);
  for (const [svc, cfg] of Object.entries(d.services)) {
    if (cfg && typeof cfg === 'object' && cfg.binary) add(svc, cfg.binary);
  }
  for (const [tool, ref] of Object.entries(d.tools)) add(tool, ref);
  if (d.bite.doppelganger) {
    rows.push(['bite tool', 'doppelganger', `${d.bite.doppelganger.repo}@${d.bite.doppelganger.tag}`]);
  }
  const w = rows.reduce(
    (m: number[], r) => [Math.max(m[0], r[0].length), Math.max(m[1], r[1].length)],
    [0, 0]
  );
  for (const [a, b, c] of rows) console.log(`  ${a.padEnd(w[0])}  ${b.padEnd(w[1])}  ${c}`);

  const off = Object.entries(d.services).filter(([, c]) => c === false).map(([s]) => s);
  if (off.length) console.log(`\ndisabled services: ${off.join(', ')}`);

  const bins = networkBinaries(d);
  const releases = new Set(bins.map((b) => `${b.repo}@${b.tag}`));
  console.log(`\n${bins.length} binaries to fetch, from ${releases.size} release(s)`);
  if (d.todos.length) {
    console.log('\nunresolved stubs — `ppn bite` refuses until these are settled:');
    for (const t of d.todos) console.log(`  • ${t}`);
  }
}

// ---------------------------------------------------------------------------
// The program
// ---------------------------------------------------------------------------

export function buildProgram(): Command {
  const program = new Command();

  program
    .name('ppn')
    .description(
      'Product Preview Network. Which network everything applies to comes from\n' +
        '$PPN_NETWORK (default previewnet) — see networks/README.md.'
    )
    .version(shortVersion(), '-V, --version', 'print the version and exit')
    // Parse top-level options only before the subcommand, because `dist` has its own
    // `--version <tag>`.
    .enablePositionalOptions()
    .configureHelp({ sortSubcommands: true })
    .showHelpAfterError('(run `ppn --help`)')
    // The one question every [network] argument raises. Resolved when the help is printed,
    // not at build time, so `ppn --help` still works when no descriptors resolve at all.
    .addHelpText('afterAll', () => {
      try {
        return `\nNetworks: ${listNetworks().join(', ')} (details: \`ppn networks\`)\n`;
      } catch {
        return '';
      }
    });

  program
    .command('secrets')
    .command('check')
    .argument('[file]', 'secrets file; default $PPN_SECRETS_FILE')
    .summary('check a secrets file against config/secrets.env.example')
    .description(
      'Every key the profile requires is set, and nothing outside the example is there.\n' +
        '`ppn start` refuses a file that fails this. The example says how to make each key.'
    )
    .action(async (file: string | undefined) => {
      const { check } = await import('./commands/secrets.js');
      check(file);
    });

  program
    .command('nginx-conf')
    .argument('<template>', 'nginx template with the GENERATED_* markers')
    .argument('<out>', 'where to write the rendered config')
    .summary('render the server nginx config from the network')
    .description(
      'Emit the chain and service routes from the same table the dashboard serves, splicing\n' +
        'them into the template at its markers. TLS and the rest of the template pass through\n' +
        'untouched — including its ${VARS}, which the deploy still envsubsts.'
    )
    .action(async (template: string, out: string) => {
      const { run } = await import('./commands/nginx-conf.js');
      run([template, out]);
    });

  program
    .command('networks')
    .summary('list the networks this install can run')
    .description(
      'One line per descriptor: name, whether it can start from genesis or only as a fork,\n' +
        'and where it comes from. The union of the workspace and what shipped in the package.'
    )
    .action(async () => {
      const { listNetworks, loadDescriptorOnly } = await import('@parity/ppn-network-config');
      for (const name of listNetworks()) {
        try {
          const n = loadDescriptorOnly(name);
          const mode = n.genesis ? 'genesis + fork' : 'fork-only';
          const stub = n.todos.length > 0 ? `  [stub: ${n.todos.length} todo(s)]` : '';
          console.log(`${name.padEnd(16)} ${mode.padEnd(15)} ${n.displayName}${stub}`);
        } catch (e) {
          console.log(`${name.padEnd(16)} (invalid: ${(e as Error).message.split('\n')[0]})`);
        }
      }
    });

  program
    .command('version')
    .summary('which ppn this is, and where it came from')
    .description(
      'The version, how it was installed, and the roots it resolved — what a bug report needs\n' +
        'and what `--version` alone cannot say, since a checkout carries the last release\'s\n' +
        'version.'
    )
    .option('--json', 'machine-readable output')
    .action(async (opts: { json?: boolean }) => {
      const { versionInfo, formatVersion } = await import('./lib/version.js');
      const info = versionInfo();
      console.log(opts.json ? JSON.stringify(info, null, 2) : formatVersion(info));
    });

  withOverrides(
    program
      .command('show')
      .argument('[network]', 'network to describe; default $PPN_NETWORK')
      .summary('what a network is made of')
      .description(
        'Print every chain, service and tool a network runs, and the release each comes from.\n' +
          'With --json, the same resolution as data — the shape consumers should read instead of\n' +
          'keeping their own copy of which binary a chain runs.'
      )
      .option('--json', 'machine-readable output')
  ).action((network: string | undefined, opts: { json?: boolean; release?: string[]; binary?: string[] }) => {
    exportOverrides(opts);
    if (opts.json) showJson(network);
    else show(network);
  });

  withOverrides(
    program
      .command('start')
      .argument('[network]', 'network to start; default $PPN_NETWORK')
      .summary('bring a network up')
      .description(
        'Fetch what is missing, build or fetch the config, and spawn the network with\n' +
          'zombienet. Only a genesis network can start from nothing — everything else needs\n' +
          '--fork, which continues from a bitten bundle.'
      )
      .option('--fork', 'continue from a bundle of the live network instead of genesis')
      .option('--clean', 'wipe the data directory first (a fork restarts from its bite block)')
      .option('--ephemeral', 'no persistence — state lives in zombienet\'s temp dir')
      .option('--regenerate', 'rebuild the genesis chain specs before starting')
      .option('--fresh-bite', 'with --fork, bite the source network now instead of using a published bundle')
      .option(
        '--upgrade <chain=wasm...>',
        'with a bite: authorize a runtime at import, for a fork without sudo (see `ppn bite`)'
      )
      .option('--upgrade-same-spec', 'with --upgrade: authorize a runtime whose spec_version is not bumped')
      .option('--cores <chain=n...>', 'with a bite: lay a parachain out on this many cores (see `ppn bite`)')
      .option('--collators <chain=n...>', 'with a bite: install this many collators on a parachain')
      .option('--data-dir <path>', 'where chain state goes; default data/ (suffixed per network and mode)')
      .option('--toml <path>', 'use this zombienet config instead of the generated one')
      .addOption(
        new Option(
          '--node-verifier <verifier>',
          "how zombie-cli checks node readiness: metric (zombie-cli's default) or none, which leaves it to you"
        ).choices(['metric', 'none'])
      )
      // Tri-state on purpose: unset leaves the decision to the descriptor's dotns.pinProducts,
      // and either flag overrides it for this run. Both carry .default(undefined) so commander
      // does not turn `--no-` into a default of true.
      .addOption(
        new Option('--pin-products', 'import this network\'s DotNS products (env: PRODUCT_SYNC=1)').default(
          undefined
        )
      )
      .addOption(
        new Option('--no-pin-products', 'skip the product import (env: PRODUCT_SYNC=0)').default(undefined)
      )
  ).action(async (network: string | undefined, opts: Record<string, unknown>) => {
    exportOverrides(opts as { release?: string[]; binary?: string[] });
    // One knob downstream: the flag is just a nicer way to set what the env already meant.
    if (opts.pinProducts !== undefined) process.env.PRODUCT_SYNC = opts.pinProducts ? '1' : '0';
    const { start } = await import('./commands/start.js');
    try {
      await start(network ? [network] : [], {
        fork: Boolean(opts.fork),
        clean: Boolean(opts.clean),
        ephemeral: Boolean(opts.ephemeral),
        regenerate: Boolean(opts.regenerate),
        freshBite: Boolean(opts.freshBite),
        upgrades: opts.upgrade as string[] | undefined,
        upgradeSameSpec: Boolean(opts.upgradeSameSpec),
        cores: opts.cores as string[] | undefined,
        collators: opts.collators as string[] | undefined,
        dataDir: opts.dataDir as string | undefined,
        toml: opts.toml as string | undefined,
        nodeVerifier: opts.nodeVerifier as 'metric' | 'none' | undefined,
      });
    } catch (err) {
      die(err instanceof Error ? err.message : String(err));
    }
  });

  program
    .command('stamp-spawn')
    .argument('[network]', 'network being spawned; default $PPN_NETWORK')
    .summary('record how a network was brought up')
    .description(
      'Write data/spawn.json — spawn time, mode, profile, PPN version — for a network this\n' +
        'process is not spawning itself. `ppn start` does this as part of starting a network;\n' +
        'a server needs it separately because a deployment spawns zombienet directly.'
    )
    .option('--fork', 'record this as a fork rather than a genesis spawn')
    .option('--fork-manifest <path>', "the fork bundle's manifest.json, to record the bite; implies --fork")
    .option('--data-dir <path>', 'where the stamp goes; default $DATA_DIR, then $PPN_DATA_DIR')
    .action(async (network: string | undefined, opts: Record<string, unknown>) => {
      const { stampSpawn } = await import('./commands/stamp-spawn.js');
      try {
        await stampSpawn(network ? [network] : [], {
          fork: Boolean(opts.fork),
          forkManifest: opts.forkManifest as string | undefined,
          dataDir: opts.dataDir as string | undefined,
        });
      } catch (err) {
        die(err instanceof Error ? err.message : String(err));
      }
    });

  program
    .command('kill')
    .summary('stop a running network')
    .description(
      'Stop the nodes, the services zombienet started beside them, and anything still\n' +
        'holding a service port. Safe to run when nothing is up.'
    )
    .action(async () => {
      const { kill } = await import('./commands/start.js');
      kill();
    });

  withOverrides(program.command('generate'))
    .argument('[binDir]', 'where the binaries are and the specs go', './bin')
    .summary('build the genesis chain specs')
    .description(
      'Build a chain spec per chain with chain-spec-builder, then apply the genesis edits:\n' +
        'the relay host functions, the DotNS contracts, and the profile account rules.\n' +
        'Only a genesis network has these — every other network restores them from a bundle.'
    )
    .addOption(
      new Option('--profile <name>', 'profile for sudo, funding and relay runtime — see docs/PROFILES.md')
        .choices(['local', 'deployable'])
        .default('local')
        .env('PPN_PROFILE')
    )
    .option('--if-needed', 'do nothing when every spec is already built')
    .option('--clean', 'delete the specs this builds, and stop')
    .action(async (binDir: string, opts: { profile: string; ifNeeded?: boolean; clean?: boolean }) => {
      process.env.PPN_PROFILE = opts.profile;
      const { run } = await import('./commands/generate.js');
      await run([binDir], { ifNeeded: opts.ifNeeded, clean: opts.clean });
    });

  withOverrides(
    program
      .command('fetch')
      .argument('[binDir]', 'where node binaries go; default bin/ or bin/<network>')
      .summary('download everything the network needs')
      .description(
        'Download the binaries, runtimes and tooling the selected network declares.\n' +
          'What gets fetched comes from networks/<name>.json — see `ppn show`.'
      )
      .option('--if-needed', 'skip the downloads when everything the descriptor declares is present (file: pins are still copied)')
      .option('--force', 're-download every artifact, even ones the last stamp proves current')
  ).action(
    async (
      binDir: string | undefined,
      opts: { ifNeeded?: boolean; force?: boolean; release?: string[]; binary?: string[] }
    ) => {
      exportOverrides(opts);
      const { run } = await import('./commands/fetch.js');
      await run(binDir ? [binDir] : [], { ifNeeded: opts.ifNeeded, force: opts.force });
    }
  );

  withOverrides(program.command('bite'))
    .argument('[outDir]', 'bundle directory; default fork-bundle/ or fork-bundle-<network>/')
    .summary('capture a live network into a fork bundle')
    .description(
      'Warp-sync every chain from the live network and rewrite the authority set to the\n' +
        'well-known dev keys, so the result is drivable. Refuses a network whose descriptor\n' +
        'still carries unresolved stubs. See docs/FORK.md.'
    )
    .option('--source <url>', 'bite another instance of this network instead of its declared source')
    .option(
      '--upgrade <chain=wasm...>',
      'authorize a runtime at import, so the fork can enact it without sudo:\n' +
        '                            --upgrade relay=rc.wasm --upgrade asset-hub=ah.wasm'
    )
    .option(
      '--upgrade-same-spec',
      'authorize even a runtime whose spec_version is not bumped (replaying production\'s own)'
    )
    .option(
      '--cores <chain=n...>',
      'lay a parachain out on this many cores (the relay gets a validator per core):\n' +
        '                            --cores people=3'
    )
    .option('--collators <chain=n...>', 'install this many collators as a parachain\'s authorities')
    .action(
      async (
        outDir: string | undefined,
        opts: { source?: string; upgrade?: string[]; upgradeSameSpec?: boolean; cores?: string[]; collators?: string[] }
      ) => {
        const { run } = await import('./commands/bite.js');
        await run(outDir ? [outDir] : [], {
          source: opts.source,
          upgrades: opts.upgrade,
          upgradeCheckVersion: !opts.upgradeSameSpec,
          cores: opts.cores,
          collators: opts.collators,
        });
      }
    );

  program
    .command('service')
    .argument('<name>', 'which custom process to run')
    .summary('run one of the processes zombienet starts beside the nodes')
    .description(
      'zombienet spawns a command path, so each of these keeps a one-line launcher under\n' +
        'scripts/; the decisions live in packages/cli. Services not yet moved are still\n' +
        'shell scripts — see docs/ARCHITECTURE.md.'
    )
    .action(async (name: string) => {
      const { run } = await import('./commands/service.js');
      await run([name]);
    });

  program
    .command('upgrade')
    .argument('<chain>', 'relay | asset-hub | people | bulletin | web3-storage')
    .argument('[wasm]', 'runtime blob — compact-compressed or raw; default the blob the bite authorized for the chain')
    .summary('change the runtime of a running chain')
    .description(
      'Authorize and apply a runtime upgrade on a chain that is already running, then wait\n' +
        'for enactment and five more finalized blocks — so it can gate CI directly.\n' +
        'See docs/RUNTIME-UPGRADE.md.'
    )
    .addOption(new Option('--ws <url>', 'endpoint; default the chain\'s local port').env('WS'))
    .addOption(
      new Option('--allow-same-spec', 'apply a blob whose spec_version is not bumped').env('ALLOW_SAME_SPEC')
    )
    .addOption(new Option('--skip-funding', 'do not top up the sudo account first').env('SKIP_FUNDING'))
    .addOption(
      new Option(
        '--enact-timeout <minutes>',
        'how long to wait for the new code to be live; default 10. A parachain of a Polkadot fork needs ~70: the go-ahead comes 600 relay blocks after the PVF pre-check'
      ).env('ENACT_TIMEOUT_MIN')
    )
    .action(
      async (
        chain: string,
        wasm: string | undefined,
        opts: { ws?: string; allowSameSpec?: boolean; skipFunding?: boolean; enactTimeout?: string }
      ) => {
        const { run } = await import('./commands/upgrade.js');
        const minutes = opts.enactTimeout ? Number(opts.enactTimeout) : undefined;
        if (minutes !== undefined && !(minutes > 0)) die(`--enact-timeout wants minutes, got "${opts.enactTimeout}"`);
        await run(wasm ? [chain, wasm] : [chain], {
          ws: opts.ws,
          allowSameSpec: opts.allowSameSpec,
          skipFunding: opts.skipFunding,
          enactTimeoutMs: minutes ? minutes * 60_000 : undefined,
        });
      }
    );

  program
    .command('zombie-compat')
    .argument('<zombieJson>', 'the zombie.json a spawn wrote')
    .summary('make a zombie-cli network readable by the zombienet test runner')
    .action(async (zombieJson: string) => {
      const { zombieCompat } = await import('./commands/upgrade.js');
      zombieCompat(zombieJson);
    });

  program
    .command('dist')
    .summary('package a deployable build')
    .description(
      'Tar the compiled packages, the launchers and the configuration into one versioned\n' +
        'artifact. The server unpacks a pinned version instead of building whatever is on\n' +
        'main — see docs/ARCHITECTURE.md.'
    )
    .option('--version <tag>', 'version stamped into the manifest', 'dev')
    .option('--out <file>', 'output path')
    .action(async (opts: { version: string; out?: string }) => {
      const { run } = await import('./commands/dist.js');
      await run([], { version: opts.version, out: opts.out });
    });

  program
    .command('lock')
    .summary('lock every upstream release to its assets\' sha256')
    .description(
      'Write config/release.lock.json: every GitHub release the descriptors and\n' +
        'config/versions.env pin, with the sha256 of each asset. `ppn fetch` checks its\n' +
        'downloads against it. See docs/RELEASES.md.'
    )
    .option('--check', 'fail when the committed lock does not match the pins, without network access')
    .option('--refresh <repo@tag...>', 'hash these releases again instead of reusing their locked hashes')
    .action(async (opts: { check?: boolean; refresh?: string[] }) => {
      const { run } = await import('./commands/lock.js');
      await run(opts);
    });

  program
    .command('update-pins')
    .summary('move pins marked "updates": "latest" to the latest upstream release')
    .option('--changeset <file>', 'write the changeset, which lists the moved pins, to this file')
    .option('--moves <file>', 'write the moves, one line per upstream release, to this file')
    .action(async (opts: { changeset?: string; moves?: string }) => {
      const { run } = await import('./commands/update-pins.js');
      await run(opts);
    });

  program
    .command('release-notes')
    .argument('<version>', 'the version whose CHANGELOG entries to print')
    .summary('print the GitHub release notes for a version')
    .option('--since <version>', 'the previous release, whose CHANGELOG entries and older ones are left out')
    .option('--previous-lock <file>', 'the previous release\'s release.lock.json, to list the pins that changed')
    .action(async (version: string, opts: { since?: string; previousLock?: string }) => {
      const { run } = await import('./commands/release-notes.js');
      run(version, opts);
    });

  program
    .command('genesis-toml')
    .summary('print the zombienet config for a genesis network')
    .description('Regenerate zombienet-configs/local-dev.toml. Committed, so CI checks it for drift.')
    .addOption(
      new Option('--parachains <list>', 'comma-separated subset; default every parachain the network has')
        .env('PPN_PARACHAINS')
    )
    .addOption(
      new Option('--no-enable-hop', 'leave --enable-hop off the bulletin collator').env('ENABLE_HOP')
    )
    .action(async (opts: { parachains?: string; enableHop: boolean }) => {
      if (opts.parachains) process.env.PPN_PARACHAINS = opts.parachains;
      process.env.ENABLE_HOP = String(opts.enableHop);
      const { run } = await import('./commands/genesis-toml.js');
      await run();
    });

  // ---- fork -------------------------------------------------------------
  const fork = program
    .command('fork')
    .summary('capture and run a live network')
    .description('Bite a live network into a bundle, generate its config, and check the result.');

  const forkCmd = (spec: string, summary: string) =>
    fork.command(spec).summary(summary);

  forkCmd('fetch-bundle [outDir]', 'download a published bundle instead of biting one')
    .action(async (outDir?: string) => {
      const { fetchBundle } = await import('./commands/bite.js');
      await fetchBundle(outDir ? [outDir] : []);
    });

  forkCmd('fetch-doppelganger [binDir]', 'download the bite-only doppelganger binaries')
    .action(async (binDir?: string) => {
      const { ensureDoppelganger } = await import('./commands/bite.js');
      const d = net();
      await ensureDoppelganger(d, binDir ?? `bin${d.name === 'previewnet' ? '' : '/' + d.name}`);
    });

  forkCmd('manifest <baseUrl> <outFile>', 'record what is about to be bitten')
    .action((baseUrl: string, outFile: string) => runFork(['manifest', baseUrl, outFile]));

  forkCmd('overrides <outDir> <baseUrl>', 'build the storage overrides the bite applies')
    // `ppn bite` passes what it staged; a hand-run needs neither the flag nor a value.
    .option('--upgrades <json>', 'runtimes to authorize at import, as {"<chain>":{codeHash,checkVersion}}')
    .option('--topology <json>', 'cores and collators the bite was asked for, as {validators,cores,collators}')
    .action((outDir: string, baseUrl: string, opts: { upgrades?: string; topology?: string }) =>
      runFork([
        'overrides',
        outDir,
        baseUrl,
        ...(opts.upgrades ? ['--upgrades', opts.upgrades] : []),
        ...(opts.topology ? ['--topology', opts.topology] : []),
      ])
    );

  forkCmd('head-env <workDir>', 'the parachain heads to inject into the relay bite')
    .action((workDir: string) => runFork(['head-env', workDir]));

  forkCmd('toml <bundleDir> <outFile>', 'generate the zombienet config for a bundle')
    .addOption(new Option('--no-enable-hop', 'leave --enable-hop off the bulletin collator').env('ENABLE_HOP'))
    .action((bundleDir: string, outFile: string, opts: { enableHop: boolean }) => {
      process.env.ENABLE_HOP = String(opts.enableHop);
      return runFork(['toml', bundleDir, outFile]);
    });

  forkCmd('products <assetHubRpc> <bulletinRpc> <resolver>', 'the DotNS product CIDs a fork needs')
    .action((ah: string, bu: string, resolver: string) => runFork(['products', ah, bu, resolver]));

  forkCmd('wait <bundleDir> [seconds]', 'block until every chain is finalizing')
    .action((bundleDir: string, seconds?: string) => runFork(['wait', bundleDir, seconds ?? '']));

  forkCmd('verify <bundleDir> [seconds]', 'assert a running fork is actually working')
    .action((bundleDir: string, seconds?: string) => runFork(['verify', bundleDir, seconds ?? '']));

  return program;
}

async function runFork(args: string[]): Promise<void> {
  const { run } = await import('./commands/fork.js');
  await run(args.filter((a) => a !== ''));
}

export async function main(argv: string[]): Promise<void> {
  const program = buildProgram();
  try {
    await program.parseAsync(argv, { from: 'user' });
  } catch (err) {
    // Commander throws for --help/--version too; those carry their own exit code.
    if (err && typeof err === 'object' && 'exitCode' in err) throw err;
    die(err instanceof Error ? err.message : String(err));
  }
}
