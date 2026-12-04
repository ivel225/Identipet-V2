import { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { MONTH_NAMES, type RegistrationSummary, type RegistrationTally } from "@identipet/domain";
import { Text } from "./text";
import { Badge, Card, CardTitle, Hint, List, ListRow } from "./ui";
import { Paged } from "./page-footer";
import { Select } from "./select";
import {
  draftOpenId,
  ownerDrafts,
  petDrafts,
  petsOfOwnerDraft,
  useOutboxSnapshot,
} from "../local-records";
import { useTheme } from "../use-theme";
import type { Theme } from "../theme";

/**
 * The console dashboard's "Registrations" card, on the phone.
 *
 * The same figures from the same `summariseRegistrations`: pets and owners
 * registered each month of one year and each year overall, with archived
 * records in their own columns — counted where they were registered, never
 * dropped and never mixed in with the live ones.
 */

const COLUMNS = ["Pets", "Archived", "Owners", "Archived"] as const;

function cells(t: RegistrationTally): number[] {
  return [t.pets, t.petsArchived, t.owners, t.ownersArchived];
}

type Styles = ReturnType<typeof makeStyles>;

function Row({
  own,
  label,
  values,
  strong = false,
}: {
  own: Styles;
  label: string;
  values: number[];
  strong?: boolean;
}) {
  return (
    <View
      style={[own.row, strong ? own.totalRow : null]}
      accessible
      accessibilityLabel={`${label}: ${values[0]} pets, ${values[1]} archived; ${values[2]} owners, ${values[3]} archived.`}
    >
      <Text style={[own.rowLabel, strong ? own.strong : null]}>{label}</Text>
      {values.map((value, index) => (
        <Text
          key={index}
          style={[
            own.cell,
            strong ? own.strong : null,
            value === 0 || index % 2 === 1 ? own.muted : null,
          ]}
        >
          {value}
        </Text>
      ))}
    </View>
  );
}

export function RegistrationsCard({
  summary,
  offline = false,
  onYear,
  onOpenOwner,
  onOpenPet,
}: {
  summary: RegistrationSummary | undefined;
  offline?: boolean;
  onYear: (year: number) => void;
  onOpenOwner?: (ownerId: string) => void;
  onOpenPet?: (petId: string) => void;
}) {
  const theme = useTheme();
  const own = useMemo(() => makeStyles(theme), [theme.scheme]);
  const outbox = useOutboxSnapshot();
  const waitingDrafts = useMemo(() => {
    const items = outbox?.items ?? [];
    const owners = ownerDrafts(items)
      .filter((d) => !d.entityId)
      .map((d) => {
        const petCount = petsOfOwnerDraft(items, d.localId).length;
        return {
          key: `owner:${d.localId}`,
          kind: "owner" as const,
          id: draftOpenId(d),
          title: d.name,
          meta:
            [
              d.barangayName,
              petCount === 1 ? "1 animal" : petCount > 1 ? `${petCount} animals` : null,
            ]
              .filter(Boolean)
              .join(" · ") || "Household draft",
          edited: Boolean(d.editedAt),
        };
      });
    const pets = petDrafts(items)
      .filter((d) => !d.entityId)
      .map((d) => ({
        key: `pet:${d.localId}`,
        kind: "pet" as const,
        id: draftOpenId(d),
        title: d.name,
        meta:
          [d.species, d.breed, d.ownerName ? `Household: ${d.ownerName}` : null]
            .filter(Boolean)
            .join(" · ") || "Animal draft",
        edited: Boolean(d.editedAt),
      }));
    return [...owners, ...pets];
  }, [outbox?.items]);

  const waitingSection =
    waitingDrafts.length > 0 ? (
      <>
        <Text style={own.subTitle}>Waiting on this phone</Text>
        <Paged rows={waitingDrafts} list="home:waiting-registrations">
          {(rows) => (
            <List>
              {rows.map((d, index) => (
                <ListRow
                  key={d.key}
                  first={index === 0}
                  icon={d.kind === "owner" ? "owners" : "pets"}
                  title={d.title}
                  meta={d.meta}
                  badges={
                    <Badge tone="info" mark="ring">
                      {d.edited ? "Edited, waiting to sync" : "Waiting to sync"}
                    </Badge>
                  }
                  onPress={
                    d.kind === "owner"
                      ? onOpenOwner
                        ? () => onOpenOwner(d.id)
                        : undefined
                      : onOpenPet
                        ? () => onOpenPet(d.id)
                        : undefined
                  }
                />
              ))}
            </List>
          )}
        </Paged>
      </>
    ) : null;

  if (!summary) {
    return (
      <Card>
        <CardTitle>Registrations</CardTitle>
        <Hint>{offline ? "Totals load when there is a signal." : "Loading the figures…"}</Hint>
        {waitingSection}
      </Card>
    );
  }

  const yearTotal = summary.months.reduce(
    (sum, m) => ({
      pets: sum.pets + m.pets,
      petsArchived: sum.petsArchived + m.petsArchived,
      owners: sum.owners + m.owners,
      ownersArchived: sum.ownersArchived + m.ownersArchived,
    }),
    { pets: 0, petsArchived: 0, owners: 0, ownersArchived: 0 },
  );

  return (
    <Card>
      <CardTitle>Registrations in {summary.year}</CardTitle>
      <Select
        label="Year"
        value={String(summary.year)}
        options={summary.years.map((year) => ({ id: String(year), label: String(year) }))}
        onChange={(value) => onYear(Number(value))}
      />
      <Hint>
        Archived to date: {summary.archivedTotals.pets}{" "}
        {summary.archivedTotals.pets === 1 ? "pet" : "pets"} and {summary.archivedTotals.owners}{" "}
        {summary.archivedTotals.owners === 1 ? "owner" : "owners"}, counted in the month they were
        registered.
      </Hint>

      <View style={[own.row, own.headRow]} importantForAccessibility="no-hide-descendants">
        <Text style={own.rowLabel} />
        {COLUMNS.map((column, index) => (
          <Text key={index} style={own.head}>
            {column}
          </Text>
        ))}
      </View>
      {summary.months.map((m) => (
        <Row
          own={own}
          key={m.month}
          label={MONTH_NAMES[m.month - 1]!.slice(0, 3)}
          values={cells(m)}
        />
      ))}
      <Row own={own} label="Total" values={cells(yearTotal)} strong />

      <Text style={own.subTitle}>By year</Text>
      {summary.byYear.length === 0 ? (
        <Hint>Nothing registered yet.</Hint>
      ) : (
        // One row per year since the pilot began, 20 years to a page as on the console.
        <Paged rows={summary.byYear} list="home:registrations-by-year">
          {(years) =>
            years.map((y) => (
              <Row own={own} key={y.year} label={String(y.year)} values={cells(y)} />
            ))
          }
        </Paged>
      )}
      {waitingSection}
    </Card>
  );
}

function makeStyles(t: Theme) {
  return StyleSheet.create({
    row: {
      flexDirection: "row",
      alignItems: "center",
      paddingVertical: 7,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: t.color.border,
    },
    headRow: { marginTop: 10 },
    totalRow: { borderBottomWidth: 0, borderTopWidth: 1, borderTopColor: t.color.borderStrong },
    rowLabel: { flex: 1.1, fontSize: 14, color: t.color.text },
    head: {
      flex: 1,
      fontSize: 11,
      fontWeight: "600",
      color: t.color.textSubtle,
      textAlign: "right",
    },
    cell: {
      flex: 1,
      fontSize: 14,
      color: t.color.text,
      textAlign: "right",
      fontVariant: ["tabular-nums"],
    },
    muted: { color: t.color.textSubtle },
    strong: { fontWeight: "700" },
    subTitle: { marginTop: 16, fontSize: 14, fontWeight: "600", color: t.color.text },
  });
}
