import { PortalApp } from "../../../src/components/PortalApp";
import type { LoadContext, PageProps } from "vessel-react";
import { replayPage } from "../../../src/server/replay.server";
import { Walkthrough } from "../../../src/features/replay/Walkthrough";
import "./replay.css";

export function load({ params, request }: LoadContext<"id">) {
  return replayPage(params.id, request);
}

export default function ReplayPage({ data }: PageProps<typeof load>) {
  return <><PortalApp /><Walkthrough key={[data.brief.id, data.index, data.step].join("/")} data={data} /></>;
}
