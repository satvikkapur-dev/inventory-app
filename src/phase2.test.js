import test from "node:test";
import assert from "node:assert/strict";
import {
  applyChallanStock,
  applyGoodsReceipt,
  applyNoteStock,
  reverseChallanStock,
  reverseGoodsReceipt,
  reverseNoteStock,
  reviseGoodsReceipt,
} from "./stock.js";
import { planCustomerReturn } from "./books.js";
import {
  buildJournal,
  cancelBlocker,
  dailySummary,
  financialStatements,
  godownMovements,
  godownPosition,
  moduleAccess,
  nearExpiry,
  paymentReminders,
  periodLocked,
  prepareCancel,
  stockValue,
  toBaseQty,
  trialBalance,
} from "./phase2.js";

function raw() {
  return {
    id: "rm",
    name: "Slurry",
    category: "Raw material",
    qty: 20,
    unit: "kg",
    lots: [
      { id: "a", qty: 10, price: 10, date: "2024-01-01T00:00:00.000Z" },
      { id: "b", qty: 10, price: 30, date: "2024-06-01T00:00:00.000Z" },
    ],
    history: [],
  };
}

test("cancelling a receipt and a challan uses the same lots", () => {
  const received = applyGoodsReceipt({
    id: "g1",
    number: "GRN1",
    date: "2026-12-01",
    supplierName: "Acme",
    lines: [{ id: "gl", itemId: "rm", qty: 4, rate: 12 }],
  }, [raw()], [], "Angad");
  const slurry = received.nextItems[0];
  const lotId = received.posted[0].lotId;
  assert.equal(slurry.lots.length, 3);
  const cancelled = reverseGoodsReceipt({
    ...received.posted[0],
    id: "g1",
    number: "GRN1",
    lines: [{ id: "gl", itemId: "rm", qty: 4, rate: 12, lotId }],
  }, received.nextItems, [], "Satvik");
  assert.equal(cancelled.ok, true);
  const back = cancelled.nextItems[0];
  assert.equal(back.qty, 20);
  assert.equal(back.lots.length, 3);
  assert.equal(back.lots[2].id, lotId);
  assert.equal(back.lots[2].qty, 0);
  assert.equal(back.lots.some((lot) => lot.kind === "reversal-restore"), false);
  assert.equal(back.lots[0].qty, 10);

  const short = reverseGoodsReceipt({
    id: "g1",
    lines: [{ itemId: "rm", qty: 4, lotId }],
  }, [{ ...slurry, lots: slurry.lots.map((lot) => lot.id === lotId ? { ...lot, qty: 1 } : lot), qty: 21 }], [], "Satvik");
  assert.equal(short.ok, false);

  const drawn = applyChallanStock({
    id: "c1",
    number: "DC1",
    customerName: "Plant",
    lines: [{ id: "cl", itemId: "rm", qty: 12, rate: 40 }],
  }, [raw()], [], "Angad");
  const undone = reverseChallanStock({
    id: "c1",
    number: "DC1",
    lines: drawn.lines,
  }, drawn.nextItems, [], "Satvik");
  const restored = undone.nextItems[0];
  assert.equal(restored.qty, 20);
  assert.equal(restored.lots.length, 2);
  assert.equal(restored.lots[0].qty, 10);
  assert.equal(restored.lots[1].qty, 10);
  assert.equal(restored.lots.some((lot) => lot.kind), false);

  const plan = planCustomerReturn(drawn.lines[0], [], 4);
  const noted = applyNoteStock({
    kind: "credit",
    partyKind: "customer",
    number: "CN1",
    lines: [plan.line],
  }, drawn.nextItems, [], "Angad");
  const reversedNote = reverseNoteStock({
    kind: "credit",
    partyKind: "customer",
    number: "CN1",
    lines: [plan.line],
  }, noted.nextItems, [], "Satvik");
  assert.equal(reversedNote.ok, true);
  assert.equal(reversedNote.nextItems[0].qty, drawn.nextItems[0].qty);
  assert.equal(reversedNote.nextItems[0].lots[0].qty, drawn.nextItems[0].lots[0].qty);
  assert.equal(reversedNote.nextItems[0].lots.length, 2);

  const edited = reviseGoodsReceipt(
    { number: "GRN1", lines: [{ id: "gl", itemId: "rm", qty: 4, rate: 12, lotId }] },
    [{ id: "gl", qty: 6, rate: 12 }],
    received.nextItems,
    [],
    "Angad"
  );
  assert.equal(edited.ok, true);
  assert.equal(edited.nextItems[0].lots.length, 3);
  assert.equal(edited.nextItems[0].lots[2].qty, 6);
  assert.equal(edited.nextItems[0].qty, 26);
});

test("a cancelled invoice drops off the ledger and journals stay balanced", () => {
  const books = {
    customers: [{ id: "c1", name: "Plant", openingBalance: 1000, openingSide: "Dr" }],
    suppliers: [{ id: "s1", name: "Acme", openingBalance: 0 }],
    invoices: [
      { id: "inv", number: "UF/2026-27/0001", date: "2026-12-01", customerId: "c1", customerName: "Plant", lines: [{ qty: 5, rate: 100 }] },
      { id: "gone", number: "UF/2026-27/0002", date: "2026-12-02", customerId: "c1", cancelled: true, lines: [{ qty: 1, rate: 999 }] },
    ],
    sales: [],
    bills: [{ id: "bill", number: "PB1", date: "2026-12-01", supplierId: "s1", supplierName: "Acme", freight: 10, lines: [{ qty: 2, rate: 20 }] }],
    purchases: [],
    vouchers: [{ id: "rv", type: "receipt", date: "2026-12-03", partyKind: "customer", partyId: "c1", partyName: "Plant", amount: 200, mode: "upi" }],
    notes: [],
    journals: [{ id: "ex", type: "expense", date: "2026-12-04", accountId: "rent", paidFrom: "cash", amount: 50, narration: "Rent" }],
  };
  const lines = buildJournal(books);
  const trial = trialBalance(lines, []);
  assert.equal(trial.balanced, true);
  assert.equal(trial.debit, trial.credit);
  const statements = financialStatements({ lines, accounts: [], items: [], from: "2026-04-01", to: "2027-03-31" });
  assert.equal(statements.sales, 500);
  assert.equal(statements.purchases, 40);
  assert.equal(statements.direct, 10);
  assert.equal(statements.indirect, 50);
  assert.equal(statements.balanced, true);
  assert.equal(cancelBlocker("grn", { id: "g", lines: [{ id: "gl" }] }, { goodsReceipts: [], purchaseBills: [{ lines: [{ grnLineId: "gl" }] }] }), "billed");
  const kept = prepareCancel({ id: "g", number: "GRN1", lines: [{ qty: 1 }] }, "Satvik", "2026-12-14T00:00:00.000Z");
  assert.equal(kept.cancelled, true);
  assert.equal(kept.number, "GRN1");
  assert.equal(kept.revisions[0].action, "cancel");
  assert.equal(kept.revisions[0].snapshot.number, "GRN1");
});

test("existing stock sits in the default godown until a receipt names another", () => {
  const item = { id: "rm", name: "Slurry", unit: "kg", qty: 20, lots: [{ id: "a", qty: 20, price: 10 }] };
  const alone = godownPosition(item, [], []);
  assert.equal(alone[0].godownName, "Main store");
  assert.equal(alone[0].closing, 20);
  assert.equal(stockValue(item), 200);
  const movements = godownMovements({
    items: [],
    goodsReceipts: [{ lines: [{ itemId: "rm", qty: 4, godownId: "yard" }] }],
    challans: [],
    notes: [],
    transfers: [{ fromGodownId: "main", toGodownId: "yard", lines: [{ itemId: "rm", qty: 5 }] }],
  });
  const placed = godownPosition({ ...item, qty: 24 }, movements, [{ id: "yard", name: "Yard" }]);
  const main = placed.find((row) => row.isDefault);
  const yard = placed.find((row) => row.godownId === "yard");
  assert.equal(main.closing + yard.closing, 24);
  assert.equal(yard.closing, 9);
  assert.equal(main.closing, 15);
});

test("an alternate unit is optional and pieces stay pieces", () => {
  const can = { id: "can", name: "Can", unit: "pcs" };
  const same = toBaseQty(can, 3, "pcs");
  assert.equal(same.ok, true);
  assert.equal(same.qty, 3);
  assert.equal(same.unit, "pcs");
  assert.equal(can.unit, "pcs");
  assert.equal(toBaseQty(can, 3, "kg").ok, false);
  const resin = { id: "rm", name: "Resin", unit: "kg", altUnit: "can", altFactor: 20 };
  const converted = toBaseQty(resin, 2, "can");
  assert.equal(converted.qty, 40);
  assert.equal(converted.unit, "kg");
  assert.equal(resin.unit, "kg");
  assert.equal(toBaseQty({ unit: "kg" }, 4, "").qty, 4);
});

test("expiry, period lock, roles, reminders and the daily summary", () => {
  const rows = nearExpiry({
    asOf: "2026-12-14",
    withinDays: 30,
    items: [{ name: "Slurry", unit: "kg", lots: [{ qty: 2, expiryDate: "2026-12-20", mfgDate: "2026-11-01" }, { qty: 5, expiryDate: "2027-06-01" }, { qty: 0, expiryDate: "2026-12-15" }] }],
    batches: [{ batchNumber: "B1", productName: "AT30", outputQty: 10, expiryDate: "2026-12-18" }],
  });
  assert.deepEqual(rows.map((row) => row.name), ["AT30", "Slurry"]);
  assert.equal(periodLocked("2026-03-31", { until: "2026-03-31" }), true);
  assert.equal(periodLocked("2026-04-01", { until: "2026-03-31" }), false);
  assert.equal(moduleAccess({ role: "boss" }).admin, true);
  assert.equal(moduleAccess({ role: "lab" }).books, false);
  assert.equal(moduleAccess({ role: "staff", canViewCosting: false, canEnterPrice: false }).reports, false);
  assert.equal(moduleAccess({ role: "staff", canEnterPrice: true }).purchases, true);
  assert.equal(moduleAccess({ role: "staff", canEnterPrice: true, canViewCosting: false }).reports, false);
  assert.equal(moduleAccess({ role: "staff", canViewCosting: true }).reports, true);
  assert.equal(moduleAccess(null).stock, false);

  const reminders = paymentReminders({
    asOf: "2026-12-14",
    customers: [{ id: "c1", name: "Plant", phone: "9812345678", creditDays: 0 }],
    sales: [],
    invoices: [{ id: "inv", number: "UF/2026-27/0004", date: "2026-10-01", customerId: "c1", customerName: "Plant", lines: [{ qty: 1, rate: 250 }] }],
    vouchers: [],
    notes: [],
  });
  assert.equal(reminders.length, 1);
  assert.equal(reminders[0].amount, 250);
  assert.match(reminders[0].text, /Plant/);
  assert.match(reminders[0].text, /UF\/2026-27\/0004/);
  assert.match(reminders[0].text, /2026-10-01/);
  assert.match(reminders[0].link, /^https:\/\/wa\.me\/919812345678\?text=/);

  const summary = dailySummary({
    date: "2026-12-14",
    sales: [{ date: "2026-12-14", customerName: "Plant", totalAmount: 80, type: "sale" }],
    vouchers: [{ date: "2026-12-14", type: "receipt", amount: 30 }, { date: "2026-12-14", type: "payment", amount: 10 }],
    batches: [{ date: "2026-12-14", batchNumber: "B9" }],
    items: [{ name: "Can", qty: 0, threshold: 2, category: "Packaging", unit: "pcs" }],
    customers: [],
    invoices: [],
    notes: [],
  });
  assert.equal(summary.salesTotal, 80);
  assert.equal(summary.collections, 30);
  assert.equal(summary.payments, 10);
  assert.equal(summary.batches, 1);
  assert.deepEqual(summary.low, ["Can"]);
  assert.match(summary.text, /URBNFETTCH daily summary/);
  assert.match(summary.link, /^https:\/\/wa\.me\/\?text=/);
});
