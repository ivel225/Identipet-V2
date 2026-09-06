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
import type { Barangay } from "@identipet/domain";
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

export interface MapFilters {
  barangayId: string;
  species: string;
  status: string;
  vaccination: string;
}

const EMPTY_FILTERS: MapFilters = { barangayId: "", species: "", status: "", vaccination: "" };

type LoadState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; count: number }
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
  const [filters, setFilters] = useState<MapFilters>(EMPTY_FILTERS);
  const [load, setLoad] = useState<LoadState>({ kind: "idle" });

  // Held in a ref so the moveend handler always reads current filters without
  // being torn down and rebound on every filter change. Written in an effect,
  // never during render — a render-phase ref write is unsafe under concurrent
  // rendering, where a render can be discarded and replayed.
  const filtersRef = useRef(filters);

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
  const refresh = useCallback(async (target?: MapLibreMap) => {
    const m = target ?? map.current;
    if (!m) return;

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
      if (f.status) query.set("status", f.status);
      if (f.vaccination) query.set("vaccination", f.vaccination);

      const response = await fetch(`/api/map/households?${query}`);
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { message?: string } | null;
        setLoad({
          kind: "error",
          message: body?.message ?? `The map data could not be loaded (${response.status}).`,
        });
        return;
      }

      const collection = await response.json();
      const source = m.getSource(SOURCE) as GeoJSONSource | undefined;

      /*
        Awaited. `setData` returns a promise in this version of MapLibre, and
        without this the panel announced "N households" before the source had
        actually taken the data — a ready state describing a map that was still
        empty. Caught by no-floating-promises, not by anything visible on a
        fast local connection.
      */
      await source?.setData(collection);
      setLoad({ kind: "ready", count: collection.features.length });
    } catch {
      setLoad({ kind: "error", message: "The map data could not be loaded." });
    }
  }, []);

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
          "fill-color": "#0f766e",
          "fill-opacity": 0.06,
        },
      });

      m.addLayer({
        id: "barangay-outline",
        type: "line",
        source: BOUNDARY_SOURCE,
        paint: {
          "line-color": "#0f766e",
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
        // Only once a district is big enough on screen for its name to sit
        // inside it; below that the labels collide into unreadable clutter.
        minzoom: 12.5,
        layout: {
          "text-field": ["get", "name"],
          "text-size": 11,
          "text-allow-overlap": false,
        },
        paint: {
          "text-color": "#0f766e",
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
        m.once("idle", () => {
          const drawn = m.queryRenderedFeatures({ layers: ["barangay-fill"] });
          container.current?.setAttribute("data-boundaries", drawn.length > 0 ? "drawn" : "none");
        });
      });

      m.addSource(SOURCE, {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
        cluster: true,
        clusterRadius: 50,
        clusterMaxZoom: 15,
      });

      m.addLayer({
        id: "clusters",
        type: "circle",
        source: SOURCE,
        filter: ["has", "point_count"],
        paint: {
          "circle-color": "#0f766e",
          "circle-opacity": 0.85,
          // Size by count so density is readable without counting dots.
          "circle-radius": ["step", ["get", "point_count"], 16, 10, 22, 50, 30],
        },
      });

      m.addLayer({
        id: "cluster-count",
        type: "symbol",
        source: SOURCE,
        filter: ["has", "point_count"],
        layout: { "text-field": "{point_count_abbreviated}", "text-size": 12 },
        paint: { "text-color": "#ffffff" },
      });

      m.addLayer({
        id: "household",
        type: "circle",
        source: SOURCE,
        filter: ["!", ["has", "point_count"]],
        paint: {
          // Colour carries vaccination risk, but every popup also states it in
          // words — colour is never the only carrier of meaning.
          "circle-color": [
            "match",
            ["get", "worstVaccinationStanding"],
            "overdue",
            "#b91c1c",
            "due_soon",
            "#b45309",
            "current",
            "#15803d",
            "#64748b",
          ],
          "circle-radius": 8,
          "circle-stroke-width": 2,
          "circle-stroke-color": "#ffffff",
        },
      });

      m.on("click", "clusters", (event: MapLayerMouseEvent) => {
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
        const feature = event.features?.[0];
        if (!feature) return;

        const p = feature.properties as Record<string, string>;
        const [lng, lat] = pointCoordinates(feature.geometry);

        const standingLabel =
          p.worstVaccinationStanding === "overdue"
            ? "Overdue"
            : p.worstVaccinationStanding === "due_soon"
              ? "Due soon"
              : p.worstVaccinationStanding === "current"
                ? "Up to date"
                : "No records";

        // Directions open in Google Maps. Deliberately a plain external link:
        // building routing is out of scope and would add a dependency for a
        // problem every phone already solves.
        const directions = `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;

        new Popup({ closeButton: true, maxWidth: "280px" })
          .setLngLat([lng, lat])
          .setHTML(
            `<div style="font-family:inherit;font-size:13px;line-height:1.45">
              <strong>${escapeHtml(p.ownerName)}</strong><br />
              ${escapeHtml(p.barangayName || "No barangay recorded")}<br />
              ${p.petCount} pet${p.petCount === "1" ? "" : "s"} · Vaccination: ${standingLabel}<br />
              <a href="/owners/${encodeURIComponent(p.ownerId)}">Open record</a>
              &nbsp;·&nbsp;
              <a href="${directions}" target="_blank" rel="noopener noreferrer">Directions</a>
            </div>`,
          )
          .addTo(m);
      });

      for (const layer of ["clusters", "household"]) {
        m.on("mouseenter", layer, () => {
          m.getCanvas().style.cursor = "pointer";
        });
        m.on("mouseleave", layer, () => {
          m.getCanvas().style.cursor = "";
        });
      }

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
  }, [refresh]);

  // Publish the current filters and re-query, without waiting for a pan.
  useEffect(() => {
    filtersRef.current = filters;
    if (map.current?.isStyleLoaded()) void refresh();
  }, [filters, refresh]);

  return (
    <div className="space-y-3">
      <fieldset className="grid gap-2 sm:grid-cols-4">
        <legend className="sr-only">Filter households</legend>

        <Select
          id="filter-barangay"
          label="Barangay"
          value={filters.barangayId}
          onChange={(v) => setFilters((s) => ({ ...s, barangayId: v }))}
          options={[
            { value: "", label: "All barangays" },
            ...barangays.map((b) => ({ value: b.id, label: b.name })),
          ]}
        />
        <Select
          id="filter-species"
          label="Species"
          value={filters.species}
          onChange={(v) => setFilters((s) => ({ ...s, species: v }))}
          options={[
            { value: "", label: "Any species" },
            { value: "dog", label: "Dogs" },
            { value: "cat", label: "Cats" },
            { value: "other", label: "Other" },
          ]}
        />
        <Select
          id="filter-status"
          label="Registration"
          value={filters.status}
          onChange={(v) => setFilters((s) => ({ ...s, status: v }))}
          options={[
            { value: "", label: "Any status" },
            { value: "draft", label: "Draft" },
            { value: "pending", label: "Pending" },
            { value: "verified", label: "Verified" },
            { value: "rejected", label: "Rejected" },
          ]}
        />
        <Select
          id="filter-vaccination"
          label="Vaccination"
          value={filters.vaccination}
          onChange={(v) => setFilters((s) => ({ ...s, vaccination: v }))}
          options={[
            { value: "", label: "Any vaccination status" },
            { value: "overdue", label: "Overdue" },
            { value: "due_soon", label: "Due soon" },
            { value: "current", label: "Up to date" },
            { value: "none", label: "No records" },
          ]}
        />
      </fieldset>

      <p aria-live="polite" className="text-text-subtle text-xs">
        {load.kind === "loading"
          ? "Loading households…"
          : load.kind === "ready"
            ? `${load.count} household${load.count === 1 ? "" : "s"} in view`
            : load.kind === "error"
              ? load.message
              : ""}
      </p>

      <div
        ref={container}
        role="application"
        aria-label="Map of registered households"
        className="border-border-base h-[60vh] min-h-[24rem] w-full overflow-hidden rounded-xl border"
      />

      <p className="text-text-subtle text-xs">
        Points are registered household locations, not pets&rsquo; live positions. Only households
        inside the current view are loaded — the map never returns the whole register at once.
      </p>
    </div>
  );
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
