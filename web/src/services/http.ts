// The portal owns same-origin reads. Authentication and upstream validation stay on the server.
export async function readPortal(path: `/api/${string}`, signal: AbortSignal, timeoutMs: number) {
  const response = await fetch(path, {
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
  });
  if (!response.ok) throw new Error(`Portal request failed (${response.status})`);
  return response;
}
