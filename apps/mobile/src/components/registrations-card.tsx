import { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { MONTH_NAMES, type RegistrationSummary, type RegistrationTally } from "@identipet/domain";
import { Text } from "./text";
import { Card, CardTitle, Hint } from "./ui";
import { Select } from "./select";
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
  onYear,
}: {
  summary: RegistrationSummary | undefined;
  onYear: (year: number) => void;
}) {
  const theme = useTheme();
  const own = useMemo(() => makeStyles(theme), [theme.scheme]);

  if (!summary) {
    return (
      <Card>
        <CardTitle>Registrations</CardTitle>
        <Hint>Loading the figures…</Hint>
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
        summary.byYear.map((y) => (
          <Row own={own} key={y.year} label={String(y.year)} values={cells(y)} />
        ))
      )}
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
