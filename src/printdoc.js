// Shared document system for every printable / downloadable PDF in the ERP.
// Each builder returns a complete HTML page laid out on A4. The page opens in
// a new tab with a "Download PDF" bar; the browser's print → Save as PDF turns
// it into the file. Page numbers ("Page X of Y"), the document label and the
// generated time (IST) are drawn by @page margin boxes on every printed page.
//
// Internal use only: no tax / GST anywhere on these documents.

import { amountInWords } from "./books.js";

// ── Company details printed on every document ──────────────────────────────
// Empty values are simply not printed. TODO(Satvik): fill in address, phone,
// email, bank details and terms once confirmed. Nothing here is invented.
export const COMPANY = {
  name: "URBNFETTCH",
  unitLine: "A unit of Sanil Chemicals",
  logo: "/logo-urbnfettch.png", // already in /public
  addressLines: [], // e.g. ["Plot …, Industrial Area", "City – PIN"]
  phone: "",
  email: "",
  bankDetails: [], // e.g. ["Bank: …", "A/c No: …", "IFSC: …"]
  invoiceTerms: [], // e.g. ["Payment due within 30 days."]
  purchaseTerms: [],
};

const ACCENT = "#155830";

export function esc(value) {
  return String(value == null ? "" : value).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
}

function toNumber(n) {
  const v = Number(n);
  return Number.isFinite(v) ? v : 0;
}

// Indian digit grouping: 12,34,567.50
export function groupIndian(n, decimals = 2, trimZeros = false) {
  const v = toNumber(n);
  let fixed = Math.abs(v).toFixed(decimals);
  if (trimZeros && fixed.includes(".")) fixed = fixed.replace(/\.?0+$/, "");
  const sign = v < 0 && Number(fixed) !== 0 ? "-" : "";
  const [intPart, frac] = fixed.split(".");
  let grouped = intPart;
  if (intPart.length > 3) {
    const last3 = intPart.slice(-3);
    const rest = intPart.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
    grouped = rest + "," + last3;
  }
  return sign + grouped + (frac ? "." + frac : "");
}

// ₹12,34,567.50
export function inr(n, { symbol = true } = {}) {
  const v = toNumber(n);
  const body = groupIndian(Math.abs(v), 2);
  return (v < 0 && body !== "0.00" ? "-" : "") + (symbol ? "₹" : "") + body;
}

// Quantities: up to 2 decimals, trailing zeros dropped, Indian grouping.
export function qty(n) {
  return groupIndian(n, 2, true);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// "2026-12-14" → "14 Dec 2026". Anything else is returned as given.
export function docDate(value) {
  if (!value) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value));
  if (!m) return String(value);
  return Number(m[3]) + " " + MONTHS[Number(m[2]) - 1] + " " + m[1];
}

// "15 Dec 2026, 2:51 PM IST"
export function istStamp(date = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true,
    }).formatToParts(date);
    const get = (type) => (parts.find((p) => p.type === type) || {}).value || "";
    return get("day") + " " + get("month") + " " + get("year") + ", " + get("hour") + ":" + get("minute") + " " + get("dayPeriod").toUpperCase() + " IST";
  } catch {
    return date.toISOString();
  }
}

function originUrl() {
  try {
    return typeof window !== "undefined" && window.location ? window.location.origin : "";
  } catch {
    return "";
  }
}

function cssString(text) {
  return '"' + String(text).replace(/["\\]/g, "") + '"';
}

function shortLabel(text) {
  const t = String(text || "");
  return t.length > 52 ? t.slice(0, 51) + "…" : t;
}

// ── Styles ─────────────────────────────────────────────────────────────────
function styles({ landscape, generated, docLabel }) {
  return `
  @page {
    size: A4 ${landscape ? "landscape" : "portrait"};
    margin: 14mm 14mm 16mm 14mm;
    @bottom-left { content: ${cssString(docLabel)}; font: 7pt Arial, Helvetica, sans-serif; color: #6b7280; }
    @bottom-center { content: ${cssString("Generated " + generated)}; font: 7pt Arial, Helvetica, sans-serif; color: #6b7280; }
    @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 7pt Arial, Helvetica, sans-serif; color: #6b7280; }
  }
  * { box-sizing: border-box; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { margin: 0; background: #e5e7eb; color: #111827; font-family: "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; font-size: 9.5pt; line-height: 1.4; }
  .toolbar { position: sticky; top: 0; z-index: 5; display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; align-items: center; padding: 10px; background: #111827; }
  .toolbar button { font: 600 15px Arial, sans-serif; border: 0; border-radius: 8px; padding: 11px 20px; cursor: pointer; }
  .toolbar .primary { background: ${ACCENT}; color: #fff; }
  .toolbar .ghost { background: transparent; color: #d1d5db; border: 1px solid #4b5563; }
  .toolbar .hint { color: #9ca3af; font: 12px Arial, sans-serif; }
  .sheet { background: #fff; width: 210mm; max-width: 100%; min-height: 297mm; margin: 16px auto; padding: 14mm; box-shadow: 0 2px 12px rgba(0,0,0,.15); }
  .sheet.landscape { width: 297mm; min-height: 210mm; }
  .screen-foot { display: flex; justify-content: space-between; gap: 8px; margin-top: 18px; padding-top: 6px; border-top: 1px solid #e5e7eb; font-size: 7.5pt; color: #6b7280; }
  @media print {
    body { background: #fff; }
    .toolbar, .screen-foot { display: none !important; }
    .sheet, .sheet.landscape { width: auto; max-width: none; min-height: 0; margin: 0; padding: 0; box-shadow: none; }
  }
  @media screen and (max-width: 820px) { .sheet { padding: 6mm; margin: 0; min-height: 0; } }

  .lh { display: flex; justify-content: space-between; align-items: center; gap: 16px; padding-bottom: 10px; border-bottom: 2.5px solid ${ACCENT}; }
  .lh-left { display: flex; gap: 12px; align-items: center; }
  .lh-logo { height: 52px; width: auto; display: block; }
  .lh-name { font-size: 17pt; font-weight: 800; letter-spacing: 2.5px; color: ${ACCENT}; line-height: 1.1; }
  .lh-unit { font-size: 8.5pt; color: #374151; letter-spacing: .3px; margin-top: 2px; }
  .lh-contact { font-size: 8pt; color: #4b5563; margin-top: 3px; }
  .lh-right { text-align: right; }
  .doc-title { font-size: 14pt; font-weight: 800; letter-spacing: 1.5px; text-transform: uppercase; color: #111827; }
  .doc-sub { font-size: 8.5pt; color: #4b5563; margin-top: 2px; }
  .badge { display: inline-block; margin-top: 4px; padding: 2px 8px; border-radius: 3px; font-size: 7.5pt; font-weight: 700; letter-spacing: .8px; }
  .badge.cancelled, .badge.fail { background: #fee2e2; color: #b91c1c; border: 1px solid #fca5a5; }
  .badge.pass { background: #dcfce7; color: #166534; border: 1px solid #86efac; }
  .badge.neutral { background: #f3f4f6; color: #374151; border: 1px solid #d1d5db; }

  .info { display: grid; grid-template-columns: 1fr 1fr; margin-top: 12px; border: 1px solid #d1d5db; break-inside: avoid; }
  .info > div { padding: 8px 10px; }
  .info > div + div { border-left: 1px solid #d1d5db; }
  .cap { font-size: 7pt; font-weight: 700; color: #6b7280; text-transform: uppercase; letter-spacing: .8px; margin-bottom: 3px; }
  .info .party { font-size: 10.5pt; font-weight: 700; }
  .info .lines { color: #374151; font-size: 8.5pt; }
  .kv { width: 100%; border-collapse: collapse; }
  .kv td { padding: 1.5px 0; font-size: 8.5pt; vertical-align: top; }
  .kv td.k { color: #6b7280; width: 40%; }
  .kv td.v { font-weight: 600; color: #111827; }

  .summary { display: flex; gap: 8px; margin-top: 12px; }
  .summary .box { flex: 1; border: 1px solid #d1d5db; border-left: 3px solid ${ACCENT}; padding: 6px 10px; }
  .summary .box.alert { border-left-color: #b91c1c; }
  .summary .n { font-size: 13pt; font-weight: 800; }
  .summary .l { font-size: 7pt; text-transform: uppercase; letter-spacing: .8px; color: #6b7280; }

  h3.sec { margin: 16px 0 6px; font-size: 9pt; text-transform: uppercase; letter-spacing: 1px; color: ${ACCENT}; break-after: avoid; }
  h3.sec .count { color: #6b7280; font-weight: 400; text-transform: none; letter-spacing: 0; }

  table.grid { width: 100%; border-collapse: collapse; margin-top: 12px; }
  h3.sec + table.grid { margin-top: 0; }
  table.grid thead { display: table-header-group; }
  table.grid tr { break-inside: avoid; }
  table.grid th { background: ${ACCENT}; color: #fff; font-size: 7.5pt; font-weight: 700; text-transform: uppercase; letter-spacing: .6px; padding: 6px 7px; text-align: left; border: 1px solid ${ACCENT}; }
  table.grid td { padding: 5px 7px; border-bottom: 1px solid #e5e7eb; vertical-align: top; }
  table.grid tbody tr:nth-child(even) td { background: #f9fafb; }
  table.grid .r { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  table.grid .c { text-align: center; }
  table.grid .nowrap { white-space: nowrap; }
  table.grid .muted { color: #6b7280; }
  table.grid td.small { font-size: 8pt; color: #4b5563; }
  table.grid tr.strong td { font-weight: 700; background: #f3f4f6; }
  table.grid tfoot td { font-weight: 700; border-top: 1.5px solid #111827; border-bottom: 1.5px solid #111827; background: #f3f4f6; }
  table.grid td.empty { text-align: center; color: #9ca3af; padding: 16px; }
  .ok { color: #166534; font-weight: 700; }
  .bad { color: #b91c1c; font-weight: 700; }

  .totals-wrap { display: flex; justify-content: space-between; gap: 16px; margin-top: 10px; break-inside: avoid; }
  .words { flex: 1; font-size: 8.5pt; padding: 8px 10px; border: 1px solid #d1d5db; background: #f9fafb; align-self: flex-start; }
  .words .w { font-weight: 600; }
  table.totals { width: 42%; border-collapse: collapse; }
  table.totals td { padding: 4px 8px; font-size: 9pt; }
  table.totals td.r { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  table.totals tr.grand td { font-size: 11pt; font-weight: 800; border-top: 1.5px solid #111827; border-bottom: 3px double #111827; background: #f3f4f6; }

  .notes { margin-top: 12px; font-size: 8.5pt; border: 1px solid #e5e7eb; padding: 8px 10px; break-inside: avoid; }
  .notes ol { margin: 0; padding-left: 16px; }
  .sign { display: flex; justify-content: space-between; align-items: flex-end; gap: 24px; margin-top: 40px; break-inside: avoid; }
  .sign > div { flex: 1; text-align: center; font-size: 8.5pt; }
  .sign > div:first-child { text-align: left; }
  .sign > div:last-child { text-align: right; }
  .sign .line { border-top: 1px solid #111827; padding-top: 4px; margin-top: 36px; font-weight: 600; }
  .sign > div > .line:only-child { margin-top: 0; }
  .sign .for { font-weight: 700; }
  .sysnote { margin-top: 16px; font-size: 7.5pt; color: #6b7280; text-align: center; }
`;
}

// ── Building blocks ────────────────────────────────────────────────────────
function letterhead({ title, subtitle, badge, logoUrl }) {
  const contact = [COMPANY.phone && "Ph: " + COMPANY.phone, COMPANY.email].filter(Boolean).join(" · ");
  const logo = logoUrl ? `<img class="lh-logo" src="${esc(logoUrl)}" alt="" onerror="this.remove()" />` : "";
  return `
  <header class="lh">
    <div class="lh-left">
      ${logo}
      <div>
        <div class="lh-name">${esc(COMPANY.name)}</div>
        <div class="lh-unit">${esc(COMPANY.unitLine)}</div>
        ${COMPANY.addressLines.length ? `<div class="lh-contact">${COMPANY.addressLines.map(esc).join("<br/>")}</div>` : ""}
        ${contact ? `<div class="lh-contact">${esc(contact)}</div>` : ""}
      </div>
    </div>
    <div class="lh-right">
      <div class="doc-title">${esc(title)}</div>
      ${subtitle ? `<div class="doc-sub">${esc(subtitle)}</div>` : ""}
      ${badge || ""}
    </div>
  </header>`;
}

// pairs: [label, value, isHtml?]; empty values are skipped.
export function kvTable(pairs) {
  const rows = pairs.filter((p) => p && p[1] != null && p[1] !== "")
    .map(([k, v, raw]) => `<tr><td class="k">${esc(k)}</td><td class="v">${raw ? v : esc(v)}</td></tr>`).join("");
  return `<table class="kv">${rows}</table>`;
}

// Two-column band: left = party / scope, right = document details.
export function infoBand({ leftCaption, partyName, partyLines = [], leftHtml, rightCaption = "Document details", rightPairs = [] }) {
  const extra = partyLines.filter(Boolean);
  const left = leftHtml != null ? leftHtml : `
      <div class="party">${esc(partyName || "—")}</div>
      ${extra.length ? `<div class="lines">${extra.map(esc).join("<br/>")}</div>` : ""}`;
  return `
  <section class="info">
    <div><div class="cap">${esc(leftCaption)}</div>${left}</div>
    <div><div class="cap">${esc(rightCaption)}</div>${kvTable(rightPairs)}</div>
  </section>`;
}

export function summaryBoxes(boxes) {
  return `<section class="summary">${boxes.map((b) => `<div class="box${b.alert ? " alert" : ""}"><div class="n">${esc(b.value)}</div><div class="l">${esc(b.label)}</div></div>`).join("")}</section>`;
}

export function sectionTitle(text, count) {
  return `<h3 class="sec">${esc(text)}${count != null ? ` <span class="count">(${esc(count)})</span>` : ""}</h3>`;
}

// columns: [{ label, align: "r" | "c" | "", width, html, cls }]
// rows: arrays of cells (escaped unless the column has html: true), or
// { cells, className } objects. foot: optional totals row.
export function gridTable({ columns, rows, foot, empty = "Nothing to show." }) {
  const head = columns.map((c) => `<th class="${c.align || ""}"${c.width ? ` style="width:${c.width}"` : ""}>${esc(c.label)}</th>`).join("");
  const cell = (c, v) => `<td class="${[c.align || "", c.cls || ""].join(" ").trim()}">${c.html ? (v == null ? "" : v) : esc(v)}</td>`;
  const body = rows.length
    ? rows.map((row) => {
      const cells = Array.isArray(row) ? row : row.cells;
      const cls = Array.isArray(row) ? "" : row.className || "";
      return `<tr${cls ? ` class="${cls}"` : ""}>${columns.map((c, i) => cell(c, cells[i])).join("")}</tr>`;
    }).join("")
    : `<tr><td class="empty" colspan="${columns.length}">${esc(empty)}</td></tr>`;
  const tfoot = foot ? `<tfoot><tr>${columns.map((c, i) => cell(c, foot[i])).join("")}</tr></tfoot>` : "";
  return `<table class="grid"><thead><tr>${head}</tr></thead><tbody>${body}</tbody>${tfoot}</table>`;
}

export function totalsBlock({ rows = [], grandLabel = "Total", grand, words = true }) {
  const lines = rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td class="r">${esc(inr(v))}</td></tr>`).join("");
  return `
  <section class="totals-wrap">
    ${words ? `<div class="words"><div class="cap">Amount in words</div><div class="w">${esc(amountInWords(grand))}</div></div>` : "<div></div>"}
    <table class="totals">${lines}<tr class="grand"><td>${esc(grandLabel)}</td><td class="r">${esc(inr(grand))}</td></tr></table>
  </section>`;
}

export function notesBlock(caption, items) {
  const list = (Array.isArray(items) ? items : [items]).filter((x) => x != null && String(x).trim() !== "");
  if (!list.length) return "";
  if (list.length === 1) return `<section class="notes"><div class="cap">${esc(caption)}</div>${esc(list[0]).replace(/\n/g, "<br/>")}</section>`;
  return `<section class="notes"><div class="cap">${esc(caption)}</div><ol>${list.map((t) => `<li>${esc(t)}</li>`).join("")}</ol></section>`;
}

// labels: plain strings, or { for: true, label } for "For URBNFETTCH / Authorised Signatory".
export function signatureBlock(labels) {
  return `<section class="sign">${labels.map((l) => {
    if (typeof l === "string") return `<div><div class="line">${esc(l)}</div></div>`;
    return `<div><div class="for">For ${esc(COMPANY.name)}</div><div class="line">${esc(l.label || "Authorised Signatory")}</div></div>`;
  }).join("")}</section>`;
}

export function statusBadge(kind, text) {
  return `<span class="badge ${esc(kind)}">${esc(text)}</span>`;
}

export function systemNote(text = "This is a system-generated report.") {
  return `<div class="sysnote">${esc(text)}</div>`;
}

// Full A4 page. docLabel (e.g. "Invoice UF/2026-27/0001") is printed
// bottom-left on every page and becomes the suggested PDF file name.
export function renderDocument({ title, subtitle, docLabel, badge, body, landscape = false, now = new Date(), logoUrl }) {
  const generated = istStamp(now);
  const label = docLabel || title;
  const logo = logoUrl !== undefined ? logoUrl : (originUrl() ? originUrl() + COMPANY.logo : "");
  const fileTitle = (COMPANY.name + " " + label).replace(/[\\/:*?"<>|]+/g, "-");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(fileTitle)}</title>
<style>${styles({ landscape, generated, docLabel: shortLabel(COMPANY.name + " · " + label) })}</style>
</head>
<body>
  <div class="toolbar">
    <button class="primary" onclick="window.print()">Download PDF</button>
    <button class="ghost" onclick="window.close()">Close</button>
    <span class="hint">In the print screen, choose “Save as PDF”.</span>
  </div>
  <main class="sheet${landscape ? " landscape" : ""}">
    ${letterhead({ title, subtitle, badge, logoUrl: logo })}
    ${body}
    <div class="screen-foot"><span>${esc(COMPANY.name + " · " + label)}</span><span>Generated ${esc(generated)}</span></div>
  </main>
</body>
</html>`;
}

// Opens a document in a new tab. Tells the user if the browser blocked it
// instead of failing silently.
export function openPrintable(html) {
  const win = window.open("", "_blank");
  if (!win) {
    window.alert("Please allow pop-ups for this site to download the PDF.");
    return null;
  }
  win.document.open();
  win.document.write(html);
  win.document.close();
  return win;
}
