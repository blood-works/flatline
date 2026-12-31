// Each current is a ruled surface. Longitudinal streaks and short record
// trails share the same centreline and drift with it as the river bends.
const { sin, cos, exp, min, max, floor, PI } = Math;
const bell = (u: number) => exp(-u * u);
const frac = (x: number) => x - floor(x);
const currents = [
  { bend: -0.21, tail: -0.129, span: 0.028, hue: "#fb4650", shade: "#e62436", opacity: 0.55 },
  { bend: -0.13, tail: 0.13, span: 0.059, hue: "#ff6d56", shade: "#ae021d", opacity: 0.9 },
  { bend: 0.015, tail: -0.035, span: 0.09, hue: "#ff362f", shade: "#7d001e", opacity: 1 },
  { bend: 0.17, tail: 0.105, span: 0.04, hue: "#e90225", shade: "#85011f", opacity: 0.94 },
  { bend: 0.235, tail: -0.115, span: 0.016, hue: "#ff4852", shade: "#bd001a", opacity: 0.57 },
];

export function river(c: CanvasRenderingContext2D, w: number, h: number, t: number) {
  c.clearRect(0, 0, w, h);
  c.save();
  c.lineJoin = "round";
  c.lineCap = "round";
  const small = w < 600,
    steps = small ? 104 : 158,
    scale = min(1.45, max(0.66, w / 890));
  const shadow = c.createRadialGradient(0.52 * w, 0, 0, 0.52 * w, 0, w * 0.43);
  shadow.addColorStop(0, "#630b2120");
  shadow.addColorStop(0.6, "#6109210b");
  shadow.addColorStop(1, "#61092100");
  c.save();
  c.translate(0, h * 0.89);
  c.scale(1, 0.09);
  c.fillStyle = shadow;
  c.fillRect(0, -w / 2, w, w);
  c.restore();

  for (const [lane, stream] of currents.entries()) {
    const mid: number[] = [],
      depth: number[] = [],
      distance = [0];
    const dx = w / steps;
    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const spread = bell((u - 0.42) / 0.177);
      const exit = bell((u - 0.86) / 0.176);
      const drift = sin(13 * u - 0.83 * t + lane * 0.58);
      const y =
        0.56 -
        0.045 * u -
        0.152 * bell((u - 0.385) / 0.141) +
        0.141 * bell((u - 0.635) / 0.137) -
        0.113 * exit +
        stream.bend * spread +
        stream.tail * exit +
        0.022 * drift +
        0.015 * sin(21 * u - 1.45 * t + lane);
      mid.push(y * h);
      depth.push(
        h * stream.span * (0.14 + spread * 0.83 + exit * 0.73 + 0.12 * cos(14 * u - t * 0.74 + lane)),
      );
      if (i > 0) distance.push(distance[i - 1] + Math.hypot(dx, mid[i] - mid[i - 1]));
    }
    // Metallic red layers share a narrow inlet and a second confluence downstream.
    const edge = (i: number, offset: number) => mid[i] + depth[i] * offset;
    const total = distance[steps];
    const surface = c.createLinearGradient(0, 0, w, 0);
    for (const [i, color] of [
      "#f8877e",
      stream.hue,
      stream.shade,
      stream.hue,
      stream.shade,
      stream.hue,
      stream.shade,
    ].entries()) {
      surface.addColorStop(i / 6, color);
    }
    c.globalAlpha = stream.opacity;
    c.fillStyle = surface;
    c.beginPath();
    for (let i = 0; i <= steps; i++) c.lineTo(i * dx, edge(i, -1));
    for (let i = steps; i >= 0; i--) c.lineTo(i * dx, edge(i, 1));
    c.fill();

    // Map a distance along the curve back to the screen. Uniform x increments
    // would speed the highlights up on steep banks.
    function point(d: number, offset: number): [number, number] {
      let lo = 0,
        hi = steps;
      while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (distance[m] < d) lo = m;
        else hi = m;
      }
      const mix = (d - distance[lo]) / (distance[hi] - distance[lo]);
      return [(lo + mix) * dx, edge(lo, offset) * (1 - mix) + edge(hi, offset) * mix];
    }

    const strands = small ? 15 : 25;
    for (let j = -strands; j <= strands; j++) {
      const k = j / strands,
        f = frac(57.385 * (lane * 37 + j) * 1.29);
      const offset = k * (1 + 0.63 * Math.pow(Math.abs(k), 12));
      const outside = Math.abs(offset) > 1;
      c.beginPath();
      for (let i = 0; i <= steps; i++) {
        const ripple = 0.056 * sin((i / steps) * 23 - t * 1.6 + 5 * k + lane);
        c.lineTo(i * dx, edge(i, offset + ripple));
      }
      c.strokeStyle = outside ? stream.hue : j % 3 === 0 ? "#52001b" : "#ffd5ae";
      c.lineWidth = (outside ? 0.75 : 0.48 + f) * scale;
      c.globalAlpha = stream.opacity * (outside ? 0.74 : 0.07 + 0.26 * f);
      c.stroke();
      // Stagger the moving records across the strands. New arrivals always enter
      // through a viewport edge, even as paths grow longer or shorter.
      const speed = (0.17 + 0.13 * f) * (1 - 0.21 * Math.abs(k));
      const lead = frac(0.31 * lane + 0.618034 * j + t * speed);
      const length = w * (0.014 + 0.051 * f);
      const s = lead * (total + length);
      if (j % 2 === 0 && !outside && (lane !== 2 || j % 4 === 0)) continue;
      const color = outside ? stream.shade : "#fff6df";
      c.strokeStyle = color;
      c.fillStyle = color;
      c.lineWidth = scale * (1 + 1.68 * f);
      for (let p = 0; p < 7; p++) {
        c.globalAlpha = ((p + 1) * stream.opacity) / 8;
        c.beginPath();
        c.moveTo(...point(s - length * (1 - p / 7), offset));
        c.lineTo(...point(s - length * (1 - (p + 1) / 7), offset));
        c.stroke();
      }
      if (j % 3 === 0 || (lane === 2 && j % 4 === 1)) {
        const [x, y] = point(s, offset);
        c.globalAlpha = 1;
        c.beginPath();
        c.arc(x, y, scale * (2 + 1.55 * f), 0, PI * 2);
        c.fill();
      }
    }
  }
  c.restore();
}
