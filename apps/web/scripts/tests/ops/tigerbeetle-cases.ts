import type { ReplFn, RowFields, TigerHelpers } from "./test-tigerbeetle.ts";

function payment(repl: ReplFn, tb: TigerHelpers): void {
  // tiger_recovery_tests.blood / tiger_order. Keep both halves of the wide fields.
  tb.accounts(repl, 826, [101, 102]);
  const key = (7n << 64n) | 17n;
  const order = tb.transfer(key, 101, 102, 8750, 826, 7, {
    user_data_128: (19n << 64n) | 123n,
    user_data_64: 2n,
    user_data_32: 5n,
  });
  const created = tb.create(repl, "transfers", [order]);
  tb.equal(tb.create(repl, "transfers", [order], ["exists"]), created, "duplicate timestamp");
  for (const [field, changed] of [
    ["amount", 8751n],
    ["user_data_128", 123n],
  ] as const) {
    tb.create(repl, "transfers", [{ ...order, [field]: changed }], ["exists_with_different_" + field]);
  }
  tb.lookup(
    repl,
    "transfers",
    new Map([[key, { ...order, flags: [], pending_id: 0n, timeout: 0n, timestamp: created[0]! }]]),
  );
  tb.balances(repl, [
    [101, [8750, 0, 0, 0]],
    [102, [0, 8750, 0, 0]],
  ]);

  // Funding a constrained account does not revive its failed transfer ID.
  tb.accounts(repl, 826, [103, 104], { debitLimit: [103] });
  const refused = tb.transfer(key + 1n, 103, 104, 100, 826);
  tb.create(repl, "transfers", [refused], ["exceeds_credits"]);
  tb.create(repl, "transfers", [tb.transfer(key + 2n, 104, 103, 100, 826)]);
  tb.create(repl, "transfers", [refused], ["id_already_failed"]);
  tb.lookup(repl, "transfers", new Map([[key + 2n, { amount: 100n }]]), [key + 1n]);
  tb.balances(repl, [
    [103, [0, 100, 0, 0]],
    [104, [100, 0, 0, 0]],
  ]);
}

function card(repl: ReplFn, tb: TigerHelpers): void {
  // tiger_hold_tests.blood / tb_opening. Offset accounts reproduce the
  // customer's outstanding debit and the merchant's unrelated pending credit.
  tb.accounts(repl, 1, [10, 11, 12], { debitLimit: [11] });
  tb.create(repl, "transfers", [
    tb.transfer(13, 10, 11, 120, 1),
    tb.transfer(14, 11, 10, 30, 1),
    tb.transfer(15, 10, 12, 16, 1),
    tb.transfer(16, 11, 10, 10, 1, 1, { flags: "pending" }),
    tb.transfer(17, 10, 12, 5, 1, 1, { flags: "pending" }),
  ]);
  tb.balances(repl, [
    [11, [30, 120, 10, 0]],
    [12, [0, 16, 0, 5]],
  ]);
  const hold = tb.transfer(18, 11, 12, 80, 1, 1, { flags: "pending", timeout: 300n });
  tb.create(repl, "transfers", [hold]);
  tb.balances(repl, [
    [11, [30, 120, 90, 0]],
    [12, [0, 16, 0, 85]],
  ]);
  tb.create(repl, "transfers", [{ id: 19n, pending_id: 18n, amount: 60n, flags: "post_pending_transfer" }]);
  tb.create(
    repl,
    "transfers",
    [{ id: 20n, pending_id: 18n, flags: "void_pending_transfer" }],
    ["pending_transfer_already_posted"],
  );
  tb.lookup(
    repl,
    "transfers",
    new Map([
      [18n, { ...hold, flags: ["pending"] }],
      [19n, tb.transfer(19, 11, 12, 60, 1, 1, { pending_id: 18n, flags: ["post_pending_transfer"] })],
    ]),
    [20n],
  );
  tb.balances(repl, [
    [11, [90, 120, 10, 0]],
    [12, [0, 76, 0, 5]],
  ]);
}

function sweep(repl: ReplFn, tb: TigerHelpers): void {
  // tiger_sweep_tests.blood / sweep_deposit and sweep_loan. Add a concurrent
  // 170 debit after the 250 forecast so only 130 of the 500 cap can post.
  tb.accounts(repl, 826, [21, 22, 33], { debitLimit: [22], creditLimit: [33] });
  tb.create(repl, "transfers", [
    tb.transfer(80, 21, 22, 1000, 826),
    tb.transfer(81, 22, 21, 600, 826),
    tb.transfer(82, 22, 21, 100, 826, 1, { flags: "pending" }),
    tb.transfer(83, 21, 22, 900, 826, 1, { flags: "pending" }),
    tb.transfer(84, 33, 21, 600, 826),
    tb.transfer(85, 21, 33, 200, 826),
    tb.transfer(86, 21, 33, 150, 826, 1, { flags: "pending" }),
    tb.transfer(87, 33, 21, 750, 826, 1, { flags: "pending" }),
  ]);
  tb.balances(repl, [
    [22, [600, 1000, 100, 900]],
    [33, [600, 200, 750, 150]],
  ]);
  const plan = tb.transfer(9001, 22, 33, 500, 826, 11, {
    user_data_64: 401n,
    flags: "balancing_debit|balancing_credit",
  });
  tb.create(repl, "transfers", [tb.transfer(88, 22, 21, 170, 826), plan]);
  tb.lookup(
    repl,
    "transfers",
    new Map([[9001n, { ...plan, amount: 130n, flags: ["balancing_debit", "balancing_credit"] }]]),
  );
  // The stored amount alone cannot prove the original cap. Even a different
  // cap may return exists. A new mandate with no remaining room posts zero.
  tb.create(repl, "transfers", [{ ...plan, amount: 200n }], ["exists"]);
  tb.create(repl, "transfers", [{ ...plan, id: 9002n, user_data_64: 402n }]);
  tb.lookup(
    repl,
    "transfers",
    new Map([
      [9001n, { amount: 130n }],
      [9002n, { amount: 0n, user_data_64: 402n }],
    ]),
  );
  tb.balances(repl, [
    [22, [900, 1000, 100, 900]],
    [33, [600, 330, 750, 150]],
  ]);
}

function exchange(repl: ReplFn, tb: TigerHelpers): void {
  // tiger_fx_tests.blood / tb_fx_order. Use a different deal and IDs for the
  // initial liquidity refusal. The fourth transfer has its own disposition.
  tb.accounts(repl, 840, [1, 2, 5, 6, 7], { debitLimit: [1, 7] });
  tb.accounts(repl, 356, [3, 4, 8], { debitLimit: [3] });
  tb.create(repl, "transfers", [tb.transfer(90, 5, 1, 10035, 840)]);

  const chain = (first: bigint, deal: bigint): RowFields[] => [
    tb.transfer(first, 1, 2, 10000, 840, 1, { user_data_128: deal, flags: "linked" }),
    tb.transfer(first + 1n, 3, 4, 824214, 356, 2, { user_data_128: deal, flags: "linked" }),
    tb.transfer(first + 2n, 1, 2, 35, 840, 3, { user_data_128: deal }),
  ];

  const independent = tb.transfer(204, 5, 6, 1, 840);
  tb.create(
    repl,
    "transfers",
    [...chain(201n, 8n), independent],
    ["linked_event_failed", "exceeds_credits", "linked_event_failed", "created"],
  );
  tb.lookup(repl, "transfers", new Map([[204n, independent]]), [201n, 202n, 203n]);
  tb.balances(repl, [
    [1, [0, 10035, 0, 0]],
    [2, [0, 0, 0, 0]],
    [3, [0, 0, 0, 0]],
    [4, [0, 0, 0, 0]],
    [6, [0, 1, 0, 0]],
  ]);

  tb.create(repl, "transfers", [tb.transfer(91, 8, 3, 824214, 356)]);
  const order = chain(101n, 7n);
  tb.create(
    repl,
    "transfers",
    [...order, tb.transfer(104, 7, 6, 1, 840)],
    ["created", "created", "created", "exceeds_credits"],
  );
  // 0.18.2 returns the linked flag on individual rows. There is no peer ID
  // in that flag. Check the persisted deal key and all three transfer IDs.
  tb.lookup(
    repl,
    "transfers",
    new Map([
      [101n, { ...order[0]!, flags: ["linked"] }],
      [102n, { ...order[1]!, flags: ["linked"] }],
      [103n, { ...order[2]!, flags: [] }],
    ]),
    [104n],
  );
  tb.balances(repl, [
    [1, [10035, 10035, 0, 0]],
    [2, [0, 10035, 0, 0]],
    [3, [824214, 824214, 0, 0]],
    [4, [0, 824214, 0, 0]],
    [6, [0, 1, 0, 0]],
    [7, [0, 0, 0, 0]],
  ]);
}

function journal(repl: ReplFn, tb: TigerHelpers): Map<bigint, RowFields> {
  // tiger_journal_entry_tests.blood / tb_journal_order. Deposit liabilities
  // and fee income are credit-normal. The nostro asset is debit-normal.
  tb.accounts(repl, 840, [41, 42, 43], { debitLimit: [41, 43], creditLimit: [42] });

  const legs = (firstId: bigint, paymentId: bigint): RowFields[] => [
    tb.transfer(firstId, 41, 42, 10000, 840, 1, { user_data_128: paymentId, flags: "linked" }),
    tb.transfer(firstId + 1n, 41, 43, 200, 840, 2, { user_data_128: paymentId }),
  ];

  // Only the principal fits. Neither transfer may survive the fee refusal.
  const funding = tb.transfer(490, 42, 41, 10000, 840);
  tb.create(repl, "transfers", [funding]);
  tb.create(repl, "transfers", legs(491n, 122n), ["linked_event_failed", "exceeds_credits"]);
  // Include a known transfer because the CLI reports a fully empty lookup as an error.
  tb.lookup(repl, "transfers", new Map([[490n, funding]]), [491n, 492n]);
  tb.balances(repl, [
    [41, [0, 10000, 0, 0]],
    [42, [10000, 0, 0, 0]],
    [43, [0, 0, 0, 0]],
  ]);

  // A distinct approved payment starts with the fixture's $200 deposit.
  tb.create(repl, "transfers", [tb.transfer(500, 42, 41, 10000, 840)]);
  const rows = legs(501n, 123n);
  const stamps = tb.create(repl, "transfers", rows);
  const original = new Map<bigint, RowFields>([
    [501n, { ...rows[0]!, timestamp: stamps[0]!, flags: ["linked"], user_data_64: 0n }],
    [502n, { ...rows[1]!, timestamp: stamps[1]!, flags: [], user_data_64: 0n }],
  ]);
  tb.lookup(repl, "transfers", original, [491n, 492n]);
  tb.balances(repl, [
    [41, [10200, 20000, 0, 0]],
    [42, [20000, 10000, 0, 0]],
    [43, [0, 200, 0, 0]],
  ]);
  return original;
}

function correction(repl: ReplFn, tb: TigerHelpers, original: Map<bigint, RowFields>): void {
  // tiger_correction_tests.blood / rebate_row. Reduce the fee from $2 to
  // $1.25 by appending a credit. Both original entries must remain intact.
  const rebate = tb.transfer(503, 43, 41, 75, 840, 3, { user_data_128: 123n, user_data_64: 502n });
  const stamps = tb.create(repl, "transfers", [rebate]);
  tb.equal(tb.create(repl, "transfers", [rebate], ["exists"]), stamps, "duplicate fee correction");
  tb.create(repl, "transfers", [{ ...rebate, user_data_64: 501n }], ["exists_with_different_user_data_64"]);
  tb.create(repl, "transfers", [{ ...rebate, amount: 76n }], ["exists_with_different_amount"]);
  const combined = new Map(original);
  combined.set(503n, {
    ...rebate,
    timestamp: stamps[0]!,
    flags: [],
    pending_id: 0n,
    timeout: 0n,
    user_data_32: 0n,
  });
  tb.lookup(repl, "transfers", combined);
  tb.balances(repl, [
    [41, [10200, 20075, 0, 0]],
    [42, [20000, 10000, 0, 0]],
    [43, [75, 200, 0, 0]],
  ]);
}

export function runTigerBeetleCases(repl: ReplFn, tb: TigerHelpers): void {
  for (const [name, fn] of [
    ["payment", payment],
    ["card", card],
    ["sweep", sweep],
    ["exchange", exchange],
  ] as const) {
    fn(repl, tb);
    console.log(`${name}: passed`);
  }
  const original = journal(repl, tb);
  console.log("journal: passed");
  correction(repl, tb, original);
  console.log("correction: passed");
}
