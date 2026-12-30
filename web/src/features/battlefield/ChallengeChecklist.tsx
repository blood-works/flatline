"use client";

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
  { key: "killRelay", label: "Strike a relay & hold packets" },
  { key: "empCut", label: "Power cut the Data Centre" },
  { key: "jamComms", label: "EW jam / duplicate comms" },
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
        aria-label="Open Try to Break Flatline checklist"
      >
        <span>Challenges</span>
        <span className={allDone ? styles.counterComplete : styles.counter}>{doneCount}/4</span>
      </button>
    );
  }

  return (
    <aside
      className={`${styles.card}${allDone ? ` ${styles.cardComplete}` : ""}`}
      aria-label="Try to Break Flatline checklist"
    >
      <div className={styles.header}>
        <h3 className={styles.title}>Try to Break Flatline</h3>
        <div className={styles.headerRight}>
          <span className={`${styles.counter}${allDone ? ` ${styles.counterComplete}` : ""}`}>
            {allDone ? "VERIFIED" : `${doneCount}/4`}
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
                {done ? "✓" : ""}
              </span>
              <span>{item.label}</span>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
