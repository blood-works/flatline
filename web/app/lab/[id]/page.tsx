import { PortalApp } from "../../../src/components/PortalApp";
import type { LoadContext, PageProps } from "vessel-react";
import { labPage } from "../../../src/server/lab.server";
import { Lab } from "../../../src/features/lab/Lab";
import "./lab.css";

export function load({ params, request }: LoadContext<"id">) {
  return labPage(params.id, request);
}

export default function LabPage({data}: PageProps<typeof load>) {
  return <><PortalApp /><Lab key={[data.chart.id,data.index,data.cursor].join("/")} {...data} /></>;
}
