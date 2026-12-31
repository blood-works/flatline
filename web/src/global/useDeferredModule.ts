import { useEffect, useState, type RefObject } from "react";
import { whenNear } from "../utils/whenNear";

// Keep an optional enhancement local to its component. A failed chunk must
// leave the server-rendered text and links usable. Pass a stable importer.
export function useDeferredModule<T>(enabled: boolean, load: () => Promise<T>) {
  const [result, setResult] = useState<{ module?: T; failed?: boolean }>({});
  useEffect(() => {
    if (!enabled || result.module) return;
    let current = true;
    load().then(
      (module) => { if (current) setResult({ module }); },
      () => { if (current) setResult({ failed: true }); },
    );
    return () => { current = false; };
  }, [enabled, load, result.module]);
  return result;
}

export function useNearbyModule<T>(ref: RefObject<Element | null>, load: () => Promise<T>, margin = "400px") {
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (ref.current && !near) return whenNear(ref.current, () => setNear(true), margin);
  }, [ref, near, margin]);
  return useDeferredModule(near, load);
}
