import type { PageProps } from "vessel-react";
import { BattlefieldPlatform } from "../src/features/battlefield/BattlefieldPlatform";
import { MarketingSections } from "../src/features/marketing/MarketingSections";

const DEFAULT_BACKEND_URL = "http://127.0.0.1:8081";
const SSR_HEALTH_TIMEOUT_MS = 300;

interface ClusterProbe {
  clusterOnline: boolean;
  storeBackend: string | null;
}

function normalizeBackendUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin + parsed.pathname.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export async function load(): Promise<ClusterProbe> {
  const base = normalizeBackendUrl(process.env.FLATLINE_BACKEND_URL ?? DEFAULT_BACKEND_URL);
  if (!base) {
    return { clusterOnline: false, storeBackend: null };
  }

  try {
    const res = await fetch(`${base}/health`, {
      method: "GET",
      signal: AbortSignal.timeout(SSR_HEALTH_TIMEOUT_MS),
      headers: { accept: "application/json" },
    });
    if (!res.ok) {
      return { clusterOnline: false, storeBackend: null };
    }
    return { clusterOnline: true, storeBackend: null };
  } catch {
    return { clusterOnline: false, storeBackend: null };
  }
}

export default function HomePage({ data }: PageProps<typeof load>) {
  return (
    <>
      <title>Flatline · 3D Tactical C2 &amp; Durable Workflows in Blood 0.0.28</title>
      <meta
        name="description"
        content="Interactive WebGL2 durable workflow simulation portal, freestanding zero-import Blood WebAssembly sandbox, live SQLite/PostgreSQL cluster hub, and zero-JS developer docs."
      />
      <BattlefieldPlatform
        initialClusterOnline={data.clusterOnline}
        initialStoreBackend={data.storeBackend}
      />
      <MarketingSections />
    </>
  );
}
