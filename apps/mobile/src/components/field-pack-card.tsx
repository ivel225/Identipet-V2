import { useEffect, useState } from "react";
import { Text } from "./text";
import type { UserRole } from "@identipet/domain";
import { Banner, Button, Card, CardTitle, Hint, useStyles } from "./ui";
import { Select } from "./select";
import { fetchBarangayList, fetchOwners, fetchPets } from "../api";
import { prepareBarangay, type PackResult } from "../field-pack";
import { currentGeneration } from "../scope";
import { useIdentity } from "../use-register";
import { useSession } from "../use-session";
import { MAX_PACK_OWNERS, MAX_PACK_PETS } from "../record-cache";

/**
 * "Prepare for a field visit": save one barangay's households and animals.
 *
 * Shown on the Owners list while online. See field-pack.ts for the scope,
 * bounds and refresh rules; this card only chooses the barangay and reports.
 */
export function FieldPackCard({
  baseUrl,
  role,
  onPrepared,
}: {
  baseUrl: string;
  role: UserRole;
  onPrepared: () => void;
}) {
  const styles = useStyles();
  const identity = useIdentity(baseUrl, role);
  const { scope } = useSession();
  const [barangays, setBarangays] = useState<{ id: string; label: string }[]>([]);
  const [choice, setChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<PackResult | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      const list = await fetchBarangayList(await identity());
      if (live && list.kind === "ok") {
        setBarangays(list.data.rows.map((row) => ({ id: row.id, label: row.name })));
      }
    })();
    return () => {
      live = false;
    };
  }, [identity]);

  if (!scope) return null;

  async function prepare() {
    const chosen = barangays.find((b) => b.id === choice);
    if (!chosen || !scope || busy) return;
    setBusy(true);
    setResult(null);
    try {
      const generation = currentGeneration();
      const outcome = await prepareBarangay(
        scope,
        { id: chosen.id, name: chosen.label },
        {
          owners: async (page) => fetchOwners({ barangay: chosen.id, page }, await identity()),
          pets: async (page) => fetchPets({ barangay: chosen.id, page }, await identity()),
        },
        generation,
      );
      setResult(outcome);
      if (outcome.kind === "prepared") onPrepared();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardTitle>Prepare for a field visit</CardTitle>
      <Hint>
        Save one barangay&apos;s households and animals on this phone, encrypted, for up to seven
        days — names, barangay, animal details and vaccination standing only. No phone numbers,
        addresses or locations. At most {MAX_PACK_OWNERS} households and {MAX_PACK_PETS} animals.
      </Hint>
      <Select
        label="Barangay"
        value={choice}
        options={[{ id: "", label: "Choose a barangay" }, ...barangays]}
        onChange={setChoice}
      />
      <Button
        label="Save for offline use"
        onPress={() => void prepare()}
        busy={busy}
        disabled={!choice}
      />
      {result?.kind === "prepared" ? (
        <Banner tone={result.complete ? "ok" : "warn"} title="Saved on this phone">
          <Text style={styles.bodyText}>
            {`${result.owners} households and ${result.pets} animals saved.`}
            {result.complete
              ? ""
              : ` This barangay has ${result.totalOwners} households and ${result.totalPets} animals; only part of it fits on the phone.`}
          </Text>
        </Banner>
      ) : result && result.kind !== "superseded" ? (
        <Banner tone={result.kind === "offline" ? "warn" : "bad"} title="Nothing was saved">
          <Text style={styles.bodyText}>{result.message}</Text>
        </Banner>
      ) : null}
    </Card>
  );
}
