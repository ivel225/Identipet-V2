import type { MapLibreMap } from "maplibre-gl";
import type { AreaGeometry, PolygonGeometry } from "@identipet/domain";

/**
 * What the pin picker draws under the pin: the city, the household's
 * barangay, and the ground a GPS reading could have come from.
 *
 * Kept out of `location-picker.tsx` because the map there is built once and
 * these change on every reading and every pin move, and because the rule
 * that bit the household map applies here too: a GeoJSON source only exists
 * after `load`, so data that arrives earlier has to be held and applied then,
 * or it is silently dropped for the life of the map. `updatePickerOverlays`
 * says whether it could apply anything, so the caller knows to try again.
 */

export interface PickerOverlayData {
  city: AreaGeometry | null;
  barangay: AreaGeometry | null;
  accuracy: PolygonGeometry | null;
  /** Whether the reading behind `accuracy` is worse than POOR_FIX_ACCURACY_M. */
  accuracyPoor: boolean;
}

const CITY = "picker-city";
const BARANGAY = "picker-barangay";
const ACCURACY = "picker-accuracy";

// The household map's district blue, so a barangay reads the same on both maps.
const DISTRICT = "#295fd4";
const CITY_LINE = "#334155";
const FIX = "#1d4ed8";
// Amber, for a reading the form is already warning about.
const POOR_FIX = "#b45309";

/*
  Cast because the domain's geometry types are readonly tuples, which is what
  keeps a transposed pair from type-checking, and MapLibre's GeoJSON types are
  mutable arrays. The shape is identical.
*/
function collection(geometry: AreaGeometry | null): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: geometry ? [{ type: "Feature", properties: {}, geometry }] : [],
  } as unknown as GeoJSON.FeatureCollection;
}

/** Adds the sources and layers. Call once, from the map's `load` handler. */
export function addPickerOverlays(map: MapLibreMap, data: PickerOverlayData): void {
  map.addSource(CITY, { type: "geojson", data: collection(data.city) });
  map.addSource(BARANGAY, { type: "geojson", data: collection(data.barangay) });
  map.addSource(ACCURACY, { type: "geojson", data: collection(data.accuracy) });

  map.addLayer({
    id: "picker-barangay-fill",
    type: "fill",
    source: BARANGAY,
    paint: { "fill-color": DISTRICT, "fill-opacity": 0.07 },
  });
  map.addLayer({
    id: "picker-barangay-line",
    type: "line",
    source: BARANGAY,
    paint: { "line-color": DISTRICT, "line-opacity": 0.75, "line-width": 2 },
  });
  map.addLayer({
    id: "picker-city-line",
    type: "line",
    source: CITY,
    // Dashed and grey: the edge of the register, not a district of it.
    paint: {
      "line-color": CITY_LINE,
      "line-opacity": 0.6,
      "line-width": 1.5,
      "line-dasharray": [3, 2],
    },
  });
  map.addLayer({
    id: "picker-accuracy-fill",
    type: "fill",
    source: ACCURACY,
    paint: { "fill-color": data.accuracyPoor ? POOR_FIX : FIX, "fill-opacity": 0.12 },
  });
  map.addLayer({
    id: "picker-accuracy-line",
    type: "line",
    source: ACCURACY,
    paint: {
      "line-color": data.accuracyPoor ? POOR_FIX : FIX,
      "line-opacity": 0.7,
      "line-width": 1.5,
    },
  });
}

/**
 * Applies new overlay data. Returns false when the map has not loaded yet, so
 * the caller keeps the data and `addPickerOverlays` picks it up on `load`.
 */
export function updatePickerOverlays(map: MapLibreMap, data: PickerOverlayData): boolean {
  const sources = [
    [CITY, data.city],
    [BARANGAY, data.barangay],
    [ACCURACY, data.accuracy],
  ] as const;

  for (const [id] of sources) {
    if (!map.getSource(id)) return false;
  }
  for (const [id, geometry] of sources) {
    (map.getSource(id) as unknown as { setData: (d: unknown) => void }).setData(
      collection(geometry),
    );
  }

  const colour = data.accuracyPoor ? POOR_FIX : FIX;
  map.setPaintProperty("picker-accuracy-fill", "fill-color", colour);
  map.setPaintProperty("picker-accuracy-line", "line-color", colour);
  return true;
}

/** The layer a readback asks, to tell a drawn circle from a dropped one. */
export const ACCURACY_FILL_LAYER = "picker-accuracy-fill";
