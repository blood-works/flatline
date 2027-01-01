import { useState } from "react";
import { FittedCount } from "../../../components/AnimatedNumber";
import { location } from "../metrics";
import { sites, type Depot } from "../types";
import type { Feed } from "../state/useFeed";

const parts: Record<string, string> = {
  "FLT-100": "Filter",
  "BRG-620": "Bearing",
  "BLT-250": "Belt",
  "GSK-081": "Gasket",
  "KIT-120": "Service kit",
  "PMP-430": "Pump",
};

export function Stock({ feed }: { feed: Feed }) {
  const { frame: f } = feed;
  const [sku, select] = useState("");
  const inventory = sku ? f?.products?.find((p) => p.sku === sku) : f;
  const imbalance =
    inventory &&
    sites.some((key) => {
      const w = inventory[key];
      return w.inbound !== w.shipped + w.reserved + w.available;
    });
  return (
    <section className="size stockAudit">
      <div className="split">
        <div>
          <h2>Global stock</h2>
          {f?.products && (
            <label className="catalogue">
              <select
                aria-label="Show stock by product"
                value={sku}
                onChange={(event) => select(event.target.value)}
              >
                <option value="">All products</option>
                {f.products.map((row) => (
                  <option value={row.sku} key={row.sku}>
                    {parts[row.sku]} · {row.sku}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <p>
          {f?.durable
            ? "Each warehouse replenishes a product in lots of 10,000 units when the next batch exceeds available stock. Dispatch moves the reserved units into shipped stock."
            : "Each warehouse tracks available stock, reservations and shipments for six products."}
        </p>
      </div>
      <table data-durable={f?.durable} aria-label="Inventory by warehouse and combined stock">
        <thead>
          <tr>
            <th scope="col">Warehouse</th>
            <th scope="col">Allocated orders</th>
            {!f?.durable && <th scope="col">Rerouted in</th>}
            <th scope="col">Units received</th>
            <th scope="col">Available</th>
            <th scope="col">Reserved</th>
            <th scope="col">Shipped</th>
          </tr>
        </thead>
        <tbody>
          {[...sites, "all" as const].map((site) => {
            const warehouse = site === "all" ? "All warehouses" : location[site];
            const cell = (key: keyof Depot, field: string) => (
              <td data-title={field}>
                <FittedCount
                  label={warehouse + ", " + field}
                  key={sku}
                  value={
                    !inventory
                      ? undefined
                      : site === "all"
                        ? sites.reduce((sum, name) => sum + inventory[name][key], 0)
                        : inventory[site][key]
                  }
                />
              </td>
            );

            return (
              <tr key={site}>
                <th scope="row">{warehouse}</th>
                {cell("orders", "Allocated")}
                {!f?.durable && cell("rerouted", "Rerouted in")}
                {cell("inbound", "Units received")}
                {cell("available", "Available")}
                {cell("reserved", "Reserved")}
                {cell("shipped", "Shipped")}
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="small">
        {inventory && (
          <strong className={imbalance ? "exception" : ""}>
            {imbalance ? "Stock mismatch. " : "Stock balances. "}
          </strong>
        )}
        Units received include opening stock and replenishments. They must equal available, reserved and
        shipped units at each warehouse.
      </p>
    </section>
  );
}
