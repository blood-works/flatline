import { FittedCount } from "../../../components/AnimatedNumber";

export function Figure({ label, value, alert = false }: { label: string; value?: number; alert?: boolean }) {
  return (
    <div className={alert ? "exception" : undefined}>
      <dt>{label}</dt>
      <dd>
        <FittedCount value={value} label={label} />
      </dd>
    </div>
  );
}
