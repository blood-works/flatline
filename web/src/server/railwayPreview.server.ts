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
