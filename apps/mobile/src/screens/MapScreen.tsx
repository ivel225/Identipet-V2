import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import type { UserRole } from "@identipet/domain";
import { Banner, EmptyState, PageHeader, useStyles } from "../components/ui";
import { Select } from "../components/select";
import { fetchBarangays, fetchHouseholds, type HouseholdFilters } from "../api";
import { useIdentity } from "../use-register";
import { useTheme } from "../use-theme";
import type { Theme } from "../theme";

/**
 * The household map, rendering the same style and filters the web map does.
 *
 * ## Why a WebView rather than a native map
 *
 * Because the alternatives are worse in ways that matter here.
 * `react-native-maps` draws Google's map on Android, which needs an API key —
 * a cloud resource this project is not allowed to create — and would put a
 * visibly different map in front of the same data. MapLibre GL JS inside a
 * WebView needs no key and renders the identical OpenFreeMap style.
 *
 * ## Where the library comes from, and why that decides whether anything draws
 *
 * From the IdentiPet server this app talks to (`/maplibre/`, copied there by
 * the web app's build), and the page is given that server as its origin.
 *
 * It used to come from a CDN, into a page with no origin at all. MapLibre then
 * loaded, drew its zoom buttons and the style's background colour — and never
 * drew a road, because the tiles are parsed in a Web Worker and Android's
 * WebView refuses to start a worker from another origin. On a real phone that
 * was a cream rectangle with controls on it. Same origin for page, library and
 * worker removes the refusal, and guarantees the library and worker are one
 * build.
 *
 * ## Where the credential lives
 *
 * On this side. The WebView is not given the bearer token. It posts the bounds
 * it is looking at, React Native performs the authenticated fetch, and GeoJSON
 * is posted back. A page that could fetch for itself would be a second holder
 * of a live credential, inside a browser engine rendering third-party tiles.
 *
 * ## What the server still decides
 *
 * Everything. `/api/map/households` checks `view_aggregate_map` and
 * `view_exact_location` separately and refuses a request without bounds.
 */

/** Cagayan de Oro, matching the web's `PILOT_CENTER` / `PILOT_ZOOM`. */
const CENTER: [number, number] = [124.6459, 8.4772];
const ZOOM = 13;
const STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";

/** The console map's filter options, value for value. */
const SPECIES = [
  { id: "", label: "Any species" },
  { id: "dog", label: "Dogs" },
  { id: "cat", label: "Cats" },
  { id: "other", label: "Other" },
];
const STATUSES = [
  { id: "", label: "Any status" },
  { id: "draft", label: "Draft" },
  { id: "pending", label: "Pending" },
  { id: "verified", label: "Verified" },
  { id: "rejected", label: "Rejected" },
];
const VACCINATION = [
  { id: "", label: "Any vaccination status" },
  { id: "overdue", label: "Overdue" },
  { id: "due_soon", label: "Due soon" },
  { id: "current", label: "Up to date" },
  { id: "none", label: "No records" },
];

type Bounds = { west: number; south: number; east: number; north: number };

/*
  The page, as a literal.

  It talks to React Native over three messages — `bounds` and `failed` out,
  data in. The clustering matches the console's.
*/
function page(dark: boolean, assets: string): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
<link href="${assets}/maplibre-gl.css" rel="stylesheet" />
<style>
  html, body, #map { margin: 0; height: 100%; background: ${dark ? "#0a1020" : "#f6f8fc"}; }
  .maplibregl-ctrl-attrib { font-size: 10px; }
</style>
</head>
<body>
<div id="map"></div>
<script type="module">
  var send = function (payload) {
    window.ReactNativeWebView.postMessage(JSON.stringify(payload));
  };

  /*
    An ES module import, and NOT a script tag defining a global: MapLibre 6
    ships only dist/maplibre-gl.mjs. No backticks anywhere below -- this whole
    document is a template literal, and tests/map-page.test.ts enforces it.

    setWorkerUrl points the worker at the SAME server, so the WebView lets it
    start. Without it the map shows controls over an empty background.
  */
  var Map, NavigationControl, Popup;
  try {
    var lib = await import("${assets}/maplibre-gl.mjs");
    Map = lib.Map;
    NavigationControl = lib.NavigationControl;
    Popup = lib.Popup;
    lib.setWorkerUrl("${assets}/maplibre-gl-worker.mjs");
  } catch (error) {
    send({ type: "failed", message: String((error && error.message) || error) });
    throw error;
  }

  var map = new Map({
    container: "map",
    style: ${JSON.stringify(STYLE_URL)},
    center: ${JSON.stringify(CENTER)},
    zoom: ${ZOOM},
    attributionControl: { compact: true }
  });

  map.addControl(new NavigationControl({ showCompass: false }), "top-right");

  map.on("error", function (event) {
    var message = event && event.error && event.error.message;
    if (message) send({ type: "mapError", message: String(message) });
  });

  var ready = false;

  map.on("load", function () {
    map.addSource("households", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
      cluster: true,
      clusterRadius: 56,
      clusterMaxZoom: 13
    });

    map.addSource("barangays", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] }
    });

    map.addLayer({
      id: "barangay-fill",
      type: "fill",
      source: "barangays",
      paint: { "fill-color": "#3b6ef6", "fill-opacity": 0.06 }
    });
    map.addLayer({
      id: "barangay-line",
      type: "line",
      source: "barangays",
      paint: { "line-color": "#3b6ef6", "line-opacity": 0.6, "line-width": 1.2 }
    });

    map.addLayer({
      id: "clusters",
      type: "circle",
      source: "households",
      filter: ["has", "point_count"],
      paint: {
        "circle-color": "#3b6ef6",
        "circle-opacity": 0.9,
        "circle-stroke-width": 2,
        "circle-stroke-color": "#ffffff",
        "circle-radius": ["step", ["get", "point_count"], 18, 10, 24, 50, 32]
      }
    });
    map.addLayer({
      id: "cluster-count",
      type: "symbol",
      source: "households",
      filter: ["has", "point_count"],
      layout: { "text-field": ["get", "point_count_abbreviated"], "text-size": 12 },
      paint: { "text-color": "#ffffff" }
    });
    map.addLayer({
      id: "pins",
      type: "circle",
      source: "households",
      filter: ["!", ["has", "point_count"]],
      paint: {
        "circle-color": "#3b6ef6",
        "circle-radius": 8,
        "circle-stroke-width": 2,
        "circle-stroke-color": "#ffffff"
      }
    });

    map.on("click", "clusters", function (e) {
      var feature = e.features[0];
      map.getSource("households").getClusterExpansionZoom(feature.properties.cluster_id)
        .then(function (zoom) {
          map.easeTo({ center: feature.geometry.coordinates, zoom: zoom });
        });
    });

    /*
      The popup names the household and its status, and NOTHING else -- a map
      pin that opens a contact number exports the register one tap at a time.
    */
    map.on("click", "pins", function (e) {
      var p = e.features[0].properties;
      new Popup({ closeButton: true })
        .setLngLat(e.features[0].geometry.coordinates)
        .setHTML(
          "<strong>" + (p.ownerName || "Household") + "</strong><br />" +
          (p.barangayName || "") + "<br />" +
          (p.petCount || 0) + " pet(s)"
        )
        .addTo(map);
    });

    ready = true;
    report();
  });

  var report = function () {
    if (!ready) return;
    var b = map.getBounds();
    send({
      type: "bounds",
      west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth()
    });
  };

  map.on("moveend", report);

  /*
    React Native hands data in through this. The document receives it on
    Android and the window does on iOS, so both are listened to.
  */
  var receive = function (event) {
    var message = JSON.parse(event.data);
    if (!ready) return;
    if (message.type === "households") map.getSource("households").setData(message.data);
    if (message.type === "barangays") map.getSource("barangays").setData(message.data);
  };

  document.addEventListener("message", receive);
  window.addEventListener("message", receive);
</script>
</body>
</html>`;
}

export function MapScreen({ baseUrl, role }: { baseUrl: string; role: UserRole }) {
  const theme = useTheme();
  const styles = useStyles();
  const own = useMemo(() => makeMapStyles(theme), [theme.scheme]);
  const identity = useIdentity(baseUrl, role);

  const origin = baseUrl.replace(/\/$/, "");
  const html = useMemo(
    () => page(theme.scheme === "dark", `${origin}/maplibre`),
    [theme.scheme, origin],
  );

  const web = useRef<WebView>(null);
  const [problem, setProblem] = useState<{ kind: "refused" | "offline"; message: string } | null>(
    null,
  );
  const [count, setCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);

  const [filters, setFilters] = useState<Required<HouseholdFilters>>({
    barangayId: "",
    species: "",
    status: "",
    vaccination: "",
  });
  const filtersRef = useRef(filters);
  const boundsRef = useRef<Bounds | null>(null);

  const outlinesSent = useRef(false);
  const [barangays, setBarangays] = useState<{ id: string; label: string }[]>([]);

  const loadHouseholds = useCallback(async () => {
    const bounds = boundsRef.current;
    if (!bounds) return;

    setLoading(true);
    const who = await identity();
    const households = await fetchHouseholds(bounds, who, filtersRef.current);
    setLoading(false);

    if (households.kind === "ok") {
      setProblem(null);
      setCount(households.data.features.length);
      web.current?.postMessage(JSON.stringify({ type: "households", data: households.data }));
    } else {
      setCount(null);
      setProblem({ kind: households.kind, message: households.message });
    }

    /*
      The outlines are fetched once, not per pan: they do not change with the
      viewport. The same response feeds the Barangay filter.
    */
    if (!outlinesSent.current) {
      const shapes = await fetchBarangays(who);
      if (shapes.kind === "ok") {
        outlinesSent.current = true;
        web.current?.postMessage(JSON.stringify({ type: "barangays", data: shapes.data }));

        const named = (shapes.data.features as { properties?: { id?: string; name?: string } }[])
          .map((f) => ({ id: f.properties?.id ?? "", label: f.properties?.name ?? "" }))
          .filter((b) => b.id && b.label)
          .sort((a, b) => a.label.localeCompare(b.label));
        setBarangays(named);
      }
    }
  }, [identity]);

  // A filter change re-queries the current view, without waiting for a pan.
  useEffect(() => {
    filtersRef.current = filters;
    void loadHouseholds();
  }, [filters, loadHouseholds]);

  // A new page (theme or server changed) has no outlines until they are re-sent.
  useEffect(() => {
    outlinesSent.current = false;
  }, [html]);

  const onMessage = useCallback(
    (event: WebViewMessageEvent) => {
      let message: { type: string; [key: string]: unknown };
      try {
        message = JSON.parse(event.nativeEvent.data);
      } catch {
        return;
      }

      /*
        The page could not load its map library. Reported rather than left as
        an empty frame, because the two look the same and only one of them is
        fixed by walking somewhere with signal.
      */
      if (message.type === "failed") {
        setProblem({
          kind: "offline",
          message:
            "The map could not load. It needs a connection to the IdentiPet server the first time it is opened.",
        });
        return;
      }

      if (message.type !== "bounds") return;

      boundsRef.current = {
        west: message.west as number,
        south: message.south as number,
        east: message.east as number,
        north: message.north as number,
      };
      void loadHouseholds();
    },
    [loadHouseholds],
  );

  const set = (key: keyof HouseholdFilters) => (value: string) =>
    setFilters((current) => ({ ...current, [key]: value }));

  return (
    <View style={{ flex: 1, gap: 10 }}>
      <PageHeader title="Household map">
        Registered household locations across the pilot area.
      </PageHeader>

      {/*
        The console's four filters. Two to a row, because four stacked controls
        on a phone would leave the map a strip at the bottom of the screen.
      */}
      <View style={own.filters}>
        <View style={own.filter}>
          <Text style={own.filterLabel}>Barangay</Text>
          <Select
            label="Barangay"
            value={filters.barangayId}
            options={[{ id: "", label: "All barangays" }, ...barangays]}
            onChange={set("barangayId")}
          />
        </View>
        <View style={own.filter}>
          <Text style={own.filterLabel}>Species</Text>
          <Select
            label="Species"
            value={filters.species}
            options={SPECIES}
            onChange={set("species")}
          />
        </View>
        <View style={own.filter}>
          <Text style={own.filterLabel}>Registration</Text>
          <Select
            label="Registration"
            value={filters.status}
            options={STATUSES}
            onChange={set("status")}
          />
        </View>
        <View style={own.filter}>
          <Text style={own.filterLabel}>Vaccination</Text>
          <Select
            label="Vaccination"
            value={filters.vaccination}
            options={VACCINATION}
            onChange={set("vaccination")}
          />
        </View>
      </View>

      <Text style={styles.hint} accessibilityLiveRegion="polite">
        {loading
          ? "Loading households…"
          : count === null
            ? ""
            : `${count} household${count === 1 ? "" : "s"} in view`}
      </Text>

      {problem ? (
        <Banner
          tone={problem.kind === "offline" ? "warn" : "bad"}
          title={problem.kind === "offline" ? "No connection" : "Not available to you"}
        >
          <Text style={styles.bodyText}>{problem.message}</Text>
        </Banner>
      ) : null}

      {Platform.OS === "web" ? (
        <View style={own.frame}>
          <EmptyState title="The map needs the phone app">
            This screen draws its map in a system WebView, which the browser build of this app does
            not have. Open it on a phone; every other tab works here.
          </EmptyState>
        </View>
      ) : (
        <View style={own.frame}>
          <WebView
            key={html}
            ref={web}
            originWhitelist={["*"]}
            /*
              `baseUrl` gives the page the IdentiPet server as its origin, so the
              library and its worker load as same-origin. See the file comment.
            */
            source={{ html, baseUrl: `${origin}/` }}
            onMessage={onMessage}
            style={{ backgroundColor: theme.color.surfaceSunken }}
            // The map draws its own scrolling; a bouncing WebView fights the pan.
            bounces={false}
            overScrollMode="never"
            renderLoading={() => <EmptyState title="Loading the map…" />}
            startInLoadingState
          />
        </View>
      )}
    </View>
  );
}

function makeMapStyles(theme: Theme) {
  return StyleSheet.create({
    filters: { flexDirection: "row", flexWrap: "wrap", gap: theme.space(2) },
    filter: { flexBasis: "48%", flexGrow: 1, gap: 4 },
    filterLabel: { fontSize: 12, fontWeight: "600", color: theme.color.text },
    frame: {
      /*
        Flex, not a fixed height. This screen is rendered OUTSIDE the app's
        ScrollView, so the map gets whatever is left between the filters and
        the tab bar.
      */
      flex: 1,
      minHeight: 260,
      borderWidth: 1,
      borderColor: theme.color.border,
      borderRadius: theme.radius.xl,
      overflow: "hidden",
    },
  });
}
