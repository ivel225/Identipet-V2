import { View } from "react-native";
import { Text } from "./text";
import type { ScanResolution } from "@identipet/domain";
import { Button, useStyles } from "./ui";

/**
 * What the server made of an offline scan once it arrived.
 *
 * The resolution is the server's, already redacted for this account exactly as
 * an online scan would be (owner details only for those entitled to them). It
 * is shown as a late answer — "identified when it reached the office" — and
 * never as a fresh scan: it grants nothing, and says nothing about where the
 * animal is now.
 */
export function describeIdentification(resolution: ScanResolution): string {
  switch (resolution.result) {
    case "known":
      return `Identified when it reached the office: ${resolution.pet.name}${
        resolution.pet.breed ? ` (${resolution.pet.breed})` : ""
      }.`;
    case "unknown":
      return "Checked when it reached the office: this tag is not registered in IdentiPet.";
    case "inactive":
      return "Checked when it reached the office: this tag is no longer active.";
    case "unassigned":
      return "Checked when it reached the office: this tag is in storage, not on an animal.";
    case "unauthorized":
      return "Checked when it reached the office: this account may not identify tags.";
    default:
      return "Checked when it reached the office: the tag could not be identified.";
  }
}

export function IdentifiedLater({
  resolution,
  onOpenPet,
}: {
  resolution: ScanResolution;
  onOpenPet?: (petId: string) => void;
}) {
  const styles = useStyles();
  return (
    <View style={{ gap: 6 }}>
      <Text style={styles.bodyText}>{describeIdentification(resolution)}</Text>
      {resolution.result === "known" && onOpenPet ? (
        <Button
          label={`Open ${resolution.pet.name}`}
          variant="secondary"
          onPress={() => onOpenPet(resolution.pet.petId)}
        />
      ) : null}
    </View>
  );
}
