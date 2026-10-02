import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { addNetworkStateListener, getNetworkStateAsync, type NetworkState } from "expo-network";

/**
 * Whether the phone can reach the internet, kept honest.
 *
 * `useNetworkState` trusts expo-network's events alone, and on Android one of
 * them can be wrong for good: when the phone drops one of two networks (Wi-Fi
 * and mobile data both up), the "lost" event can report no connection at all,
 * and nothing follows to correct it while the default network stays the same.
 * The phone then sat on "Offline — cannot sync" on working Wi-Fi, with the
 * queue unsent, until something else changed.
 *
 * So the state is read again directly — on return to the foreground, and every
 * few seconds for as long as it says offline. A direct read asks Android for
 * the active network as it is now, which is right where the event was not.
 */

const RECHECK_OFFLINE_MS = 5_000;

/** Reachable, not merely connected: see `useOutbox`. */
export function isReachable(state: NetworkState): boolean {
  return state.isInternetReachable ?? state.isConnected ?? false;
}

export function useReachable(): boolean {
  const [state, setState] = useState<NetworkState>({});
  const online = isReachable(state);

  useEffect(() => {
    let live = true;
    const read = () =>
      void getNetworkStateAsync()
        .then((current) => live && setState(current))
        .catch(() => undefined);

    read();
    const events = addNetworkStateListener((current) => setState(current));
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

  return online;
}
