import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { addNetworkStateListener, getNetworkStateAsync, type NetworkState } from "expo-network";
import { classify, type Observation } from "./network-observation";

/**
 * Whether the phone can reach the internet, kept honest.
 *
 * `useNetworkState` trusts expo-network's events alone, and on Android one of
 * them can be wrong for good: when the phone drops one of two networks (Wi-Fi
 * and mobile data both up), the "lost" event can report no connection at all,
 * and nothing follows to correct it while the default network stays the same.
 *
 * So the state is read again directly — on return to the foreground, and every
 * few seconds for as long as it says offline. A direct read asks Android for
 * the active network as it is now, which is right where the event was not.
 *
 * Besides the boolean, the raw observation is exposed for the reconnect-run
 * log (sync-runs.ts): `candidate` (connected, reachability not yet known) is
 * kept apart from `reachable`, and a network the OS reports as having no
 * internet — a captive portal — counts as offline.
 */

const RECHECK_OFFLINE_MS = 5_000;

/** Reachable, not merely connected: see `useOutbox`. */
export function isReachable(state: NetworkState): boolean {
  return state.isInternetReachable ?? state.isConnected ?? false;
}

export interface NetworkReading {
  online: boolean;
  observation: Observation;
  /** Moves on every reading, so a foreground re-read can be acted on. */
  readAt: number;
}

export function useNetwork(): NetworkReading {
  const [reading, setReading] = useState<NetworkReading>({
    online: false,
    observation: "unknown",
    readAt: 0,
  });
  const online = reading.online;

  useEffect(() => {
    let live = true;
    const take = (state: NetworkState) =>
      live &&
      setReading({ online: isReachable(state), observation: classify(state), readAt: Date.now() });
    const read = () =>
      void getNetworkStateAsync()
        .then(take)
        .catch(() => undefined);

    read();
    const events = addNetworkStateListener(take);
    const foreground = AppState.addEventListener("change", (app) => {
      if (app === "active") read();
    });
    const recheck = online ? null : setInterval(read, RECHECK_OFFLINE_MS);

    return () => {
      live = false;
      events.remove();
      foreground.remove();
      if (recheck) clearInterval(recheck);
    };
  }, [online]);

  return reading;
}

export function useReachable(): boolean {
  return useNetwork().online;
}
