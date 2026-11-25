import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * One title per page.
 *
 * The frame around every account-menu page prints the way back and a title.
 * Pages that also open with their own `PageHeader` showed the title twice, one
 * under the other (Archive, Tag storage, Search… found on a phone). The frame
 * now skips its title for the pages listed in `OWN_HEADER`; this keeps that
 * list honest as pages are added or changed.
 */
const root = join(__dirname, "..");
const app = readFileSync(join(root, "App.tsx"), "utf8");

const ownHeader = new Set(
  [...(app.match(/const OWN_HEADER[\s\S]*?\]\);/)?.[0] ?? "").matchAll(/"(\w+)"/g)].map(
    (m) => m[1],
  ),
);

const overlayScreens = [
  ...app.matchAll(/overlay === "(\w+)" && record === null[^?]*\?\s*\(?\s*<(\w+)/g),
].map((m) => ({ overlay: m[1]!, screen: m[2]! }));

describe("account-menu page titles", () => {
  it("finds the overlays and the frame's list", () => {
    expect(overlayScreens.length).toBeGreaterThanOrEqual(12);
    expect(ownHeader.size).toBeGreaterThan(0);
  });

  it.each(overlayScreens.map((o) => [o.overlay, o.screen]))(
    "%s (%s) shows its title exactly once",
    (overlay, screen) => {
      const file = join(root, "src", "screens", `${screen}.tsx`);
      const pageHasHeader = existsSync(file) && readFileSync(file, "utf8").includes("<PageHeader");
      expect(ownHeader.has(overlay)).toBe(pageHasHeader);
    },
  );

  it("the queue's list is not titled like the page it sits on", () => {
    const queue = readFileSync(join(root, "src", "screens", "QueueScreen.tsx"), "utf8");
    expect(queue).not.toContain("<CardTitle>Queue</CardTitle>");
  });
});
