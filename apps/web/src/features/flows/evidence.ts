// Fetch only the requested public capture. Keep failed HTTP responses out of
// the simulation and let the chart preserve its server-rendered summary.
export async function evidence<T>(name: "cases" | "extra" | "traffic", signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  const response = await fetch(`/evidence/${name}.json`, { signal });
  if (!response.ok) throw new Error(`Cannot load ${name} evidence`);
  return response.json();
}
