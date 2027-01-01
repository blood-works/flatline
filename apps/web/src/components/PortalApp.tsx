import { useEffect } from "react";

// Registration belongs to hydrated entry points. Guides remain script-free.
// Let the browser update the worker between sessions, never midway through a run.
export function PortalApp() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    function register() {
      void navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).catch(() => {
        // A private or storage-restricted browser can still use the online site.
      });
    }
    if (document.readyState === "complete") register();
    else window.addEventListener("load", register, { once: true });
    return () => window.removeEventListener("load", register);
  }, []);
  return (
    <>
      <link rel="icon" type="image/svg+xml" href="/pulse.svg" />
      <link rel="apple-touch-icon" sizes="180x180" href="/icons/flatline-180.png" />
      <link rel="manifest" href="/manifest.webmanifest" />
    </>
  );
}
