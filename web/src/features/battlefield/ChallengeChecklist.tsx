"use client";

import { AnimatedNumber } from "../reliability/AnimatedNumber";
import styles from "./ChallengeChecklist.module.css";

export interface ChecklistSteps {
  killRelay: boolean;
  empCut: boolean;
  jamComms: boolean;
  inspectEnvelope: boolean;
}

export interface ChallengeChecklistProps {
  steps: ChecklistSteps;
  dismissed: boolean;
  onDismiss: () => void;
  onReopen: () => void;
}

const ITEMS: readonly { key: keyof ChecklistSteps; label: string }[] = [
  { key: "killRelay", label: "Stop a relay and watch the queue" },
  { key: "empCut", label: "Cut power to the hub" },
  { key: "jamComms", label: "Send a duplicate webhook" },
  { key: "inspectEnvelope", label: "Inspect a Blood JSON envelope" },
];

export function ChallengeChecklist({
  steps,
  dismissed,
  onDismiss,
  onReopen,
}: ChallengeChecklistProps) {
  const doneCount = ITEMS.reduce((acc, item) => acc + (steps[item.key] ? 1 : 0), 0);
  const allDone = doneCount === ITEMS.length;

  if (dismissed) {
    return (
      <button
        type="button"
        className={styles.reopenBtn}
        onClick={onReopen}
        aria-label="Show recovery checks"
      >
        <span>Recovery checks</span>
        <span className={allDone ? styles.counterComplete : styles.counter}><AnimatedNumber value={doneCount} />/{ITEMS.length}</span>
      </button>
    );
  }

  return (
    <aside
      className={`${styles.card}${allDone ? ` ${styles.cardComplete}` : ""}`}
      aria-label="Recovery checks"
    >
      <div className={styles.header}>
        <h3 className={styles.title}>Recovery checks</h3>
        <div className={styles.headerRight}>
          <span className={`${styles.counter}${allDone ? ` ${styles.counterComplete}` : ""}`}>
            {allDone ? "Complete" : <><AnimatedNumber value={doneCount} />/{ITEMS.length}</>}
          </span>
          <button
            type="button"
            className={styles.dismissBtn}
            onClick={onDismiss}
            aria-label="Dismiss checklist"
            title="Minimize checklist"
          >
            ×
          </button>
        </div>
      </div>
      <ul className={styles.list}>
        {ITEMS.map((item) => {
          const done = steps[item.key];
          return (
            <li key={item.key} className={`${styles.item}${done ? ` ${styles.itemDone}` : ""}`}>
              <span
                className={`${styles.check}${done ? ` ${styles.checkDone}` : ""}`}
                aria-hidden="true"
              >
                {done ? "✓" : "–"}
              </span>
              <span>{item.label}{done && <span className={styles.completedText}> completed</span>}</span>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
