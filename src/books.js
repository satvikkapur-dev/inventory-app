// Party ledgers and document quantities for the internal books.
// No tax is added here. A legacy purchase can still carry the GST amount
// that was already stored on it; that figure is only read back.

import { normName, peelLotsUsed, round2 } from "./stock.js";

const BELOW_20 = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
const AGE_BUCKETS = ["0-30", "31-60", "61-90", "90+"];

export function financialYearLabel(dateStr) {
  const parts = String(dateStr || "").split("-");
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  if (!year || !month) return "";
  const start = month >= 4 ? year : year - 1;
  return `${start}-${String(start + 1).slice(-2)}`;
}

export function divisionPrefix(brand) {
  if (brand === "homecare") return "HC";
  if (brand === "textiles") return "TX";
  return "UF";
}

// prefix "UF" → UF/2026-27/0001. prefix "UF/GRN" → UF/GRN/2026-27/0001.
export function nextDocNumber(existingNumbers, dateStr, prefix) {
  const fy = financialYearLabel(dateStr);
  const head = `${prefix}/${fy}/`;
  let max = 0;
  for (const number of existingNumbers || []) {
    if (typeof number !== "string" || !number.startsWith(head)) continue;
    const value = Number(number.slice(head.length));
    if (Number.isFinite(value) && value > max) max = value;
  }
  return `${head}${String(max + 1).padStart(4, "0")}`;
}

function twoDigits(value) {
  const n = Math.floor(Math.abs(Number(value) || 0));
  if (n < 20) return BELOW_20[n] || "";
  const ten = Math.floor(n / 10);
  const one = n % 10;
  return `${TENS[ten] || ""}${one ? ` ${BELOW_20[one]}` : ""}`.trim();
}

function rupeeWords(value) {
  let n = Math.floor(Math.abs(Number(value) || 0));
  if (n === 0) return "Zero";
  const crore = Math.floor(n / 10000000);
  n %= 10000000;
  const lakh = Math.floor(n / 100000);
  n %= 100000;
  const thousand = Math.floor(n / 1000);
  n %= 1000;
  const hundred = Math.floor(n / 100);
  const rest = n % 100;
  const parts = [];
  if (crore) parts.push(`${twoDigits(crore)} Crore`);
  if (lakh) parts.push(`${twoDigits(lakh)} Lakh`);
  if (thousand) parts.push(`${twoDigits(thousand)} Thousand`);
  if (hundred) parts.push(`${BELOW_20[hundred]} Hundred`);
  if (rest) parts.push(twoDigits(rest));
  return parts.join(" ");
}

export function amountInWords(amount) {
  const n = round2(Math.abs(Number(amount) || 0));
  const rupees = Math.floor(n + 1e-6);
  const paise = Math.round((n - rupees) * 100);
  let text = `${rupeeWords(rupees)} Rupee${rupees === 1 ? "" : "s"}`;
  if (paise) text += ` and ${rupeeWords(paise)} Paise`;
  return `${text} Only`;
}

export function linesTotal(lines) {
  return round2((lines || []).reduce((sum, line) => sum + (Number(line.qty) || 0) * (Number(line.rate) || 0), 0));
}

export function noteAmount(note) {
  return round2(((note && note.lines) || []).reduce((sum, line) => {
    if (line.effect === "rate") return sum + (Number(line.amount) || 0);
    return sum + (Number(line.qty) || 0) * (Number(line.rate) || 0);
  }, 0));
}

export function billAmount(bill) {
  return round2(linesTotal(bill && bill.lines) + (Number(bill && bill.freight) || 0));
}

export function invoiceAmount(invoice) {
  return linesTotal(invoice && invoice.lines);
}

// Reads the amount already stored on a purchase-register row, including any
// GST percent that row already has. New bills do not carry a tax field.
export function legacyPurchaseAmount(purchase) {
  let net = 0;
  let gst = 0;
  for (const line of (purchase && purchase.lines) || []) {
    const amount = (Number(line.qty) || 0) * (Number(line.rate) || 0);
    net += amount;
    gst += amount * ((Number(line.gstPercent) || 0) / 100);
  }
  return round2(net + gst + (Number(purchase && purchase.freight) || 0));
}

export function daysBetween(fromDate, toDate) {
  const from = Date.parse(`${fromDate}T00:00:00Z`);
  const to = Date.parse(`${toDate}T00:00:00Z`);
  if (Number.isNaN(from) || Number.isNaN(to)) return 0;
  return Math.round((to - from) / 86400000);
}

export function ageingBucket(days) {
  if (days <= 30) return "0-30";
  if (days <= 60) return "31-60";
  if (days <= 90) return "61-90";
  return "90+";
}

export function emptyAgeing() {
  return { "0-30": 0, "31-60": 0, "61-90": 0, "90+": 0 };
}

function realId(party) {
  return !!(party && party.id && !String(party.id).startsWith("name:"));
}

export function sameParty(doc, party, kind) {
  if (!doc || !party || !normName(party.name)) return false;
  const name = kind === "supplier"
    ? (doc.supplierName || (doc.partyKind === "supplier" ? doc.partyName : ""))
    : (doc.customerName || (doc.partyKind === "customer" ? doc.partyName : ""));
  if (kind === "supplier") {
    if (realId(party) && (doc.supplierId === party.id || (doc.partyKind === "supplier" && doc.partyId === party.id))) return true;
    if (doc.supplierId && realId(party) && doc.supplierId !== party.id) return false;
    if (doc.partyId && doc.partyKind === "supplier" && realId(party) && doc.partyId !== party.id) return false;
  } else {
    if (realId(party) && (doc.customerId === party.id || (doc.partyKind === "customer" && doc.partyId === party.id))) return true;
    if (doc.customerId && realId(party) && doc.customerId !== party.id) return false;
    if (doc.partyId && doc.partyKind === "customer" && realId(party) && doc.partyId !== party.id) return false;
  }
  return normName(name) === normName(party.name);
}

export function customerParties(customers, sales, orders) {
  const list = (customers || []).map((customer) => ({ ...customer, kind: "customer", virtual: false }));
  const seen = new Set(list.map((customer) => normName(customer.name)));
  const names = [];
  for (const sale of sales || []) if (sale && sale.customerName) names.push(sale.customerName);
  for (const order of orders || []) if (order && order.customerName) names.push(order.customerName);
  for (const name of names) {
    const key = normName(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    list.push({
      id: `name:${key}`,
      name: String(name).trim(),
      contact: "",
      phone: "",
      address: "",
      creditLimit: 0,
      creditDays: 0,
      openingBalance: 0,
      openingSide: "Dr",
      notes: "",
      kind: "customer",
      virtual: true,
    });
  }
  return list.sort((a, b) => a.name.localeCompare(b.name));
}

export function supplierParties(suppliers) {
  return (suppliers || []).map((supplier) => ({
    ...supplier,
    kind: "supplier",
    virtual: false,
    address: supplier.address || "",
    creditLimit: Number(supplier.creditLimit) || 0,
    creditDays: Number(supplier.creditDays) || 0,
    openingBalance: Number(supplier.openingBalance) || 0,
    openingSide: supplier.openingSide === "Dr" ? "Dr" : "Cr",
  })).sort((a, b) => a.name.localeCompare(b.name));
}

export function receivedByLine(docs, linkKey) {
  const map = {};
  for (const doc of docs || []) {
    if (doc && doc.cancelled) continue;
    for (const line of (doc && doc.lines) || []) {
      const id = line[linkKey];
      if (!id) continue;
      map[id] = round2((map[id] || 0) + (Number(line.qty) || 0));
    }
  }
  return map;
}

export function planPartial(orderedLines, usedDocs, linkKey, requested) {
  const used = receivedByLine(usedDocs, linkKey);
  const claimed = {};
  const lines = [];
  for (const req of requested || []) {
    const qty = round2(Number(req.qty) || 0);
    if (!(qty > 0)) continue;
    const source = (orderedLines || []).find((line) => line.id === req.lineId);
    if (!source) return { ok: false, reason: "line" };
    const remaining = round2((Number(source.qty) || 0) - (used[source.id] || 0) - (claimed[source.id] || 0));
    if (qty > remaining + 1e-9) return { ok: false, reason: "over", remaining: Math.max(0, remaining) };
    const rate = Number(source.rate);
    if (!(rate > 0)) return { ok: false, reason: "price" };
    claimed[source.id] = round2((claimed[source.id] || 0) + qty);
    const line = {
      itemId: source.itemId,
      itemName: source.itemName,
      unit: source.unit,
      qty,
      rate,
    };
    line[linkKey] = source.id;
    lines.push(line);
  }
  if (!lines.length) return { ok: false, reason: "qty" };
  return { ok: true, lines };
}

export function planGoodsReceipt(po, goodsReceipts, requested) {
  if (!po) return { ok: false, reason: "order" };
  const mine = (goodsReceipts || []).filter((grn) => grn.poId === po.id);
  return planPartial(po.lines, mine, "poLineId", requested);
}

export function planChallan(order, challans, requested) {
  if (!order) return { ok: false, reason: "order" };
  const mine = (challans || []).filter((row) => row.soId === order.id);
  return planPartial(order.lines, mine, "soLineId", requested);
}

export function planPurchaseBill(goodsReceipts, bills, requested) {
  const lines = [];
  for (const grn of goodsReceipts || []) {
    for (const line of grn.lines || []) if (line && line.id) lines.push(line);
  }
  return planPartial(lines, bills, "grnLineId", requested);
}

export function planSalesInvoice(challans, invoices, requested) {
  const lines = [];
  for (const challan of challans || []) {
    for (const line of challan.lines || []) if (line && line.id) lines.push(line);
  }
  return planPartial(lines, invoices, "challanLineId", requested);
}

export function openSourceLines(sourceDocs, usedDocs, linkKey) {
  const used = receivedByLine(usedDocs, linkKey);
  const rows = [];
  for (const doc of sourceDocs || []) {
    for (const line of (doc && doc.lines) || []) {
      if (!line || !line.id) continue;
      const remaining = round2((Number(line.qty) || 0) - (used[line.id] || 0));
      if (remaining > 0) rows.push({ doc, line, remaining });
    }
  }
  return rows;
}

export function returnedQty(sourceLineId, notes, partyKind) {
  let qty = 0;
  for (const note of notes || []) {
    if (!note || note.cancelled) continue;
    const counts = partyKind === "supplier" ? note.kind === "debit" : note.kind === "credit";
    if (!counts) continue;
    for (const line of note.lines || []) {
      if (line.effect !== "return" || line.sourceLineId !== sourceLineId) continue;
      qty += Number(line.qty) || 0;
    }
  }
  return round2(qty);
}

export function planCustomerReturn(challanLine, notes, qty) {
  const q = round2(Number(qty) || 0);
  if (!challanLine || !(q > 0)) return { ok: false, reason: "qty" };
  const remaining = round2((Number(challanLine.qty) || 0) - returnedQty(challanLine.id, notes, "customer"));
  if (q > remaining + 1e-9) return { ok: false, reason: "over", remaining: Math.max(0, remaining) };
  const hasLots = Array.isArray(challanLine.lotsUsed);
  const peeled = hasLots ? peelLotsUsed(challanLine.lotsUsed, q) : null;
  return {
    ok: true,
    line: {
      sourceLineId: challanLine.id,
      itemId: challanLine.itemId,
      itemName: challanLine.itemName,
      unit: challanLine.unit,
      qty: q,
      rate: Number(challanLine.rate) || 0,
      effect: "return",
      lotsUsed: hasLots ? peeled.restored : null,
      unitCostUsed: challanLine.unitCostUsed || 0,
    },
  };
}

export function planSupplierReturn(grnLine, notes, qty) {
  const q = round2(Number(qty) || 0);
  if (!grnLine || !(q > 0)) return { ok: false, reason: "qty" };
  const remaining = round2((Number(grnLine.qty) || 0) - returnedQty(grnLine.id, notes, "supplier"));
  if (q > remaining + 1e-9) return { ok: false, reason: "over", remaining: Math.max(0, remaining) };
  return {
    ok: true,
    line: {
      sourceLineId: grnLine.id,
      itemId: grnLine.itemId,
      itemName: grnLine.itemName,
      unit: grnLine.unit,
      qty: q,
      rate: Number(grnLine.rate) || 0,
      effect: "return",
      lotId: grnLine.lotId || null,
    },
  };
}

export function planVoucher({ amount, allocations, openBills }) {
  const total = round2(Number(amount) || 0);
  if (!(total > 0)) return { ok: false, reason: "amount" };
  const rows = [];
  let sum = 0;
  for (const allocation of allocations || []) {
    const amt = round2(Number(allocation.amount) || 0);
    if (!(amt > 0)) continue;
    const bill = (openBills || []).find((row) => row.docId === allocation.docId);
    if (!bill) return { ok: false, reason: "bill" };
    if (amt > bill.outstanding + 1e-9) return { ok: false, reason: "over-bill" };
    sum = round2(sum + amt);
    rows.push({ docId: allocation.docId, amount: amt });
  }
  if (sum > total + 1e-9) return { ok: false, reason: "over-voucher" };
  return { ok: true, allocations: rows, onAccount: round2(total - sum) };
}

function dated(date, asOf) {
  if (!asOf || !date) return true;
  return String(date) <= String(asOf);
}

function pushEntry(entries, entry) {
  entries.push({
    debit: 0,
    credit: 0,
    number: "",
    ...entry,
    debit: round2(entry.debit || 0),
    credit: round2(entry.credit || 0),
  });
}

function voucherColumns(voucher) {
  const amount = round2(Number(voucher.amount) || 0);
  const moneyIn = voucher.type === "receipt";
  if (voucher.partyKind === "supplier") return { debit: amount, credit: 0 };
  return moneyIn ? { debit: 0, credit: amount } : { debit: amount, credit: 0 };
}

export function buildPartyLedger({
  party,
  partyKind,
  sales = [],
  invoices = [],
  purchases = [],
  bills = [],
  vouchers = [],
  notes = [],
  asOf,
}) {
  const entries = [];
  const opening = round2(Number(party && party.openingBalance) || 0);
  if (opening > 0) {
    const side = party.openingSide === "Dr" || party.openingSide === "Cr"
      ? party.openingSide
      : (partyKind === "supplier" ? "Cr" : "Dr");
    pushEntry(entries, {
      date: party.openingDate || "",
      sort: 0,
      particular: "Opening balance",
      docType: "opening",
      docId: `opening:${party.id || party.name}`,
      debit: side === "Dr" ? opening : 0,
      credit: side === "Cr" ? opening : 0,
    });
  }

  if (partyKind === "customer") {
    for (const invoice of invoices) {
      if (!invoice || invoice.cancelled) continue;
      if (!sameParty(invoice, party, "customer") || !dated(invoice.date, asOf)) continue;
      const amount = invoiceAmount(invoice);
      if (!(amount > 0)) continue;
      pushEntry(entries, {
        date: invoice.date || "",
        sort: 1,
        particular: `Sales invoice ${invoice.number || ""}`.trim(),
        docType: "invoice",
        docId: invoice.id,
        number: invoice.number || "",
        debit: amount,
      });
    }
    for (const sale of sales) {
      if (!sale || sale.type === "sample" || !(Number(sale.totalAmount) > 0)) continue;
      if (!sameParty(sale, party, "customer") || !dated(sale.date, asOf)) continue;
      pushEntry(entries, {
        date: sale.date || "",
        sort: 1,
        particular: `Sale ${sale.productName || ""}`.trim(),
        docType: "sale",
        docId: `sale:${sale.id}`,
        debit: round2(sale.totalAmount),
      });
    }
  } else {
    for (const bill of bills) {
      if (!bill || bill.cancelled) continue;
      if (!sameParty(bill, party, "supplier") || !dated(bill.date, asOf)) continue;
      const amount = billAmount(bill);
      if (!(amount > 0)) continue;
      pushEntry(entries, {
        date: bill.date || "",
        sort: 1,
        particular: `Purchase bill ${bill.number || ""}`.trim(),
        docType: "bill",
        docId: bill.id,
        number: bill.number || "",
        credit: amount,
      });
    }
    for (const purchase of purchases) {
      if (!sameParty(purchase, party, "supplier") || !dated(purchase.date, asOf)) continue;
      const amount = legacyPurchaseAmount(purchase);
      if (!(amount > 0)) continue;
      pushEntry(entries, {
        date: purchase.date || "",
        sort: 1,
        particular: `Purchase ${purchase.invoiceNo || ""}`.trim(),
        docType: "purchase",
        docId: `purchase:${purchase.id}`,
        number: purchase.invoiceNo || "",
        credit: amount,
      });
    }
  }

  for (const note of notes) {
    if (!note || note.cancelled) continue;
    if (!sameParty(note, party, partyKind) || !dated(note.date, asOf)) continue;
    const amount = noteAmount(note);
    if (!(amount > 0)) continue;
    const label = note.kind === "debit" ? "Debit note" : "Credit note";
    pushEntry(entries, {
      date: note.date || "",
      sort: 2,
      particular: `${label} ${note.number || ""}`.trim(),
      docType: "note",
      docId: note.id,
      number: note.number || "",
      debit: note.kind === "debit" ? amount : 0,
      credit: note.kind === "credit" ? amount : 0,
    });
  }

  for (const voucher of vouchers) {
    if (!voucher || voucher.cancelled) continue;
    if (!sameParty(voucher, party, partyKind) || !dated(voucher.date, asOf)) continue;
    const amount = round2(Number(voucher.amount) || 0);
    if (!(amount > 0)) continue;
    const columns = voucherColumns(voucher);
    const label = voucher.type === "payment" ? "Payment" : "Receipt";
    pushEntry(entries, {
      date: voucher.date || "",
      sort: 3,
      particular: `${label} ${voucher.number || ""} · ${voucher.mode || "cash"}`.trim(),
      docType: "voucher",
      docId: voucher.id,
      number: voucher.number || "",
      debit: columns.debit,
      credit: columns.credit,
    });
  }

  entries.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (a.sort !== b.sort) return a.sort - b.sort;
    return String(a.docId).localeCompare(String(b.docId));
  });

  let debit = 0;
  let credit = 0;
  for (const entry of entries) {
    debit = round2(debit + entry.debit);
    credit = round2(credit + entry.credit);
    const net = round2(debit - credit);
    entry.balance = Math.abs(net);
    entry.balanceSide = net >= 0 ? "Dr" : "Cr";
  }
  const signed = round2(debit - credit);
  const closing = { amount: Math.abs(signed), side: signed >= 0 ? "Dr" : "Cr", signed };

  const openDocs = [];
  if (partyKind === "customer") {
    for (const invoice of invoices) {
      if (!invoice || invoice.cancelled) continue;
      if (!sameParty(invoice, party, "customer") || !dated(invoice.date, asOf)) continue;
      const amount = invoiceAmount(invoice);
      if (amount > 0) openDocs.push({ docId: invoice.id, date: invoice.date || "", number: invoice.number || "", particular: `Invoice ${invoice.number || ""}`.trim(), amount });
    }
    for (const sale of sales) {
      if (!sale || sale.type === "sample" || !(Number(sale.totalAmount) > 0)) continue;
      if (!sameParty(sale, party, "customer") || !dated(sale.date, asOf)) continue;
      openDocs.push({ docId: `sale:${sale.id}`, date: sale.date || "", number: "", particular: `Sale ${sale.productName || ""}`.trim(), amount: round2(sale.totalAmount) });
    }
  } else {
    for (const bill of bills) {
      if (!bill || bill.cancelled) continue;
      if (!sameParty(bill, party, "supplier") || !dated(bill.date, asOf)) continue;
      const amount = billAmount(bill);
      if (amount > 0) openDocs.push({ docId: bill.id, date: bill.date || "", number: bill.number || "", particular: `Bill ${bill.number || ""}`.trim(), amount });
    }
    for (const purchase of purchases) {
      if (!sameParty(purchase, party, "supplier") || !dated(purchase.date, asOf)) continue;
      const amount = legacyPurchaseAmount(purchase);
      if (amount > 0) openDocs.push({ docId: `purchase:${purchase.id}`, date: purchase.date || "", number: purchase.invoiceNo || "", particular: `Purchase ${purchase.invoiceNo || ""}`.trim(), amount });
    }
  }

  const partyVouchers = (vouchers || []).filter((voucher) => voucher && !voucher.cancelled && sameParty(voucher, party, partyKind) && dated(voucher.date, asOf));
  const partyNotes = (notes || []).filter((note) => note && !note.cancelled && sameParty(note, party, partyKind) && dated(note.date, asOf));
  const billRows = [];
  for (const doc of openDocs) {
    let settled = 0;
    for (const voucher of partyVouchers) {
      for (const allocation of voucher.allocations || []) {
        if (allocation.docId === doc.docId) settled += Number(allocation.amount) || 0;
      }
    }
    for (const note of partyNotes) {
      if (note.againstId !== doc.docId) continue;
      const amount = noteAmount(note);
      const reduces = partyKind === "customer" ? note.kind === "credit" : note.kind === "debit";
      settled += reduces ? amount : -amount;
    }
    settled = round2(settled);
    const outstanding = round2(doc.amount - settled);
    if (!(outstanding > 0)) continue;
    const ageDays = asOf ? daysBetween(doc.date, asOf) : 0;
    billRows.push({ ...doc, settled, outstanding, ageDays, bucket: ageingBucket(ageDays) });
  }
  billRows.sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.docId).localeCompare(String(b.docId)));

  const ageing = emptyAgeing();
  for (const bill of billRows) ageing[bill.bucket] = round2(ageing[bill.bucket] + bill.outstanding);
  const creditDays = Number(party && party.creditDays) || 0;
  const overdue = round2(billRows.filter((bill) => bill.ageDays > creditDays).reduce((sum, bill) => sum + bill.outstanding, 0));
  let onAccount = 0;
  for (const voucher of partyVouchers) {
    const allocated = round2((voucher.allocations || []).reduce((sum, allocation) => sum + (Number(allocation.amount) || 0), 0));
    const left = round2((Number(voucher.amount) || 0) - allocated);
    if (left > 0) onAccount = round2(onAccount + left);
  }

  return {
    entries,
    debit,
    credit,
    closing,
    receivable: partyKind === "customer" ? round2(Math.max(0, signed)) : 0,
    payable: partyKind === "supplier" ? round2(Math.max(0, -signed)) : 0,
    bills: billRows,
    ageing,
    overdue,
    onAccount,
  };
}

export function ledgerCsvRows(party, ledger) {
  const rows = [[party.name || "", party.kind === "supplier" ? "Supplier" : "Customer"]];
  rows.push(["Date", "Particular", "Number", "Debit", "Credit", "Balance", "Side"]);
  for (const entry of ledger.entries) {
    rows.push([entry.date, entry.particular, entry.number, entry.debit || "", entry.credit || "", entry.balance, entry.balanceSide]);
  }
  rows.push([]);
  rows.push(["Open bill", "Date", "Number", "Amount", "Settled", "Outstanding", "Age", "Bucket"]);
  for (const bill of ledger.bills) {
    rows.push([bill.particular, bill.date, bill.number, bill.amount, bill.settled, bill.outstanding, bill.ageDays, bill.bucket]);
  }
  rows.push([]);
  rows.push(["Balance", ledger.closing.amount, ledger.closing.side]);
  for (const bucket of AGE_BUCKETS) rows.push([bucket, ledger.ageing[bucket]]);
  return rows;
}

export function outstandingDashboard({
  customers = [],
  suppliers = [],
  sales = [],
  orders = [],
  purchases = [],
  invoices = [],
  bills = [],
  vouchers = [],
  notes = [],
  asOf,
}) {
  const day = asOf || new Date().toISOString().slice(0, 10);
  let receivables = 0;
  let payables = 0;
  const overdue = [];
  const overCreditLimit = [];
  const shared = { sales, invoices, purchases, bills, vouchers, notes, asOf: day };
  for (const party of customerParties(customers, sales, orders)) {
    const ledger = buildPartyLedger({ party, partyKind: "customer", ...shared });
    if (ledger.receivable > 0) receivables = round2(receivables + ledger.receivable);
    if (ledger.overdue > 0) overdue.push({ name: party.name, kind: "customer", amount: ledger.overdue });
    const limit = Number(party.creditLimit) || 0;
    if (limit > 0 && ledger.receivable > limit) {
      overCreditLimit.push({ name: party.name, balance: ledger.receivable, creditLimit: limit });
    }
  }
  for (const party of supplierParties(suppliers)) {
    const ledger = buildPartyLedger({ party, partyKind: "supplier", ...shared });
    if (ledger.payable > 0) payables = round2(payables + ledger.payable);
    if (ledger.overdue > 0) overdue.push({ name: party.name, kind: "supplier", amount: ledger.overdue });
  }
  overdue.sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
  overCreditLimit.sort((a, b) => (b.balance - b.creditLimit) - (a.balance - a.creditLimit) || a.name.localeCompare(b.name));
  return {
    receivables,
    payables,
    topOverdue: overdue.slice(0, 5),
    overCreditLimit,
  };
}

function esc(value) {
  return String(value == null ? "" : value).replace(/[&<>]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[ch]));
}

export function buildInvoiceHTML({ invoice, party, divisionLabel }) {
  const lines = (invoice && invoice.lines) || [];
  const total = invoiceAmount(invoice);
  const rows = lines.map((line) => {
    const amount = round2((Number(line.qty) || 0) * (Number(line.rate) || 0));
    return `<tr><td>${esc(line.itemName)}</td><td class="num">${esc(line.qty)} ${esc(line.unit || "")}</td><td class="num">${Number(line.rate || 0).toFixed(2)}</td><td class="num">${amount.toFixed(2)}</td></tr>`;
  }).join("");
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${esc(invoice && invoice.number)}</title>
<style>
  body { font-family: Arial, sans-serif; color: #1a1a1a; margin: 32px; }
  h1 { font-size: 22px; letter-spacing: 1px; margin: 0; }
  .sub { color: #4b5563; font-size: 12px; margin-top: 2px; }
  table { width: 100%; border-collapse: collapse; margin-top: 18px; }
  th, td { border-bottom: 1px solid #e5e7eb; text-align: left; padding: 8px 6px; font-size: 13px; }
  th { font-size: 11px; letter-spacing: 0.4px; color: #6b7280; }
  .num { text-align: right; }
  .total { font-weight: 700; font-size: 15px; }
  .words { margin-top: 12px; font-size: 13px; }
  button { margin-top: 18px; }
  @media print { button { display: none; } }
</style></head><body>
  <h1>URBNFETTCH</h1>
  <div class="sub">${esc(divisionLabel || "")} · Sales invoice</div>
  <p style="margin-top:18px;font-size:13px;">
    <strong>${esc(invoice && invoice.number)}</strong><br>
    Date ${esc(invoice && invoice.date)}<br>
    ${esc((party && party.name) || (invoice && invoice.customerName) || "")}<br>
    ${esc((party && party.address) || "")}
  </p>
  <table>
    <thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Amount</th></tr></thead>
    <tbody>${rows}</tbody>
    <tfoot><tr><td colspan="3" class="total">Total</td><td class="num total">${total.toFixed(2)}</td></tr></tfoot>
  </table>
  <div class="words">${esc(amountInWords(total))}</div>
  <button onclick="window.print()">Print / Save as PDF</button>
</body></html>`;
}
