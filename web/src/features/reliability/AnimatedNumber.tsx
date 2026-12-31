import { memo, useContext, useLayoutEffect, useRef, useState } from "react";
import { MotionState } from "../site/useAnimation";
import "./animatedNumber.css";

const integer = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
let observer: IntersectionObserver | undefined;
const visible = new WeakSet<Element>();

type ReadingProps<T> = { value?: T; instant?: boolean; rollDigits?: boolean };

export function AnimatedNumber({ value, ...motion }: ReadingProps<number>) {
  return (
    <AnimatedReading value={value === undefined ? undefined : integer.format(value)} {...motion} />
  );
}

// One uninterrupted text node remains available for selection and screen
// readers. The moving glyphs are drawn in a separate, decorative layer.
function RollingPlaces({ from, to }: { from: string; to: string }) {
  // Roll the whole value when a place appears or disappears (999 → 1,000).
  const aligned = from.length === to.length;
  const places = aligned ? [...to] : [to];
  // These are non-negative integers or zero-padded durations.
  const falling = aligned ? to < from : to.length < from.length;
  return (
    <span className="rollingPlaces" aria-hidden="true" data-falling={falling || undefined}>
      {places.map((next, index) => {
        const previous = aligned ? from[index] : from;
        return <span key={index} data-next={next} data-previous={previous === next ? undefined : previous} />;
      })}
    </span>
  );
}

// Keep exact readings in the DOM, including when a visitor copies a cell mid-transition.
// The outgoing layer is decorative generated text.
export const AnimatedReading = memo(function AnimatedReading({
  value,
  instant = false,
  rollDigits = false,
}: ReadingProps<string>) {
  const { paused } = useContext(MotionState);
  const target = useRef<HTMLSpanElement>(null);
  const last = useRef(value);
  const [[before, current], update] = useState([value, value]);
  if (current !== value) update([current, value]);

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
    const changed = last.current !== value;
    last.current = value;
    node.toggleAttribute(
      "data-roll",
      changed &&
        !document.hidden &&
        visible.has(node) &&
        !instant &&
        !paused &&
        before !== undefined &&
        value !== undefined &&
        before !== value,
    );
  }, [value, before, paused, instant]);

  const from = before ?? "";
  const to = value ?? "—";
  if (rollDigits) {
    return (
      <span className="reading digitRoll" ref={target}>
        <span>{to}</span>
        {before !== undefined && value !== undefined && before !== value && (
          <RollingPlaces key={to} from={before} to={value} />
        )}
      </span>
    );
  }
  let common = 0;
  if (from.length === to.length) {
    while (common < to.length && from[common] === to[common]) common++;
  }
  return (
    <span className="reading" ref={target}>
      {to.slice(0, common)}
      <span key={to} className="readingChange">
        <span aria-hidden="true" data-previous={from.slice(common)} />
        <span>{to.slice(common)}</span>
      </span>
    </span>
  );
});
