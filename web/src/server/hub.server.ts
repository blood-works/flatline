export function hubBase(rawUrl = process.env.FLATLINE_BACKEND_URL ?? "http://127.0.0.1:8081"): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, "");
}

// A slow or unavailable hub must still let the browser start its local sandbox.
export async function probeHub(signal: AbortSignal): Promise<boolean> {
  const base = hubBase();
  if (!base) return false;

  try {
    const response = await fetch(`${base}/health`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(300)]),
      redirect: "error",
    });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}
