// Synthetic ERP counters shared by UI tests and the isolated Lighthouse server.
export function sample(ms, open = 3, completed = 12) {
  const site = { orders: 0, inbound: 100, available: 100, reserved: 0, shipped: 0, rerouted: 0 };
  const stage = { sent: ms, replies: ms, queued: 0, waiting: 0, down: false };
  return {
    started_ms: 1,
    sampled_ms: ms + 1,
    received: completed + open,
    open,
    completed,
    authorised: completed,
    missing: 0,
    duplicates: 0,
    overdue: 0,
    retries: 0,
    reconciled: 0,
    recovered: 0,
    audit_failures: 0,
    outages: 0,
    transitions: 0,
    web: completed + open,
    trade: 0,
    marketplace: 0,
    stock: { ...stage, queued: open },
    payment: { ...stage },
    shipping: { ...stage },
    manchester: site,
    rotterdam: site,
    leipzig: site,
  };
}
