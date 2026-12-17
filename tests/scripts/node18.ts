// Zombienet v1 runs js-scripts on the Node 18 its binary embeds, which has neither the
// global WebSocket polkadot-api/ws connects with nor the global crypto @scure/sr25519
// signs with. Every script that connects or signs imports this module.

import { webcrypto } from "node:crypto";
import { getWsProvider, type WebSocketClass } from "polkadot-api/ws";
import { WebSocket } from "ws";

globalThis.crypto ??= webcrypto;

export const websocketClass = WebSocket as unknown as WebSocketClass;

export function wsProvider(url: string) {
  return getWsProvider(url, { websocketClass });
}
