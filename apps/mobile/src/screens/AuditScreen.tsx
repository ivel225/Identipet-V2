import { View } from "react-native";
import { Text } from "../components/text";
import {
  AUDIT_ACTION_LABELS,
  NOTABLE_AUDIT_ACTIONS,
  ROLE_LABELS,
  SCAN_RESULT_LABELS,
  SCAN_RESULT_TONES,
  pilotTimestampOf,
  type UserRole,
} from "@identipet/domain";
import {
  Badge,
  Banner,
  Card,
  EmptyState,
  Hint,
  PageHeader,
  SectionLabel,
  useStyles,
} from "../components/ui";
import { fetchAudit } from "../api";
import { useBrowse, useIdentity } from "../use-register";

/**
 * The Scan & audit log, on the phone.
 *
 * The console's /audit page, from the same two reads in the same sizes — the
 * last hundred audit entries and the last fifty scans — in the same words,
 * which now come from @identipet/domain for both apps. Read-only, and
 * `view_audit_log` only; the server refuses anybody else.
 *
 * Corrections, revocations, exports and permission changes are marked, as on
 * the console: they are the entries somebody reviewing an incident looks for.
 */
export function AuditScreen({ baseUrl, role }: { baseUrl: string; role: UserRole }) {
  const styles = useStyles();
  const identity = useIdentity(baseUrl, role);
  const log = useBrowse(async () => fetchAudit(await identity()), [identity]);

  if (log.problem && !log.data) {
    return (
      <Banner
        tone={log.problem.kind === "offline" ? "warn" : "bad"}
        title={log.problem.kind === "offline" ? "No connection" : "Not available to you"}
      >
        <Text style={styles.bodyText}>
          {log.problem.kind === "offline"
            ? "The audit log lives on the server. It will load when there is a signal."
            : log.problem.message}
        </Text>
      </Banner>
    );
  }

  if (!log.data) return <EmptyState title="Loading the audit log…" />;

  const { events, scans } = log.data;

  return (
    <View style={{ gap: 16 }}>
      <PageHeader title="Scan & audit log">
        Who changed what, and every collar scanned, most recent first.
      </PageHeader>

      <View style={{ gap: 8 }}>
        <SectionLabel>Audit trail · {events.length}</SectionLabel>
        {events.length === 0 ? (
          <Card>
            <Hint>Nothing has been recorded yet.</Hint>
          </Card>
        ) : (
          events.map((event) => (
            <Card key={event.id}>
              <View
                style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}
              >
                <Badge
                  tone={NOTABLE_AUDIT_ACTIONS.has(event.action) ? "warning" : "neutral"}
                  mark="dot"
                >
                  {AUDIT_ACTION_LABELS[event.action] ?? event.action}
                </Badge>
                <Text style={styles.listRowTitle}>{event.actorName ?? "Unknown"}</Text>
                {event.actorRole ? <Hint>{ROLE_LABELS[event.actorRole]}</Hint> : null}
              </View>
              <Hint>{pilotTimestampOf(event.occurredAt) ?? event.occurredAt}</Hint>
              {event.reason ? <Text style={styles.bodyText}>Reason: {event.reason}</Text> : null}
              {event.changes.map((change, index) => (
                <Text key={`${change.field}-${index}`} style={styles.bodyText}>
                  {change.field}: {change.before ?? "—"} → {change.after ?? "—"}
                </Text>
              ))}
            </Card>
          ))
        )}
      </View>

      <View style={{ gap: 8 }}>
        <SectionLabel>Scan history · {scans.length}</SectionLabel>
        <Card>
          {scans.length === 0 ? (
            <Hint>No scans recorded yet.</Hint>
          ) : (
            scans.map((scan) => (
              <View
                key={scan.id}
                style={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: 8,
                  marginTop: 8,
                }}
              >
                <Badge tone={SCAN_RESULT_TONES[scan.result]} mark="dot">
                  {SCAN_RESULT_LABELS[scan.result]}
                </Badge>
                <Text style={styles.bodyText}>
                  {pilotTimestampOf(scan.occurredAt) ?? scan.occurredAt}
                </Text>
                <Hint>{scan.source === "offline_queued" ? "Queued offline" : "Online"}</Hint>
              </View>
            ))
          )}
        </Card>
      </View>
    </View>
  );
}
