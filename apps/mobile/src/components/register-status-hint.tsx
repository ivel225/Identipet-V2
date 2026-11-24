import { useEffect, useState } from "react";
import { registerStatus, type RegisterStatus } from "../offline-register";
import type { StaffScope } from "../scope";
import { ago } from "../use-saved-records";
import { Hint } from "./ui";

/**
 * How current the phone's copy of the register is.
 *
 * Replaces "Prepare for a field visit": the whole register is kept on the
 * phone automatically (offline-register.ts), so there is nothing to press —
 * only something to know, which is how old the copy is.
 */
export function describeRegister(status: RegisterStatus | null, now = Date.now()): string {
  if (!status) {
    return "Not saved for offline use yet. It is saved automatically the next time the phone syncs online.";
  }
  const counts = `${status.owners} household${status.owners === 1 ? "" : "s"} and ${status.pets} animal${status.pets === 1 ? "" : "s"}`;
  const partial = status.complete ? "" : " Only part of the register fitted on this phone.";
  return `Available offline: ${counts}, updated ${ago(status.savedAt, now)}.${partial}`;
}

export function RegisterStatusHint({
  scope,
  refreshKey,
}: {
  scope: StaffScope;
  /** Changes when the screen reloads, so the age is read again. */
  refreshKey?: unknown;
}) {
  const [status, setStatus] = useState<RegisterStatus | null>(null);
  useEffect(() => {
    let live = true;
    void registerStatus(scope)
      .then((saved) => {
        if (live) setStatus(saved);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [scope, refreshKey]);
  return <Hint>{describeRegister(status)}</Hint>;
}
