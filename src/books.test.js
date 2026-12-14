import test from "node:test";
import assert from "node:assert/strict";
import {
  ageingBucket,
  amountInWords,
  buildInvoiceHTML,
  buildPartyLedger,
  financialYearLabel,
  legacyPurchaseAmount,
  nextDocNumber,
  outstandingDashboard,
  planChallan,
  planCustomerReturn,
  planGoodsReceipt,
  planSupplierReturn,
  planVoucher,
} from "./books.js";
import { applyChallanStock, applyGoodsReceipt, applyNoteStock, latestPurchasePrice } from "./stock.js";

function raw(partial) {
  return {
    id: "rm",
    name: "Slurry",
    category: "Raw material",
    qty: 20,
    unit: "kg",
    threshold: 0,
    costPerUnit: 10,
    history: [],
    lots: [
      { id: "a", qty: 10, price: 10, date: "2024-01-01T00:00:00.000Z" },
      { id: "b", qty: 10, price: 30, date: "2024-06-01T00:00:00.000Z" },
    ],
    ...partial,
  };
}

test("ledger balance keeps opening, bills, receipts and notes", () => {
  const party = { id: "c1", name: "Plant", openingBalance: 1000, openingSide: "Dr", creditDays: 30, creditLimit: 1000 };
  const ledger = buildPartyLedger({
    party,
    partyKind: "customer",
    invoices: [{ id: "inv-1", number: "UF/2026-27/0001", date: "2026-12-01", customerId: "c1", customerName: "Plant", lines: [{ qty: 5, rate: 100 }] }],
    sales: [{ id: "sale-1", customerName: "Plant", productName: "AT30", qty: 2, totalAmount: 200, date: "2026-11-01", type: "sale" }],
    vouchers: [{
      id: "rv-1",
      type: "receipt",
      partyKind: "customer",
      partyId: "c1",
      partyName: "Plant",
      date: "2026-12-02",
      amount: 300,
      mode: "upi",
      number: "UF/RV/2026-27/0001",
      allocations: [{ docId: "inv-1", amount: 100 }],
    }],
    notes: [{
      id: "cn-1",
      kind: "credit",
      partyKind: "customer",
      partyId: "c1",
      partyName: "Plant",
      date: "2026-12-03",
      number: "UF/CN/2026-27/0001",
      lines: [{ effect: "rate", amount: 50 }],
    }],
    asOf: "2026-12-14",
  });
  assert.equal(ledger.closing.amount, 1350);
  assert.equal(ledger.closing.side, "Dr");
  assert.equal(ledger.receivable, 1350);
  assert.equal(ledger.onAccount, 200);
  const invoice = ledger.bills.find((bill) => bill.docId === "inv-1");
  const sale = ledger.bills.find((bill) => bill.docId === "sale:sale-1");
  assert.equal(invoice.outstanding, 400);
  assert.equal(sale.outstanding, 200);
  assert.equal(ledger.entries[0].particular, "Opening balance");
  assert.equal(ledger.entries[0].debit, 1000);

  const supplier = buildPartyLedger({
    party: { id: "s1", name: "Acme", openingBalance: 400, openingSide: "Cr" },
    partyKind: "supplier",
    purchases: [{
      id: "pur-1",
      supplierId: "s1",
      supplierName: "Acme",
      invoiceNo: "OLD-1",
      date: "2026-10-01",
      freight: 0,
      lines: [{ qty: 1, rate: 100, gstPercent: 18 }],
    }],
    bills: [{ id: "bill-1", number: "UF/PB/2026-27/0001", date: "2026-12-01", supplierId: "s1", supplierName: "Acme", lines: [{ qty: 5, rate: 50 }] }],
    vouchers: [{ id: "pv-1", type: "payment", partyKind: "supplier", partyId: "s1", partyName: "Acme", date: "2026-12-02", amount: 150, mode: "bank" }],
    notes: [{ id: "dn-1", kind: "debit", partyKind: "supplier", partyId: "s1", partyName: "Acme", date: "2026-12-04", lines: [{ effect: "rate", amount: 40 }] }],
    asOf: "2026-12-14",
  });
  assert.equal(legacyPurchaseAmount(supplier && { lines: [{ qty: 1, rate: 100, gstPercent: 18 }] }), 118);
  assert.equal(supplier.payable, 578);
  assert.equal(supplier.closing.side, "Cr");
  assert.equal(supplier.bills.find((bill) => bill.docId === "purchase:pur-1").amount, 118);
  assert.equal(supplier.bills.find((bill) => bill.docId === "bill-1").amount, 250);
});

test("ageing buckets outstanding bills from the bill date", () => {
  const party = { id: "c1", name: "Plant", openingBalance: 0, creditDays: 30, creditLimit: 50 };
  const invoices = [
    { id: "a", number: "A", date: "2026-12-01", customerId: "c1", lines: [{ qty: 1, rate: 10 }] },
    { id: "b", number: "B", date: "2026-10-20", customerId: "c1", lines: [{ qty: 1, rate: 20 }] },
    { id: "c", number: "C", date: "2026-09-20", customerId: "c1", lines: [{ qty: 1, rate: 30 }] },
    { id: "d", number: "D", date: "2026-08-01", customerId: "c1", lines: [{ qty: 1, rate: 40 }] },
  ];
  const ledger = buildPartyLedger({ party, partyKind: "customer", invoices, asOf: "2026-12-14" });
  assert.equal(ageingBucket(13), "0-30");
  assert.equal(ageingBucket(55), "31-60");
  assert.equal(ageingBucket(85), "61-90");
  assert.equal(ageingBucket(135), "90+");
  assert.equal(ledger.ageing["0-30"], 10);
  assert.equal(ledger.ageing["31-60"], 20);
  assert.equal(ledger.ageing["61-90"], 30);
  assert.equal(ledger.ageing["90+"], 40);
  assert.equal(ledger.overdue, 90);
  assert.equal(ledger.bills.find((bill) => bill.docId === "a").bucket, "0-30");
  assert.equal(ledger.bills.find((bill) => bill.docId === "d").bucket, "90+");

  const board = outstandingDashboard({
    customers: [party],
    invoices,
    asOf: "2026-12-14",
  });
  assert.equal(board.receivables, 100);
  assert.equal(board.payables, 0);
  assert.equal(board.topOverdue[0].name, "Plant");
  assert.equal(board.topOverdue[0].amount, 90);
  assert.equal(board.overCreditLimit[0].balance, 100);
  assert.equal(board.overCreditLimit[0].creditLimit, 50);
});

test("partial GRN and partial challan stop at the open quantity", () => {
  const po = {
    id: "po1",
    lines: [{ id: "l1", itemId: "rm", itemName: "Slurry", unit: "kg", qty: 10, rate: 12 }],
  };
  const first = planGoodsReceipt(po, [], [{ lineId: "l1", qty: 4 }]);
  assert.equal(first.ok, true);
  assert.equal(first.lines[0].qty, 4);
  assert.equal(first.lines[0].rate, 12);
  assert.equal(first.lines[0].poLineId, "l1");
  const grns = [{ poId: "po1", lines: [{ id: "gline", poLineId: "l1", qty: 4 }] }];
  assert.equal(planGoodsReceipt(po, grns, [{ lineId: "l1", qty: 7 }]).ok, false);
  const rest = planGoodsReceipt(po, grns, [{ lineId: "l1", qty: 6 }]);
  assert.equal(rest.ok, true);
  assert.equal(rest.lines[0].qty, 6);

  const so = {
    id: "so1",
    lines: [{ id: "s1", itemId: "fg", itemName: "AT30", unit: "kg", qty: 10, rate: 80 }],
  };
  const part = planChallan(so, [], [{ lineId: "s1", qty: 4 }]);
  assert.equal(part.ok, true);
  assert.equal(part.lines[0].qty, 4);
  assert.equal(planChallan(so, [{ soId: "so1", lines: [{ soLineId: "s1", qty: 4 }] }], [{ lineId: "s1", qty: 8 }]).ok, false);
  assert.equal(planChallan(so, [{ soId: "so1", lines: [{ soLineId: "s1", qty: 4 }] }], [{ lineId: "s1", qty: 6 }]).ok, true);

  const fg = { id: "fg", name: "AT30", category: "Finished good", qty: 10, unit: "kg", threshold: 0, history: [], costPerUnit: 0 };
  const moved = applyChallanStock({
    id: "ch-1",
    number: "UF/DC/2026-27/0001",
    customerName: "Plant",
    lines: part.lines,
  }, [fg], [], "Angad");
  assert.equal(moved.ok, true);
  assert.equal(moved.nextItems[0].qty, 6);
  assert.equal(moved.nextItems[0].history[0].type, "out");
  assert.equal(moved.lines[0].posted, true);
  assert.equal(fg.qty, 10);
});

test("a GRN opens a lot at the PO rate and a credit note puts stock back on that draw", () => {
  const item = raw();
  const received = applyGoodsReceipt({
    id: "grn-1",
    number: "UF/GRN/2026-27/0001",
    date: "2026-12-01",
    supplierId: "s1",
    supplierName: "Acme",
    lines: [{ poLineId: "l1", itemId: "rm", itemName: "Slurry", unit: "kg", qty: 4, rate: 12 }],
  }, [item], [], "Angad");
  const slurry = received.nextItems.find((row) => row.id === "rm");
  assert.equal(received.ok, true);
  assert.equal(slurry.lots.length, 3);
  assert.equal(slurry.lots[0].qty, 10);
  assert.equal(slurry.lots[0].price, 10);
  assert.equal(slurry.lots[2].qty, 4);
  assert.equal(slurry.lots[2].price, 12);
  assert.equal(slurry.lots[2].kind, undefined);
  assert.equal(slurry.qty, 24);
  assert.equal(slurry.lastPurchase.price, 12);
  assert.equal(received.posted[0].lotId, slurry.lots[2].id);

  const drawn = applyChallanStock({
    id: "ch-rm",
    number: "UF/DC/2026-27/0002",
    customerName: "Plant",
    lines: [{ id: "cl-1", itemId: "rm", itemName: "Slurry", unit: "kg", qty: 12, rate: 40 }],
  }, [raw()], [], "Angad");
  const afterSale = drawn.nextItems[0];
  assert.equal(afterSale.qty, 8);
  assert.equal(afterSale.lots[0].qty, 0);
  assert.equal(afterSale.lots[1].qty, 8);
  assert.deepEqual(drawn.lines[0].lotsUsed, [{ lotId: "a", qty: 10 }, { lotId: "b", qty: 2 }]);

  const plan = planCustomerReturn(drawn.lines[0], [], 4);
  assert.equal(plan.ok, true);
  assert.equal(planCustomerReturn(drawn.lines[0], [{ kind: "credit", lines: [{ effect: "return", sourceLineId: drawn.lines[0].id, qty: 10 }] }], 4).ok, false);
  const returned = applyNoteStock({
    id: "cn-1",
    kind: "credit",
    partyKind: "customer",
    number: "UF/CN/2026-27/0002",
    partyName: "Plant",
    lines: [plan.line],
  }, drawn.nextItems, [], "Angad");
  const back = returned.nextItems[0];
  assert.equal(back.qty, 12);
  assert.equal(back.lots.length, 2);
  assert.equal(back.lots[0].qty, 2);
  assert.equal(back.lots[0].price, 10);
  assert.equal(back.lots[1].qty, 10);
  assert.equal(back.lots[1].price, 30);
  assert.equal(back.lots.some((lot) => lot.kind === "reversal-restore"), false);
  assert.equal(back.history[0].type, "reversal");
  assert.equal(latestPurchasePrice(back), 30);

  const rateOnly = applyNoteStock({
    kind: "credit",
    partyKind: "customer",
    number: "UF/CN/2026-27/0003",
    partyName: "Plant",
    lines: [{ effect: "rate", amount: 25 }],
  }, returned.nextItems, [], "Angad");
  assert.equal(rateOnly.itemsChanged, false);
  assert.equal(rateOnly.nextItems[0], back);
  assert.equal(rateOnly.nextItems[0].qty, 12);

  const grnLine = {
    id: "gl-1",
    itemId: "rm",
    itemName: "Slurry",
    unit: "kg",
    qty: 4,
    rate: 12,
    lotId: slurry.lots[2].id,
  };
  const supplierPlan = planSupplierReturn(grnLine, [], 4);
  const reversedBuy = applyNoteStock({
    kind: "debit",
    partyKind: "supplier",
    number: "UF/DN/2026-27/0001",
    partyName: "Acme",
    lines: [supplierPlan.line],
  }, received.nextItems, [], "Angad");
  const undone = reversedBuy.nextItems[0];
  assert.equal(undone.qty, 20);
  assert.equal(undone.lots.length, 3);
  assert.equal(undone.lots[2].qty, 0);
  assert.equal(undone.lots[2].id, slurry.lots[2].id);
  assert.equal(undone.lots[0].qty, 10);
  assert.equal(undone.lots[1].qty, 10);
  assert.equal(undone.lots.some((lot) => lot.kind === "reversal-restore"), false);
});

test("invoice numbers follow the April to March year and the print layout has no tax", () => {
  assert.equal(financialYearLabel("2026-03-31"), "2025-26");
  assert.equal(financialYearLabel("2026-04-01"), "2026-27");
  assert.equal(financialYearLabel("2026-12-14"), "2026-27");
  const first = nextDocNumber([], "2026-03-31", "UF");
  assert.equal(first, "UF/2025-26/0001");
  const second = nextDocNumber([first, "UF/2024-25/0009"], "2026-03-15", "UF");
  assert.equal(second, "UF/2025-26/0002");
  assert.equal(nextDocNumber([second], "2026-04-01", "UF"), "UF/2026-27/0001");
  assert.equal(nextDocNumber([], "2026-12-14", "UF/GRN"), "UF/GRN/2026-27/0001");

  const invoice = {
    number: "UF/2026-27/0001",
    date: "2026-12-14",
    customerName: "Plant",
    lines: [{ itemName: "AT30", qty: 2, unit: "kg", rate: 80 }],
  };
  const html = buildInvoiceHTML({ invoice, party: { name: "Plant", address: "Gate 2" }, divisionLabel: "Rubber Div" });
  assert.match(html, /URBNFETTCH/);
  assert.match(html, /UF\/2026-27\/0001/);
  assert.match(html, /One Hundred Sixty Rupees Only/);
  assert.match(html, /AT30/);
  assert.equal(/GST|HSN/i.test(html), false);
  assert.equal(amountInWords(1234.5), "One Thousand Two Hundred Thirty Four Rupees and Fifty Paise Only");

  const tooMuch = planVoucher({
    amount: 100,
    allocations: [{ docId: "inv-1", amount: 150 }],
    openBills: [{ docId: "inv-1", outstanding: 80 }],
  });
  assert.equal(tooMuch.ok, false);
  const onAccount = planVoucher({
    amount: 100,
    allocations: [{ docId: "inv-1", amount: 40 }],
    openBills: [{ docId: "inv-1", outstanding: 80 }],
  });
  assert.equal(onAccount.ok, true);
  assert.equal(onAccount.onAccount, 60);
});
