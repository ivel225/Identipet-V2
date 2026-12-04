import { useEffect, useMemo, useState } from "react";
import { bundledBarangayRows } from "@identipet/domain";
import { z } from "zod";
import { fetchBarangayList, type RequestIdentity } from "./api";
import { queueOwner } from "./queue-owner";
import {
  currentGeneration,
  isCurrentGeneration,
  normaliseDeployment,
  offlineAccess,
  type StaffScope,
} from "./scope";
import { useSession } from "./use-session";
import { vaultRead, vaultWrite } from "./vault";

const CACHE_KEY = "barangays.v1";
const rowsSchema = z
  .array(z.object({ id: z.uuid(), name: z.string().trim().min(1) }))
  .min(1)
  .refine((rows) => new Set(rows.map(({ id }) => id)).size === rows.length);

type BarangayRows = z.infer<typeof rowsSchema>;
type BarangayListResult = { kind: "ok"; data: { rows: BarangayRows } };
type Identity = () => Promise<RequestIdentity>;

function matchesDeployment(scope: StaffScope | null, baseUrl: string | undefined): boolean {
  if (!scope) return false;
  if (baseUrl === undefined) return true;
  return normaliseDeployment(baseUrl) === scope.deployment;
}

/** Read the last usable server list for this staff account and deployment, or the bundled list. */
export async function readBarangayList(
  scope: StaffScope | null,
  baseUrl?: string,
): Promise<BarangayListResult> {
  if (scope && matchesDeployment(scope, baseUrl) && (await offlineAccess(scope)).allowed) {
    const cached = await vaultRead<unknown>(scope, CACHE_KEY);
    if (cached.kind === "ok") {
      const rows = rowsSchema.safeParse(cached.value);
      if (rows.success) return { kind: "ok", data: { rows: rows.data } };
    }
  }

  return { kind: "ok", data: { rows: bundledBarangayRows() } };
}

/** Refresh the encrypted copy. A failed refresh leaves the list already on screen available. */
export async function refreshBarangayList(
  scope: StaffScope | null,
  identity: Identity,
  baseUrl?: string,
): Promise<BarangayListResult | null> {
  if (!scope || !matchesDeployment(scope, baseUrl)) return null;
  const generation = currentGeneration();

  try {
    const options = await identity();
    if (
      !isCurrentGeneration(generation) ||
      normaliseDeployment(options.baseUrl) !== scope.deployment ||
      options.accessToken === null
    ) {
      return null;
    }

    const result = await fetchBarangayList(options);
    if (result.kind !== "ok" || !isCurrentGeneration(generation)) return null;

    const rows = rowsSchema.safeParse(result.data?.rows);
    if (!rows.success) return null;

    try {
      await vaultWrite(scope, CACHE_KEY, rows.data);
    } catch {
      // A storage failure still leaves the fresh rows usable on this screen.
    }

    return isCurrentGeneration(generation) ? { kind: "ok", data: { rows: rows.data } } : null;
  } catch {
    return null;
  }
}

/** Show the local list first. Pass the stable identity callback from useIdentity. */
export function useBarangayList(
  identity: Identity,
  baseUrl?: string,
): { data: BarangayListResult["data"] | null } {
  const { scope: sessionScope, signOut } = useSession();
  const owner = queueOwner();
  const targetUrl =
    baseUrl ??
    (sessionScope && owner?.profileId === sessionScope.profileId ? owner.baseUrl : undefined);
  const deploymentMismatch = Boolean(
    sessionScope && targetUrl && normaliseDeployment(targetUrl) !== sessionScope.deployment,
  );
  const { profileId, deployment } = sessionScope ?? {};
  // Refreshing the token can recreate the session scope with the same values.
  const scope = useMemo(
    () =>
      !deploymentMismatch && profileId !== undefined && deployment !== undefined
        ? { profileId, deployment }
        : null,
    [deploymentMismatch, profileId, deployment],
  );
  const [loaded, setLoaded] = useState<{
    scope: StaffScope | null;
    data: BarangayListResult["data"];
  } | null>(null);

  useEffect(() => {
    let live = true;
    const generation = currentGeneration();
    const stillCurrent = () => live && isCurrentGeneration(generation);

    void (async () => {
      if (deploymentMismatch) {
        await signOut?.();
        const bundled = await readBarangayList(null);
        if (!live) return;
        setLoaded({ scope: null, data: bundled.data });
        return;
      }

      const local = await readBarangayList(scope, targetUrl);
      if (!stillCurrent()) return;
      setLoaded({ scope, data: local.data });

      // A local read must never extend the app's offline authorization window.
      const fresh = await refreshBarangayList(scope, identity, targetUrl);
      if (fresh && stillCurrent()) setLoaded({ scope, data: fresh.data });
    })();

    return () => {
      live = false;
    };
  }, [deploymentMismatch, identity, scope, signOut, targetUrl]);

  return { data: loaded?.scope === scope ? loaded.data : null };
}
