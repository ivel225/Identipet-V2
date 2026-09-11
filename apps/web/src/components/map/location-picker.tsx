"use client";

import { useCallback, useEffect, useRef, useState } from "react";
// MapLibre 6 removed the default export; everything is a named import now.
import { MapLibreMap, Marker, NavigationControl, type MapMouseEvent } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { classifyAccuracy, type AreaGeometry, type PolygonGeometry } from "@identipet/domain";
import { accuracyCircle } from "./accuracy-circle";
import cityOutline from "./city-outline.json";
import { CITY_BOUNDS, clampToCity, PILOT_CENTER, PILOT_ZOOM, STYLE_URL } from "./config";
import {
  ACCURACY_FILL_LAYER,
  addPickerOverlays,
  updatePickerOverlays,
  type PickerOverlayData,
} from "./picker-overlays";

/**
 * Placing a household's pin by hand, on the map.
 *
 * The third way to answer "where is this house", and the one the other two
 * leave a gap for. A device fix needs the phone to be AT the house and the sky
 * to cooperate; typing coordinates needs somebody to already have them, in
 * decimal degrees, in the right order. Neither describes a clerk at a counter
 * with a household in front of them saying "the blue roof past the chapel",
 * which is how an address is actually given here — Cagayan de Oro's streets are
 * not uniformly numbered and a barangay plus a landmark is often the whole of
 * it.
 *
 * So: click to place, drag to correct. The point that comes out is recorded as
 * `manual_pin`, which is what it is — the register should never claim a
 * satellite saw a house that somebody pointed at on a screen.
 *
 * ## Accuracy is deliberately not invented
 *
 * A dropped pin has no measurable accuracy. The field is left blank rather
 * than filled with a plausible number, because "±10 m" beside a point somebody
 * guessed is worse than an admitted blank: it survives into reports and
 * planning as though it were measured.
 *
 * ## It is not the only way in
 *
 * A map is a pointing device and pointing is not available to everyone. The
 * numeric fields stay, they stay usable on their own, and the pin writes into
 * them rather than around them — so what a keyboard user types and what a
 * mouse user drops are the same value taking the same path. The pin itself is
 * a real button and moves under the arrow keys for the same reason.
 */

export interface PickedPoint {
  longitude: number;
  latitude: number;
}

/**
 * How far one arrow-key press moves the pin.
 *
 * Scaled to the view rather than fixed in degrees: at city zoom a fixed step
 * is invisible, and at building zoom the same step throws the pin down the
 * street. A step of roughly two pixels' worth of ground keeps a press feeling
 * like a nudge at every zoom.
 */
function nudgeDegrees(zoom: number): number {
  return 360 / 2 ** (zoom + 8);
}

export function LocationPicker({
  value,
  onChange,
  accuracyM = null,
  barangayOutline = null,
}: {
  value: PickedPoint | null;
  onChange: (point: PickedPoint) => void;
  /** The measured accuracy of `value`, when it is a device reading. */
  accuracyM?: number | null;
  /** The outline of the barangay on the household's record, if known. */
  barangayOutline?: AreaGeometry | null;
}) {
  const container = useRef<HTMLDivElement | null>(null);
  const map = useRef<MapLibreMap | null>(null);
  const marker = useRef<Marker | null>(null);
  const [ready, setReady] = useState(false);
  const [basemapFailed, setBasemapFailed] = useState(false);

  /*
    What is drawn under the pin, held in a ref so the `load` handler — which
    runs once, whenever the style arrives — applies the latest data rather
    than whatever existed when the map was built. See `picker-overlays.ts`.
  */
  const overlays = useRef<PickerOverlayData>({
    city: cityOutline as unknown as PolygonGeometry,
    barangay: barangayOutline,
    accuracy: null,
    accuracyPoor: false,
  });

  /**
   * Whether the accuracy circle is on the canvas, on the element.
   *
   * Read back from the map, for the reason `household-map.tsx` gives: a
   * count taken off the data proves nothing about the screen.
   */
  const readBack = useCallback((instance: MapLibreMap) => {
    instance.once("idle", () => {
      const drawn = instance.queryRenderedFeatures({ layers: [ACCURACY_FILL_LAYER] });
      container.current?.setAttribute("data-accuracy-circle", drawn.length > 0 ? "drawn" : "none");
    });
  }, []);

  /*
    The callback the map handlers see, without making them depend on it.

    `onChange` is re-created on every render of the form above, and a map
    rebuilt on every keystroke is a map that never finishes loading. The
    handlers read the current callback through this ref instead, so the map is
    built once and still calls today's function.
  */
  const notify = useRef(onChange);
  useEffect(() => {
    notify.current = onChange;
  }, [onChange]);

  /** Moves the pin, keeps it inside the pilot, and reports it upward. */
  const placeAt = useCallback((longitude: number, latitude: number) => {
    const [lng, lat] = clampToCity(longitude, latitude);
    marker.current?.setLngLat([lng, lat]);
    /*
      The first tap is also what puts the pin on the map. Until then there is
      no marker at all, deliberately: a pin sitting on the pilot centre before
      anybody has chosen anything looks exactly like a placed one, and a clerk
      who reads it that way saves a household at the middle of the city. An
      empty map cannot be misread.
    */
    if (map.current) marker.current?.addTo(map.current);
    notify.current({ longitude: Number(lng.toFixed(6)), latitude: Number(lat.toFixed(6)) });
  }, []);

  useEffect(() => {
    if (!container.current || map.current) return;

    const start: [number, number] = value ? [value.longitude, value.latitude] : PILOT_CENTER;

    const instance = new MapLibreMap({
      container: container.current,
      style: STYLE_URL,
      center: start,
      // Closer than the overview map: this one is used to identify a building,
      // not to compare barangays.
      zoom: value ? 17 : PILOT_ZOOM,
      maxBounds: CITY_BOUNDS,
      attributionControl: { compact: true },
    });

    instance.addControl(new NavigationControl({ showCompass: false }), "top-right");

    /*
      A real button, so it is reachable, announced, and operable without a
      mouse. MapLibre's default marker is an SVG with no role and no tab stop —
      fine as a label on a map of many, useless as the single control that
      decides where a household is recorded.
    */
    const pin = document.createElement("button");
    pin.type = "button";
    pin.setAttribute("aria-label", "Household pin. Use the arrow keys to move it.");
    pin.className =
      "block h-6 w-6 -translate-y-1/2 cursor-grab rounded-full border-2 border-white " +
      "bg-[color:var(--color-primary)] shadow-md focus-visible:outline-2 " +
      "focus-visible:outline-offset-2 focus-visible:outline-[color:var(--color-primary)]";

    const placed = new Marker({ element: pin, draggable: true, anchor: "center" }).setLngLat(start);
    // Shown only when there is genuinely a point to show. See `placeAt`.
    if (value) placed.addTo(instance);

    placed.on("dragend", () => {
      const at = placed.getLngLat();
      placeAt(at.lng, at.lat);
    });

    pin.addEventListener("keydown", (event) => {
      const step = nudgeDegrees(instance.getZoom());
      const moves: Record<string, [number, number]> = {
        ArrowUp: [0, step],
        ArrowDown: [0, -step],
        ArrowLeft: [-step, 0],
        ArrowRight: [step, 0],
      };
      const move = moves[event.key];
      if (!move) return;

      // Otherwise MapLibre pans the map by the same arrow key at the same
      // moment, the pin keeps its place on screen, and it looks as though the
      // key did nothing.
      event.preventDefault();
      event.stopPropagation();

      const current = placed.getLngLat();
      placeAt(current.lng + move[0], current.lat + move[1]);
    });

    instance.on("click", (event: MapMouseEvent) => {
      placeAt(event.lngLat.lng, event.lngLat.lat);
    });

    /*
      Ready as soon as the map object exists, not on `load`.

      `load` waits for the basemap style, which comes from a third party over
      the same municipal connection this app is meant to survive. Placing a pin
      does not need tiles — the coordinates are the map's, not the picture's —
      so a clerk on a bad line gets a usable control and a plain warning rather
      than a spinner that never resolves.
    */
    instance.on("error", () => setBasemapFailed(true));

    instance.on("load", () => {
      addPickerOverlays(instance, overlays.current);
      readBack(instance);
    });

    map.current = instance;
    marker.current = placed;
    setReady(true);

    return () => {
      instance.remove();
      map.current = null;
      marker.current = null;
    };
    // Built once. `value` seeds the initial view; later changes move the pin
    // through the effect below rather than rebuilding the map under the user.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placeAt, readBack]);

  /*
    The circle follows the reading and the outline follows the record.

    Keyed on the numbers rather than on `value`, which the form above rebuilds
    on every render: redrawing on identity would repaint the overlays on every
    keystroke for no change.
  */
  const longitude = value?.longitude;
  const latitude = value?.latitude;
  useEffect(() => {
    overlays.current = {
      city: cityOutline as unknown as PolygonGeometry,
      barangay: barangayOutline,
      accuracy:
        longitude === undefined || latitude === undefined
          ? null
          : accuracyCircle(longitude, latitude, accuracyM),
      accuracyPoor: classifyAccuracy(accuracyM) === "poor",
    };
    if (map.current && updatePickerOverlays(map.current, overlays.current)) {
      readBack(map.current);
    }
  }, [longitude, latitude, accuracyM, barangayOutline, readBack]);

  /*
    Keeps the pin in step with a value that changed elsewhere — a device fix
    taken while the map is open, or coordinates typed into the fields below.
    Without this the map would quietly disagree with the numbers about to be
    submitted, and the map is the more believable of the two.
  */
  useEffect(() => {
    if (!value || !marker.current || !map.current) return;
    marker.current.addTo(map.current);
    const at = marker.current.getLngLat();
    if (Math.abs(at.lng - value.longitude) < 1e-9 && Math.abs(at.lat - value.latitude) < 1e-9) {
      return;
    }
    marker.current.setLngLat([value.longitude, value.latitude]);
    map.current.easeTo({ center: [value.longitude, value.latitude], duration: 300 });
  }, [value]);

  return (
    <div className="space-y-2">
      <div
        ref={container}
        data-testid="location-picker-map"
        className="border-border-base h-64 w-full overflow-hidden rounded-lg border sm:h-80"
      />

      {basemapFailed ? (
        <p
          role="status"
          className="border-warning/40 bg-warning-soft text-warning rounded-lg border p-2 text-xs"
        >
          The background map could not be loaded. The pin still records a point, but you cannot see
          what you are pointing at — check the coordinates below before saving.
        </p>
      ) : null}

      {/*
        The component's own readiness signal, and the readback of what was
        chosen. Both jobs on purpose: a pin on a map is not a value anybody can
        check, and this is the sentence a clerk reads back to the household.
      */}
      <p role="status" className="text-text-muted text-xs">
        {!ready
          ? "Preparing the map…"
          : value
            ? `Pin placed at ${value.longitude.toFixed(6)}, ${value.latitude.toFixed(6)}. Drag it, or tap the map, to move it.`
            : "Tap the map to place the pin, then drag it to fine-tune."}
      </p>
    </div>
  );
}
