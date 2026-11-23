/** Format PostgREST timestamps in UTC without dropping their fractional precision. */
export function persistedAtUtc(value: string): string {
  const utc = new Date(value).toISOString();
  const fraction = value.match(/T\d{2}:\d{2}:\d{2}(\.\d+)/)?.[1];
  return fraction ? utc.replace(/\.\d{3}Z$/, fraction + "Z") : utc;
}
