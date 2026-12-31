import { compactCount, rollDirection } from "../../utils/counts.ts";

const integer = new Intl.NumberFormat("en-GB");

// Invert the time component of the portal's cubic-bezier(.27, .06, .19, 1).
// The canvas has a single frame clock, so it needs no independent digit timers.
function progress(seconds: number) {
  if (seconds <= 0) return 0;
  if (seconds >= 0.39) return 1;
  const x = seconds / 0.39;
  let t = x;
  for (let i = 0; i < 4; i++) {
    t -= (t * (0.81 + t * (-1.05 + 1.24 * t)) - x) / (0.81 + t * (-2.1 + 3.72 * t));
  }
  return t * (0.18 + t * (2.64 - 1.82 * t));
}

// Format and measure only on a new sample or a layout change. The renderer
// passes just the previous digits so old frames and canvases aren't retained.
export function networkCount(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  height: number,
  limit: number,
  value: number | undefined,
  prefix: string,
  suffix: string,
  previous?: string,
) {
  const width = (s: string) => c.measureText(s).width;
  let digits = value === undefined ? "—" : integer.format(value);
  if (value !== undefined && value >= 1_000_000 && width(prefix + digits + suffix) > limit)
    digits = compactCount(value);
  const label = prefix + digits + suffix;
  const still = () => c.fillText(label, x, y, limit);
  if (!previous || previous === digits || previous === "—" || value === undefined)
    return { digits, paint: still };

  const { aligned, falling } = rollDirection(previous, digits);
  const anchor = c.textAlign === "right" ? 1 : c.textAlign === "left" ? 0 : 0.5;
  const totalWidth = width(label);
  const digitWidth = width(digits);
  const start = x - totalWidth * anchor;
  const delta = aligned ? 0 : width(previous) - digitWidth;
  const left = start + width(prefix);
  const end = left + digitWidth;
  const travel = falling ? -height : height;
  const places = aligned ? [...digits] : [digits];
  const rolls = places.map((next, i) => ({
    old: aligned ? previous[i] : previous,
    next,
    at: left + width(digits.slice(0, i)),
    delay: Math.min(3, places.length - i - 1) * 0.018,
  }));
  const paint = (seconds: number) => {
    if (seconds >= 0.444) return still();
    // Change the length of the numeric part smoothly, keeping the words and
    // units on their baseline even across carries and M/B boundaries.
    const shift = delta ? delta * (1 - progress(seconds)) : 0;
    c.save();
    c.textAlign = "left";
    c.beginPath();
    c.rect(x - limit * anchor, y - height / 2, limit, height);
    c.clip();
    if (totalWidth + shift > limit) {
      c.translate(x, 0);
      c.scale(limit / (totalWidth + shift), 1);
      c.translate(-x, 0);
    }
    if (prefix) c.fillText(prefix, start - shift * anchor, y);
    if (suffix) c.fillText(suffix, end + shift * (1 - anchor), y);
    for (const place of rolls) {
      const pos = place.at - shift * anchor;
      if (place.old === place.next) {
        c.fillText(place.next, pos, y);
        continue;
      }
      const t = progress(seconds - place.delay);
      // A shrinking number must not overlap the adjacent unit while it rolls.
      const room = digitWidth + shift;
      if (t < 1) c.fillText(place.old, pos, y - t * travel, room);
      if (t > 0) c.fillText(place.next, pos, y + (1 - t) * travel, room);
    }
    c.restore();
  };
  return { digits, paint };
}
