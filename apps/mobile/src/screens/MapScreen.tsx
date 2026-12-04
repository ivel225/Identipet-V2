import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Linking, Platform, StyleSheet, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import type { UserRole } from "@identipet/domain";
import { Text } from "../components/text";
import { Banner, Button, Chip, EmptyState, Field, PageHeader, useStyles } from "../components/ui";
import { Select } from "../components/select";
import {
  fetchBarangays,
  fetchHouseholdLocation,
  fetchHouseholds,
  type HouseholdFilters,
} from "../api";
import { barangayPlaces, groupByBarangay, type BarangayPlace } from "../barangay-groups";
import { useIdentity } from "../use-register";
import { PageFooter } from "../components/page-footer";
import { useLocalPage } from "../use-list-view";
import { useTheme } from "../use-theme";
import type { Theme } from "../theme";

/**
 * The household map — the console's map, layer for layer.
 *
 * ## What "the same" means here
 *
 * `apps/web/src/components/map/household-map.tsx` draws two states and
 * crossfades between them at zoom 14:
 *
 * - zoomed OUT: one bubble per barangay carrying its household count, merged
 *   into "N barangays" bubbles as the view widens (the count stays households);
 * - zoomed IN: a pin per household, coloured by its worst vaccination standing,
 *   that opens a popup with the household, its pets and a link to the record.
 *
 * The page below repeats those sources, layers, zooms and colours. The groups
 * are computed on this side with the same `groupByBarangay` the console uses
 * (copied into `src/barangay-groups.ts`) and posted in.
 *
 * ## Why a WebView, and where the library comes from
 *
 * MapLibre GL JS in a WebView needs no API key and renders the identical
 * OpenFreeMap style. The library and its worker are loaded from the IdentiPet
 * server with the page given that server as its origin: from a CDN, Android's
 * WebView refused the cross-origin worker and drew controls over a blank map.
 *
 * ## Where the credential lives
 *
 * On this side. The page posts the bounds it is looking at, React Native makes
 * the authenticated fetch and posts GeoJSON back. The page never holds a token
 * and never calls the register itself.
 */

/** Cagayan de Oro, matching the web's `PILOT_CENTER` / `PILOT_ZOOM` / `CITY_BOUNDS`. */
const CENTER: [number, number] = [124.6459, 8.4772];
const ZOOM = 13;
const CITY_BOUNDS: [[number, number], [number, number]] = [
  [124.43, 8.13],
  [124.83, 8.55],
];
const STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";

/** Where households stop being barangay bubbles and become pins — the console's value. */
const PIN_ZOOM = 14;
const FADE = 0.5;

/** The console map's filter options, value for value. */
const SPECIES = [
  { id: "", label: "Any species" },
  { id: "dog", label: "Dogs" },
  { id: "cat", label: "Cats" },
  { id: "other", label: "Other" },
];
const VACCINATION = [
  { id: "", label: "Any vaccination status" },
  { id: "overdue", label: "Overdue" },
  { id: "due_soon", label: "Due soon" },
  { id: "current", label: "Up to date" },
  { id: "none", label: "No records" },
];

type Bounds = { west: number; south: number; east: number; north: number };
type Feature = {
  geometry: { coordinates: unknown } | null;
  properties: Record<string, unknown> | null;
};

/*
  The page, as a literal. No backticks inside it: it IS a template literal, and
  tests/map-page.test.ts enforces the rule.

  Messages out: bounds, failed, openOwner, directions.
  Messages in: households, barangays, groups, focus, fit, jump, layers.
*/
function page(assets: string): string {
  const fade0 = PIN_ZOOM - FADE;
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
<link href="${assets}/maplibre-gl.css" rel="stylesheet" />
<style>
  html, body, #map { margin: 0; height: 100%; background: #f6f8fc; }
  body { font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  .maplibregl-ctrl-attrib { font-size: 10px; }
  .maplibregl-popup-content { font-size: 13px; line-height: 1.45; padding: 10px 28px 10px 12px; border-radius: 10px; color: #1b2233; }
  .maplibregl-popup-content a { color: #295fd4; font-weight: 600; text-decoration: underline; }
</style>
</head>
<body>
<div id="map"></div>
<script type="module">
  var send = function (payload) {
    window.ReactNativeWebView.postMessage(JSON.stringify(payload));
  };

  /*
    An ES module import: MapLibre 6 ships only dist/maplibre-gl.mjs. The worker
    comes from the same server, so the WebView lets it start.
  */
  var MapLibreMap, NavigationControl, Popup;
  try {
    var lib = await import("${assets}/maplibre-gl.mjs");
    MapLibreMap = lib.Map;
    NavigationControl = lib.NavigationControl;
    Popup = lib.Popup;
    lib.setWorkerUrl("${assets}/maplibre-gl-worker.mjs");
  } catch (error) {
    send({ type: "failed", message: String((error && error.message) || error) });
    throw error;
  }

  var PIN_ZOOM = ${PIN_ZOOM};
  var FADE0 = ${fade0};

  var map = new MapLibreMap({
    container: "map",
    style: ${JSON.stringify(STYLE_URL)},
    center: ${JSON.stringify(CENTER)},
    zoom: ${ZOOM},
    maxBounds: ${JSON.stringify(CITY_BOUNDS)},
    attributionControl: { compact: true }
  });

  map.addControl(new NavigationControl({ showCompass: false }), "top-right");

  var ready = false;
  var pending = {};

  map.on("load", function () {
    var empty = { type: "FeatureCollection", features: [] };

    map.addSource("barangays", { type: "geojson", data: empty });
    map.addLayer({
      id: "barangay-fill", type: "fill", source: "barangays",
      paint: { "fill-color": "#295fd4", "fill-opacity": 0.06 }
    });
    map.addLayer({
      id: "barangay-outline", type: "line", source: "barangays",
      paint: {
        "line-color": "#295fd4", "line-opacity": 0.45,
        "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.6, 13, 1.2, 16, 2]
      }
    });
    map.addLayer({
      id: "barangay-label", type: "symbol", source: "barangays", minzoom: PIN_ZOOM,
      layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Regular"], "text-size": 11, "text-allow-overlap": false },
      paint: { "text-color": "#295fd4", "text-halo-color": "#ffffff", "text-halo-width": 1.2 }
    });

    map.addSource("households", { type: "geojson", data: empty, cluster: true, clusterRadius: 28, clusterMaxZoom: 16 });
    map.addLayer({
      id: "clusters", type: "circle", source: "households", filter: ["has", "point_count"], minzoom: FADE0,
      paint: {
        "circle-color": "#295fd4",
        "circle-opacity": ["interpolate", ["linear"], ["zoom"], FADE0, 0, PIN_ZOOM, 0.85],
        "circle-radius": ["step", ["get", "point_count"], 16, 10, 22, 50, 30]
      }
    });
    map.addLayer({
      id: "cluster-count", type: "symbol", source: "households", filter: ["has", "point_count"], minzoom: FADE0,
      layout: { "text-field": "{point_count_abbreviated}", "text-font": ["Noto Sans Bold"], "text-size": 12 },
      paint: { "text-color": "#ffffff", "text-opacity": ["interpolate", ["linear"], ["zoom"], FADE0, 0, PIN_ZOOM, 1] }
    });
    map.addLayer({
      id: "household", type: "circle", source: "households", filter: ["!", ["has", "point_count"]], minzoom: FADE0,
      paint: {
        "circle-color": ["match", ["get", "worstVaccinationStanding"], "overdue", "#b91c1c", "due_soon", "#b45309", "current", "#15803d", "#64748b"],
        "circle-radius": 8,
        "circle-stroke-width": 2,
        "circle-stroke-color": "#ffffff",
        "circle-opacity": ["interpolate", ["linear"], ["zoom"], FADE0, 0, PIN_ZOOM, 1],
        "circle-stroke-opacity": ["interpolate", ["linear"], ["zoom"], FADE0, 0, PIN_ZOOM, 1]
      }
    });

    /*
      One bubble per barangay below the pins, clustered in turn so a wide view
      merges neighbours into "N barangays". The count stays households.
    */
    map.addSource("barangay-groups", {
      type: "geojson", data: empty, cluster: true, clusterRadius: 56, clusterMaxZoom: PIN_ZOOM - 1,
      clusterProperties: { households: ["+", ["get", "households"]] }
    });
    map.addLayer({
      id: "barangay-group", type: "circle", source: "barangay-groups", maxzoom: PIN_ZOOM,
      paint: {
        "circle-color": "#295fd4",
        "circle-opacity": ["interpolate", ["linear"], ["zoom"], FADE0, 0.9, PIN_ZOOM, 0],
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 2,
        "circle-stroke-opacity": ["interpolate", ["linear"], ["zoom"], FADE0, 0.9, PIN_ZOOM, 0],
        "circle-radius": ["step", ["get", "households"], 16, 10, 21, 50, 27, 200, 33]
      }
    });
    map.addLayer({
      id: "barangay-group-count", type: "symbol", source: "barangay-groups", maxzoom: PIN_ZOOM,
      layout: { "text-field": ["to-string", ["get", "households"]], "text-font": ["Noto Sans Bold"], "text-size": 12, "text-allow-overlap": true },
      paint: { "text-color": "#ffffff", "text-opacity": ["interpolate", ["linear"], ["zoom"], FADE0, 1, PIN_ZOOM, 0] }
    });
    map.addLayer({
      id: "barangay-group-name", type: "symbol", source: "barangay-groups", maxzoom: PIN_ZOOM,
      layout: {
        "text-field": ["case", ["has", "point_count"], ["concat", ["to-string", ["get", "point_count"]], " barangays"], ["get", "label"]],
        "text-font": ["Noto Sans Regular"],
        "text-size": 11,
        "text-anchor": "top",
        "text-offset": ["step", ["get", "households"], ["literal", [0, 1.5]], 10, ["literal", [0, 1.9]], 50, ["literal", [0, 2.4]], 200, ["literal", [0, 2.9]]],
        "text-allow-overlap": false
      },
      paint: {
        "text-color": "#295fd4", "text-halo-color": "#ffffff", "text-halo-width": 1.2,
        "text-opacity": ["interpolate", ["linear"], ["zoom"], FADE0, 1, PIN_ZOOM, 0]
      }
    });

    // Inside the crossfade both states are drawn; the more opaque one takes the tap.
    var pinsLead = function () { return map.getZoom() >= PIN_ZOOM - ${FADE} / 2; };

    map.on("click", "barangay-group", function (e) {
      if (pinsLead()) return;
      var feature = e.features && e.features[0];
      if (!feature) return;
      var clusterId = feature.properties.cluster_id;
      if (typeof clusterId === "number") {
        map.getSource("barangay-groups").getClusterExpansionZoom(clusterId).then(function (zoom) {
          map.easeTo({ center: feature.geometry.coordinates, zoom: zoom });
        });
        return;
      }
      var p = feature.properties;
      var camera = map.cameraForBounds([[p.west, p.south], [p.east, p.north]], { padding: 32 });
      map.easeTo({
        center: (camera && camera.center) || feature.geometry.coordinates,
        zoom: Math.max(camera && typeof camera.zoom === "number" ? camera.zoom : PIN_ZOOM, PIN_ZOOM)
      });
    });

    map.on("click", "clusters", function (e) {
      if (!pinsLead()) return;
      var feature = e.features && e.features[0];
      if (!feature) return;
      map.getSource("households").getClusterExpansionZoom(feature.properties.cluster_id).then(function (zoom) {
        map.easeTo({ center: feature.geometry.coordinates, zoom: zoom });
      });
    });

    /*
      The console's popup: household, barangay, pets and vaccination in words,
      then Open record and Directions. Built from DOM nodes, so a name is
      always text and never markup.
    */
    map.on("click", "household", function (e) {
      if (!pinsLead()) return;
      var feature = e.features && e.features[0];
      if (feature) popupFor(feature);
    });

    ready = true;
    showLayers();
    for (var key in pending) apply(key, pending[key]);
    pending = {};
    report();
  });

  var openPopup = null;
  var popupFor = function (feature) {
      var p = feature.properties;
      var coords = feature.geometry.coordinates;
      var standing = p.worstVaccinationStanding === "overdue" ? "Overdue"
        : p.worstVaccinationStanding === "due_soon" ? "Due soon"
        : p.worstVaccinationStanding === "current" ? "Up to date" : "No records";
      var pets = Number(p.petCount || 0);

      var box = document.createElement("div");
      var name = document.createElement("strong");
      name.textContent = p.ownerName || "Household";
      box.appendChild(name);
      box.appendChild(document.createElement("br"));
      box.appendChild(document.createTextNode(p.barangayName || "No barangay recorded"));
      box.appendChild(document.createElement("br"));
      box.appendChild(document.createTextNode(pets + " pet" + (pets === 1 ? "" : "s") + " \\u00b7 Vaccination: " + standing));
      box.appendChild(document.createElement("br"));

      var open = document.createElement("a");
      open.href = "#";
      open.textContent = "Open record";
      open.addEventListener("click", function (event) {
        event.preventDefault();
        send({ type: "openOwner", ownerId: String(p.ownerId) });
      });
      box.appendChild(open);
      box.appendChild(document.createTextNode("  \\u00b7  "));

      var directions = document.createElement("a");
      directions.href = "#";
      directions.textContent = "Directions";
      directions.addEventListener("click", function (event) {
        event.preventDefault();
        send({ type: "directions", lat: coords[1], lng: coords[0] });
      });
      box.appendChild(directions);

      if (openPopup) openPopup.remove();
      openPopup = new Popup({ closeButton: true, maxWidth: "260px" }).setLngLat(coords).setDOMContent(box).addTo(map);
  };

  /*
    Layer switches. Visibility only: what is fetched, counted and filtered is
    the same whichever layers are drawn.
  */
  var LAYERS = {
    boundaries: ["barangay-fill", "barangay-outline", "barangay-label"],
    households: ["clusters", "cluster-count", "household", "barangay-group", "barangay-group-count", "barangay-group-name"]
  };
  var shown = { boundaries: true, households: true };
  var showLayers = function () {
    for (var group in LAYERS) {
      for (var i = 0; i < LAYERS[group].length; i++) {
        if (map.getLayer(LAYERS[group][i])) {
          map.setLayoutProperty(LAYERS[group][i], "visibility", shown[group] ? "visible" : "none");
        }
      }
    }
    if (!shown.households && openPopup) {
      openPopup.remove();
      openPopup = null;
    }
  };

  var apply = function (type, data) {
    var id = type === "groups" ? "barangay-groups" : type;
    var source = map.getSource(id);
    if (source) source.setData(data);
  };

  var report = function () {
    if (!ready) return;
    var b = map.getBounds();
    send({ type: "bounds", west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() });
  };

  map.on("moveend", report);

  /*
    React Native hands data in through this. The document receives it on
    Android and the window on iOS, so both are listened to. Data that arrives
    before the style has loaded is held and applied inside load.
  */
  var receive = function (event) {
    var message;
    try { message = JSON.parse(event.data); } catch (e) { return; }
    if (message.type === "focus") {
      var target = message.data;
      var go = function () {
        map.jumpTo({ center: [target.longitude, target.latitude], zoom: 17 });
      };
      if (ready) go(); else map.once("load", go);
      return;
    }
    if (message.type === "layers") {
      shown = message.data;
      if (ready) showLayers();
      return;
    }
    /*
      "Find a household": centre on one of the points already loaded, then
      open its popup once it is drawn there.
    */
    if (message.type === "jump") {
      var to = message.data;
      var jump = function () {
        if (!shown.households) {
          shown = { boundaries: shown.boundaries, households: true };
          showLayers();
        }
        map.jumpTo({ center: [to.longitude, to.latitude], zoom: 17 });
        map.once("idle", function () {
          if (!shown.households) return;
          var hits = map.queryRenderedFeatures(map.project([to.longitude, to.latitude]), { layers: ["household"] });
          var hit = null;
          for (var i = 0; i < hits.length; i++) {
            if (String(hits[i].properties.ownerId) === String(to.ownerId)) hit = hits[i];
          }
          if (hit || hits[0]) popupFor(hit || hits[0]);
        });
      };
      if (ready) jump(); else map.once("load", jump);
      return;
    }
    if (message.type === "fit") {
      var box = message.data;
      var fit = function () {
        map.fitBounds([[box.west, box.south], [box.east, box.north]], { padding: 24, maxZoom: 16, duration: 400 });
      };
      if (ready) fit(); else map.once("load", fit);
      return;
    }
    if (message.type !== "households" && message.type !== "barangays" && message.type !== "groups") return;
    if (!ready) { pending[message.type] = message.data; return; }
    apply(message.type, message.data);
  };

  document.addEventListener("message", receive);
  window.addEventListener("message", receive);
</script>
</body>
</html>`;
}

export function MapScreen({
  baseUrl,
  role,
  onOpenOwner,
  focusOwnerId,
}: {
  baseUrl: string;
  role: UserRole;
  /** Opens a household's record — the popup's "Open record". */
  onOpenOwner: (ownerId: string) => void;
  /**
   * A household to open the map on — "Show on the map" from its record. The
   * id, never the coordinates: the point is resolved by the server.
   */
  focusOwnerId?: string | null;
}) {
  const theme = useTheme();
  const styles = useStyles();
  const own = useMemo(() => makeMapStyles(theme), [theme.scheme]);
  const identity = useIdentity(baseUrl, role);

  const origin = baseUrl.replace(/\/$/, "");
  const html = useMemo(() => page(`${origin}/maplibre`), [origin]);

  const web = useRef<WebView>(null);
  const [problem, setProblem] = useState<{ kind: "refused" | "offline"; message: string } | null>(
    null,
  );
  const [count, setCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);

  const [filters, setFilters] = useState<Required<HouseholdFilters>>({
    barangayId: "",
    species: "",
    vaccination: "",
  });
  const filtersRef = useRef(filters);
  const boundsRef = useRef<Bounds | null>(null);

  const placesRef = useRef<ReadonlyMap<string, BarangayPlace>>(new Map());
  const householdsRef = useRef<Feature[]>([]);
  const outlinesSent = useRef(false);
  const [barangays, setBarangays] = useState<{ id: string; label: string }[]>([]);
  /** The points in view, for "Find a household" — nothing fetched for it. */
  const [loaded, setLoaded] = useState<Feature[]>([]);
  const [find, setFind] = useState("");
  // The console's two switches, in its words.
  const [layers, setLayers] = useState({ boundaries: true, households: true });

  const post = useCallback((type: string, data: unknown) => {
    web.current?.postMessage(JSON.stringify({ type, data }));
  }, []);

  /** Rebuilds the barangay bubbles from whatever is currently known. */
  const regroup = useCallback(() => {
    post("groups", groupByBarangay(householdsRef.current, placesRef.current));
  }, [post]);

  const requestRef = useRef(0);

  const loadHouseholds = useCallback(async () => {
    const bounds = boundsRef.current;
    if (!bounds) return;

    const request = ++requestRef.current;
    setLoading(true);
    const who = await identity();
    const households = await fetchHouseholds(bounds, who, filtersRef.current);
    // A newer view or filter was asked for meanwhile; its answer wins.
    if (request !== requestRef.current) return;
    setLoading(false);

    if (households.kind === "ok") {
      setProblem(null);
      setCount(households.data.features.length);
      householdsRef.current = households.data.features as Feature[];
      setLoaded(householdsRef.current);
      post("households", households.data);
      regroup();
    } else {
      setCount(null);
      setProblem({ kind: households.kind, message: households.message });
    }

    /*
      The outlines are fetched once, not per pan. They draw the districts,
      place the barangay bubbles, and feed the Barangay filter.
    */
    if (!outlinesSent.current) {
      const shapes = await fetchBarangays(who);
      if (shapes.kind === "ok") {
        outlinesSent.current = true;
        post("barangays", shapes.data);

        const features = shapes.data.features as {
          geometry: { type: string; coordinates: unknown } | null;
          properties: { id?: string; name?: string } | null;
        }[];
        placesRef.current = barangayPlaces(features);
        regroup();

        setBarangays(
          features
            .map((f) => ({ id: f.properties?.id ?? "", label: f.properties?.name ?? "" }))
            .filter((b) => b.id && b.label)
            .sort((a, b) => a.label.localeCompare(b.label)),
        );
      }
    }
  }, [identity, post, regroup]);

  // A filter change re-queries the current view, without waiting for a pan.
  useEffect(() => {
    filtersRef.current = filters;
    void loadHouseholds();
  }, [filters, loadHouseholds]);

  // The page starts with every layer on; a reloaded page is told again.
  useEffect(() => {
    post("layers", layers);
  }, [layers, html, post]);

  const matches = useMemo(() => {
    const term = find.trim().toLowerCase();
    if (term === "") return [];
    return loaded
      .map((f) => ({
        ownerId: String(f.properties?.ownerId ?? ""),
        name: typeof f.properties?.ownerName === "string" ? f.properties.ownerName : "",
        barangay:
          typeof f.properties?.barangayName === "string"
            ? f.properties.barangayName
            : "No barangay recorded",
        at: Array.isArray(f.geometry?.coordinates) ? (f.geometry.coordinates as number[]) : null,
      }))
      .filter((h) => h.at && h.name.toLowerCase().includes(term));
  }, [find, loaded]);
  // Every match in view, 20 to a page; a new search starts at page 1.
  const matchPage = useLocalPage(matches, find.trim().toLowerCase());

  /*
    Choosing a barangay moves the map to it, so its households are the ones in
    view rather than whatever was on screen. The places are keyed by name.
  */
  useEffect(() => {
    if (!filters.barangayId) return;
    const name = barangays.find((b) => b.id === filters.barangayId)?.label;
    const place = name ? placesRef.current.get(name) : undefined;
    if (!place) return;
    const [west, south, east, north] = place.bounds;
    post("fit", { west, south, east, north });
  }, [filters.barangayId, barangays, post]);

  // A new page has no outlines until they are re-sent.
  useEffect(() => {
    outlinesSent.current = false;
  }, [html]);

  /*
    Centring on one household, once per request. The same sentence for every
    reason it cannot — see /api/owners/[id]/location.
  */
  const [focusNote, setFocusNote] = useState<{ ok: boolean; text: string } | null>(null);
  const focusedFor = useRef<string | null>(null);

  const focusOnOwner = useCallback(async () => {
    if (!focusOwnerId || focusedFor.current === focusOwnerId) return;
    focusedFor.current = focusOwnerId;

    const point = await fetchHouseholdLocation(focusOwnerId, await identity());
    if (point.kind === "ok") {
      post("focus", point.data);
      setFocusNote({
        ok: true,
        text: "Centred on this household. Pan or zoom out to see the rest of the register.",
      });
    } else {
      setFocusNote({
        ok: false,
        text: "That household has no location you can be shown, so the map is on the whole pilot area.",
      });
    }
  }, [focusOwnerId, identity, post]);

  useEffect(() => {
    if (!focusOwnerId) {
      focusedFor.current = null;
      setFocusNote(null);
      return;
    }
    // Only once the page is up; otherwise the first "bounds" message does it.
    if (boundsRef.current) void focusOnOwner();
  }, [focusOwnerId, focusOnOwner]);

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

      if (message.type === "openOwner" && typeof message.ownerId === "string") {
        onOpenOwner(message.ownerId);
        return;
      }

      if (message.type === "directions") {
        const lat = Number(message.lat);
        const lng = Number(message.lng);
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          void Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`);
        }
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
      void focusOnOwner();
    },
    [loadHouseholds, onOpenOwner, focusOnOwner],
  );

  const set = (key: keyof HouseholdFilters) => (value: string) =>
    setFilters((current) => ({ ...current, [key]: value }));

  const filtered =
    filters.barangayId !== "" || filters.species !== "" || filters.vaccination !== "";
  // The count says what it counts: "12 households in view · Carmen · Dogs · Overdue".
  const named = [
    barangays.find((b) => b.id === filters.barangayId)?.label,
    SPECIES.find((o) => o.id === filters.species && o.id !== "")?.label,
    VACCINATION.find((o) => o.id === filters.vaccination && o.id !== "")?.label,
  ].filter((part): part is string => Boolean(part));

  return (
    <View style={{ flex: 1, gap: 12 }}>
      <PageHeader title="Household map">
        Registered household locations across the pilot area.
      </PageHeader>

      {focusNote ? (
        <Banner
          tone={focusNote.ok ? "info" : "warn"}
          title={focusNote.ok ? "Household" : "Not shown"}
        >
          <Text style={styles.bodyText}>{focusNote.text}</Text>
        </Banner>
      ) : null}

      {/*
        The console's four filters, stacked as they are on the console's phone
        layout, each with its label above.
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
            : [`${count} household${count === 1 ? "" : "s"} in view`, ...named].join(" · ")}
      </Text>

      {filtered ? (
        <Button
          label="Clear filters"
          variant="secondary"
          inline
          compact
          onPress={() => setFilters({ barangayId: "", species: "", vaccination: "" })}
        />
      ) : null}

      <View style={{ gap: 8 }}>
        <Field
          label="Jump to a household"
          value={find}
          onChangeText={setFind}
          placeholder="Search by household name"
          hint="Searches households in the current map view and filters."
          autoCapitalize="words"
        />
        {find.trim() === "" ? null : matches.length === 0 ? (
          <Text style={styles.hint}>No matching households in this view.</Text>
        ) : (
          <>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {matchPage.rows.map((h) => (
                <Chip
                  key={h.ownerId}
                  label={`${h.name} · ${h.barangay}`}
                  active={false}
                  onPress={() => {
                    // A household cannot be shown with households switched off.
                    if (!layers.households) {
                      const next = { ...layers, households: true };
                      setLayers(next);
                      post("layers", next);
                    }
                    post("jump", { ownerId: h.ownerId, longitude: h.at![0], latitude: h.at![1] });
                  }}
                />
              ))}
            </View>
            <PageFooter
              page={matchPage.page}
              pageCount={matchPage.pageCount}
              total={matchPage.total}
              shown={matchPage.rows.length}
              onPage={matchPage.setPage}
            />
          </>
        )}
      </View>

      <View style={{ gap: 8 }}>
        <Text style={own.filterLabel}>Map layers</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {(
            [
              ["boundaries", "Barangay boundaries"],
              ["households", "Households"],
            ] as const
          ).map(([key, label]) => (
            <Chip
              key={key}
              label={label}
              active={layers[key]}
              onPress={() => setLayers((current) => ({ ...current, [key]: !current[key] }))}
              accessibilityLabel={`${label}: ${layers[key] ? "shown" : "hidden"}. Change.`}
            />
          ))}
        </View>
      </View>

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
              library and its worker load as same-origin.
            */
            source={{ html, baseUrl: `${origin}/` }}
            onMessage={onMessage}
            style={{ backgroundColor: theme.color.surfaceSunken }}
            // The map draws its own scrolling; a bouncing WebView fights the pan.
            bounces={false}
            overScrollMode="never"
            nestedScrollEnabled
            renderLoading={() => <EmptyState title="Loading the map…" />}
            startInLoadingState
          />
        </View>
      )}

      {Platform.OS === "web" ? null : (
        <View style={own.legend} accessibilityLabel="Map legend">
          {LEGEND.map((item) => (
            <View key={item.label} style={own.legendItem}>
              <View style={[own.swatch, { backgroundColor: item.color }]} />
              <Text style={styles.hint}>{item.label}</Text>
            </View>
          ))}
          <View style={own.legendItem}>
            <View style={[own.swatch, own.bubble]} />
            <Text style={styles.hint}>Barangay count bubbles</Text>
          </View>
        </View>
      )}
    </View>
  );
}

/** Pin colours, as the page draws them: by the household's worst vaccination standing. */
const LEGEND = [
  { label: "Overdue", color: "#b91c1c" },
  { label: "Due soon", color: "#b45309" },
  { label: "Up to date", color: "#15803d" },
  { label: "No records", color: "#64748b" },
];

function makeMapStyles(theme: Theme) {
  return StyleSheet.create({
    filters: { gap: theme.space(2) },
    filter: { gap: 6 },
    filterLabel: { fontSize: 14, fontWeight: "600", color: theme.color.text },
    legend: { flexDirection: "row", flexWrap: "wrap", columnGap: 14, rowGap: 6 },
    legendItem: { flexDirection: "row", alignItems: "center", gap: 6 },
    swatch: {
      width: 12,
      height: 12,
      borderRadius: 6,
      borderWidth: 1.5,
      borderColor: "#ffffff",
    },
    bubble: { width: 16, height: 16, borderRadius: 8, backgroundColor: "#295fd4" },
    frame: {
      /*
        A fixed share of the screen, as the console's `h-[60vh]`. The map now
        scrolls with the page like the console's phone layout does, so it
        cannot take `flex: 1` of a view that has no height of its own.
      */
      height: 460,
      borderWidth: 1,
      borderColor: theme.color.border,
      borderRadius: theme.radius.xl,
      overflow: "hidden",
    },
  });
}
