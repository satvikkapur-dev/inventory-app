// Every printable document in the ERP, built on the shared system in
// printdoc.js so they all look the same: letterhead, info band, clean tables
// with right-aligned numbers, totals with amount in words, signatures, and
// "Page X of Y" + generated time (IST) on every page. No tax / GST anywhere.

import {
  COMPANY, esc, inr, qty, docDate, istStamp, renderDocument, infoBand, gridTable, totalsBlock,
  notesBlock, signatureBlock, statusBadge, summaryBoxes, sectionTitle, systemNote, kvTable,
} from "./printdoc.js";
import { amountInWords, linesTotal } from "./books.js";
import { avgCostOf, canSeeItemRate, historyQtyPrefix, priceVisibility, round2 } from "./stock.js";

const DEFAULT_OVERHEAD_PERCENT = 15;

function partyLines(party) {
  if (!party) return [];
  return [
    ...(String(party.address || "").split(/\n+/)),
    party.contact ? "Attn: " + party.contact : "",
    party.phone ? "Ph: " + party.phone : "",
  ].map((s) => String(s || "").trim()).filter(Boolean);
}

function cancelledBadge(doc) {
  return doc && doc.cancelled ? statusBadge("cancelled", "CANCELLED") : "";
}

// ── Trade documents: invoice, delivery challan, PO, goods receipt, bill ────
const TRADE = {
  invoice: { title: "Sales Invoice", short: "Invoice", partyCap: "Bill to", numLabel: "Invoice no.", rates: true, words: true, terms: () => COMPANY.invoiceTerms, bank: true, sign: ["Receiver's signature", { for: true }] },
  challan: { title: "Delivery Challan", short: "Challan", partyCap: "Deliver to", numLabel: "Challan no.", rates: false, words: false, terms: () => [], bank: false, sign: ["Received in good condition", "Prepared by", { for: true }] },
  po: { title: "Purchase Order", short: "PO", partyCap: "Supplier", numLabel: "PO no.", rates: true, words: true, terms: () => COMPANY.purchaseTerms, bank: false, sign: ["Supplier acceptance", { for: true }] },
  grn: { title: "Goods Receipt Note", short: "GRN", partyCap: "Received from", numLabel: "GRN no.", rates: true, words: false, terms: () => [], bank: false, sign: ["Received by (store)", "Checked by", { for: true }] },
  bill: { title: "Purchase Bill", short: "Bill", partyCap: "Supplier", numLabel: "Bill no.", rates: true, words: true, terms: () => [], bank: false, sign: ["Prepared by", { for: true }] },
};

export function buildTradeDocHTML({ kind = "invoice", doc, party, divisionLabel, refs = [], now, logoUrl }) {
  const cfg = TRADE[kind] || TRADE.invoice;
  const d = doc || {};
  const lines = d.lines || [];
  const partyName = (party && party.name) || d.customerName || d.supplierName || "";
  const showRates = cfg.rates;
  const columns = [
    { label: "#", align: "c", width: "6%" },
    { label: "Description", width: showRates ? "44%" : "64%" },
    { label: "Qty", align: "r", width: "14%" },
    { label: "Unit", width: "8%" },
  ];
  if (showRates) columns.push({ label: "Rate (₹)", align: "r", width: "12%" }, { label: "Amount (₹)", align: "r", width: "16%" });
  else columns.push({ label: "Remarks", width: "8%" });
  const rows = lines.map((line, i) => {
    const amount = round2((Number(line.qty) || 0) * (Number(line.rate) || 0));
    const base = [i + 1, line.itemName || "", qty(line.qty), line.unit || ""];
    return showRates ? [...base, inr(line.rate, { symbol: false }), inr(amount, { symbol: false })] : [...base, ""];
  });
  const subTotal = linesTotal(lines);
  const freight = kind === "bill" ? round2(Number(d.freight) || 0) : 0;
  const grand = round2(subTotal + freight);
  const totalQty = round2(lines.reduce((s, l) => s + (Number(l.qty) || 0), 0));
  const units = [...new Set(lines.map((l) => l.unit).filter(Boolean))];
  const foot = showRates
    ? null
    : (units.length === 1 ? ["", "Total quantity", qty(totalQty), units[0], ""] : null);

  const rightPairs = [
    [cfg.numLabel, d.number],
    ["Date", docDate(d.date)],
    kind === "challan" ? ["Sales order", d.soNumber] : null,
    kind === "grn" ? ["Against PO", d.poNumber] : null,
    refs.length ? [kind === "invoice" ? "Challan ref." : "GRN ref.", refs.join(", ")] : null,
    ["Division", divisionLabel],
    ["Prepared by", d.by],
  ].filter(Boolean);

  const totalRows = freight ? [["Sub-total", subTotal], ["Freight", freight]] : [];
  const bank = cfg.bank && COMPANY.bankDetails.length ? notesBlock("Bank details", [COMPANY.bankDetails.join(" · ")]) : "";
  const body = [
    infoBand({ leftCaption: cfg.partyCap, partyName, partyLines: partyLines(party), rightPairs }),
    gridTable({ columns, rows, foot, empty: "No lines on this document." }),
    showRates ? totalsBlock({ rows: totalRows, grandLabel: kind === "invoice" ? "Total amount" : "Total", grand, words: cfg.words }) : "",
    d.cancelled ? notesBlock("Status", ["Cancelled" + (d.cancelledAt ? " on " + docDate(String(d.cancelledAt).slice(0, 10)) : "") + (d.cancelledBy ? " by " + d.cancelledBy : "") + ". This document is not valid."]) : "",
    notesBlock("Remarks", d.notes || d.remarks),
    bank,
    notesBlock("Terms & conditions", cfg.terms()),
    signatureBlock(cfg.sign),
  ].join("");
  return renderDocument({
    title: cfg.title,
    subtitle: d.number ? cfg.numLabel.replace(" no.", "") + " " + d.number : "",
    docLabel: cfg.short + " " + (d.number || ""),
    badge: cancelledBadge(d),
    body,
    now,
    logoUrl,
  });
}

// ── Party ledger / statement of account ────────────────────────────────────
export function buildPartyStatementHTML({ party, kind = "customer", ledger, asOf, now, logoUrl }) {
  const entries = (ledger && ledger.entries) || [];
  const rows = entries.map((e) => [
    e.date ? docDate(e.date) : "—",
    e.particular || "",
    e.number || "",
    e.debit ? inr(e.debit, { symbol: false }) : "",
    e.credit ? inr(e.credit, { symbol: false }) : "",
    inr(e.balance, { symbol: false }) + " " + (e.balanceSide || ""),
  ]);
  const dr = round2(entries.reduce((s, e) => s + (Number(e.debit) || 0), 0));
  const cr = round2(entries.reduce((s, e) => s + (Number(e.credit) || 0), 0));
  const closing = (ledger && ledger.closing) || { amount: 0, side: "" };
  const ageing = (ledger && ledger.ageing) || {};
  const bills = (ledger && ledger.bills) || [];
  const body = [
    infoBand({
      leftCaption: kind === "supplier" ? "Supplier" : "Customer",
      partyName: party && party.name,
      partyLines: partyLines(party),
      rightCaption: "Statement",
      rightPairs: [
        ["As on", docDate(asOf)],
        ["Closing balance", inr(closing.amount) + " " + (closing.side || "")],
        party && party.creditDays ? ["Credit days", String(party.creditDays)] : null,
        party && Number(party.creditLimit) > 0 ? ["Credit limit", inr(party.creditLimit)] : null,
      ].filter(Boolean),
    }),
    summaryBoxes(["0-30", "31-60", "61-90", "90+"].map((b) => ({ label: b + " days", value: inr(ageing[b] || 0), alert: b !== "0-30" && (ageing[b] || 0) > 0 }))),
    gridTable({
      columns: [
        { label: "Date", width: "12%", cls: "nowrap" }, { label: "Particulars", width: "28%" }, { label: "Ref. no.", width: "20%" },
        { label: "Debit (₹)", align: "r", width: "12%" }, { label: "Credit (₹)", align: "r", width: "12%" }, { label: "Balance (₹)", align: "r", width: "14%" },
      ],
      rows,
      foot: ["", "Total", "", inr(dr, { symbol: false }), inr(cr, { symbol: false }), inr(closing.amount, { symbol: false }) + " " + (closing.side || "")],
      empty: "No entries for this party yet.",
    }),
    bills.length ? sectionTitle("Open bills", bills.length) + gridTable({
      columns: [
        { label: "Date" }, { label: "Bill" }, { label: "Amount (₹)", align: "r" }, { label: "Settled (₹)", align: "r" },
        { label: "Outstanding (₹)", align: "r" }, { label: "Age (days)", align: "r" },
      ],
      rows: bills.map((b) => [docDate(b.date), b.number || b.particular, inr(b.amount, { symbol: false }), inr(b.settled, { symbol: false }), inr(b.outstanding, { symbol: false }), b.ageDays != null ? String(b.ageDays) : ""]),
    }) : "",
    ledger && ledger.onAccount > 0 ? notesBlock("On account", ["Unadjusted amount of " + inr(ledger.onAccount) + " is not tied to any bill."]) : "",
    notesBlock("Closing balance in words", [amountInWords(closing.amount) + (closing.side ? " (" + closing.side + ")" : "")]),
    systemNote("Please report any difference within 7 days of receiving this statement. System-generated statement."),
  ].join("");
  return renderDocument({
    title: "Statement of Account",
    subtitle: (party && party.name) || "",
    docLabel: "Statement " + ((party && party.name) || "") + " " + docDate(asOf),
    body,
    now,
    logoUrl,
  });
}

// ── Books & reports (day book, cash/bank, ledger, trial balance, P&L, ───────
// balance sheet, stock summary). Numeric columns are detected and right-
// aligned; money columns get ₹ grouping; totals and key rows are bold.
const MONEY_HEAD = /amount|debit|credit|value|rate|balance|₹/i;

export function buildReportHTML({ title, subtitle, headers, rows, totals, strongRows = [], divisionLabel, landscape, now, logoUrl }) {
  const numeric = headers.map((h, i) => rows.length > 0 && rows.every((r) => r[i] === "" || r[i] == null || typeof r[i] === "number" || (typeof r[i] === "string" && /^-?\d+(\.\d+)?$/.test(r[i].trim()))));
  const isMoney = headers.map((h, i) => numeric[i] && (MONEY_HEAD.test(h) || (h === "" && i > 0) || headers.length === 2));
  const fmt = (v, i) => {
    if (v === "" || v == null) return "";
    if (!numeric[i]) return String(v);
    return isMoney[i] ? inr(v, { symbol: false }) : qty(v);
  };
  const columns = headers.map((h, i) => ({ label: isMoney[i] && h ? h + " (₹)" : (h || (i === 0 ? "Particulars" : "Amount (₹)")), align: numeric[i] ? "r" : "", cls: /^date$/i.test(h) ? "nowrap" : "" }));
  let foot = null;
  if (totals === true || (Array.isArray(totals) && totals.length)) {
    const which = totals === true ? headers.map((h, i) => isMoney[i]) : headers.map((h) => totals.includes(h));
    foot = headers.map((h, i) => {
      if (i === 0) return "Total";
      if (!which[i]) return "";
      return inr(rows.reduce((s, r) => s + (Number(r[i]) || 0), 0), { symbol: false });
    });
  }
  const tableRows = rows.map((r) => ({ cells: r.map(fmt), className: strongRows.includes(r[0]) ? "strong" : "" }));
  const body = [
    infoBand({
      leftCaption: "Report",
      partyName: title,
      partyLines: [subtitle || ""],
      rightCaption: "Details",
      rightPairs: [["Division", divisionLabel], ["Rows", String(rows.length)], ["Printed", istStamp(now || new Date())]],
    }),
    gridTable({ columns, rows: tableRows, foot, empty: "Nothing in this report yet." }),
    systemNote(),
  ].join("");
  return renderDocument({ title, subtitle, docLabel: title + (subtitle ? " " + subtitle : ""), body, landscape, now, logoUrl });
}

// ── Certificate of Analysis (lab test) ─────────────────────────────────────
export function buildLabReportHTML(test, brandLabel, extras = {}, opts = {}) {
  const { customerName, totalQty } = extras;
  const params = test.parameters || [];
  const rows = params.map((p, i) => {
    const hasSpec = p.specMin != null || p.specMax != null;
    const spec = hasSpec
      ? (p.specMin != null && p.specMax != null ? p.specMin + " – " + p.specMax
        : p.specMin != null ? "≥ " + p.specMin : "≤ " + p.specMax) + (p.unit ? " " + p.unit : "")
      : "—";
    const result = String(p.result == null ? "" : p.result) + (typeof p.result === "number" && p.unit ? " " + p.unit : "");
    const status = p.pass === true ? '<span class="ok">PASS</span>' : p.pass === false ? '<span class="bad">FAIL</span>' : '<span class="muted">—</span>';
    return [i + 1, p.name || "", p.testMethod || "—", spec, result, status];
  });
  const overall = test.overallPass === true ? ["pass", "PASS"] : test.overallPass === false ? ["fail", "FAIL"] : ["neutral", "RESULTS LOGGED"];
  const body = [
    infoBand({
      leftCaption: "Product",
      partyName: test.productName,
      partyLines: [customerName ? "Customer: " + customerName : "", totalQty ? "Quantity: " + totalQty : ""],
      rightCaption: "Test details",
      rightPairs: [
        ["Test no.", test.testingNumber],
        ["Batch no.", test.batchNumber],
        ["Date of testing", docDate(test.date)],
        ["Division", brandLabel],
        ["Tested by", test.by],
      ],
    }),
    gridTable({
      columns: [
        { label: "#", align: "c", width: "5%" }, { label: "Parameter", width: "25%" }, { label: "Test method", width: "22%" },
        { label: "Specification", align: "r", width: "17%" }, { label: "Result", align: "r", width: "17%" }, { label: "Status", align: "c", html: true, width: "14%" },
      ],
      rows,
      empty: "No parameters recorded.",
    }),
    `<section class="totals-wrap"><div class="words"><div class="cap">Conclusion</div><div class="w">${test.overallPass === true ? "The sample conforms to the specification for all tested parameters." : test.overallPass === false ? "The sample does not conform to the specification for one or more parameters." : "Results are recorded for information; no specification was set for comparison."}</div></div><table class="totals"><tr class="grand"><td>Overall result</td><td class="r">${statusBadge(overall[0], overall[1])}</td></tr></table></section>`,
    notesBlock("Remarks", test.remarks || test.notes),
    signatureBlock(["Analysed by", { for: true, label: "Authorised Signatory (QC)" }]),
  ].join("");
  return renderDocument({
    title: "Certificate of Analysis",
    subtitle: "Test no. " + (test.testingNumber || ""),
    docLabel: "CoA " + (test.testingNumber || ""),
    badge: statusBadge(overall[0], overall[1]),
    body,
    now: opts.now,
    logoUrl: opts.logoUrl,
  });
}

// ── Stock reports ──────────────────────────────────────────────────────────
function stockColumns(vis) {
  const cols = [
    { label: "#", align: "c", width: "4%" }, { label: "Item" }, { label: "Category" }, { label: "In stock", align: "r" },
    { label: "Reorder at", align: "r" }, { label: "Status", align: "c", html: true }, { label: "Supplier" },
  ];
  if (vis.canSeeItemPrices) cols.push({ label: "Avg rate (₹)", align: "r" });
  if (vis.canViewCosting) cols.push({ label: "Value (₹)", align: "r" });
  return cols;
}

function stockRow(item, i, vis) {
  const low = item.qty <= item.threshold;
  const unit = item.unit || "";
  const row = [
    i + 1, item.name, item.category, qty(item.qty) + " " + unit, qty(item.threshold) + " " + unit,
    low ? '<span class="bad">LOW</span>' : '<span class="ok">OK</span>', (item.supplier && item.supplier.name) || "—",
  ];
  if (vis.canSeeItemPrices) {
    const avg = canSeeItemRate(item, vis) ? avgCostOf(item) : 0;
    row.push(avg > 0 ? inr(avg, { symbol: false }) + "/" + unit : "—");
  }
  if (vis.canViewCosting) {
    const avg = avgCostOf(item);
    row.push(avg > 0 && item.qty > 0 ? inr(avg * item.qty, { symbol: false }) : "—");
  }
  return row;
}

function stockValueTotal(items) {
  return round2(items.reduce((s, i) => s + (i.qty > 0 ? avgCostOf(i) * i.qty : 0), 0));
}

export function buildItemsReportHTML(items, brandLabel, filterLabel, visibility, opts = {}) {
  const vis = priceVisibility(visibility);
  const lowCount = items.filter((i) => i.qty <= i.threshold).length;
  const columns = stockColumns(vis);
  const foot = vis.canViewCosting ? ["", "Total stock value", "", "", "", "", "", "", inr(stockValueTotal(items), { symbol: false })] : null;
  const boxes = [{ label: "Items", value: String(items.length) }, { label: "At / below reorder", value: String(lowCount), alert: lowCount > 0 }];
  if (vis.canViewCosting) boxes.push({ label: "Stock value", value: inr(stockValueTotal(items)) });
  const body = [
    infoBand({ leftCaption: "Division", partyName: brandLabel, partyLines: ["View: " + filterLabel], rightCaption: "Report", rightPairs: [["As on", istStamp(opts.now || new Date())], ["Items", String(items.length)]] }),
    summaryBoxes(boxes),
    gridTable({ columns, rows: items.map((it, i) => stockRow(it, i, vis)), foot, empty: "No items in this view." }),
    systemNote(),
  ].join("");
  return renderDocument({ title: "Inventory Report", subtitle: brandLabel + " · " + filterLabel, docLabel: "Inventory " + brandLabel + " " + filterLabel, body, now: opts.now, logoUrl: opts.logoUrl, landscape: !!vis.canSeeItemPrices });
}

export function buildStockListReportHTML(sections, filterLabel, visibility, opts = {}) {
  const vis = priceVisibility(visibility);
  const all = sections.flatMap((s) => s.items);
  const totalLow = all.filter((i) => i.qty <= i.threshold).length;
  const boxes = [{ label: "Items", value: String(all.length) }, { label: "At / below reorder", value: String(totalLow), alert: totalLow > 0 }];
  if (vis.canViewCosting) boxes.push({ label: "Stock value", value: inr(stockValueTotal(all)) });
  const sectionsHtml = sections.map((s) => sectionTitle(s.label, s.items.length + " item" + (s.items.length !== 1 ? "s" : "")) + gridTable({
    columns: stockColumns(vis),
    rows: s.items.map((it, i) => stockRow(it, i, vis)),
    foot: vis.canViewCosting && s.items.length ? ["", "Section value", "", "", "", "", "", "", inr(stockValueTotal(s.items), { symbol: false })] : null,
    empty: "No items in this section for this filter.",
  })).join("");
  const body = [
    infoBand({ leftCaption: "Scope", partyName: "All divisions + Shared", partyLines: ["View: " + filterLabel], rightCaption: "Report", rightPairs: [["As on", istStamp(opts.now || new Date())], ["Sections", String(sections.length)]] }),
    summaryBoxes(boxes),
    sectionsHtml,
    systemNote(),
  ].join("");
  return renderDocument({ title: "Stock List", subtitle: "All divisions · " + filterLabel, docLabel: "Stock list " + filterLabel, body, now: opts.now, logoUrl: opts.logoUrl, landscape: !!vis.canSeeItemPrices });
}

export function buildItemReportHTML(item, lotBreakdown, itemBatches, brandLabel, visibility, opts = {}) {
  const vis = priceVisibility(visibility);
  const unit = item.unit || "";
  const low = item.qty <= item.threshold;
  const showRate = canSeeItemRate(item, vis);
  const avg = showRate ? avgCostOf(item) : 0;
  const isoDay = (v) => (v ? docDate(String(v).slice(0, 10)) : "—");
  const lots = (lotBreakdown || []).map((l) => [
    l.label || "Lot " + l.lotNumber,
    isoDay(l.date),
    vis.canSeeItemPrices ? inr(l.price, { symbol: false }) + "/" + unit : "—",
    l.usedByBatch && l.usedByBatch.length ? l.usedByBatch.map((u) => esc("Batch " + u.batchNumber + " — " + qty(u.qty) + " " + unit)).join("<br/>") : "—",
    l.qty <= 0 ? '<span class="muted">Fully used</span>' : esc(qty(l.qty) + " " + unit),
  ]);
  const batches = (itemBatches || []).map((b) => [
    "Batch " + b.batchNumber + (b.runs > 1 ? " (" + b.runs + " runs)" : ""),
    isoDay(b.date),
    qty(b.outputQty) + " " + (b.outputUnit || ""),
    b.taggedSales && b.taggedSales.length ? b.taggedSales.map((s) => esc(s.customerName + (s.type === "sample" ? " (sample)" : "") + " — " + qty(s.qty) + " " + (s.unit || ""))).join("<br/>") : "—",
    qty(b.remaining) + " " + (b.outputUnit || ""),
  ]);
  const history = (item.history || []).map((h) => [
    isoDay(h.date),
    h.note || h.type || "",
    historyQtyPrefix(h) + (h.type === "edit" ? "—" : qty(h.qty) + " " + unit) + (h.negative ? " (negative)" : ""),
    h.balance != null ? qty(h.balance) + " " + unit : "—",
    (h.by || "—") + (vis.canSeeItemPrices && h.priceNote ? " · " + h.priceNote : ""),
  ]);
  const body = [
    infoBand({
      leftCaption: "Item",
      partyName: item.name,
      partyLines: [item.category, item.supplier && item.supplier.name ? "Supplier: " + item.supplier.name + (item.supplier.contact ? " (" + item.supplier.contact + ")" : "") : "", item.shared ? "Shared — stock pooled across all divisions" : ""],
      rightCaption: "Position",
      rightPairs: [
        ["In stock", qty(item.qty) + " " + unit + (item.qty < 0 ? " (negative)" : "")],
        ["Reorder at", qty(item.threshold) + " " + unit],
        ["Status", low ? '<span class="bad">LOW STOCK</span>' : '<span class="ok">OK</span>', true],
        showRate && avg > 0 ? ["Avg rate", inr(avg) + "/" + unit] : null,
        vis.canViewCosting && avgCostOf(item) > 0 && item.qty > 0 ? ["Stock value", inr(avgCostOf(item) * item.qty)] : null,
        ["Division", brandLabel],
      ].filter(Boolean),
    }),
    lots.length ? sectionTitle("Lot-wise breakdown", lots.length) + gridTable({ columns: [{ label: "Lot" }, { label: "Date" }, { label: "Price (₹)", align: "r" }, { label: "Used in", html: true, cls: "small" }, { label: "Remaining", align: "r", html: true }], rows: lots }) : "",
    batches.length ? sectionTitle("Production batches", batches.length) + gridTable({ columns: [{ label: "Batch" }, { label: "Date" }, { label: "Produced", align: "r" }, { label: "Sold / sampled to", html: true, cls: "small" }, { label: "Remaining (est.)", align: "r" }], rows: batches }) : "",
    sectionTitle("Movement history", history.length) + gridTable({ columns: [{ label: "Date", width: "13%" }, { label: "Note" }, { label: "Qty", align: "r", width: "14%" }, { label: "Balance", align: "r", width: "14%" }, { label: "By", width: "16%" }], rows: history, empty: "No movements yet." }),
    systemNote(),
  ].join("");
  return renderDocument({ title: "Item Report", subtitle: item.name, docLabel: "Item report " + item.name, body, now: opts.now, logoUrl: opts.logoUrl });
}

// ── Production batch sheet ─────────────────────────────────────────────────
export function buildBatchSheetHTML({ batch, brandLabel, canViewCosting, tests = [], now, logoUrl }) {
  const b = batch || {};
  const outUnit = b.outputUnit || "kg";
  const mats = (b.materials || []).map((m, i) => {
    const row = [i + 1, m.itemName || "", qty(m.qty), m.unit || ""];
    if (canViewCosting) {
      const rate = Number(m.unitCostUsed) || 0;
      row.push(rate ? inr(rate, { symbol: false }) : "—", rate ? inr(rate * (Number(m.qty) || 0), { symbol: false }) : "—");
    }
    return row;
  });
  const matQty = round2((b.materials || []).reduce((s, m) => s + (Number(m.qty) || 0), 0));
  const matCols = [{ label: "#", align: "c", width: "6%" }, { label: "Material" }, { label: "Qty", align: "r" }, { label: "Unit" }];
  if (canViewCosting) matCols.push({ label: "Rate (₹)", align: "r" }, { label: "Amount (₹)", align: "r" });
  const c = b.costing || {};
  const materialCost = c.materialCost || 0;
  const laborCost = c.laborCost || 0;
  const canCost = c.canCost || 0;
  const totalCost = c.totalCost || materialCost + laborCost + canCost;
  const perUnit = c.costPerKg || (b.outputQty > 0 ? totalCost / b.outputQty : 0);
  const labourBasis = b.overheadMode === "perKg" ? "₹" + (b.overheadValue ?? "") + "/" + outUnit : (b.overheadValue ?? DEFAULT_OVERHEAD_PERCENT) + "% of material";
  const linked = (tests || []).filter((t) => t && ((b.id && t.batchId === b.id) || (b.batchNumber && t.batchNumber === b.batchNumber)));
  const body = [
    infoBand({
      leftCaption: "Product",
      partyName: b.productName,
      partyLines: ["Output: " + qty(b.outputQty) + " " + outUnit],
      rightCaption: "Batch details",
      rightPairs: [
        ["Batch no.", b.batchNumber],
        ["Date", docDate(b.date)],
        ["Machine", b.machineNumber],
        ["Division", brandLabel],
        ["Mfg date", docDate(b.mfgDate)],
        ["Expiry", docDate(b.expiryDate)],
        ["Logged by", b.by],
      ],
    }),
    sectionTitle("Materials consumed", (b.materials || []).length),
    gridTable({ columns: matCols, rows: mats, foot: canViewCosting ? ["", "Total", qty(matQty), "", "", inr(materialCost, { symbol: false })] : ["", "Total", qty(matQty), ""], empty: "No materials recorded." }),
    b.containerUsed ? sectionTitle("Packaging") + gridTable({
      columns: [{ label: "Container" }, { label: "Units used", align: "r" }].concat(canViewCosting ? [{ label: "Rate (₹)", align: "r" }, { label: "Amount (₹)", align: "r" }] : []),
      rows: [[b.containerUsed.itemName, qty(b.containerUsed.unitsUsed) + " pcs"].concat(canViewCosting ? [inr(b.containerUsed.unitCostUsed || 0, { symbol: false }), inr(canCost, { symbol: false })] : [])],
    }) : "",
    canViewCosting ? sectionTitle("Costing") + `<section class="totals-wrap"><div class="words"><div class="cap">Cost per ${esc(outUnit)}</div><div class="w" style="font-size:13pt">${esc(inr(perUnit))} / ${esc(outUnit)}</div></div><table class="totals">
      <tr><td>Material cost (FIFO)</td><td class="r">${esc(inr(materialCost))}</td></tr>
      <tr><td>Labour / overhead (${esc(labourBasis)})</td><td class="r">${esc(inr(laborCost))}</td></tr>
      <tr><td>Can / packaging</td><td class="r">${esc(inr(canCost))}</td></tr>
      <tr class="grand"><td>Total batch cost</td><td class="r">${esc(inr(totalCost))}</td></tr></table></section>` : "",
    linked.length ? sectionTitle("Quality control", linked.length) + gridTable({
      columns: [{ label: "Test no." }, { label: "Date" }, { label: "Parameters", align: "r" }, { label: "Result", align: "c", html: true }],
      rows: linked.map((t) => [t.testingNumber, docDate(t.date), String((t.parameters || []).length), t.overallPass === true ? '<span class="ok">PASS</span>' : t.overallPass === false ? '<span class="bad">FAIL</span>' : '<span class="muted">Logged</span>']),
    }) : "",
    notesBlock("Process notes", b.processNotes),
    signatureBlock(["Operator", "Checked by (QC)", { for: true, label: "Approved by" }]),
  ].join("");
  return renderDocument({ title: "Batch Production Sheet", subtitle: "Batch " + (b.batchNumber || ""), docLabel: "Batch " + (b.batchNumber || ""), body, now, logoUrl });
}

export { kvTable };
