import { View } from "react-native";
import { Text } from "./text";
import type { DeviceVaccination } from "@identipet/domain";
import { Button, Card, CardTitle, Hint, useStyles } from "./ui";

/**
 * One vaccination, in full — what "View" opens on a pet's record.
 *
 * The list shows a line per shot; this shows every field the record holds, so
 * nobody has to open a correction form just to read the dose or the batch.
 * Correcting is offered from here, to those who may, and only on a record that
 * still stands: a superseded one is history and is shown read-only with when
 * it was replaced.
 */
export function VaccinationDetail({
  shot,
  canCorrect,
  onCorrect,
  onClose,
}: {
  shot: DeviceVaccination;
  canCorrect: boolean;
  onCorrect: () => void;
  onClose: () => void;
}) {
  const styles = useStyles();
  const superseded = shot.archivedAt !== null;
  const rows: [string, string | null][] = [
    ["Date given", shot.dateAdministered],
    ["Next due", shot.nextDueDate],
    ["Dose", shot.dose],
    ["Manufacturer", shot.manufacturer],
    ["Batch / lot", shot.batchLot],
    ["Administered by", shot.administeredBy],
    ["Facility", shot.facility],
    ["Notes", shot.notes],
  ];

  return (
    <Card>
      <CardTitle>{shot.vaccineName}</CardTitle>
      {superseded ? (
        <Hint>
          {`Corrected on ${shot.archivedAt!.slice(0, 10)}: this record was replaced and is kept as history.`}
        </Hint>
      ) : null}
      <View style={{ gap: 6 }}>
        {rows.map(([label, value]) => (
          <View key={label}>
            <Text style={styles.label}>{label}</Text>
            <Text style={styles.bodyText}>{value && value.trim() ? value : "—"}</Text>
          </View>
        ))}
      </View>
      {canCorrect && !superseded ? (
        <Button label="Correct this record" variant="secondary" onPress={onCorrect} />
      ) : null}
      <Button label="Close" variant="secondary" onPress={onClose} />
    </Card>
  );
}
