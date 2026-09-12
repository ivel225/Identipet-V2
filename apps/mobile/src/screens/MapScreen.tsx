import { useCallback, useMemo, useRef, useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import type { UserRole } from "@identipet/domain";
import { Banner, EmptyState, PageHeader, useStyles } from "../components/ui";
import { fetchBarangays, fetchHouseholds } from "../api";
import { useIdentity } from "../use-register";
import { useTheme } from "../use-theme";
import type { Theme } from "../theme";

/**
 * The household map, rendering the same style the web map does.
 *
 * ## Why a WebView rather than a native map
 *
 * Because the alternatives are worse in ways that matter here.
 * `react-native-maps` draws Google's map on Android, which needs an API key —
 * a cloud resource this project is not allowed to create — and would put a
 * visibly different map in front of the same data. A native MapLibre binding
 * exists but is not in Expo Go, so nobody could open this screen without a
 * development build.
 *
 * MapLibre GL JS inside a WebView needs no key, renders the identical
 * OpenFreeMap style the console uses, and runs in Expo Go today. The cost is
 * one HTML document held as a string below, which is worth stating plainly
 * rather than hiding.
 *
 * ## Where the credential lives
 *
 * On this side. The WebView never holds the session: it has no cookie jar for
 * this app's server and is not given the bearer token. It asks — by posting
 * the bounds it is looking at — and React Native performs the authenticated
 * fetch and posts GeoJSON back. A page that could fetch for itself would be a
 * second holder of a live credential, inside a browser engine rendering
 * third-party map tiles.
 *
 * ## What the server still decides
 *
 * Everything. `/api/map/households` checks `view_aggregate_map` and
 * `view_exact_location` separately and refuses a request without bounds. This
 * screen is a viewport onto that endpoint, not a relaxation of it — a field
 * officer without those entitlements gets the refusal, drawn as a message
 * instead of a map.
 */

/*
  Pinned, and pointed at the ESM build. See the import inside the page: there
  is no UMD bundle for MapLibre 6, which is the whole reason this is a module.
*/
const CDN = "https://unpkg.com/maplibre-gl@6.6.0/dist";

/** Cagayan de Oro, matching the web's `PILOT_CENTER` / `PILOT_ZOOM`. */
const CENTER: [number, number] = [124.6459, 8.4772];
const ZOOM = 13;
const STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";

/*
  The page, as a literal.

  It talks to React Native over exactly two messages — `bounds` out, `data` in
  — so the contract is small enough to keep in one's head. The clustering
  matches the console's: households collapse into counted circles and separate
  into pins as you go in.
*/
function page(dark: boolean): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
<link href="${CDN}/maplibre-gl.css" rel="stylesheet" />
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
    An ES module import, and NOT a script tag defining a global.

    MapLibre 6 ships only dist/maplibre-gl.mjs: there is no UMD build, and the
    dist/maplibre-gl.js a script tag would ask for returns 404. That failure is
    completely silent from the outside -- the page loads, the tag 404s, and the
    maplibregl global is simply never defined, so the map is a blank rectangle
    with an error only a console would show. It shipped that way and was found
    by loading this page outside the app.

    No backticks anywhere below, escaped or otherwise: an escaped one is legal
    and an unescaped one ends the document two hundred lines from the character
    responsible, so the rule tests/map-page.test.ts enforces is the blunt one.

    Named imports for the same reason the web app uses them: 6 removed the
    default export.
  */
  var Map, NavigationControl, Popup;
  try {
    var lib = await import("${CDN}/maplibre-gl.mjs");
    Map = lib.Map;
    NavigationControl = lib.NavigationControl;
    Popup = lib.Popup;
  } catch (error) {
    /*
      And if it cannot be fetched at all -- no signal, or the CDN unreachable
      -- say so to the app rather than leaving the rectangle empty. A blank map
      and an unreachable map look identical, and only one of them is worth
      walking somewhere else to fix.
    */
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
      paint: { "line-color": "#3b6ef6", "line-opacity": 0.35, "line-width": 1 }
    });

    map.addLayer({
      id: "clusters",
      type: "circle",
      source: "households",
      filter: ["has", "point_count"],
      paint: {
        "circle-color": "#3b6ef6",
        "circle-opacity": 0.85,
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
        "circle-radius": 7,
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
      The popup names the household and its status, and NOTHING else. The
      console's own popup is the same shape for the same reason: a map pin
      that opens a contact number is a map that exports the register one tap
      at a time.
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
    Android and the window does on iOS, so both are listened to -- a
    difference that is easy to lose an afternoon to.

    No backticks anywhere in this string: it IS a template literal, and one
    of them ends the HTML early with a parse error two hundred lines from
    the character that caused it.
  */
  var receive = function (event) {
    var message = JSON.parse(event.data);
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

  const web = useRef<WebView>(null);
  const [problem, setProblem] = useState<{ kind: "refused" | "offline"; message: string } | null>(
    null,
  );
  const [outlines, setOutlines] = useState(false);

  const onMessage = useCallback(
    async (event: WebViewMessageEvent) => {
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
            "The map could not load. It needs a connection the first time it is opened on this device.",
        });
        return;
      }

      if (message.type !== "bounds") return;

      const who = await identity();

      const households = await fetchHouseholds(
        {
          west: message.west as number,
          south: message.south as number,
          east: message.east as number,
          north: message.north as number,
        },
        who,
      );

      if (households.kind === "ok") {
        setProblem(null);
        web.current?.postMessage(JSON.stringify({ type: "households", data: households.data }));
      } else {
        setProblem({ kind: households.kind, message: households.message });
      }

      /*
        The outlines are fetched once, not per pan. They do not change with the
        viewport, and re-sending a city's worth of polygon on every gesture is
        the difference between a map that drags and one that stutters.
      */
      if (!outlines) {
        const shapes = await fetchBarangays(who);
        if (shapes.kind === "ok") {
          setOutlines(true);
          web.current?.postMessage(JSON.stringify({ type: "barangays", data: shapes.data }));
        }
      }
    },
    [identity, outlines],
  );

  return (
    <View style={{ flex: 1, gap: 12 }}>
      <PageHeader title="Household map">Where registered households are, by barangay.</PageHeader>

      {problem ? (
        <Banner
          tone={problem.kind === "offline" ? "warn" : "bad"}
          title={problem.kind === "offline" ? "No connection" : "Not available to you"}
        >
          <Text style={styles.bodyText}>{problem.message}</Text>
        </Banner>
      ) : null}

      {/*
        Expo Go on a phone has a WebView; `react-native-web` does not, and
        renders the library's own "does not support this platform" sentence in
        place of the map. That sentence describes a dependency to whoever reads
        the source, and nothing at all to somebody holding the device — so the
        unsupported case is answered here instead, with where the map does
        work.
      */}
      {Platform.OS === "web" ? (
        <View style={own.frame}>
          <EmptyState title="The map needs the phone app">
            This screen draws its map in a system WebView, which the browser build of this app does
            not have. Open it in Expo Go or a development build; every other tab works here.
          </EmptyState>
        </View>
      ) : (
        <View style={own.frame}>
          <WebView
            ref={web}
            originWhitelist={["*"]}
            source={{ html: page(theme.scheme === "dark") }}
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

      <Text style={styles.hint}>
        Households you may see, clustered while zoomed out. Exact positions are shown only to staff
        entitled to them, and the server decides that on every pan.
      </Text>
    </View>
  );
}

function makeMapStyles(theme: Theme) {
  return StyleSheet.create({
    frame: {
      /*
        Flex, not a fixed height. This screen is rendered OUTSIDE the app's
        ScrollView — a WebView that pans inside a view that also scrolls fights
        every drag for ownership of the gesture — so the space it gets is
        whatever is left between the header and the tab bar.
      */
      flex: 1,
      borderWidth: 1,
      borderColor: theme.color.border,
      borderRadius: theme.radius.xl,
      overflow: "hidden",
    },
  });
}
