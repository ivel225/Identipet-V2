import Svg, { Path } from "react-native-svg";
import { useTheme } from "../use-theme";

/**
 * A week of scans as a line, the same shape the console draws.
 *
 * The geometry is copied from `apps/web/src/components/dashboard/sparkline.tsx`
 * — same 100x40 box, same 28-unit headroom, same scale-to-own-maximum with a
 * floor of one so a week of nothing is a flat line rather than a division by
 * zero. Two implementations of the same drawing is the point at which the two
 * dashboards stop looking like one product.
 *
 * A shape, not a chart: no axes and no values on it. The figure beside it is
 * the number to read, and the card states the week in words for anybody who
 * cannot see the line — `react-native-svg` renders no text here for a screen
 * reader to find, which is a stronger reason than the web had.
 */
export function Sparkline({ values, height = 40 }: { values: number[]; height?: number }) {
  const theme = useTheme();

  if (values.length === 0) return null;

  const max = Math.max(1, ...values);
  const step = values.length > 1 ? 100 / (values.length - 1) : 100;
  const points = values.map(
    (value, i) => `${(i * step).toFixed(2)},${(36 - (value / max) * 28).toFixed(2)}`,
  );

  const line = `M${points.join("L")}`;
  const area = `${line}L100,40L0,40Z`;

  return (
    <Svg
      width="100%"
      height={height}
      viewBox="0 0 100 40"
      // Stretch to the card's width, as the web's does. The line is a trend,
      // not a measurement, so distorting its aspect costs nothing.
      preserveAspectRatio="none"
    >
      <Path d={area} fill={theme.color.primary} fillOpacity={0.14} />
      <Path
        d={line}
        fill="none"
        stroke={theme.color.primary}
        strokeWidth={1.75}
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </Svg>
  );
}
