import type { NetworkState } from "expo-network";

/**
 * One reading of the network, classified without guessing.
 *
 *   * offline   — no network, or a network the OS reports has no internet
 *                 (a captive portal, a hall's Wi-Fi with no upstream).
 *   * candidate — connected, internet reachability not yet known.
 *   * reachable — the OS has confirmed internet reachability.
 *   * unknown   — nothing reported yet.
 *
 * Only offline → reachable is a restoration (sync-runs.ts). A candidate is not.
 */
export type Observation = "offline" | "candidate" | "reachable" | "unknown";

export function classify(state: NetworkState): Observation {
  if (state.isConnected === false) return "offline";
  if (state.isInternetReachable === false) return "offline";
  if (state.isInternetReachable === true) return "reachable";
  if (state.isConnected === true) return "candidate";
  return "unknown";
}
