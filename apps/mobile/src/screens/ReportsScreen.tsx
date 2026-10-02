import { useState } from "react";
import { View } from "react-native";
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { Text } from "../components/text";
import { REPORT_KINDS, type UserRole } from "@identipet/domain";
import { Banner, Button, Card, CardTitle, Hint, PageHeader, useStyles } from "../components/ui";
import { downloadReport } from "../api";
import { useIdentity } from "../use-register";
import { useSession } from "../use-session";
import { sessionCan } from "../auth";

/**
 * Reports: the console's CSV extracts, on the phone.
 *
 * The same three reports, named and described by @identipet/domain so the two
 * apps offer the same thing in the same words, from the same export route —
 * which records every export in the audit log, whichever app asked.
 *
 * A browser saves the file; a phone hands it to the share sheet, so it can go
 * to Drive, email or the Files app. The file is written to the app's cache and
 * nowhere else, and the coordinate warning is the console's, word for word:
 * an owner register with exact points is as sensitive as the register itself.
 */
export function ReportsScreen({ baseUrl, role }: { baseUrl: string; role: UserRole }) {
  const styles = useStyles();
  const identity = useIdentity(baseUrl, role);
  const { session } = useSession();
  const includesCoordinates = sessionCan(session, "view_exact_location");
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  async function exportReport(kind: string) {
    if (busy) return;
    setBusy(kind);
    setNote(null);
    try {
      const result = await downloadReport(kind, await identity());
      if (result.kind !== "ok") {
        setNote({ ok: false, text: result.message });
        return;
      }

      const file = new File(Paths.cache, result.filename);
      if (file.exists) file.delete();
      file.create();
      file.write(result.csv);

      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(file.uri, {
          mimeType: "text/csv",
          dialogTitle: result.filename,
          UTI: "public.comma-separated-values-text",
        });
        setNote({ ok: true, text: `${result.filename} is ready. The export was recorded.` });
      } else {
        setNote({ ok: false, text: "This phone cannot share files." });
      }
    } catch {
      setNote({ ok: false, text: "The file could not be saved on this phone." });
    } finally {
      setBusy(null);
    }
  }

  return (
    <View style={{ gap: 12 }}>
      <PageHeader title="Reports">
        CSV extracts for the pilot review. Every export is recorded in the audit log.
      </PageHeader>

      <Banner
        tone={includesCoordinates ? "warn" : "info"}
        title={
          includesCoordinates
            ? "These exports include exact household coordinates"
            : "Coordinates are restricted in your exports"
        }
      >
        <Text style={styles.bodyText}>
          {includesCoordinates
            ? "You hold the exact-location permission, so the owner register will contain precise points. Treat the downloaded file as you would the register itself."
            : "Coordinate columns will read restricted in your exports — you do not hold the exact-location permission. Every other column is included."}
        </Text>
      </Banner>

      {note ? (
        <Banner tone={note.ok ? "ok" : "bad"} title={note.ok ? "Exported" : "Not exported"}>
          <Text style={styles.bodyText}>{note.text}</Text>
        </Banner>
      ) : null}

      {REPORT_KINDS.map((report) => (
        <Card key={report.kind}>
          <CardTitle>{report.name}</CardTitle>
          <Hint>{report.description}</Hint>
          <Button
            label="Download CSV"
            variant="secondary"
            onPress={() => void exportReport(report.kind)}
            busy={busy === report.kind}
            disabled={busy !== null && busy !== report.kind}
          />
        </Card>
      ))}
    </View>
  );
}
