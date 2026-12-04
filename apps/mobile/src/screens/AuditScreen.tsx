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
import { PageFooter } from "../components/page-footer";
import { useListView } from "../use-list-view";
import { serverPageOf } from "../server-page";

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
  /*
    One page of audit entries and one of scans, 20 rows each, asked of the
    server. An older server sends its last 100 and 50 whole; the phone cuts
    those. Hooks before the early returns.
  */
  const eventsView = useListView("audit:events", "");
  const scansView = useListView("audit:scans", "");
  const log = useBrowse(
    async () =>
      fetchAudit(await identity(), { eventsPage: eventsView.page, scansPage: scansView.page }),
    [identity, eventsView.page, scansView.page],
  );
  const eventPage = {
    ...serverPageOf(log.data?.events ?? [], log.data?.pagination?.events, eventsView.page),
    setPage: eventsView.setPage,
  };
  const scanPage = {
    ...serverPageOf(log.data?.scans ?? [], log.data?.pagination?.scans, scansView.page),
    setPage: scansView.setPage,
  };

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
        <SectionLabel>Audit trail · {eventPage.total}</SectionLabel>
        {events.length === 0 ? (
          <Card>
            <Hint>Nothing has been recorded yet.</Hint>
          </Card>
        ) : (
          eventPage.rows.map((event) => (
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
        <PageFooter
          page={eventPage.page}
          pageCount={eventPage.pageCount}
          total={eventPage.total}
          shown={eventPage.rows.length}
          onPage={eventPage.setPage}
        />
      </View>

      <View style={{ gap: 8 }}>
        <SectionLabel>Scan history · {scanPage.total}</SectionLabel>
        <Card>
          {scans.length === 0 ? (
            <Hint>No scans recorded yet.</Hint>
          ) : (
            scanPage.rows.map((scan) => (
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
        <PageFooter
          page={scanPage.page}
          pageCount={scanPage.pageCount}
          total={scanPage.total}
          shown={scanPage.rows.length}
          onPage={scanPage.setPage}
        />
      </View>
    </View>
  );
}
