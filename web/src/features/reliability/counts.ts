// Keep the last place stable and never report a milestone before it happens.
export function compactCount(value: number) {
  if (value < 1_000_000) return value.toLocaleString("en-GB");
  const billions = value >= 1_000_000_000;
  const thousandths = Math.floor(value / (billions ? 1_000_000 : 1_000));
  return (thousandths / 1_000).toFixed(3) + (billions ? "B" : "M");
}

function unitRank(text: string) {
  return text.endsWith("B") ? 2 : text.endsWith("M") ? 1 : 0;
}

// Within one unit the strip uses integers, fixed decimals or padded durations.
// A rising count can lose places when the unit changes, e.g. 999.999M → 1.000B.
export function rollDirection(from: string, to: string) {
  const units = unitRank(to) - unitRank(from);
  const places = to.length - from.length;
  return {
    aligned: !units && !places,
    falling: units ? units < 0 : places ? places < 0 : to < from,
  };
}
