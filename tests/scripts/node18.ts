// Zombienet v1 runs js-scripts on the Node 18 its binary embeds, which has neither the
// global WebSocket polkadot-api/ws connects with nor the global crypto @scure/sr25519
// signs with. Every script that connects or signs imports this module first.

import { webcrypto } from "node:crypto";
import { WebSocket } from "ws";

globalThis.crypto ??= webcrypto;
globalThis.WebSocket ??= WebSocket as unknown as typeof globalThis.WebSocket;
