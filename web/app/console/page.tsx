import { Suspense, use } from "react";
import type { LoadContext, PageProps } from "vessel-react";
import {
  BattlefieldLoading,
  BattlefieldPlatform,
} from "../../src/features/battlefield/BattlefieldPlatform";
import { MarketingSections } from "../../src/features/marketing/MarketingSections";
import { probeHub } from "../../src/server/hub.server";

import "./tokens.css";
import "./console.css";

export const stream = true;

export function load({ request }: LoadContext) {
  return { clusterOnline: probeHub(request.signal) };
}

function ClusterConsole({ online }: { online: Promise<boolean> }) {
  return <BattlefieldPlatform initialClusterOnline={use(online)} />;
}

export default function ConsolePage({ data }: PageProps<typeof load>) {
  return (
    <>
      <div className="workflow-console">
        <link rel="alternate" type="text/markdown" href="/markdown/console" />
        <title>Workflow console | Flatline</title>
        <meta
          name="description"
          content="Follow workflows across workers and queues. Simulate failures in a WebAssembly sandbox or inspect a connected SQLite or PostgreSQL cluster."
        />
        <Suspense fallback={<BattlefieldLoading />}>
          <ClusterConsole online={data.clusterOnline} />
        </Suspense>
      </div>
      <MarketingSections />
    </>
  );
}
