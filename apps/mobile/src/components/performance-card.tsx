import { useEffect, useState } from "react";
import { PERFORMANCE_TEST_ID } from "@identipet/domain";
import { Text } from "./text";
import { Button, Card, CardTitle, Field, Hint, useStyles } from "./ui";
import { loadPerfSettings, queuedPerformanceCount, savePerfSettings } from "../perf";

/**
 * Settings → Performance testing: the console's switch, on the phone.
 *
 * While it is on, every scan on this phone is timed and sent under the test
 * ID, with the outbox. Per phone, so a tester's phone can be on while the
 * others stay off. Results are read on the website, under Reports.
 */
export function PerformanceCard() {
  const styles = useStyles();
  const [enabled, setEnabled] = useState(false);
  const [testId, setTestId] = useState("");
  const [queued, setQueued] = useState(0);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let live = true;
    void loadPerfSettings().then((settings) => {
      if (!live) return;
      setEnabled(settings.enabled);
      setTestId(settings.testId);
    });
    void queuedPerformanceCount().then((count) => live && setQueued(count));
    return () => {
      live = false;
    };
  }, []);

  const validId = PERFORMANCE_TEST_ID.test(testId.trim());

  async function save(next: boolean) {
    if (next && !validId) return;
    await savePerfSettings({ enabled: next, testId });
    setEnabled(next);
    setTestId(testId.trim());
    setSaved(true);
  }

  return (
    <Card>
      <CardTitle>Performance testing</CardTitle>
      <Hint>
        While this is on, every scan on this phone is timed — how long each request to the register
        takes, and how long until the pet&apos;s information is on screen — and sent under the test
        ID below. Nothing about the pet or its owner is recorded.
      </Hint>
      <Field
        label="Test ID"
        value={testId}
        onChangeText={(value) => {
          setTestId(value);
          setSaved(false);
        }}
        placeholder="e.g. T-01"
        autoCapitalize="none"
        hint="Letters, numbers, spaces, dots, dashes and underscores; up to 40."
        error={
          testId.trim() && !validId ? "That test ID has a character it cannot use." : undefined
        }
      />
      {enabled ? (
        <Button label="Turn off" variant="secondary" onPress={() => void save(false)} />
      ) : (
        <Button label="Turn on" onPress={() => void save(true)} disabled={!validId} />
      )}
      <Text style={styles.bodyText} accessibilityLiveRegion="polite">
        {enabled ? `On — scans are recorded under ${testId.trim()}.` : "Off — scans are not timed."}
        {saved ? " Saved." : ""}
        {queued > 0 ? ` ${queued} waiting to be sent.` : ""}
      </Text>
    </Card>
  );
}
