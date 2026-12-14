// Phase 2 books: edits that keep history, double entry, godowns, units,
// expiry, period lock, audit rows, reminders and the daily summary.
// No tax is calculated here. An alternate unit is used only when that item
// already has one. Nothing in this file changes an item's base unit.

import { daysBetween, financialYearLabel, buildPartyLedger, customerParties, legacyPurchaseAmount, invoiceAmount, noteAmount } from "./books.js";
import { avgCostOf, normName, round2, uid } from "./stock.js";

export function prepareCancel(doc, by, at) {
  const snapshot = { ...doc };
  delete snapshot.revisions;
  return {
    ...doc,
    cancelled: true,
    cancelledAt: at,
    cancelledBy: by || "",
    revisions: [{ at, by: by || "", action: "cancel", snapshot }, ...(doc.revisions || [])],
  };
}

export function prepareEdit(doc, patch, by, at) {
  const snapshot = { ...doc };
  delete snapshot.revisions;
  return {
    ...doc,
    ...patch,
    editedAt: at,
    editedBy: by || "",
    revisions: [{ at, by: by || "", action: "edit", snapshot }, ...(doc.revisions || [])],
  };
}

function live(list) {
  return (list || []).filter((doc) => doc && !doc.cancelled);
}

export function cancelBlocker(kind, doc, books) {
  if (!doc) return "missing";
  if (doc.cancelled) return "cancelled";
  const lines = doc.lines || [];
  if (kind === "po" || kind === "purchaseOrder") {
    const received = live(books.goodsReceipts).some((grn) => grn.poId === doc.id);
    if (received) return "received";
  }
  if (kind === "so" || kind === "salesOrder") {
    const delivered = live(books.challans).some((challan) => challan.soId === doc.id);
    if (delivered) return "delivered";
  }
  if (kind === "grn") {
    const ids = new Set(lines.map((line) => line.id));
    const billed = live(books.purchaseBills).some((bill) => (bill.lines || []).some((line) => ids.has(line.grnLineId)));
    if (billed) return "billed";
  }
  if (kind === "challan") {
    const ids = new Set(lines.map((line) => line.id));
    const invoiced = live(books.invoices).some((invoice) => (invoice.lines || []).some((line) => ids.has(line.challanLineId)));
    if (invoiced) return "invoiced";
  }
  if (kind === "bill" || kind === "invoice" || kind === "sale") {
    const id = kind === "sale" ? `sale:${doc.id}` : doc.id;
    const paid = live(books.vouchers).some((voucher) => (voucher.allocations || []).some((row) => row.docId === id));
    const noted = live(books.notes).some((note) => note.againstId === id);
    if (paid || noted) return "settled";
  }
  return "";
}

export function periodLocked(date, lock) {
  if (!lock || !lock.until || !date) return false;
  return String(date) <= String(lock.until);
}

export function auditEntry({ by, role, action, docType, docId, before, after, at }) {
  return {
    id: uid(),
    at: at || new Date().toISOString(),
    by: by || "",
    role: role || "",
    action,
    docType,
    docId: docId || "",
    before: before || null,
    after: after || null,
  };
}

export function moduleAccess(session) {
  const none = { stock: false, purchases: false, sales: false, books: false, reports: false, admin: false };
  if (!session) return none;
  if (session.role === "boss") {
    return { stock: true, purchases: true, sales: true, books: true, reports: true, admin: true };
  }
  if (session.role === "lab" || session.role === "homecare_orders") return none;
  const money = !!(session.canViewCosting || session.canEnterPrice);
  return {
    stock: true,
    sales: true,
    purchases: money,
    books: true,
    reports: !!session.canViewCosting,
    admin: false,
  };
}

// Convert only when this item has an alternate unit. Otherwise the base unit
// is the only unit, and the item itself is never rewritten.
export function toBaseQty(item, qty, unit) {
  const amount = round2(Number(qty) || 0);
  const entered = (unit || (item && item.unit) || "").trim();
  const base = (item && item.unit) || "";
  if (!entered || normName(entered) === normName(base)) return { ok: true, qty: amount, unit: base };
  const factor = Number(item && item.altFactor);
  if (item && item.altUnit && factor > 0 && normName(entered) === normName(item.altUnit)) {
    return { ok: true, qty: round2(amount * factor), unit: base };
  }
  return { ok: false, reason: "unit" };
}

export function nearExpiry({ items, batches, asOf, withinDays = 30 }) {
  const rows = [];
  for (const item of items || []) {
    for (const lot of item.lots || []) {
      if (!lot || !lot.expiryDate || !(lot.qty > 0)) continue;
      const days = daysBetween(asOf, lot.expiryDate);
      if (days <= withinDays) {
        rows.push({ kind: "lot", name: item.name, unit: item.unit, qty: lot.qty, expiry: lot.expiryDate, days, mfg: lot.mfgDate || "" });
      }
    }
  }
  for (const batch of batches || []) {
    if (!batch || batch.cancelled || !batch.expiryDate) continue;
    const days = daysBetween(asOf, batch.expiryDate);
    if (days <= withinDays) {
      rows.push({ kind: "batch", name: batch.productName || batch.batchNumber, qty: batch.outputQty, unit: batch.outputUnit || "", expiry: batch.expiryDate, days, mfg: batch.mfgDate || "", number: batch.batchNumber });
    }
  }
  return rows.sort((a, b) => a.days - b.days || String(a.name).localeCompare(String(b.name)));
}

export const DEFAULT_GODOWN = { id: "main", name: "Main store", isDefault: true };

export function godownList(stored) {
  const rows = (stored || []).map((row) => ({ ...row }));
  if (!rows.some((row) => row.isDefault || row.id === DEFAULT_GODOWN.id)) rows.unshift({ ...DEFAULT_GODOWN });
  return rows;
}

export function stockValue(item) {
  if (!item || !(item.qty > 0)) return 0;
  if (Array.isArray(item.lots) && item.lots.some((lot) => lot.qty > 0)) {
    return round2(item.lots.reduce((sum, lot) => sum + (lot.qty > 0 ? lot.qty * (Number(lot.price) || 0) : 0), 0));
  }
  return round2((item.qty || 0) * (avgCostOf(item) || item.costPerUnit || 0));
}

export function godownMovements({ items, goodsReceipts, challans, notes, transfers }) {
  const rows = [];
  for (const item of items || []) {
    for (const entry of item.history || []) {
      if (!entry || !entry.godownId || entry.type === "edit" || entry.type === "reorder") continue;
      const sign = entry.type === "out" || (entry.type === "reversal" && entry.direction === "out") ? -1 : 1;
      if (entry.type !== "in" && entry.type !== "out" && entry.type !== "reversal") continue;
      rows.push({ itemId: item.id, godownId: entry.godownId, qty: round2(sign * (Number(entry.qty) || 0)), kind: "history" });
    }
  }
  for (const grn of live(goodsReceipts)) {
    for (const line of grn.lines || []) {
      if (line.godownId) rows.push({ itemId: line.itemId, godownId: line.godownId, qty: round2(Number(line.qty) || 0), kind: "grn" });
    }
  }
  for (const challan of live(challans)) {
    for (const line of challan.lines || []) {
      if (line.godownId) rows.push({ itemId: line.itemId, godownId: line.godownId, qty: round2(-(Number(line.qty) || 0)), kind: "challan" });
    }
  }
  for (const note of live(notes)) {
    const back = note.partyKind !== "supplier" && note.kind === "credit";
    const out = note.partyKind === "supplier" && note.kind === "debit";
    if (!back && !out) continue;
    for (const line of note.lines || []) {
      if (line.effect !== "return" || !line.godownId) continue;
      const qty = Number(line.qty) || 0;
      rows.push({ itemId: line.itemId, godownId: line.godownId, qty: round2(back ? qty : -qty), kind: "note" });
    }
  }
  for (const transfer of live(transfers)) {
    for (const line of transfer.lines || []) {
      const qty = Number(line.qty) || 0;
      if (!(qty > 0)) continue;
      rows.push({ itemId: line.itemId, godownId: transfer.fromGodownId, qty: round2(-qty), kind: "transfer" });
      rows.push({ itemId: line.itemId, godownId: transfer.toGodownId, qty: round2(qty), kind: "transfer" });
    }
  }
  return rows;
}

export function godownPosition(item, movements, godowns) {
  const list = godownList(godowns);
  const def = list.find((row) => row.isDefault) || list[0];
  const allocated = {};
  let inward = {};
  let outward = {};
  for (const move of movements || []) {
    if (!move || move.itemId !== item.id || !move.godownId) continue;
    allocated[move.godownId] = round2((allocated[move.godownId] || 0) + move.qty);
    if (move.qty > 0) inward[move.godownId] = round2((inward[move.godownId] || 0) + move.qty);
    if (move.qty < 0) outward[move.godownId] = round2((outward[move.godownId] || 0) + Math.abs(move.qty));
  }
  const assigned = round2(Object.values(allocated).reduce((sum, qty) => sum + qty, 0));
  const unassigned = round2((item.qty || 0) - assigned);
  return list.map((godown) => {
    const tagged = round2(allocated[godown.id] || 0);
    const closing = godown.id === def.id ? round2(tagged + unassigned) : tagged;
    const inQty = round2((inward[godown.id] || 0) + (godown.id === def.id ? Math.max(0, unassigned) : 0));
    return {
      godownId: godown.id,
      godownName: godown.name,
      isDefault: godown.id === def.id,
      inward: inQty,
      outward: round2(outward[godown.id] || 0),
      closing,
      value: closing > 0 && item.qty > 0 ? round2(closing * (stockValue(item) / item.qty)) : 0,
    };
  }).filter((row) => row.closing !== 0 || row.inward !== 0 || row.outward !== 0 || row.isDefault);
}

export function stockSummary({ items, movements, godowns }) {
  const rows = [];
  for (const item of items || []) {
    if (!item || item.merged) continue;
    for (const place of godownPosition(item, movements, godowns)) {
      rows.push({
        itemId: item.id,
        itemName: item.name,
        unit: item.unit,
        ...place,
      });
    }
  }
  return rows;
}

export function defaultAccounts() {
  return [
    { id: "capital", name: "Capital", group: "capital" },
    { id: "cash", name: "Cash", group: "cash" },
    { id: "bank", name: "Bank", group: "bank" },
    { id: "debtors", name: "Sundry debtors", group: "debtors" },
    { id: "creditors", name: "Sundry creditors", group: "creditors" },
    { id: "purchases", name: "Purchases", group: "purchase" },
    { id: "sales", name: "Sales", group: "sales" },
    { id: "wages", name: "Wages", group: "direct" },
    { id: "power", name: "Power", group: "direct" },
    { id: "freight", name: "Freight", group: "direct" },
    { id: "rent", name: "Rent", group: "indirect" },
    { id: "other-income", name: "Other income", group: "income" },
  ];
}

export function chartOfAccounts(stored) {
  const map = new Map(defaultAccounts().map((row) => [row.id, row]));
  for (const row of stored || []) if (row && row.id && !map.has(row.id)) map.set(row.id, row);
  return Array.from(map.values());
}

function cashAccount(mode) {
  return mode === "cash" ? "cash" : "bank";
}

function pushPair(rows, doc, left, right, amount, particular) {
  const value = round2(amount);
  if (!(value > 0)) return;
  rows.push({ date: doc.date || "", docType: doc.docType, docId: doc.id, number: doc.number || "", particular, accountId: left, debit: value, credit: 0 });
  rows.push({ date: doc.date || "", docType: doc.docType, docId: doc.id, number: doc.number || "", particular, accountId: right, debit: 0, credit: value });
}

export function buildJournal(input) {
  const rows = [];
  const customers = input.customers || [];
  const suppliers = input.suppliers || [];
  for (const party of customers) {
    const opening = Number(party.openingBalance) || 0;
    if (!(opening > 0)) continue;
    const side = party.openingSide === "Cr" ? "Cr" : "Dr";
    pushPair(rows, { id: party.id, date: party.openingDate || "", docType: "opening", number: "" }, side === "Dr" ? "debtors" : "capital", side === "Dr" ? "capital" : "debtors", opening, `Opening ${party.name}`);
  }
  for (const party of suppliers) {
    const opening = Number(party.openingBalance) || 0;
    if (!(opening > 0)) continue;
    const side = party.openingSide === "Dr" ? "Dr" : "Cr";
    pushPair(rows, { id: party.id, date: "", docType: "opening", number: "" }, side === "Cr" ? "capital" : "creditors", side === "Cr" ? "creditors" : "capital", opening, `Opening ${party.name}`);
  }
  for (const invoice of live(input.invoices)) {
    const goods = round2((invoice.lines || []).reduce((sum, line) => sum + (Number(line.qty) || 0) * (Number(line.rate) || 0), 0));
    pushPair(rows, { ...invoice, docType: "invoice" }, "debtors", "sales", goods, `Invoice ${invoice.number || ""} ${invoice.customerName || ""}`.trim());
  }
  for (const sale of input.sales || []) {
    if (!sale || sale.type === "sample" || !(Number(sale.totalAmount) > 0)) continue;
    pushPair(rows, { ...sale, docType: "sale", number: "" }, "debtors", "sales", sale.totalAmount, `Sale ${sale.customerName || ""}`.trim());
  }
  for (const bill of live(input.bills)) {
    const goods = round2((bill.lines || []).reduce((sum, line) => sum + (Number(line.qty) || 0) * (Number(line.rate) || 0), 0));
    const freight = round2(Number(bill.freight) || 0);
    pushPair(rows, { ...bill, docType: "bill" }, "purchases", "creditors", goods, `Bill ${bill.number || ""} ${bill.supplierName || ""}`.trim());
    pushPair(rows, { ...bill, docType: "bill" }, "freight", "creditors", freight, `Freight ${bill.number || ""}`.trim());
  }
  for (const purchase of input.purchases || []) {
    const amount = legacyPurchaseAmount(purchase);
    pushPair(rows, { ...purchase, docType: "purchase", number: purchase.invoiceNo || "" }, "purchases", "creditors", amount, `Purchase ${purchase.invoiceNo || ""}`.trim());
  }
  for (const voucher of live(input.vouchers)) {
    const account = cashAccount(voucher.mode);
    if (voucher.type === "payment") {
      const debit = voucher.partyKind === "supplier" ? "creditors" : "debtors";
      pushPair(rows, { ...voucher, docType: "voucher" }, debit, account, voucher.amount, `Payment ${voucher.partyName || ""}`.trim());
    } else {
      const credit = voucher.partyKind === "supplier" ? "creditors" : "debtors";
      pushPair(rows, { ...voucher, docType: "voucher" }, account, credit, voucher.amount, `Receipt ${voucher.partyName || ""}`.trim());
    }
  }
  for (const note of live(input.notes)) {
    const amount = noteAmount(note);
    if (note.partyKind === "supplier") {
      if (note.kind === "debit") pushPair(rows, { ...note, docType: "note" }, "creditors", "purchases", amount, `Debit note ${note.number || ""}`.trim());
      else pushPair(rows, { ...note, docType: "note" }, "purchases", "creditors", amount, `Credit note ${note.number || ""}`.trim());
    } else if (note.kind === "credit") {
      pushPair(rows, { ...note, docType: "note" }, "sales", "debtors", amount, `Credit note ${note.number || ""}`.trim());
    } else {
      pushPair(rows, { ...note, docType: "note" }, "debtors", "sales", amount, `Debit note ${note.number || ""}`.trim());
    }
  }
  for (const voucher of live(input.journals)) {
    if (voucher.type === "expense") {
      pushPair(rows, { ...voucher, docType: "expense", number: voucher.number || "" }, voucher.accountId, voucher.paidFrom || "cash", voucher.amount, voucher.narration || "Expense");
    } else if (voucher.type === "contra") {
      pushPair(rows, { ...voucher, docType: "contra", number: voucher.number || "" }, voucher.toAccount, voucher.fromAccount, voucher.amount, voucher.narration || "Contra");
    } else {
      for (const line of voucher.lines || []) {
        const debit = round2(Number(line.debit) || 0);
        const credit = round2(Number(line.credit) || 0);
        if (!(debit > 0) && !(credit > 0)) continue;
        rows.push({
          date: voucher.date || "",
          docType: "journal",
          docId: voucher.id,
          number: voucher.number || "",
          particular: voucher.narration || "Journal",
          accountId: line.accountId,
          debit,
          credit,
        });
      }
    }
  }
  return rows.sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.docId).localeCompare(String(b.docId)));
}

export function inRange(date, from, to) {
  if (from && date && date < from) return false;
  if (to && date && date > to) return false;
  return true;
}

export function trialBalance(lines, accounts) {
  const chart = chartOfAccounts(accounts);
  const totals = chart.map((account) => {
    let debit = 0;
    let credit = 0;
    for (const line of lines || []) {
      if (line.accountId !== account.id) continue;
      debit += line.debit || 0;
      credit += line.credit || 0;
    }
    const net = round2(debit - credit);
    return { ...account, debit: net > 0 ? net : 0, credit: net < 0 ? round2(-net) : 0 };
  }).filter((row) => row.debit > 0 || row.credit > 0);
  const debit = round2(totals.reduce((sum, row) => sum + row.debit, 0));
  const credit = round2(totals.reduce((sum, row) => sum + row.credit, 0));
  return { rows: totals, debit, credit, balanced: Math.abs(debit - credit) < 0.02 };
}

export function accountLedger(lines, accountId) {
  const mine = (lines || []).filter((line) => line.accountId === accountId);
  let balance = 0;
  return mine.map((line) => {
    balance = round2(balance + (line.debit || 0) - (line.credit || 0));
    return { ...line, balance: Math.abs(balance), side: balance >= 0 ? "Dr" : "Cr" };
  });
}

function creditBalance(lines, id) {
  let debit = 0;
  let credit = 0;
  for (const line of lines) if (line.accountId === id) { debit += line.debit || 0; credit += line.credit || 0; }
  return round2(credit - debit);
}

function debitBalance(lines, id) {
  let debit = 0;
  let credit = 0;
  for (const line of lines) if (line.accountId === id) { debit += line.debit || 0; credit += line.credit || 0; }
  return round2(debit - credit);
}

export function financialStatements({ lines, accounts, items, from, to }) {
  const period = (lines || []).filter((line) => line.docType !== "opening" && inRange(line.date, from, to));
  const upTo = (lines || []).filter((line) => !line.date || !to || line.date <= to);
  const chart = chartOfAccounts(accounts);
  const sales = creditBalance(period, "sales");
  const purchases = debitBalance(period, "purchases");
  const direct = round2(chart.filter((row) => row.group === "direct").reduce((sum, row) => sum + debitBalance(period, row.id), 0));
  const indirect = round2(chart.filter((row) => row.group === "indirect").reduce((sum, row) => sum + debitBalance(period, row.id), 0));
  const otherIncome = round2(chart.filter((row) => row.group === "income").reduce((sum, row) => sum + creditBalance(period, row.id), 0));
  const closingStock = round2((items || []).filter((item) => item && !item.merged).reduce((sum, item) => sum + stockValue(item), 0));
  const grossProfit = round2(sales - (purchases + direct - closingStock));
  const netProfit = round2(grossProfit - indirect + otherIncome);
  const cash = debitBalance(upTo, "cash");
  const bank = round2(chart.filter((row) => row.group === "bank").reduce((sum, row) => sum + debitBalance(upTo, row.id), 0));
  const debtors = debitBalance(upTo, "debtors");
  const creditors = creditBalance(upTo, "creditors");
  const capital = round2(creditBalance(upTo, "capital") + netProfit);
  const assets = round2(cash + bank + Math.max(0, debtors) + closingStock);
  const liabilities = round2(Math.max(0, creditors) + capital);
  return {
    sales, purchases, direct, indirect, otherIncome, closingStock, grossProfit, netProfit,
    cash, bank, debtors, creditors, capital, assets, liabilities,
    balanced: Math.abs(assets - liabilities) < 0.05,
  };
}

export function financialYearRange(dateStr) {
  const label = financialYearLabel(dateStr);
  const start = Number(String(label).slice(0, 4));
  if (!start) return { from: "", to: "", label: "" };
  return { from: `${start}-04-01`, to: `${start + 1}-03-31`, label };
}

export function whatsAppLink(phone, text) {
  const digits = String(phone || "").replace(/\D/g, "");
  const local = digits.length > 10 ? digits.slice(-10) : digits;
  const full = local.length === 10 ? `91${local}` : "";
  const base = full ? `https://wa.me/${full}` : "https://wa.me/";
  return `${base}?text=${encodeURIComponent(text || "")}`;
}

export function paymentReminders({ customers, sales, orders, invoices, vouchers, notes, asOf }) {
  const rows = [];
  for (const party of customerParties(customers, sales, orders)) {
    const ledger = buildPartyLedger({ party, partyKind: "customer", sales, invoices, vouchers, notes, asOf });
    const open = (ledger.bills || []).filter((bill) => bill.outstanding > 0 && bill.ageDays > (Number(party.creditDays) || 0));
    if (!open.length) continue;
    const oldest = open.slice().sort((a, b) => String(a.date).localeCompare(String(b.date)))[0];
    const amount = round2(open.reduce((sum, bill) => sum + bill.outstanding, 0));
    const text = `Hello ${party.name}, this is a polite reminder from URBNFETTCH. ₹${amount.toFixed(2)} is outstanding. The oldest bill is ${oldest.number || oldest.particular} dated ${oldest.date}. Kindly arrange the payment when you can. Thank you.`;
    rows.push({
      name: party.name,
      phone: party.phone || "",
      amount,
      days: oldest.ageDays,
      billNumber: oldest.number || oldest.particular,
      billDate: oldest.date,
      text,
      link: whatsAppLink(party.phone, text),
    });
  }
  return rows.sort((a, b) => b.days - a.days || b.amount - a.amount);
}

export function dailySummary({ date, sales, vouchers, batches, items, customers, invoices, notes }) {
  const daySales = (sales || []).filter((sale) => sale && sale.date === date && sale.type !== "sample");
  const salesTotal = round2(daySales.reduce((sum, sale) => sum + (Number(sale.totalAmount) || 0), 0) + live(invoices).filter((row) => row.date === date).reduce((sum, row) => sum + invoiceAmount(row), 0));
  const collections = round2(live(vouchers).filter((row) => row.date === date && row.type !== "payment").reduce((sum, row) => sum + (Number(row.amount) || 0), 0));
  const payments = round2(live(vouchers).filter((row) => row.date === date && row.type === "payment").reduce((sum, row) => sum + (Number(row.amount) || 0), 0));
  const made = (batches || []).filter((batch) => batch && batch.date === date);
  const low = (items || []).filter((item) => item && !item.merged && item.qty <= item.threshold && !(item.category === "Finished good" && round2(item.qty) === 0));
  const due = paymentReminders({ customers, sales, invoices, vouchers, notes, asOf: date });
  const dueTotal = round2(due.reduce((sum, row) => sum + row.amount, 0));
  const text = [
    `URBNFETTCH daily summary ${date}`,
    `Sales ₹${salesTotal.toFixed(2)}`,
    `Collections ₹${collections.toFixed(2)}`,
    `Payments ₹${payments.toFixed(2)}`,
    `Batches ${made.length}`,
    `Low stock ${low.length}`,
    `Receivables due ₹${dueTotal.toFixed(2)}`,
  ].join("\n");
  return { salesTotal, collections, payments, batches: made.length, low: low.map((item) => item.name), dueTotal, dueCount: due.length, text, link: whatsAppLink("", text) };
}

export function tableCsv(headers, rows) {
  return [headers, ...rows];
}

function esc(value) {
  return String(value == null ? "" : value).replace(/[&<>]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[ch]));
}

export function buildReportHTML({ title, subtitle, headers, rows }) {
  const head = headers.map((cell) => `<th>${esc(cell)}</th>`).join("");
  const body = rows.map((row) => `<tr>${row.map((cell) => `<td>${esc(cell)}</td>`).join("")}</tr>`).join("");
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>
body{font-family:Arial,sans-serif;margin:24px;color:#1a1a1a}h1{font-size:20px;letter-spacing:1px;margin:0}
table{width:100%;border-collapse:collapse;margin-top:16px}th,td{border-bottom:1px solid #e5e7eb;text-align:left;padding:6px;font-size:12px}
button{margin-top:16px}@media print{button{display:none}}
</style></head><body>
<h1>URBNFETTCH</h1><p>${esc(title)}${subtitle ? ` · ${esc(subtitle)}` : ""}</p>
<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>
<button onclick="window.print()">Print / Save as PDF</button>
</body></html>`;
}
