import { useEffect, useState } from "react";
import { PERFORMANCE_TEST_ID } from "@identipet/domain";
import { Text } from "./text";
import { Button, Card, CardTitle, Field, Hint, useStyles } from "./ui";
import { loadPerfSettings, queuedPerformanceCount, savePerfSettings } from "../perf";

/**
 * Settings → Scan performance: the console's optional test-run label.
 *
 * Every scan is timed automatically; nothing here switches that on or off.
 * A label only groups this phone's scans as one formal test run, so the
 * website's Reports page can show that run on its own.
 */
export function PerformanceCard() {
  const styles = useStyles();
  const [stored, setStored] = useState("");
  const [label, setLabel] = useState("");
  const [queued, setQueued] = useState(0);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let live = true;
    void loadPerfSettings().then((settings) => {
      if (!live) return;
      setStored(settings.label);
      setLabel(settings.label);
    });
    void queuedPerformanceCount().then((count) => live && setQueued(count));
    return () => {
      live = false;
    };
  }, []);

  const trimmed = label.trim();
  const valid = PERFORMANCE_TEST_ID.test(trimmed);

  async function save(next: string) {
    await savePerfSettings({ label: next });
    setStored(next.trim());
    setLabel(next.trim());
    setSaved(true);
  }

  return (
    <Card>
      <CardTitle>Scan performance</CardTitle>
      <Hint>
        Every scan is timed automatically, and the results are on the website&apos;s Reports page.
        Nothing about the pet, its owner or you is recorded. To group this phone&apos;s scans as one
        formal test run, give them a label; clear it when the run is over.
      </Hint>
      <Field
        label="Test run label (optional)"
        value={label}
        onChangeText={(value) => {
          setLabel(value);
          setSaved(false);
        }}
        placeholder="e.g. T-01"
        autoCapitalize="none"
        hint="Letters, numbers, spaces, dots, dashes and underscores; up to 40."
        error={trimmed && !valid ? "That label has a character it cannot use." : undefined}
      />
      <Button label="Use label" onPress={() => void save(trimmed)} disabled={!valid} />
      {stored ? (
        <Button label="Clear label" variant="secondary" onPress={() => void save("")} />
      ) : null}
      <Text style={styles.bodyText} accessibilityLiveRegion="polite">
        {stored ? `Scans here are labelled ${stored}.` : "Scans here are measured without a label."}
        {saved ? " Saved." : ""}
        {queued > 0 ? ` ${queued} waiting to be sent.` : ""}
      </Text>
    </Card>
  );
}
