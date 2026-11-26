/**
 * Formatting and external map links for exact household locations.
 */

export function formatCoordinate(value: number): string {
  return value.toFixed(5);
}

export function openDirectionsUrl(latitude: number, longitude: number): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${latitude},${longitude}`;
}
