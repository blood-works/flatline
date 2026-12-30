import "./MetricTile.css";

export interface MetricTileProps {
  label: string;
  value: string | number;
  detail?: string;
  tone?: "default" | "cyan" | "ok" | "warn" | "danger";
}

export function MetricTile({ label, value, detail, tone }: MetricTileProps) {
  return (
    <div className={`fl-metric-tile fl-metric-${tone ?? "default"}`}>
      <div className="fl-metric-label">{label}</div>
      <div className="fl-metric-value">{value}</div>
      {detail && <div className="fl-metric-detail">{detail}</div>}
    </div>
  );
}
