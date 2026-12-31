import { memo, useContext, useLayoutEffect, useRef, useState } from "react";
import { MotionState } from "../site/useAnimation";
import "./animatedNumber.css";

const integer = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
let observer: IntersectionObserver | undefined;
const visible = new WeakSet<Element>();

export function AnimatedNumber({ value, instant }: { value?: number; instant?: boolean }) {
  return (
    <AnimatedReading value={value === undefined ? undefined : integer.format(value)} instant={instant} />
  );
}

// Keep exact readings in the DOM, including when a visitor copies a cell mid-transition.
// Only the changing suffix moves. The outgoing layer is decorative generated text.
export const AnimatedReading = memo(function AnimatedReading({
  value,
  instant = false,
}: {
  value?: string;
  instant?: boolean;
}) {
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
