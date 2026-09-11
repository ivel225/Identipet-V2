/**
 * A week of scans as a line, for the phone's "Scans today" tile.
 *
 * A shape, not a chart: no axes, no values on it. The figure beside it is the
 * number to read, and the tile states the seven values in text for anybody
 * who cannot see the line. Scaled to its own maximum, with a floor of one so a
 * week of nothing is a flat line rather than a division by zero.
 */
export function Sparkline({ values, className = "" }: { values: number[]; className?: string }) {
  if (values.length === 0) return null;

  const max = Math.max(1, ...values);
  const step = values.length > 1 ? 100 / (values.length - 1) : 100;
  const points = values.map(
    (value, i) => `${(i * step).toFixed(2)},${(36 - (value / max) * 28).toFixed(2)}`,
  );
  const line = `M${points.join("L")}`;
  const area = `${line}L100,40L0,40Z`;

  return (
    <svg
      viewBox="0 0 100 40"
      preserveAspectRatio="none"
      aria-hidden="true"
      focusable="false"
      className={className}
    >
      <path d={area} fill="currentColor" fillOpacity="0.14" />
      <path
        d={line}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
