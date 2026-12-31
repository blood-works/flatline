import { memo, useContext, useLayoutEffect, useRef, useState } from "react";
import { MotionState } from "../global/useAnimation";
import { compactCount, rollDirection } from "../utils/counts";
import "./animatedNumber.css";

const integer = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
let observer: IntersectionObserver | undefined;
const visible = new WeakSet<Element>();

type ReadingProps<T> = { value?: T; instant?: boolean };

export function AnimatedNumber({ value, instant }: ReadingProps<number>) {
  return <AnimatedReading value={value === undefined ? undefined : integer.format(value)} instant={instant} />;
}

// One uninterrupted text node remains available for selection and screen
// readers. The moving glyphs are drawn in a separate, decorative layer.
function RollingPlaces({ from, to }: { from: string; to: string }) {
  const { aligned, falling } = rollDirection(from, to);
  const places = aligned ? [...to] : [to];
  return (
    <span className="rollingPlaces" aria-hidden="true" data-falling={falling || undefined}>
      {places.map((next, index) => {
        const previous = aligned ? from[index] : from;
        return <span key={index} data-next={next} data-previous={previous === next ? undefined : previous} />;
      })}
    </span>
  );
}

export const AnimatedReading = memo(function AnimatedReading({ value, instant }: ReadingProps<string>) {
  const { paused } = useContext(MotionState);
  const target = useRef<HTMLSpanElement>(null);
  const last = useRef(value);
  const [previous, setPrevious] = useState<string>();

  useLayoutEffect(() => {
    const node = target.current!;
    observer ??= new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) visible.add(entry.target);
        else {
          visible.delete(entry.target);
          entry.target.removeAttribute("data-roll");
        }
      }
    });
    observer.observe(node);
    return () => {
      visible.delete(node);
      observer?.unobserve(node);
    };
  }, []);

  useLayoutEffect(() => {
    const node = target.current!;
    const before = last.current;
    last.current = value;
    const roll = !instant && !paused && !document.hidden && visible.has(node) &&
      before !== undefined && value !== undefined && before !== value;
    node.toggleAttribute("data-roll", roll);
    // Offscreen tables can have hundreds of values. Only build a moving layer
    // for a visible change, and never play through missed samples on return.
    setPrevious(roll ? before : undefined);
  }, [value, paused, instant]);

  return (
    <span className="reading digitRoll" ref={target}>
      <span>{value ?? "—"}</span>
      {previous !== undefined && value !== undefined && (
        <RollingPlaces key={value} from={previous} to={value} />
      )}
    </span>
  );
});

const measurements = new WeakMap<Element, () => void>();
let sizes: ResizeObserver | undefined;

// Use in a sized cell. Measure the exact tabular string in its own font, so
// column widths, separators, zoom and late font loads all affect the decision.
export const FittedCount = memo(function FittedCount({
  value, label, instant, passive = false,
}: ReadingProps<number> & { label: string; passive?: boolean }) {
  const probe = useRef<HTMLSpanElement>(null);
  const [scale, setScale] = useState(1);
  const exact = value === undefined ? undefined : integer.format(value);
  const eligible = value !== undefined && value >= 1_000_000;
  const compact = eligible && scale < 1;

  useLayoutEffect(() => {
    const sample = probe.current;
    const cell = sample?.parentElement;
    if (!sample || !cell) return;
    const measure = () => {
      const available = cell.clientWidth;
      if (available && sample.offsetWidth) setScale(Math.min(1, available / sample.offsetWidth));
    };
    sizes ??= new ResizeObserver((entries) => {
      const changed = new Set(entries.map((entry) => measurements.get(entry.target)));
      for (const update of changed) update?.();
    });
    for (const node of [cell, sample]) {
      measurements.set(node, measure);
      sizes.observe(node);
    }
    measure();
    return () => {
      for (const node of [cell, sample]) {
        sizes?.unobserve(node);
        measurements.delete(node);
      }
    };
  }, [eligible, exact?.length]);

  return (
    <span className="fittedCount" title={compact && passive ? exact : undefined}>
      {eligible && <span ref={probe} className="countProbe" data-count={exact} aria-hidden="true" />}
      <span className="countFace" aria-hidden={compact || undefined}>
        <AnimatedReading key={compact ? "short" : "full"} value={compact ? compactCount(value) : exact} instant={instant} />
      </span>
      {compact && (passive ? (
        <span className="countAccessible">{exact}</span>
      ) : (
        <button
          type="button"
          className="countExact"
          aria-label={label + ", " + exact}
          onClick={(event) => event.currentTarget.focus({ preventScroll: true })}
          onKeyDown={(event) => {
            if (event.key === "Escape") event.currentTarget.blur();
          }}
        >
          <span style={{ fontSize: scale + "em" }}>
            <AnimatedReading value={exact} instant={instant} />
          </span>
        </button>
      ))}
    </span>
  );
});
