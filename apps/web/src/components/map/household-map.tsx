"use client";

import { useCallback, useEffect, useRef, useState } from "react";
// MapLibre 6 removed the default export; everything is a named import now.
import {
  MapLibreMap,
  NavigationControl,
  Popup,
  type GeoJSONSource,
  type MapLayerMouseEvent,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { DEFAULT_PAGE_SIZE, type Barangay } from "@identipet/domain";
import { ClientPagination } from "@/components/ui/client-pagination";
import { barangayPlaces, groupByBarangay, type BarangayPlace } from "./barangay-groups";
import { CITY_BOUNDS, PILOT_CENTER, PILOT_ZOOM, STYLE_URL } from "./config";

/**
 * Clustered map of registered households.
 *
 * What is plotted is the OWNER'S REGISTERED HOUSEHOLD — never a pet's live
 * position. IdentiPet does not track animals, and the distinction is the whole
 * reason the system is acceptable to deploy.
 *
 * Data is fetched per viewport. The endpoint refuses an unbounded request, so
 * panning is what loads points; there is no "fetch everything" path to fall
 * back on, by design.
 *
 * Tiles are NOT cached for offline use. The service worker policy excludes
 * them deliberately: a cached basemap is a large, slowly-staling copy of
 * someone else's data, and it is not what makes this app useful offline.
 */

const SOURCE = "households";
const BOUNDARY_SOURCE = "barangays";
const GROUP_SOURCE = "barangay-groups";
const MAP_LAYERS = [
  {
    id: "boundaries",
    label: "Barangay boundaries",
    layers: ["barangay-fill", "barangay-outline", "barangay-label"],
  },
  {
    id: "households",
    label: "Households",
    layers: [
      "household",
      "clusters",
      "cluster-count",
      "barangay-group",
      "barangay-group-count",
      "barangay-group-name",
    ],
  },
] as const;

type LayerGroup = (typeof MAP_LAYERS)[number]["id"];
type LayerVisibility = Record<LayerGroup, boolean>;

interface HouseholdDetails {
  ownerId: string;
  ownerName: string;
  barangayName: string | null;
  petCount: number;
  worstVaccinationStanding: string;
}

interface HouseholdFeature {
  geometry: { coordinates: [number, number] };
  properties: HouseholdDetails;
}

/**
 * Where households stop being pins and become barangays.
 *
 * Below this zoom the pins are replaced by one bubble per barangay carrying a
 * count, and MapLibre merges neighbouring barangays into larger bubbles as the
 * view widens. A city-wide screen of overlapping pins cannot answer how many
 * households are in WHICH barangay, which is the question a vaccination round
 * is planned from; a count per district can.
 *
 * The two states crossfade over FADE of a zoom level rather than switching at
 * a line, so the change reads as the same data resolving.
 */
const PIN_ZOOM = 14;
const FADE = 0.5;
const GROUP_COLOR = "#295fd4";
const SPECIES_FILTERS = [
  { value: "", label: "Any species" },
  { value: "dog", label: "Dogs" },
  { value: "cat", label: "Cats" },
  { value: "other", label: "Other" },
];
const VACCINATION_STANDINGS = [
  { value: "overdue", label: "Overdue", color: "#b91c1c" },
  { value: "due_soon", label: "Due soon", color: "#b45309" },
  { value: "current", label: "Up to date", color: "#15803d" },
  { value: "none", label: "No records", color: "#64748b" },
] as const;

export interface MapFilters {
  barangayId: string;
  species: string;
  vaccination: string;
}

const EMPTY_FILTERS: MapFilters = { barangayId: "", species: "", vaccination: "" };

type LoadState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; households: HouseholdFeature[] }
  | { kind: "error"; message: string };

/**
 * A household to open the map on.
 *
 * Resolved on the SERVER from an owner id and handed down as coordinates —
 * never read from the URL. A `?lat=&lng=` link would put a household's
 * doorstep in browser history, in any proxy log along the way, and in the
 * `Referer` of the next request; the whole point of the exact-location gate is
 * that those coordinates only ever travel to somebody entitled to them.
 */
export interface MapFocus {
  longitude: number;
  latitude: number;
  label: string;
}

export function HouseholdMap({
  barangays,
  focus,
}: {
  barangays: Barangay[];
  focus?: MapFocus | null;
}) {
  const container = useRef<HTMLDivElement | null>(null);
  const map = useRef<MapLibreMap | null>(null);
  const popup = useRef<Popup | null>(null);
  const [filters, setFilters] = useState<MapFilters>(EMPTY_FILTERS);
  const [load, setLoad] = useState<LoadState>({ kind: "idle" });
  const [householdQuery, setHouseholdQuery] = useState("");
  const [householdPage, setHouseholdPage] = useState(1);
  const [visibility, setVisibility] = useState<LayerVisibility>({
    boundaries: true,
    households: true,
  });
  const visibilityRef = useRef(visibility);
  const activeRequest = useRef<AbortController | null>(null);
  const householdTerm = householdQuery.trim().toLocaleLowerCase();
  const matches =
    householdTerm && load.kind === "ready"
      ? load.households
          .filter(({ properties }) =>
            properties.ownerName.toLocaleLowerCase().includes(householdTerm),
          )
          .sort((a, b) => a.properties.ownerName.localeCompare(b.properties.ownerName))
      : [];
  const householdPageSize = DEFAULT_PAGE_SIZE;
  const visibleMatches = matches.slice(
    (householdPage - 1) * householdPageSize,
    householdPage * householdPageSize,
  );

  // Held in a ref so the moveend handler always reads current filters without
  // being torn down and rebound on every filter change. Written in an effect,
  // never during render — a render-phase ref write is unsafe under concurrent
  // rendering, where a render can be discarded and replayed.
  const filtersRef = useRef(filters);
  const selectedBarangay = useRef("");
  const barangayName = barangays.find(({ id }) => id === filters.barangayId)?.name ?? "";
  const activeFilters = [
    barangayName,
    SPECIES_FILTERS.find(({ value }) => value && value === filters.species)?.label,
    VACCINATION_STANDINGS.find(({ value }) => value === filters.vaccination)?.label,
  ].filter(Boolean);

  /*
    The two halves of a barangay group, either of which can arrive first: the
    outlines' centres, fetched once, and the households, refetched on every
    pan. The groups are rebuilt from both whenever one of them lands.
  */
  const placesRef = useRef<ReadonlyMap<string, BarangayPlace>>(new Map());
  const householdsRef = useRef<Parameters<typeof groupByBarangay>[0]>([]);

  /** Rebuilds the barangay groups from whatever is currently known. */
  const regroup = useCallback(async (m: MapLibreMap) => {
    const source = m.getSource(GROUP_SOURCE) as GeoJSONSource | undefined;
    await source?.setData(groupByBarangay(householdsRef.current, placesRef.current));
  }, []);

  const openHousehold = useCallback(
    (m: MapLibreMap, point: [number, number], details: HouseholdDetails) => {
      popup.current?.remove();
      popup.current = openHouseholdPopup(m, point, details);
    },
    [],
  );

  function setLayer(group: LayerGroup, visible: boolean) {
    const next = { ...visibilityRef.current, [group]: visible };
    visibilityRef.current = next;
    setVisibility(next);
    if (!visible && group === "households") popup.current?.remove();
    if (!map.current) return;
    applyLayerVisibility(map.current, next);
    if (group === "boundaries") observeBoundaryRendering(map.current, container.current);
  }

  function jumpToHousehold(household: HouseholdFeature) {
    const m = map.current;
    if (!m) return;
    const point = household.geometry.coordinates;
    setHouseholdQuery("");
    if (!visibility.households) setLayer("households", true);
    m.jumpTo({ center: point, zoom: Math.max(17, m.getZoom()) });
    openHousehold(m, point, household.properties);
  }

  /**
   * Fetches the households in view.
   *
   * Takes the map explicitly so an event handler can pass the instance that
   * fired it, rather than depending on the ref being populated.
   *
   * State is set FIRST and everything else sits inside the try: callers invoke
   * this as `void refresh(m)`, so a throw before the fetch would otherwise
   * leave the component in `idle` for ever with nothing in the console.
   */
  const refresh = useCallback(
    async (target?: MapLibreMap) => {
      const m = target ?? map.current;
      if (!m) return;

      activeRequest.current?.abort();
      const request = new AbortController();
      activeRequest.current = request;
      setLoad({ kind: "loading" });

      try {
        const b = m.getBounds();
        const query = new URLSearchParams({
          west: String(b.getWest()),
          south: String(b.getSouth()),
          east: String(b.getEast()),
          north: String(b.getNorth()),
        });

        const f = filtersRef.current;
        if (f.barangayId) query.set("barangayId", f.barangayId);
        if (f.species) query.set("species", f.species);
        if (f.vaccination) query.set("vaccination", f.vaccination);

        const response = await fetch(`/api/map/households?${query}`, { signal: request.signal });
        if (request.signal.aborted) return;
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as { message?: string } | null;
          if (request.signal.aborted) return;
          setLoad({
            kind: "error",
            message: body?.message ?? `The map data could not be loaded (${response.status}).`,
          });
          return;
        }

        const collection = await response.json();
        if (request.signal.aborted) return;
        const source = m.getSource(SOURCE) as GeoJSONSource | undefined;

        /*
        Awaited. `setData` returns a promise in this version of MapLibre, and
        without this the panel announced "N households" before the source had
        actually taken the data — a ready state describing a map that was still
        empty. Caught by no-floating-promises, not by anything visible on a
        fast local connection.
      */
        await source?.setData(collection);
        if (request.signal.aborted) return;

        // The same households, gathered by barangay for the zoomed-out view.
        householdsRef.current = collection.features;
        await regroup(m);

        if (!request.signal.aborted) setLoad({ kind: "ready", households: collection.features });
      } catch {
        if (!request.signal.aborted)
          setLoad({ kind: "error", message: "The map data could not be loaded." });
      }
    },
    [regroup],
  );

  useEffect(() => {
    if (!container.current || map.current) return;

    const m = new MapLibreMap({
      container: container.current,
      style: STYLE_URL,
      /*
        Opened on one household when asked, on the city otherwise.

        Zoom 17 rather than the city default: somebody who followed "Show on
        the map" from a record wants to see which building it is, and being
        dropped at city zoom to hunt for a pin among clusters is the same
        answer they already had.
      */
      center: focus ? [focus.longitude, focus.latitude] : PILOT_CENTER,
      zoom: focus ? 17 : PILOT_ZOOM,
      maxBounds: CITY_BOUNDS,
      attributionControl: { compact: true },
    });
    map.current = m;

    m.addControl(new NavigationControl({ showCompass: false }), "top-right");

    // Started now so it runs alongside the style download; applied inside
    // `load`, where the source it feeds exists. See the note further down.
    const outlines = fetch("/api/map/barangays")
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null);

    m.on("load", () => {
      /*
        Barangay outlines, added BEFORE the household source so their layers sit
        underneath the pins. MapLibre draws in insertion order, and a fill drawn
        afterwards would cover the very dots the screen exists to show.

        `barangays.boundary` has existed since migration 002 and nothing ever
        read it, so the map drew households on a blank basemap. A pin with no
        boundary around it answers "where is this household" and not "which
        barangay is under-covered", which is the question a vaccination round is
        planned from.

        This renders NOTHING until real geometry is imported — no polygons ship
        with this project and they are deliberately not invented, because these
        lines decide whether a real household counts as inside the pilot. See
        `supabase/import-barangay-boundaries.mjs`. An empty collection is the
        honest picture of "no boundary data"; a guessed outline would look
        authoritative and be wrong.
      */
      m.addSource(BOUNDARY_SOURCE, {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });

      m.addLayer({
        id: "barangay-fill",
        type: "fill",
        source: BOUNDARY_SOURCE,
        paint: {
          // Barely there. The fill exists to separate one district from the
          // next, not to compete with the pins for attention — and a saturated
          // wash under coloured dots would change how those colours read.
          "fill-color": "#295fd4",
          "fill-opacity": 0.06,
        },
      });

      m.addLayer({
        id: "barangay-outline",
        type: "line",
        source: BOUNDARY_SOURCE,
        paint: {
          "line-color": "#295fd4",
          "line-opacity": 0.45,
          // Thinner when zoomed out, where eighty outlines at a uniform width
          // read as a single dark mesh rather than as districts.
          "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.6, 13, 1.2, 16, 2],
        },
      });

      m.addLayer({
        id: "barangay-label",
        type: "symbol",
        source: BOUNDARY_SOURCE,
        // Only alongside the pins. Below this the group bubbles carry the
        // barangay names themselves, and two labels for one district is
        // clutter rather than redundancy.
        minzoom: PIN_ZOOM,
        layout: {
          "text-field": ["get", "name"],
          // Named, because the default fontstack is one this style's glyph
          // server does not have: it answers 404 and MapLibre falls back to
          // rendering each glyph locally.
          "text-font": ["Noto Sans Regular"],
          "text-size": 11,
          "text-allow-overlap": false,
        },
        paint: {
          "text-color": "#295fd4",
          // A halo, because the label sits over a basemap whose colour this
          // does not control.
          "text-halo-color": "#ffffff",
          "text-halo-width": 1.2,
        },
      });

      void outlines.then((collection) => {
        if (!collection) return;
        const source = m.getSource(BOUNDARY_SOURCE) as
          { setData: (data: unknown) => void } | undefined;
        if (!source) return;
        source.setData(collection);

        /*
          The outlines are also where the barangay groups are placed. Their
          centres come from the polygons rather than from an average of the
          households in view, which would slide about as panning loaded a
          different subset of the same district.
        */
        placesRef.current = barangayPlaces(collection.features ?? []);
        void regroup(m);
        zoomToBarangay(m, placesRef.current.get(selectedBarangay.current));

        /*
          Whether the districts are actually on the canvas, on the element.

          Deliberately read back from the MAP rather than counted off the
          response. The first version of this recorded the length of what was
          fetched, which is a fact about the network and not about the screen —
          and the mutation harness proved the point immediately: deleting
          `setData` left the attribute reporting eighty outlines over a blank
          basemap, and the test that watched it stayed green.

          `queryRenderedFeatures` can only answer once the data is in the
          source and the layer has drawn, so it cannot be satisfied by a fetch
          alone. That is the whole reason it is used here.
        */
        observeBoundaryRendering(m, container.current);
      });

      m.addSource(SOURCE, {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
        cluster: true,
        // Tighter than it was, and now only ever seen at pin zooms: pins that
        // land on top of one another still need merging, but the wide view
        // belongs to the barangay groups below.
        clusterRadius: 28,
        clusterMaxZoom: 16,
      });

      m.addLayer({
        id: "clusters",
        type: "circle",
        source: SOURCE,
        filter: ["has", "point_count"],
        minzoom: PIN_ZOOM - FADE,
        paint: {
          "circle-color": GROUP_COLOR,
          "circle-opacity": [
            "interpolate",
            ["linear"],
            ["zoom"],
            PIN_ZOOM - FADE,
            0,
            PIN_ZOOM,
            0.85,
          ],
          // Size by count so density is readable without counting dots.
          "circle-radius": ["step", ["get", "point_count"], 16, 10, 22, 50, 30],
        },
      });

      m.addLayer({
        id: "cluster-count",
        type: "symbol",
        source: SOURCE,
        filter: ["has", "point_count"],
        minzoom: PIN_ZOOM - FADE,
        layout: {
          "text-field": "{point_count_abbreviated}",
          "text-font": ["Noto Sans Bold"],
          "text-size": 12,
        },
        paint: {
          "text-color": "#ffffff",
          "text-opacity": ["interpolate", ["linear"], ["zoom"], PIN_ZOOM - FADE, 0, PIN_ZOOM, 1],
        },
      });

      m.addLayer({
        id: "household",
        type: "circle",
        source: SOURCE,
        filter: ["!", ["has", "point_count"]],
        minzoom: PIN_ZOOM - FADE,
        paint: {
          // Colour carries vaccination risk, but every popup also states it in
          // words — colour is never the only carrier of meaning.
          "circle-color": [
            "match",
            ["get", "worstVaccinationStanding"],
            VACCINATION_STANDINGS[0].value,
            VACCINATION_STANDINGS[0].color,
            VACCINATION_STANDINGS[1].value,
            VACCINATION_STANDINGS[1].color,
            VACCINATION_STANDINGS[2].value,
            VACCINATION_STANDINGS[2].color,
            VACCINATION_STANDINGS[3].color,
          ],
          "circle-radius": 8,
          "circle-stroke-width": 2,
          "circle-stroke-color": "#ffffff",
          // Faded in as the groups fade out, so a household separating from
          // its barangay's count reads as a zoom rather than as a redraw.
          "circle-opacity": ["interpolate", ["linear"], ["zoom"], PIN_ZOOM - FADE, 0, PIN_ZOOM, 1],
          "circle-stroke-opacity": [
            "interpolate",
            ["linear"],
            ["zoom"],
            PIN_ZOOM - FADE,
            0,
            PIN_ZOOM,
            1,
          ],
        },
      });

      /*
        The same households, one bubble per barangay, at every zoom below the
        pins.

        Clustered in turn, so widening the view merges neighbouring districts
        into "4 barangays" rather than stacking eighty bubbles on top of one
        another. The count inside a merged bubble is still households, not
        districts — the sum is what a planner is reading.
      */
      m.addSource(GROUP_SOURCE, {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
        cluster: true,
        // Wide enough that two district bubbles never sit on each other's
        // label: in the poblacion, where eighty-odd barangays are a few
        // hundred metres across, a tighter radius left names unreadable.
        clusterRadius: 56,
        clusterMaxZoom: PIN_ZOOM - 1,
        clusterProperties: { households: ["+", ["get", "households"]] },
      });

      m.addLayer({
        id: "barangay-group",
        type: "circle",
        source: GROUP_SOURCE,
        maxzoom: PIN_ZOOM,
        paint: {
          "circle-color": "#295fd4",
          "circle-opacity": [
            "interpolate",
            ["linear"],
            ["zoom"],
            PIN_ZOOM - FADE,
            0.9,
            PIN_ZOOM,
            0,
          ],
          // A white ring, which the pin-level clusters do not have: at a
          // glance it is what separates "a district" from "some households
          // close together".
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 2,
          "circle-stroke-opacity": [
            "interpolate",
            ["linear"],
            ["zoom"],
            PIN_ZOOM - FADE,
            0.9,
            PIN_ZOOM,
            0,
          ],
          // Sized by households, so density is readable without reading.
          "circle-radius": ["step", ["get", "households"], 16, 10, 21, 50, 27, 200, 33],
        },
      });

      m.addLayer({
        id: "barangay-group-count",
        type: "symbol",
        source: GROUP_SOURCE,
        maxzoom: PIN_ZOOM,
        layout: {
          "text-field": ["to-string", ["get", "households"]],
          "text-font": ["Noto Sans Bold"],
          "text-size": 12,
          // The count is the point of the bubble; it may not be dropped for
          // want of room the way a name may.
          "text-allow-overlap": true,
        },
        paint: {
          "text-color": "#ffffff",
          "text-opacity": ["interpolate", ["linear"], ["zoom"], PIN_ZOOM - FADE, 1, PIN_ZOOM, 0],
        },
      });

      m.addLayer({
        id: "barangay-group-name",
        type: "symbol",
        source: GROUP_SOURCE,
        maxzoom: PIN_ZOOM,
        layout: {
          // A merged bubble says how many districts it swallowed; a single one
          // says which district it is. "Barangay" is dropped from the name —
          // all eighty of them start with it.
          "text-field": [
            "case",
            ["has", "point_count"],
            ["concat", ["to-string", ["get", "point_count"]], " barangays"],
            ["get", "label"],
          ],
          "text-font": ["Noto Sans Regular"],
          "text-size": 11,
          "text-anchor": "top",
          // Below the bubble, and clear of it at every size it takes.
          "text-offset": [
            "step",
            ["get", "households"],
            ["literal", [0, 1.5]],
            10,
            ["literal", [0, 1.9]],
            50,
            ["literal", [0, 2.4]],
            200,
            ["literal", [0, 2.9]],
          ],
          "text-allow-overlap": false,
        },
        paint: {
          "text-color": "#295fd4",
          "text-halo-color": "#ffffff",
          "text-halo-width": 1.2,
          "text-opacity": ["interpolate", ["linear"], ["zoom"], PIN_ZOOM - FADE, 1, PIN_ZOOM, 0],
        },
      });

      /*
        Which of the two states the eye is actually on.

        Inside the crossfade both are drawn and both are clickable, so without
        this a tap in that band would open a popup AND fly somewhere else. The
        half that is more opaque takes the click.
      */
      const pinsLead = () => m.getZoom() >= PIN_ZOOM - FADE / 2;

      /*
        A tap on a group goes into it: a merged bubble splits into the
        barangays it holds, and a single barangay opens at its own outline,
        where the households inside it are pins.
      */
      m.on("click", "barangay-group", (event: MapLayerMouseEvent) => {
        if (pinsLead()) return;
        const feature = event.features?.[0];
        if (!feature) return;

        const clusterId = feature.properties.cluster_id as number | undefined;
        if (typeof clusterId === "number") {
          const source = m.getSource(GROUP_SOURCE) as GeoJSONSource;
          void source.getClusterExpansionZoom(clusterId).then((zoom) => {
            m.easeTo({ center: pointCoordinates(feature.geometry), zoom });
          });
          return;
        }

        const p = feature.properties as Record<string, number>;
        const camera = m.cameraForBounds(
          [
            [p.west, p.south],
            [p.east, p.north],
          ],
          { padding: 48 },
        );

        m.easeTo({
          center: camera?.center ?? pointCoordinates(feature.geometry),
          /*
            Never short of the pins. Fitting a large barangay can land at a
            zoom that still shows the bubble that was just tapped, which is a
            tap that appears to have done nothing.
          */
          zoom: Math.max(typeof camera?.zoom === "number" ? camera.zoom : PIN_ZOOM, PIN_ZOOM),
        });
      });

      m.on("click", "clusters", (event: MapLayerMouseEvent) => {
        if (!pinsLead()) return;
        const feature = event.features?.[0];
        if (!feature) return;
        const source = m.getSource(SOURCE) as GeoJSONSource;
        void source
          .getClusterExpansionZoom(feature.properties.cluster_id as number)
          .then((zoom) => {
            m.easeTo({
              center: pointCoordinates(feature.geometry),
              zoom,
            });
          });
      });

      m.on("click", "household", (event: MapLayerMouseEvent) => {
        if (!pinsLead()) return;
        const feature = event.features?.[0];
        if (!feature) return;

        openHousehold(
          m,
          pointCoordinates(feature.geometry),
          feature.properties as HouseholdDetails,
        );
      });

      for (const layer of ["clusters", "household", "barangay-group"]) {
        m.on("mouseenter", layer, () => {
          m.getCanvas().style.cursor = "pointer";
        });
        m.on("mouseleave", layer, () => {
          m.getCanvas().style.cursor = "";
        });
      }

      applyLayerVisibility(m, visibilityRef.current);
      void refresh(m);
    });

    m.on("moveend", () => void refresh(m));

    /*
      The outlines, requested once and applied when there is somewhere to put
      them.

      Not fetched on every pan like the households: boundaries do not depend on
      the viewport or on the filters, and re-downloading eighty polygons
      because somebody adjusted a species filter is the kind of waste a
      municipal connection notices. The endpoint sets a short private cache for
      the same reason.

      The request starts here, next to the map's own construction, so it runs
      alongside the style download rather than after it. But the SOURCE it
      feeds is created in the `load` handler, and for as long as this fetch
      also applied its result here it was a race: whenever the network beat the
      style, `getSource` returned undefined, `setData` was a no-op on nothing,
      and — because the fetch happens exactly once — the outlines were gone for
      the life of the map.

      That bug sat here unseen for as long as the endpoint returned an empty
      collection, because a map drawn from no outlines and a map that dropped
      its outlines look identical. It appeared the moment real geometry was
      loaded. So the promise is created here and awaited inside `load`, where
      the source is guaranteed to exist.

      A failure is still swallowed on purpose. The households are the point of
      the screen; losing the district outlines is a degraded map, and refusing
      to draw the pins because the outlines did not arrive would turn a
      cosmetic problem into an outage.
    */

    return () => {
      activeRequest.current?.abort();
      popup.current?.remove();
      m.remove();
      map.current = null;
    };
    /*
      `focus` is deliberately not a dependency.

      It decides where the map OPENS, once. Rebuilding the map when it changes
      would tear down and recreate the whole renderer — losing the viewport
      somebody had panned to — for a value that arrives from the server with
      the page and never changes while that page is open. A caller who wants
      to move an existing map should ease it, not replace it.
    */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openHousehold, refresh]);

  // Publish the current filters and re-query, without waiting for a pan.
  useEffect(() => {
    const barangayChanged = selectedBarangay.current !== barangayName;
    selectedBarangay.current = barangayName;
    filtersRef.current = filters;
    const m = map.current;
    if (!m?.getSource(SOURCE)) return;
    if (barangayChanged) zoomToBarangay(m, placesRef.current.get(barangayName));
    void refresh(m);
  }, [barangayName, filters, refresh]);

  return (
    <div className="space-y-3">
      <fieldset className="grid gap-2 sm:grid-cols-4">
        <legend className="sr-only">Filter households</legend>

        <Select
          id="filter-barangay"
          label="Barangay"
          value={filters.barangayId}
          onChange={(v) => {
            setHouseholdPage(1);
            setFilters((s) => ({ ...s, barangayId: v }));
          }}
          options={[
            { value: "", label: "All barangays" },
            ...barangays.map((b) => ({ value: b.id, label: b.name })),
          ]}
        />
        <Select
          id="filter-species"
          label="Species"
          value={filters.species}
          onChange={(v) => {
            setHouseholdPage(1);
            setFilters((s) => ({ ...s, species: v }));
          }}
          options={SPECIES_FILTERS}
        />
        <Select
          id="filter-vaccination"
          label="Vaccination"
          value={filters.vaccination}
          onChange={(v) => {
            setHouseholdPage(1);
            setFilters((s) => ({ ...s, vaccination: v }));
          }}
          options={[{ value: "", label: "Any vaccination status" }, ...VACCINATION_STANDINGS]}
        />
        {activeFilters.length ? (
          <button
            type="button"
            onClick={() => {
              setHouseholdPage(1);
              setFilters(EMPTY_FILTERS);
            }}
            className="border-border-strong hover:bg-surface-sunken min-h-11 self-end rounded-lg border px-3 text-sm"
          >
            Clear filters
          </button>
        ) : null}
      </fieldset>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="household-jump" className="mb-1 block text-xs font-medium">
            Jump to a household
          </label>
          <input
            id="household-jump"
            type="search"
            value={householdQuery}
            onChange={(event) => {
              setHouseholdQuery(event.target.value);
              setHouseholdPage(1);
            }}
            placeholder="Search by household name"
            autoComplete="off"
            aria-describedby="household-jump-scope"
            className="border-border-strong bg-surface-raised min-h-11 w-full rounded-lg border px-3 text-sm"
          />
          <p id="household-jump-scope" className="text-text-muted mt-1 text-xs">
            Searches households in the current map view and filters.
          </p>
          {matches.length ? (
            <>
              <ul aria-label="Matching households" className="mt-1 space-y-1">
                {visibleMatches.map((household) => {
                  const { ownerId, ownerName, barangayName } = household.properties;
                  return (
                    <li key={ownerId}>
                      <button
                        type="button"
                        onClick={() => jumpToHousehold(household)}
                        className="border-border-strong hover:bg-surface-sunken min-h-11 w-full rounded-lg border px-3 text-left text-sm"
                      >
                        {ownerName}
                        {barangayName ? (
                          <span className="text-text-muted"> · {barangayName}</span>
                        ) : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
              <ClientPagination
                page={householdPage}
                total={matches.length}
                pageSize={householdPageSize}
                noun="matching households"
                onPage={setHouseholdPage}
              />
            </>
          ) : householdTerm && load.kind === "ready" ? (
            <p role="status" className="text-text-muted mt-1 text-sm">
              No matching households in this view.
            </p>
          ) : null}
        </div>
        <fieldset className="flex flex-wrap items-start gap-x-4">
          <legend className="mb-1 text-xs font-medium">Map layers</legend>
          {MAP_LAYERS.map(({ id, label }) => (
            <label key={id} className="flex min-h-11 items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={visibility[id]}
                onChange={(event) => setLayer(id, event.target.checked)}
              />
              {label}
            </label>
          ))}
        </fieldset>
      </div>

      <p aria-live="polite" className="text-text-subtle text-xs">
        {load.kind === "loading"
          ? "Loading households…"
          : load.kind === "ready"
            ? `${load.households.length} household${load.households.length === 1 ? "" : "s"} in view${activeFilters.length ? ` · ${activeFilters.join(" · ")}` : ""}`
            : load.kind === "error"
              ? load.message
              : ""}
      </p>
      <ul
        aria-label="Map legend"
        className="text-text-muted flex flex-wrap gap-x-4 gap-y-2 text-xs"
      >
        {VACCINATION_STANDINGS.map(({ value, label, color }) => (
          <li key={value} className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className="size-2.5 rounded-full"
              style={{ backgroundColor: color }}
            />
            {label}
          </li>
        ))}
        <li className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className="text-primary-fg inline-flex size-5 items-center justify-center rounded-full"
            style={{ backgroundColor: GROUP_COLOR }}
          >
            3
          </span>
          Barangay count bubbles
        </li>
      </ul>

      <div
        ref={container}
        role="application"
        aria-label="Map of registered households"
        className="border-border-base h-[60vh] min-h-[24rem] w-full overflow-hidden rounded-xl border"
      />
    </div>
  );
}

function applyLayerVisibility(map: MapLibreMap, visibility: LayerVisibility) {
  for (const { id, layers } of MAP_LAYERS) {
    for (const layer of layers) {
      if (map.getLayer(layer)) {
        map.setLayoutProperty(layer, "visibility", visibility[id] ? "visible" : "none");
      }
    }
  }
}

function observeBoundaryRendering(map: MapLibreMap, container: HTMLDivElement | null) {
  if (!map.getLayer("barangay-fill")) return;
  map.once("idle", () => {
    const drawn = map.queryRenderedFeatures({ layers: ["barangay-fill"] });
    container?.setAttribute("data-boundaries", drawn.length > 0 ? "drawn" : "none");
  });
}

function openHouseholdPopup(
  map: MapLibreMap,
  [lng, lat]: [number, number],
  details: HouseholdDetails,
) {
  const standing =
    VACCINATION_STANDINGS.find(({ value }) => value === details.worstVaccinationStanding)?.label ??
    "No records";
  const directions = `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
  return new Popup({ closeButton: true, maxWidth: "280px" })
    .setLngLat([lng, lat])
    .setHTML(
      `<div style="font-family:inherit;font-size:13px;line-height:1.45">
        <strong>${escapeHtml(details.ownerName)}</strong><br />
        ${escapeHtml(details.barangayName || "No barangay recorded")}<br />
        ${Number(details.petCount)} pet${Number(details.petCount) === 1 ? "" : "s"} · Vaccination: ${standing}<br />
        <a href="/owners/${encodeURIComponent(details.ownerId)}">Open record</a>
        &nbsp;·&nbsp;
        <a href="${directions}" target="_blank" rel="noopener noreferrer">Directions</a>
      </div>`,
    )
    .addTo(map);
}

function zoomToBarangay(map: MapLibreMap, place?: BarangayPlace) {
  if (!place) return;
  map.fitBounds(place.bounds, { padding: 40, maxZoom: 17, animate: false });
}

function Select({
  id,
  label,
  value,
  onChange,
  options,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
}) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium">
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="border-border-strong bg-surface-raised min-h-11 w-full rounded-lg border px-2 text-sm"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/**
 * Narrows a feature geometry to a point's coordinates.
 *
 * Avoids depending on the global GeoJSON namespace, which is not a direct
 * dependency here and would tie this file to a transitive @types package.
 */
function pointCoordinates(geometry: unknown): [number, number] {
  const coords = (geometry as { coordinates?: unknown }).coordinates;
  if (Array.isArray(coords) && typeof coords[0] === "number" && typeof coords[1] === "number") {
    return [coords[0], coords[1]];
  }
  return [0, 0];
}

/** Popup content is built as HTML, so anything interpolated must be escaped. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
