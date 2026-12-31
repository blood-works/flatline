// One request OR one pending timeout per subscription. A suspended tab must
// never publish an old response after a new request has already started.
type Poll<T> = {
  load: (signal: AbortSignal) => Promise<T>;
  publish: (value: T, started: number) => number | null;
  failed: () => number;
  resume?: () => void;
};

export function pollWhileVisible<T>({ load, publish, failed, resume }: Poll<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: AbortController | undefined;

  function stop() {
    clearTimeout(timer);
    active?.abort();
    active = undefined;
    document.removeEventListener("visibilitychange", sync);
  }

  async function tick() {
    const controller = new AbortController();
    active = controller;
    const started = performance.now();
    let delay: number | null;
    try {
      const value = await load(controller.signal);
      if (controller.signal.aborted) return;
      delay = publish(value, started);
    } catch {
      if (controller.signal.aborted) return;
      delay = failed();
    }
    if (active !== controller) return;
    active = undefined;
    if (delay === null) return stop();
    // Measure from request start, keeping the graph aligned to the producer.
    timer = setTimeout(tick, Math.max(100, delay - (performance.now() - started)));
  }

  function sync() {
    clearTimeout(timer);
    active?.abort();
    if (!document.hidden) {
      resume?.();
      void tick();
    }
  }

  document.addEventListener("visibilitychange", sync);
  sync();
  return stop;
}
