// Only the local Vessel dev build may default to the public, read-only demo.
// An explicit origin (including an empty one) selects the normal backend path.
export function useRailwayPreview() {
  return process.env.NODE_ENV === "development" &&
    process.env.FLATLINE_ERP_URL === undefined &&
    process.env.FLATLINE_AUDITOR_URL === undefined &&
    !process.env.RAILWAY_PROJECT_ID;
}

export function previewUrl(feed: "history" | "deployment" | "reliability") {
  return new URL("/api/" + feed, "https://flatline-erp.up.railway.app");
}

// Never forward an incoming path, query, credential or fragment upstream.
function origin(value: string | undefined) {
  const url = new URL(value ?? "");
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash)
    throw Error("Invalid origin");
  return url;
}

export function snapshotUrl() {
  if (useRailwayPreview()) return previewUrl("reliability");
  const url = origin(process.env.FLATLINE_ERP_URL);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw Error("Invalid ERP origin");
  return new URL("/snapshot", url);
}

export function historyUrl() {
  if (useRailwayPreview()) return previewUrl("history");
  const configured = process.env.FLATLINE_AUDITOR_URL;
  if (!configured) return null;
  const url = origin(configured);
  const local = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if (url.protocol !== "http:" || (!local && !url.hostname.endsWith(".railway.internal")))
    throw Error("Invalid auditor origin");
  return new URL("/history", url);
}

export function privateDeploymentUrl() {
  const url = origin(process.env.FLATLINE_ERP_URL);
  if (url.protocol !== "http:" || !url.hostname.endsWith(".railway.internal"))
    throw Error("Invalid deployment origin");
  return new URL("/deployment", url);
}
