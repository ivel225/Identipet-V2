import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The map page's two silent failure modes.
 *
 * `MapScreen` holds an HTML document as a template literal and hands it to a
 * WebView. Nothing type-checks it, nothing lints it, and both of the mistakes
 * below produce the SAME symptom — a blank rectangle where the map should be,
 * with an error visible only in a console nobody has attached to the phone.
 *
 * Both were shipped. They are checked here because the map's own behaviour
 * cannot be: it needs a WebView, which `react-native-web` does not have, so no
 * test in this suite can render it.
 *
 * ## 1. A script tag asking for a build that does not exist
 *
 * MapLibre 6 is ESM-only. `dist/maplibre-gl.js` — the UMD bundle every example
 * on the internet loads — returns 404, and a `<script src>` that 404s is not an
 * error the page can see: `maplibregl` is simply never defined.
 *
 * ## 2. A backtick inside the template literal
 *
 * The document IS a template literal, so one backtick in a comment ends the
 * HTML early. That one at least fails loudly, but two hundred lines from the
 * character responsible, which is its own kind of expensive.
 */

const source = readFileSync(join(__dirname, "..", "src", "screens", "MapScreen.tsx"), "utf8");

function embeddedPage(): string {
  const opening = "return `";
  const start = source.indexOf(opening + "<!doctype html>");
  expect(start, "the page literal has moved or been renamed").toBeGreaterThan(-1);

  const end = source.indexOf("</html>`;", start);
  expect(end, "the page literal is not closed as expected").toBeGreaterThan(start);

  // From AFTER the opening backtick, so the literal's own delimiter is not
  // counted by the backtick rule below.
  return source.slice(start + opening.length, end);
}

describe("the map page handed to the WebView", () => {
  it("imports MapLibre as a module rather than asking for the UMD build", () => {
    const page = embeddedPage();

    expect(page).toContain("maplibre-gl.mjs");
    expect(page).toContain('<script type="module">');

    /*
      The 404 that produced a blank map. Asserted as an absence, because the
      presence of the right import does not stop somebody adding the tag back
      alongside it — which is precisely how the mistake gets made, by copying a
      working example written for version 5.
    */
    expect(page).not.toMatch(/<script\s+src=[^>]*maplibre-gl\.js/);
  });

  it("names the library's exports rather than a global", () => {
    // 6 removed the default export; `maplibregl.Map` is a v5 idiom that would
    // throw here even once the module loads.
    expect(embeddedPage()).not.toContain("maplibregl.");
  });

  it("carries no backtick, which would end the literal early", () => {
    expect(embeddedPage()).not.toContain("`" + "");
  });

  it("tells the app when the library cannot be fetched at all", () => {
    /*
      Offline, or with the CDN unreachable, the import rejects. Without this
      the screen shows the same empty frame as a working map with no
      households in view — and those two states want completely different
      responses from whoever is holding the phone.
    */
    expect(embeddedPage()).toContain('type: "failed"');
    expect(source).toContain('message.type === "failed"');
  });

  it("asks React Native for data rather than fetching with a credential of its own", () => {
    const page = embeddedPage();

    /*
      The WebView renders third-party map tiles. It is handed no token, and it
      must not acquire the habit of calling the register itself — the bounds go
      out, GeoJSON comes back, and the session stays on the native side.
    */
    expect(page).not.toContain("Authorization");
    expect(page).not.toContain("/api/");
    expect(page).toContain('type: "bounds"');
  });
});

type Listener = (event: { data: string }) => void;

async function bootEmbeddedMap(sampleFeature: {
  properties: Record<string, unknown>;
  geometry: { coordinates: [number, number] };
}) {
  const page = embeddedPage();
  const scriptStart = page.indexOf('<script type="module">');
  const scriptEnd = page.indexOf("</script>", scriptStart);
  const rawScript = page.slice(scriptStart + '<script type="module">'.length, scriptEnd);

  const runnable = rawScript
    .replace('await import("${assets}/maplibre-gl.mjs")', "mockLib")
    .replaceAll("${assets}", "https://example.test")
    .replaceAll("${PIN_ZOOM}", "14")
    .replaceAll("${fade0}", "13")
    .replaceAll("${FADE}", "1")
    .replaceAll("${JSON.stringify(STYLE_URL)}", '"https://example.test/style.json"')
    .replaceAll("${JSON.stringify(CENTER)}", "[124.64, 8.48]")
    .replaceAll("${ZOOM}", "12")
    .replaceAll("${JSON.stringify(CITY_BOUNDS)}", "[[124.5, 8.3], [124.8, 8.6]]");

  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const onceListeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const layers = new Map<string, { visibility: string }>();
  const visibilityAtJumpTo: Array<string | undefined> = [];
  const popups: Array<{ removed: boolean }> = [];
  let messageHandler: Listener | null = null;

  class FakePopup {
    removed = false;
    setLngLat() {
      return this;
    }
    setDOMContent() {
      return this;
    }
    addTo() {
      popups.push(this);
      return this;
    }
    remove() {
      this.removed = true;
    }
  }

  class FakeMap {
    addControl() {}
    addSource() {}
    getSource() {
      return { setData() {} };
    }
    addLayer(def: { id: string }) {
      layers.set(def.id, { visibility: "visible" });
    }
    getLayer(id: string) {
      return layers.get(id);
    }
    setLayoutProperty(id: string, prop: string, value: string) {
      if (prop === "visibility") {
        const layer = layers.get(id);
        if (layer) layer.visibility = value;
      }
    }
    getZoom() {
      return 17;
    }
    getBounds() {
      return {
        getWest: () => 124.5,
        getSouth: () => 8.3,
        getEast: () => 124.8,
        getNorth: () => 8.6,
      };
    }
    on(event: string, second: unknown, third?: unknown) {
      const key = typeof second === "string" ? event + ":" + second : event;
      const fn = (typeof second === "string" ? third : second) as (...args: unknown[]) => void;
      const list = listeners.get(key) ?? [];
      list.push(fn);
      listeners.set(key, list);
    }
    once(event: string, fn: (...args: unknown[]) => void) {
      const list = onceListeners.get(event) ?? [];
      list.push(fn);
      onceListeners.set(event, list);
    }
    jumpTo() {
      visibilityAtJumpTo.push(layers.get("household")?.visibility);
    }
    fitBounds() {}
    project(coords: [number, number]) {
      return coords;
    }
    queryRenderedFeatures(_pt: unknown, opts?: { layers?: string[] }) {
      const wanted = opts?.layers ?? ["household"];
      if (wanted.includes("household") && layers.get("household")?.visibility !== "none") {
        return [sampleFeature];
      }
      return [];
    }
  }

  const fakeEl = () => ({
    href: "",
    textContent: "",
    appendChild() {},
    addEventListener() {},
  });

  const fakeWindow = {
    ReactNativeWebView: { postMessage() {} },
    addEventListener(type: string, fn: Listener) {
      if (type === "message") messageHandler = fn;
    },
  };
  const fakeDocument = {
    createElement: fakeEl,
    createTextNode: fakeEl,
    addEventListener() {},
  };
  const mockLib = {
    Map: FakeMap,
    NavigationControl: class {},
    Popup: FakePopup,
    setWorkerUrl() {},
  };

  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
    ...args: string[]
  ) => (w: unknown, d: unknown, lib: unknown) => Promise<void>;
  const run = new AsyncFunction("window", "document", "mockLib", runnable);
  await run(fakeWindow, fakeDocument, mockLib);

  const emit = (event: string, payload?: unknown) => {
    for (const fn of listeners.get(event) ?? []) fn(payload);
    const once = onceListeners.get(event) ?? [];
    onceListeners.delete(event);
    for (const fn of once) fn(payload);
  };

  const sendToWebView = (type: string, data: unknown) => {
    expect(messageHandler).not.toBeNull();
    messageHandler!({ data: JSON.stringify({ type, data }) });
  };

  emit("load");

  return { layers, popups, visibilityAtJumpTo, emit, sendToWebView };
}

describe("layer switches and household jump inside the embedded map page", () => {
  const sampleFeature = {
    properties: {
      ownerId: "owner-1",
      ownerName: "Santos Household",
      barangayName: "Carmen",
      petCount: 2,
      worstVaccinationStanding: "current",
    },
    geometry: { coordinates: [124.64, 8.48] as [number, number] },
  };

  it("closes an open household popup when Households is switched off", async () => {
    const map = await bootEmbeddedMap(sampleFeature);

    map.sendToWebView("jump", { ownerId: "owner-1", longitude: 124.64, latitude: 8.48 });
    map.emit("idle");
    expect(map.popups).toHaveLength(1);
    expect(map.popups[0]?.removed).toBe(false);

    map.sendToWebView("layers", { boundaries: true, households: false });
    expect(map.layers.get("household")?.visibility).toBe("none");
    expect(map.popups[0]?.removed).toBe(true);
  });

  it("turns Households back on before jumping so the popup still opens when Households was off", async () => {
    const map = await bootEmbeddedMap(sampleFeature);

    map.sendToWebView("layers", { boundaries: false, households: false });
    expect(map.layers.get("household")?.visibility).toBe("none");
    expect(map.layers.get("barangay-outline")?.visibility).toBe("none");

    // Even if "jump" reaches the WebView before a matching "layers" message,
    // household layers must be visible before jumpTo and the idle query.
    map.sendToWebView("jump", { ownerId: "owner-1", longitude: 124.64, latitude: 8.48 });
    expect(map.visibilityAtJumpTo).toEqual(["visible"]);
    expect(map.layers.get("barangay-outline")?.visibility).toBe("none");

    map.emit("idle");
    expect(map.popups).toHaveLength(1);
    expect(map.popups[0]?.removed).toBe(false);
  });

  it("does not open a popup on idle if Households was switched off before idle fired", async () => {
    const map = await bootEmbeddedMap(sampleFeature);

    map.sendToWebView("jump", { ownerId: "owner-1", longitude: 124.64, latitude: 8.48 });
    map.sendToWebView("layers", { boundaries: true, households: false });
    map.emit("idle");

    expect(map.popups).toHaveLength(0);
  });
});
