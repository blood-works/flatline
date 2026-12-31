export function StationGate() {
  return (
    <figure className="gate" aria-label="Station gate">
      <details>
        <summary>
          <span className="gate-drawing" aria-hidden="true">
            <img src="/guide/gate.svg" width="312" height="152" alt="" />
            <span className="arm" />
            <span className="lamp"><span className="locked">×</span><span className="unlocked">✓</span></span>
          </span>
          <span className="locked">Gate closed</span><span className="unlocked">Gate open</span>
          <span className="gate-control"><span className="locked">Tap a ticket</span><span className="unlocked">Walk through</span></span>
          <span className="gate-states" aria-hidden="true">
            <span>Locked</span>
            <span className="gate-path"><span className="locked">←</span><span className="unlocked">→</span></span>
            <span>Unlocked</span>
          </span>
        </summary>
      </details>
      <figcaption>A valid ticket opens the gate. Passing through locks it again.</figcaption>
    </figure>
  );
}
