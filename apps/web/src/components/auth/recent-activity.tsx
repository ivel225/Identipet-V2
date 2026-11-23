"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
  activitySnapshot,
  clearRecentActivity,
  RECENT_ACTIVITY_EVENT,
  SIGN_OUT_CHANNEL,
  type ActivityKind,
} from "@/lib/session/recent-activity";

let signedOut = false;

function sessionStore(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function notify() {
  window.dispatchEvent(new Event(RECENT_ACTIVITY_EVENT));
}

function clearForSignOut() {
  signedOut = true;
  const storage = sessionStore();
  if (storage) clearRecentActivity(storage);
  notify();
}

export function clearActivityOnSignOut() {
  clearForSignOut();
  try {
    const channel = new BroadcastChannel(SIGN_OUT_CHANNEL);
    channel.postMessage("sign-out");
    channel.close();
  } catch {
    // Some browsers disallow cross-tab notification. This tab is still cleared.
  }
}

export function RecentActivityScope({ profileId }: { profileId: string }) {
  useEffect(() => {
    signedOut = false;
    if (typeof BroadcastChannel === "undefined") return;
    try {
      const channel = new BroadcastChannel(SIGN_OUT_CHANNEL);
      channel.onmessage = (event) => {
        if (event.data === "sign-out") clearForSignOut();
      };
      return () => channel.close();
    } catch {
      // The current tab still clears history through the sign-out button.
    }
  }, [profileId]);
  return null;
}

function subscribe(notifyChange: () => void) {
  window.addEventListener(RECENT_ACTIVITY_EVENT, notifyChange);
  return () => window.removeEventListener(RECENT_ACTIVITY_EVENT, notifyChange);
}

export function useRecentActivity(kind: ActivityKind, profileId: string) {
  const read = useCallback(() => {
    const storage = sessionStore();
    return storage && profileId && !signedOut ? activitySnapshot(storage, kind, profileId) : "[]";
  }, [kind, profileId]);
  return useSyncExternalStore(subscribe, read, () => "[]");
}

export function updateRecentActivity(update: (storage: Storage) => void) {
  const storage = sessionStore();
  if (!storage || signedOut) return;
  update(storage);
  notify();
}
