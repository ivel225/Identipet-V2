import { setWorkerUrl } from "maplibre-gl";

/**
 * The one description of the pilot's map, shared by every map in the app.
 *
 * There are now two — the clustered household map and the pin picker on an
 * owner's record — and they have to agree. If one of them carried its own copy
 * of `CITY_BOUNDS`, a household could be placed at a point the other map
 * cannot pan to, which reads as a lost record rather than as two constants
 * that drifted apart.
 */

export const STYLE_URL =
  process.env.NEXT_PUBLIC_MAP_STYLE_URL ?? "https://tiles.openfreemap.org/styles/liberty";

export const PILOT_CENTER: [number, number] = [
  Number(process.env.NEXT_PUBLIC_PILOT_CENTER_LNG ?? 124.6459),
  Number(process.env.NEXT_PUBLIC_PILOT_CENTER_LAT ?? 8.4772),
];

export const PILOT_ZOOM = Number(process.env.NEXT_PUBLIC_PILOT_DEFAULT_ZOOM ?? 13);

/**
 * How far a map may be panned.
 *
 * Cagayan de Oro's envelope with a little slack. Without it a stray drag takes
 * a clerk into the Macajalar Bay with no pins and no way to tell whether the
 * register is empty or the map simply is not looking at the city any more —
 * and getting back means knowing where the city was.
 *
 * Taken from the real city outline (`CITY_OUTLINE` in `@identipet/domain/city-outline`, NAMRIA/PSA COD-AB
 * admin 3), which spans 124.456–124.803 E and 8.160–8.521 N, plus about three
 * kilometres. It used to be a guess nearly twice that size in each direction.
 *
 * A box cannot follow a coastline, so on the pin picker it only stops a pin
 * leaving the map. Whether a point is actually inside the city is decided
 * against the outline itself, and reported rather than refused — see
 * `pinAdvice` in the domain package.
 */
export const CITY_BOUNDS: [[number, number], [number, number]] = [
  [124.43, 8.13],
  [124.83, 8.55],
];

/** Keeps a point inside the pilot envelope. */
export function clampToCity(longitude: number, latitude: number): [number, number] {
  const [[west, south], [east, north]] = CITY_BOUNDS;
  return [Math.min(Math.max(longitude, west), east), Math.min(Math.max(latitude, south), north)];
}

/**
 * Serve MapLibre's worker ourselves.
 *
 * MapLibre 6 starts its worker from `new Worker(new URL('./maplibre-gl-worker.mjs',
 * import.meta.url))`. Turbopack does not emit that as an asset, so the request
 * falls through to the Next.js router, returns the HTML 404 page, and the
 * browser rejects it on MIME type.
 *
 * The failure is completely silent from the app's point of view: MapLibre emits
 * no `error` event, `load` and `idle` never fire, and the map renders a blank
 * canvas that only populates if the user happens to pan. Worth the comment —
 * it is not guessable from the symptom.
 *
 * scripts/copy-maplibre-worker.mjs places the worker and its shared chunk in
 * public/maplibre/ during predev and prebuild. Calling this from the shared
 * module means a new map component cannot forget it.
 */
setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");
