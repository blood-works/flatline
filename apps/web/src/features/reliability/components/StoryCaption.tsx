import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AnimatedNumber } from "../../../components/AnimatedNumber";
import { storyCaption } from "../story";
import type { Feed } from "../state/useFeed";
import { useChartMotion } from "../state/useSweep";

type Snapshot = { key: string; text: string; alert: boolean };

export function StoryCaption({ feed, alert }: { feed: Feed; alert: boolean }) {
  const paragraph = useRef<HTMLParagraphElement>(null);
  const current = useRef<HTMLSpanElement>(null);
  const previous = useRef<Snapshot | null>(null);
  const [leaving, setLeaving] = useState<Snapshot | null>(null);
  const moving = useChartMotion(paragraph, "0px");
  const message = storyCaption(feed);

  // Freeze the last displayed reading for the brief exit, without keeping a
  // second live counter or an old feed mounted.
  useLayoutEffect(() => {
    const last = previous.current;
    previous.current = { key: message.key, text: current.current!.textContent || "", alert };
    if (!moving) setLeaving(null);
    else if (last && last.key !== message.key) setLeaving(last);
  });

  const words: ReactNode[] = message.lead ? message.lead.split(" ") : [];
  const lineBreak = "breakBeforeCount" in message && message.breakBeforeCount ? words.length : -1;
  if ("value" in message)
    words.push(<AnimatedNumber value={message.value} />, ...message.tail.split(" "));

  return (
    <p ref={paragraph} data-moving={moving}>
      <span key={message.key} ref={current} className="storyCurrent" data-alert={alert}>
        <svg className="storyTrace" aria-hidden="true" viewBox="0 0 420 24" preserveAspectRatio="none">
          <path d="M0 12H34l5 -5 6 11 7 -16 7 20 5 -10H420" pathLength="1" />
        </svg>
        {words.map((word, i) => (
          <Fragment key={i}>
            {i > 0 && (i === lineBreak ? "\n" : " ")}
            <span className="storyWord" style={{ animationDelay: `${100 + Math.min(i * 13, 220)}ms` }}>
              {word}
            </span>
          </Fragment>
        ))}
      </span>
      {leaving && (
        <span
          key={`exit-${leaving.key}`}
          className="storyExit"
          aria-hidden="true"
          data-alert={leaving.alert}
          onAnimationEnd={() => setLeaving(null)}
        >
          {leaving.text}
        </span>
      )}
    </p>
  );
}
