import { StyleSheet, View } from "react-native";
import { Text } from "../components/text";
import {
  ROLE_LABELS,
  SCAN_RESULT_LABELS,
  SCAN_RESULT_TONES,
  pilotTimestampOf,
  type UserRole,
} from "@identipet/domain";
import { greetingName } from "../greeting-name";
import {
  Badge,
  Banner,
  Button,
  Card,
  CardTitle,
  Hint,
  List,
  ListRow,
  useStyles,
} from "../components/ui";
import { fetchSummary } from "../api";
import { Icon, type Glyph } from "../components/icons";
import { Sparkline } from "../components/sparkline";
import { RegistrationsCard } from "../components/registrations-card";
import { useBrowse, useIdentity } from "../use-register";
import { useSession } from "../use-session";
import { viewerCan } from "../auth";
import { useTheme } from "../use-theme";
import type { Theme } from "../theme";
import { useMemo, useState } from "react";

/** Everywhere a quick action can send you. The shell decides how. */
export type Destination =
  "scan" | "pets" | "owners" | "map" | "search" | "capture" | "due" | "queue" | "settings";

/**
 * Where the field app opens, and the counterpart of the web dashboard.
 *
 * It answers the same two questions that page does — what is in the register,
 * and what needs attention — and then gets out of the way, because the work
 * this app exists for is done on the other four tabs.
 *
 * The numbers are read, never computed here. `/api/summary` returns what the
 * dashboard itself renders, so the two cannot disagree about how many animals
 * the pilot holds.
 */
export function HomeScreen({
  baseUrl,
  role,
  onGo,
  onOpenOwner,
  onOpenPet,
}: {
  baseUrl: string;
  role: UserRole;
  onGo: (destination: Destination) => void;
  onOpenOwner?: (ownerId: string) => void;
  onOpenPet?: (petId: string) => void;
}) {
  const theme = useTheme();
  const styles = useStyles();
  const own = useMemo(() => makeHomeStyles(theme), [theme.scheme]);

  const { session } = useSession();
  const canViewMap = viewerCan(session, role, "view_aggregate_map");
  const canRegister = viewerCan(session, role, "register_records");
  const identity = useIdentity(baseUrl, role);

  // The registrations card's year; undefined is "this year", decided by the server.
  const [year, setYear] = useState<number | undefined>(undefined);
  const summary = useBrowse(async () => fetchSummary(await identity(), year), [identity, year]);

  /*
    The first name only, matching the web's greeting. A form addressed to
    "Good day, Ana Marie Dela Cruz" reads as a mail merge; the register knows
    the full name and the greeting does not need it.
  */
  const firstName = session ? greetingName(session.displayName) : "";

  return (
    <View style={{ gap: 16 }}>
      <View>
        <Text style={own.greeting}>{firstName ? `Good day, ${firstName}` : "IdentiPet Field"}</Text>
        {/*
          The console says "<Role> console" under the greeting, so this does
          too — and it is not decoration: the role decides what the next four
          tabs will let this person do, and naming it is cheaper than finding
          out by being refused.
        */}
        <Text style={own.greetingSub}>
          {session
            ? `${ROLE_LABELS[session.role]} console`
            : "Working on fixture data, with no account signed in."}
        </Text>
      </View>

      {summary.problem ? (
        <Banner
          tone={summary.problem.kind === "offline" ? "warn" : "bad"}
          title={summary.problem.kind === "offline" ? "No connection" : "Refused"}
        >
          <Text style={styles.bodyText}>
            {summary.problem.message}
            {summary.problem.kind === "offline"
              ? canRegister
                ? " Captures you make now are queued and sent when the signal returns."
                : " Scans you record now are queued and sent when the signal returns."
              : ""}
          </Text>
        </Banner>
      ) : null}

      {/*
        The console's one big blue button, and this app's too.

        Scanning is the thing a field officer does most and the thing they do
        while holding an animal, so it gets a full-width target rather than a
        row in a list among four others. It is still listed below as well —
        the list is the map of the app, and a destination missing from it
        reads as a destination that does not exist.
      */}
      <Button label="Scan a tag" icon="nfc" onPress={() => onGo("scan")} />

      {/*
        A two-column grid of the register's own numbers, as the dashboard shows
        them. "Awaiting check" went with the review step it counted: every
        record is verified on save, so it could only ever read zero.
      */}
      <View style={own.grid}>
        <Tile label="Owners" icon="owners" value={summary.data?.owners} />
        <Tile label="Pets" icon="pets" value={summary.data?.pets} />
        <Tile label="Active tags" icon="tags" value={summary.data?.activeTags} />
      </View>

      <Card>
        <CardTitle>Scans today</CardTitle>
        <View style={own.scanRow}>
          <Text style={own.bigNumber}>{summary.data?.scansToday ?? "—"}</Text>
          {/*
            The week behind the number, drawn as the console draws it. The
            seven values are also stated in the hint below, because this is an
            SVG with no text in it — a screen reader finds nothing here at all.
          */}
          <View style={own.spark}>
            <Sparkline values={summary.data?.scansThisWeek ?? []} />
          </View>
        </View>
      </Card>

      {/*
        The console dashboard's "Recent scans": the same five rows, the same
        result words (from @identipet/domain), when, and whether the scan was
        queued offline. No animal and no person, for any role — as there.
      */}
      <Card>
        <CardTitle>Recent scans</CardTitle>
        {(summary.data?.recentScans ?? []).length === 0 ? (
          <Hint>No scans recorded yet.</Hint>
        ) : (
          (summary.data?.recentScans ?? []).map((scan) => (
            <View key={scan.id} style={own.scanLine}>
              <Badge tone={SCAN_RESULT_TONES[scan.result]} mark="dot">
                {SCAN_RESULT_LABELS[scan.result]}
              </Badge>
              <Text style={styles.bodyText}>
                {pilotTimestampOf(scan.occurredAt) ?? scan.occurredAt}
              </Text>
              {scan.source === "offline_queued" ? (
                <Badge tone="info" mark="ring">
                  Queued offline
                </Badge>
              ) : null}
            </View>
          ))
        )}
      </Card>

      <RegistrationsCard
        summary={summary.data?.registrations}
        offline={summary.problem?.kind === "offline"}
        onYear={setYear}
        onOpenOwner={onOpenOwner}
        onOpenPet={onOpenPet}
      />

      {/*
        The console's own quick actions, in its order, plus the two this app
        has that a browser does not. `Household map` is gated on the same
        capability the console gates it with — and the server checks again.
      */}
      <List title="Quick actions">
        <ListRow
          first
          icon="nfc"
          title="Identify a pet by collar tag"
          meta="Tap a tag, or type its code"
          onPress={() => onGo("scan")}
        />
        <ListRow
          icon="pets"
          title="Registered pets"
          meta="The animals in the pilot area"
          onPress={() => onGo("pets")}
        />
        <ListRow
          icon="owners"
          title="Owners & households"
          meta="The households in the pilot area"
          onPress={() => onGo("owners")}
        />
        {canViewMap ? (
          <ListRow
            icon="map"
            title="Household map"
            meta="Where registered households are"
            onPress={() => onGo("map")}
          />
        ) : null}
        <ListRow
          icon="search"
          title="Search"
          meta="Owners and pets at once"
          onPress={() => onGo("search")}
        />
        <ListRow
          icon="clock"
          title="Vaccinations due"
          meta="Overdue first, then due within 30 days"
          onPress={() => onGo("due")}
        />
        {canRegister ? (
          <ListRow
            icon="owners"
            title="Register owner"
            meta="Works offline — queued until there is a signal"
            onPress={() => onGo("capture")}
          />
        ) : null}
        <ListRow
          icon="clock"
          title="Review the queue"
          meta="What this device has not yet sent"
          onPress={() => onGo("queue")}
        />
      </List>

      {/*
        The console prints this for field personnel and so does this. It is the
        one place the capability matrix is explained in words rather than
        discovered by being refused.
      */}
      {(session?.role ?? role) === "field_personnel" ? (
        <Hint>
          As Field Personnel you can scan tags, view registered owners and pets, inspect vaccination
          status, and view exact household locations and directions. Ask Veterinary Staff to
          register new owners or pets.
        </Hint>
      ) : null}
    </View>
  );
}

function Tile({
  label,
  icon,
  value,
  tone,
}: {
  label: string;
  icon: Glyph;
  value?: number;
  tone?: "warning";
}) {
  const theme = useTheme();
  const styles = useStyles();
  const own = useMemo(() => makeHomeStyles(theme), [theme.scheme]);

  return (
    <View style={[own.tile, tone === "warning" && own.tileWarning]}>
      {/*
        Label left, glyph right, as the console's dashboard tiles are laid
        out. The glyph is what makes four numbers in a grid scannable without
        reading any of the labels.
      */}
      <View style={own.tileHead}>
        <Text
          style={[
            styles.sectionLabel,
            { flex: 1 },
            tone === "warning" ? { color: theme.color.warning } : null,
          ]}
        >
          {label}
        </Text>
        <Icon
          name={icon}
          size={18}
          color={tone === "warning" ? theme.color.warning : theme.color.textSubtle}
        />
      </View>
      {/*
        An em dash while the number is unknown, not a zero. "0 owners" is a
        statement about the register; the register has not answered yet.
      */}
      <Text style={[own.tileValue, tone === "warning" && { color: theme.color.warning }]}>
        {value ?? "—"}
      </Text>
    </View>
  );
}

function makeHomeStyles(theme: Theme) {
  return StyleSheet.create({
    greeting: { fontSize: 26, fontWeight: "700", color: theme.color.text },
    greetingSub: { fontSize: 14, color: theme.color.textMuted, marginTop: 2 },

    grid: { flexDirection: "row", flexWrap: "wrap", gap: theme.space(3) },
    scanLine: {
      flexDirection: "row",
      flexWrap: "wrap",
      alignItems: "center",
      gap: theme.space(2),
      marginTop: theme.space(2),
    },
    tile: {
      // Two per row, with the gap taken out of each half.
      flexBasis: "47%",
      flexGrow: 1,
      gap: 6,
      backgroundColor: theme.color.surfaceRaised,
      borderColor: theme.color.border,
      borderWidth: 1,
      borderRadius: theme.radius.xl,
      padding: theme.space(4),
    },
    tileHead: { flexDirection: "row", alignItems: "center", gap: theme.space(2) },
    tileWarning: { backgroundColor: theme.color.warningSoft, borderColor: theme.color.warning },
    tileValue: { fontSize: 30, fontWeight: "700", color: theme.color.text },

    bigNumber: { fontSize: 30, fontWeight: "700", color: theme.color.text, marginTop: 4 },
    scanRow: { flexDirection: "row", alignItems: "flex-end", gap: theme.space(4) },
    spark: { flex: 1, paddingBottom: 4 },
  });
}
