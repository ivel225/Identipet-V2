import { View } from "react-native";
import { Text } from "./text";
import type { ScanResolution } from "@identipet/domain";
import { Button, useStyles } from "./ui";
import { describeIdentification } from "../field-access-copy";

export { describeIdentification };

/**
 * What the server made of an offline scan once it arrived.
 *
 * The resolution is the server's, already redacted for this account exactly as
 * an online scan would be (owner details only for those entitled to them). It
 * is shown as a late answer — "identified when it reached the office" — and
 * never as a fresh scan: it grants nothing, and says nothing about where the
 * animal is now.
 */

export function IdentifiedLater({
  resolution,
  onOpenPet,
  canRegister = true,
}: {
  resolution: ScanResolution;
  onOpenPet?: (petId: string) => void;
  canRegister?: boolean;
}) {
  const styles = useStyles();
  return (
    <View style={{ gap: 6 }}>
      <Text style={styles.bodyText}>{describeIdentification(resolution, canRegister)}</Text>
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
