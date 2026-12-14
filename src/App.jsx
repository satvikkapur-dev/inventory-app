import { useState, useEffect, useMemo } from "react";
import { doc, onSnapshot, setDoc, getDoc, writeBatch, runTransaction } from "firebase/firestore";
import {
  DEFAULT_OVERHEAD_PERCENT,
  GST_RATE,
  applyBatchStock,
  applyChallanStock,
  applyFinishedGoodDelta,
  applyGoodsReceipt,
  applyItemMerge,
  applyNoteStock,
  avgCostOf,
  collapseEditHistory,
  computeLaborCost,
  editBatchStock,
  ensureFinishedGood,
  flagQcAgainstRecipe,
  historyQtyPrefix,
  latestPurchasePrice,
  listChanged,
  normName,
  patchSharedItems,
  reverseBatchStock,
  round2,
  scaleRecipe,
  stockIn,
  stockOut,
} from "./stock";
import {
  BatchQcSummary,
  CostingDashboard,
  FinishedGoodPicker,
  MergeItemsTool,
  PurchasesScreen,
  RecipeBook,
  fillBatchFromRecipe,
  recentBatchesForProduct,
  recipeChoices,
} from "./masters";
import { AccountsDesk, SalesDesk } from "./books.jsx";
import { AuditScreen, BooksScreen, CorrectionsScreen, DailySummaryScreen, ExpiryScreen, GodownScreen, RemindersScreen, ReportsScreen } from "./phase2.jsx";
import { cancelBlocker, godownList, moduleAccess, periodLocked, prepareCancel, prepareEdit, toBaseQty, auditEntry } from "./phase2.js";
import { reverseChallanStock, reverseGoodsReceipt, reverseNoteStock, reviseGoodsReceipt } from "./stock";
import {
  buildInvoiceHTML,
  buildPartyLedger,
  divisionPrefix,
  nextDocNumber,
  planChallan,
  planCustomerReturn,
  planGoodsReceipt,
  planPurchaseBill,
  planSalesInvoice,
  planSupplierReturn,
  planVoucher,
} from "./books.js";
import { onAuthStateChanged, signInAnonymously } from "firebase/auth";
import { db, auth } from "./firebase";
import {
  Plus, Package, AlertTriangle, Trash2, X, ChevronDown, ChevronUp,
  Truck, Clock, ArrowDownCircle, ArrowUpCircle, RotateCcw, User, History as HistoryIcon,
  Shield, LogIn, Pencil, Factory, UploadCloud, Layers, ShoppingCart, LayoutDashboard, TrendingUp,
  FlaskConical, CheckCircle2, XCircle, Download, ClipboardList, CalendarClock,
  Inbox, MinusCircle, MessageCircle, Send, Bot, Calculator, BookOpen, Receipt, GitMerge, FileText, Wallet,
} from "lucide-react";
import {
  ResponsiveContainer, LineChart, Line, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
  PieChart, Pie, Cell,
} from "recharts";

const DARK_GREEN = "#155830";
const LIGHT_GREEN = "#59A249";
const TEXTILE_AMBER = "#A8672A";

const BRANDS = {
  urbnfettch: {
    label: "Rubber Div",
    sub: "Anti-tack solutions · Rubber industry",
    accent: DARK_GREEN,
    accentDim: "#15583022",
  },
  homecare: {
    label: "Homecare",
    sub: "Handwash · Dishwash · Tile cleaner",
    accent: LIGHT_GREEN,
    accentDim: "#59A24922",
  },
  textiles: {
    label: "Textiles",
    sub: "Textile chemicals & auxiliaries",
    accent: TEXTILE_AMBER,
    accentDim: "#A8672A22",
  },
};

const CATEGORIES = ["Raw material", "Packaging", "Finished good"];
const UNITS = ["g", "kg", "ml", "L", "units", "drums", "cartons"];
const SECRETARY_WEBHOOK_URL =
  import.meta.env.VITE_SECRETARY_WEBHOOK_URL || "https://hook.eu1.make.com/m9bnpoy9pomx5l87uv2g8kkgkze78858";

const ORDER_STATUSES = {
  pending: { label: "Pending", color: "#D9A441" },
  in_production: { label: "In production", color: "#3E8E86" },
  completed: { label: "Completed", color: "#2E9E5B" },
};

const SAMPLE_STATUSES = {
  received: { label: "Received", color: "#D9A441" },
  testing: { label: "Testing", color: "#3E8E86" },
  completed: { label: "Completed", color: "#2E9E5B" },
  returned: { label: "Returned", color: "#6B7280" },
};

const USERS = [
  { name: "Satvik", pin: "8942", role: "boss", canViewCosting: true },
  { name: "SCPL", pin: "8941", role: "staff", canViewCosting: true },
  { name: "Vijay", pin: "2314", role: "staff", canViewCosting: false },
  { name: "Jyoti", pin: "3214", role: "staff", canViewCosting: false },
  { name: "Angad", pin: "4512", role: "staff", canViewCosting: false, canEnterPrice: true, canLogSamples: true, canEditProduction: true, canIssueSample: true, canBackupData: true, canEditSales: true },
  { name: "Mohit", pin: "4213", role: "lab", canViewCosting: false },
  { name: "Kishore", pin: "9876", role: "homecare_orders", canViewCosting: false },
];

function uid() {
  return Math.random().toString(36).slice(2, 10);
}

function sanitize(value) {
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value === "object") {
    const out = {};
    for (const k in value) {
      const v = value[k];
      if (v !== undefined) out[k] = sanitize(v);
    }
    return out;
  }
  return value;
}

function fmtDate(iso) {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" }) + " · " +
    d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

// Formats a quantity for display: rounds to 2dp and strips trailing zeros
// (150 stays "150", 0.5 stays "0.5", 149.999999999997 shows as "150").
function fmtQty(n) {
  return round2(n).toString();
}

// Compact ₹ formatting for chart axes (₹1.2L, ₹45k) so labels stay narrow
// enough not to get clipped against the card edge.
function compactINR(n) {
  const sign = n < 0 ? "-" : "";
  const v = Math.abs(n);
  if (v >= 100000) return `${sign}₹${(v / 100000).toFixed(v % 100000 === 0 ? 0 : 1)}L`;
  if (v >= 1000) return `${sign}₹${(v / 1000).toFixed(v % 1000 === 0 ? 0 : 1)}k`;
  return `${sign}₹${v.toFixed(0)}`;
}

const PIE_COLORS = ["#155830", "#59A249", "#3E8E86", "#D9A441", "#A8672A", "#8A8F98", "#D1453B", "#4B5563"];

// Builds a full, print-ready HTML document for a lab test — opened in a new
// tab so the user can "Print / Save as PDF" a professional-looking report.
function buildLabReportHTML(test, brandLabel, extras = {}) {
  const { customerName, totalQty } = extras;
  const rows = test.parameters
    .map((p) => {
      const spec = p.specMin != null || p.specMax != null
        ? `${p.specMin != null ? p.specMin : "–"} – ${p.specMax != null ? p.specMax : "–"}${p.unit || ""}`
        : "No spec set";
      const statusClass = p.pass === true ? "pass" : p.pass === false ? "fail" : "neutral";
      const statusLabel = p.pass === true ? "PASS" : p.pass === false ? "FAIL" : "—";
      const resultDisplay = `${p.result}${typeof p.result === "number" ? (p.unit || "") : ""}`;
      return `
        <tr>
          <td>${p.name}</td>
          <td>${p.testMethod || "–"}</td>
          <td class="num">${resultDisplay}</td>
          <td class="num">${spec}</td>
          <td class="status ${statusClass}">${statusLabel}</td>
        </tr>`;
    })
    .join("");

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<title>Certificate of Analysis — ${test.testingNumber}</title>
<style>
  @page { margin: 24mm 18mm; }
  * { box-sizing: border-box; }
  body { font-family: Georgia, 'Times New Roman', serif; color: #1a1a1a; margin: 0; padding: 40px; }
  .letterhead { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
  .logo { height: 72px; display: block; }
  .division { font-family: Arial, sans-serif; font-size: 10px; font-weight: 700; color: #4B5563; letter-spacing: 1.5px; text-transform: uppercase; }
  .rule { border: none; border-top: 1px solid #155830; margin: 0 0 20px; }
  .doc-title { font-family: Arial, sans-serif; font-size: 14px; font-weight: 700; letter-spacing: 2px; text-align: center; margin: 20px 0 4px; text-transform: uppercase; color: #1a1a1a; }
  .doc-sub { font-family: Arial, sans-serif; font-size: 10px; text-align: center; color: #888; margin-bottom: 28px; letter-spacing: 1.5px; text-transform: uppercase; }
  .meta { width: 100%; border-collapse: collapse; margin-bottom: 26px; font-family: Arial, sans-serif; font-size: 12px; }
  .meta td { padding: 5px 0; }
  .meta td.label { color: #888; width: 140px; text-transform: uppercase; letter-spacing: 0.5px; font-size: 10px; }
  .meta td.value { font-weight: 600; color: #1a1a1a; }
  table.results { width: 100%; border-collapse: collapse; font-family: Arial, sans-serif; font-size: 12px; margin-bottom: 4px; }
  table.results th { text-align: left; background: #F3F5F4; padding: 10px 12px; font-size: 10px; text-transform: uppercase; letter-spacing: 0.5px; color: #555; border-bottom: 1px solid #1a1a1a; }
  table.results td { padding: 10px 12px; border-bottom: 1px solid #e5e5e5; }
  table.results td.num { font-family: 'Courier New', monospace; }
  table.results td.status { font-weight: 700; letter-spacing: 0.5px; }
  table.results td.status.pass { color: #2E9E5B; }
  table.results td.status.fail { color: #D1453B; }
  table.results td.status.neutral { color: #8A8F98; }
  .conclusion { font-family: Arial, sans-serif; font-size: 11px; text-align: center; margin: 0 0 30px; padding: 16px 0; border-top: 1px solid #1a1a1a; }
  .conclusion .label { color: #555; text-transform: uppercase; letter-spacing: 1px; font-size: 10px; margin-right: 6px; }
  .conclusion .value { font-weight: 700; letter-spacing: 1px; }
  .conclusion .value.pass { color: #2E9E5B; }
  .conclusion .value.fail { color: #D1453B; }
  .conclusion .value.neutral { color: #8A8F98; }
  .disclaimer { font-family: Arial, sans-serif; font-size: 10px; color: #999; text-align: center; font-style: italic; margin-bottom: 40px; }
  .footer { margin-top: 20px; font-family: Arial, sans-serif; font-size: 10px; color: #999; display: flex; justify-content: space-between; border-top: 1px solid #eee; padding-top: 14px; }
  .print-bar { text-align: center; margin-bottom: 24px; }
  .print-bar button { font-family: Arial, sans-serif; background: #155830; color: #fff; border: none; padding: 10px 22px; border-radius: 6px; font-size: 13px; cursor: pointer; }
  @media print { .print-bar { display: none; } body { padding: 0; } }
</style>
</head>
<body>
  <div class="print-bar"><button onclick="window.print()">Print / Save as PDF</button></div>

  <div class="letterhead">
    <img class="logo" src="${window.location.origin}/logo-urbnfettch.png" alt="URBNFETTCH — a unit of Sanil Chemicals" />
    <div class="division">${brandLabel}</div>
  </div>

  <hr class="rule" />

  <div class="doc-title">Certificate of Analysis</div>
  <div class="doc-sub">Laboratory Test Report</div>

  <table class="meta">
    <tr><td class="label">Testing No.</td><td class="value">${test.testingNumber}</td></tr>
    ${test.batchNumber ? `<tr><td class="label">Batch No.</td><td class="value">${test.batchNumber}</td></tr>` : ""}
    <tr><td class="label">Product / Sample</td><td class="value">${test.productName}</td></tr>
    <tr><td class="label">Date of Testing</td><td class="value">${test.date}</td></tr>
    ${customerName ? `<tr><td class="label">Customer</td><td class="value">${customerName}</td></tr>` : ""}
    ${totalQty ? `<tr><td class="label">Total Quantity</td><td class="value">${totalQty}</td></tr>` : ""}
  </table>

  <table class="results">
    <thead>
      <tr><th>Test Parameter</th><th>Test Method</th><th>Result</th><th>Specification</th><th>Status</th></tr>
    </thead>
    <tbody>
      ${rows}
    </tbody>
  </table>

  <div class="conclusion">
    <span class="label">Overall Result</span>
    <span class="value ${test.overallPass === true ? "pass" : test.overallPass === false ? "fail" : "neutral"}">${test.overallPass === true ? "PASS" : test.overallPass === false ? "FAIL" : "RESULTS LOGGED"}</span>
  </div>

  <div class="disclaimer">This is a system-generated report and does not require a signature.</div>

  <div class="footer">
    <span>Generated ${fmtDate(new Date().toISOString())}</span>
    <span>System-generated report — URBNFETTCH ERP System</span>
  </div>
</body>
</html>`;
}

// Builds a corporate-style printable inventory report for whatever item
// list/filter is currently visible in the Items tab.
function buildItemsReportHTML(items, brandLabel, filterLabel, canViewCosting) {
  const lowCount = items.filter((i) => i.qty <= i.threshold).length;

  const rows = items
    .map((i) => {
      const low = i.qty <= i.threshold;
      const avg = canViewCosting ? avgCostOf(i) : 0;
      return `
        <tr>
          <td>${i.name}</td>
          <td>${i.category}</td>
          <td class="num">${fmtQty(i.qty)}${i.unit}</td>
          <td class="num">${i.threshold}${i.unit}</td>
          <td class="status ${low ? "fail" : "pass"}">${low ? "LOW STOCK" : "OK"}</td>
          <td>${i.supplier?.name || "–"}</td>
          ${canViewCosting ? `<td class="num">${avg > 0 ? `₹${avg.toFixed(2)}/${i.unit}` : "–"}</td>` : ""}
        </tr>`;
    })
    .join("");

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<title>Inventory Report — ${filterLabel}</title>
<style>
  @page { margin: 24mm 18mm; }
  * { box-sizing: border-box; }
  body { font-family: Georgia, 'Times New Roman', serif; color: #1a1a1a; margin: 0; padding: 40px; }
  .logo { height: 110px; display: block; margin-bottom: 12px; }
  .tagline { font-family: Arial, sans-serif; font-size: 11px; font-weight: 700; color: #155830; letter-spacing: 1.5px; margin-bottom: 14px; }
  .doc-title { font-family: Arial, sans-serif; font-size: 15px; font-weight: 700; letter-spacing: 2px; text-align: center; margin: 36px 0 4px; text-transform: uppercase; color: #155830; }
  .doc-sub { font-family: Arial, sans-serif; font-size: 11px; text-align: center; color: #888; margin-bottom: 32px; letter-spacing: 1px; }
  .rule { border: none; border-top: 2px solid #155830; margin: 0 0 24px; }
  .meta { width: 100%; border-collapse: collapse; margin-bottom: 28px; font-family: Arial, sans-serif; font-size: 12px; }
  .meta td { padding: 6px 0; }
  .meta td.label { color: #888; width: 140px; text-transform: uppercase; letter-spacing: 0.5px; font-size: 10px; }
  .meta td.value { font-weight: 600; color: #1a1a1a; }
  table.results { width: 100%; border-collapse: collapse; font-family: Arial, sans-serif; font-size: 12px; margin-bottom: 28px; }
  table.results th { text-align: left; background: #F3F5F4; padding: 10px 12px; font-size: 10px; text-transform: uppercase; letter-spacing: 0.5px; color: #555; border-bottom: 2px solid #155830; }
  table.results td { padding: 10px 12px; border-bottom: 1px solid #e5e5e5; }
  table.results td.num { font-family: 'Courier New', monospace; }
  table.results td.status { font-weight: 700; letter-spacing: 0.5px; font-size: 11px; }
  table.results td.status.pass { color: #2E9E5B; }
  table.results td.status.fail { color: #D1453B; }
  .summary { display: flex; justify-content: center; gap: 48px; margin: 8px 0 36px; font-family: Arial, sans-serif; text-align: center; }
  .summary .num { font-size: 24px; font-weight: 800; color: #155830; }
  .summary .lbl { font-size: 10px; text-transform: uppercase; letter-spacing: 0.5px; color: #888; margin-top: 2px; }
  .summary .num.alert { color: #D1453B; }
  .footer { margin-top: 60px; font-family: Arial, sans-serif; font-size: 10px; color: #999; display: flex; justify-content: space-between; border-top: 1px solid #eee; padding-top: 14px; }
  .disclaimer { margin-top: 40px; font-family: Arial, sans-serif; font-size: 10px; color: #999; text-align: center; font-style: italic; }
  .print-bar { text-align: center; margin-bottom: 24px; }
  .print-bar button { font-family: Arial, sans-serif; background: #155830; color: #fff; border: none; padding: 10px 22px; border-radius: 6px; font-size: 13px; cursor: pointer; }
  @media print { .print-bar { display: none; } body { padding: 0; } }
</style>
</head>
<body>
  <div class="print-bar"><button onclick="window.print()">Print / Save as PDF</button></div>

  <img class="logo" src="${window.location.origin}/logo-urbnfettch.png" alt="URBNFETTCH — a unit of Sanil Chemicals" />
  <div class="tagline">${brandLabel.toUpperCase()}</div>

  <hr class="rule" />

  <div class="doc-title">Inventory Report</div>
  <div class="doc-sub">${filterLabel}</div>

  <table class="meta">
    <tr><td class="label">Division</td><td class="value">${brandLabel}</td></tr>
    <tr><td class="label">Filter</td><td class="value">${filterLabel}</td></tr>
    <tr><td class="label">Date</td><td class="value">${new Date().toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })}</td></tr>
  </table>

  <div class="summary">
    <div><div class="num">${items.length}</div><div class="lbl">Item${items.length !== 1 ? "s" : ""}</div></div>
    <div><div class="num ${lowCount > 0 ? "alert" : ""}">${lowCount}</div><div class="lbl">At/Below Reorder</div></div>
  </div>

  <table class="results">
    <thead>
      <tr>
        <th>Item</th><th>Category</th><th>Qty</th><th>Reorder At</th><th>Status</th><th>Supplier</th>${canViewCosting ? "<th>Avg Cost</th>" : ""}
      </tr>
    </thead>
    <tbody>
      ${rows || `<tr><td colspan="${canViewCosting ? 7 : 6}" style="text-align:center;color:#999;padding:24px;">No items in this view.</td></tr>`}
    </tbody>
  </table>

  <div class="disclaimer">This is a system-generated report and does not require a signature.</div>

  <div class="footer">
    <span>Generated ${fmtDate(new Date().toISOString())}</span>
    <span>System-generated report — URBNFETTCH ERP System</span>
  </div>
</body>
</html>`;
}

// Printable version of the Stock List view — one table per section
// (each division, then Shared last) instead of the single flat table
// buildItemsReportHTML produces, matching how the screen groups them.
function buildStockListReportHTML(sections, filterLabel, canViewCosting) {
  const totalItems = sections.reduce((n, s) => n + s.items.length, 0);
  const totalLow = sections.reduce((n, s) => n + s.items.filter((i) => i.qty <= i.threshold).length, 0);

  const sectionsHTML = sections
    .map((s) => {
      const rows = s.items
        .map((i) => {
          const low = i.qty <= i.threshold;
          const avg = canViewCosting ? avgCostOf(i) : 0;
          return `
            <tr>
              <td>${i.name}</td>
              <td>${i.category}</td>
              <td class="num">${fmtQty(i.qty)}${i.unit}</td>
              <td class="num">${i.threshold}${i.unit}</td>
              <td class="status ${low ? "fail" : "pass"}">${low ? "LOW STOCK" : "OK"}</td>
              <td>${i.supplier?.name || "–"}</td>
              ${canViewCosting ? `<td class="num">${avg > 0 ? `₹${avg.toFixed(2)}/${i.unit}` : "–"}</td>` : ""}
            </tr>`;
        })
        .join("");
      return `
        <div class="section-title">${s.label} <span style="font-weight:400;color:#888;text-transform:none;letter-spacing:0;">(${s.items.length} item${s.items.length !== 1 ? "s" : ""})</span></div>
        <table class="results">
          <thead>
            <tr>
              <th>Item</th><th>Category</th><th>Qty</th><th>Reorder At</th><th>Status</th><th>Supplier</th>${canViewCosting ? "<th>Avg Cost</th>" : ""}
            </tr>
          </thead>
          <tbody>
            ${rows || `<tr><td colspan="${canViewCosting ? 7 : 6}" style="text-align:center;color:#999;padding:16px;">No items in this section for this filter.</td></tr>`}
          </tbody>
        </table>`;
    })
    .join("");

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<title>Stock List — ${filterLabel}</title>
<style>
  @page { margin: 24mm 18mm; }
  * { box-sizing: border-box; }
  body { font-family: Georgia, 'Times New Roman', serif; color: #1a1a1a; margin: 0; padding: 40px; }
  .logo { height: 110px; display: block; margin-bottom: 12px; }
  .tagline { font-family: Arial, sans-serif; font-size: 11px; font-weight: 700; color: #155830; letter-spacing: 1.5px; margin-bottom: 14px; }
  .doc-title { font-family: Arial, sans-serif; font-size: 15px; font-weight: 700; letter-spacing: 2px; text-align: center; margin: 36px 0 4px; text-transform: uppercase; color: #155830; }
  .doc-sub { font-family: Arial, sans-serif; font-size: 11px; text-align: center; color: #888; margin-bottom: 32px; letter-spacing: 1px; }
  .rule { border: none; border-top: 2px solid #155830; margin: 0 0 24px; }
  .meta { width: 100%; border-collapse: collapse; margin-bottom: 28px; font-family: Arial, sans-serif; font-size: 12px; }
  .meta td { padding: 6px 0; }
  .meta td.label { color: #888; width: 140px; text-transform: uppercase; letter-spacing: 0.5px; font-size: 10px; }
  .meta td.value { font-weight: 600; color: #1a1a1a; }
  .section-title { font-family: Arial, sans-serif; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 1px; color: #155830; margin: 28px 0 10px; }
  table.results { width: 100%; border-collapse: collapse; font-family: Arial, sans-serif; font-size: 12px; margin-bottom: 8px; page-break-inside: auto; }
  table.results tr { page-break-inside: avoid; }
  table.results th { text-align: left; background: #F3F5F4; padding: 10px 12px; font-size: 10px; text-transform: uppercase; letter-spacing: 0.5px; color: #555; border-bottom: 2px solid #155830; }
  table.results td { padding: 10px 12px; border-bottom: 1px solid #e5e5e5; }
  table.results td.num { font-family: 'Courier New', monospace; }
  table.results td.status { font-weight: 700; letter-spacing: 0.5px; font-size: 11px; }
  table.results td.status.pass { color: #2E9E5B; }
  table.results td.status.fail { color: #D1453B; }
  .summary { display: flex; justify-content: center; gap: 48px; margin: 8px 0 20px; font-family: Arial, sans-serif; text-align: center; }
  .summary .num { font-size: 24px; font-weight: 800; color: #155830; }
  .summary .lbl { font-size: 10px; text-transform: uppercase; letter-spacing: 0.5px; color: #888; margin-top: 2px; }
  .summary .num.alert { color: #D1453B; }
  .footer { margin-top: 40px; font-family: Arial, sans-serif; font-size: 10px; color: #999; display: flex; justify-content: space-between; border-top: 1px solid #eee; padding-top: 14px; }
  .disclaimer { margin-top: 28px; font-family: Arial, sans-serif; font-size: 10px; color: #999; text-align: center; font-style: italic; }
  .print-bar { text-align: center; margin-bottom: 24px; }
  .print-bar button { font-family: Arial, sans-serif; background: #155830; color: #fff; border: none; padding: 10px 22px; border-radius: 6px; font-size: 13px; cursor: pointer; }
  @media print { .print-bar { display: none; } body { padding: 0; } }
</style>
</head>
<body>
  <div class="print-bar"><button onclick="window.print()">Print / Save as PDF</button></div>

  <img class="logo" src="${window.location.origin}/logo-urbnfettch.png" alt="URBNFETTCH — a unit of Sanil Chemicals" />
  <div class="tagline">ALL DIVISIONS</div>

  <hr class="rule" />

  <div class="doc-title">Stock List</div>
  <div class="doc-sub">${filterLabel}</div>

  <table class="meta">
    <tr><td class="label">Scope</td><td class="value">All divisions + Shared</td></tr>
    <tr><td class="label">Filter</td><td class="value">${filterLabel}</td></tr>
    <tr><td class="label">Date</td><td class="value">${new Date().toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })}</td></tr>
  </table>

  <div class="summary">
    <div><div class="num">${totalItems}</div><div class="lbl">Item${totalItems !== 1 ? "s" : ""}</div></div>
    <div><div class="num ${totalLow > 0 ? "alert" : ""}">${totalLow}</div><div class="lbl">At/Below Reorder</div></div>
  </div>

  ${sectionsHTML}

  <div class="disclaimer">This is a system-generated report and does not require a signature.</div>

  <div class="footer">
    <span>Generated ${fmtDate(new Date().toISOString())}</span>
    <span>System-generated report — URBNFETTCH ERP System</span>
  </div>
</body>
</html>`;
}

// One-click printable report for a single item — current stock, its lot
// breakdown (raw material) or batch breakdown (finished good) if it has
// one, and the full movement history. The live item card only shows a
// trimmed/no history view for a cleaner day-to-day read; this report is
// where the complete audit trail lives on demand.
function buildItemReportHTML(item, lotBreakdown, itemBatches, brandLabel, canViewCosting) {
  const low = item.qty <= item.threshold;
  const avg = canViewCosting ? avgCostOf(item) : 0;

  const lotRows = (lotBreakdown || [])
    .map((l) => {
      const usedLines = l.usedByBatch.length > 0
        ? l.usedByBatch.map((u) => `Batch ${u.batchNumber} — ${fmtQty(u.qty)}${item.unit}`).join("<br/>")
        : "–";
      return `
        <tr>
          <td>${l.label || `Lot ${l.lotNumber}`}</td>
          <td>${fmtDate(l.date)}</td>
          <td class="num">₹${l.price}/${item.unit}</td>
          <td>${usedLines}</td>
          <td class="num ${l.qty <= 0 ? "" : "pass"}">${fmtQty(l.qty)}${item.unit}${l.qty <= 0 ? " (fully used)" : ""}</td>
        </tr>`;
    })
    .join("");

  const batchRows = (itemBatches || [])
    .map((b) => {
      const soldLines = b.taggedSales.length > 0
        ? b.taggedSales.map((s) => `${s.customerName}${s.type === "sample" ? " (sample)" : ""} — ${fmtQty(s.qty)}${s.unit}`).join("<br/>")
        : "–";
      return `
        <tr>
          <td>Batch ${b.batchNumber}${b.runs > 1 ? ` (${b.runs} runs)` : ""}</td>
          <td>${b.date}</td>
          <td class="num">${fmtQty(b.outputQty)}${b.outputUnit}</td>
          <td>${soldLines}</td>
          <td class="num">${fmtQty(b.remaining)}${b.outputUnit}</td>
        </tr>`;
    })
    .join("");

  const historyRows = (item.history || [])
    .map((h) => `
      <tr>
        <td>${fmtDate(h.date)}</td>
        <td>${h.note || h.type}</td>
        <td class="num">${historyQtyPrefix(h)}${h.type === "edit" ? "—" : fmtQty(h.qty)}${item.unit}${h.negative ? " (negative)" : ""}</td>
        <td class="num">${h.balance != null ? `${fmtQty(h.balance)}${item.unit}` : "–"}</td>
        <td>${h.by || "–"}${canViewCosting && h.priceNote ? ` · ${h.priceNote}` : ""}</td>
      </tr>`)
    .join("");

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<title>Item Report — ${item.name}</title>
<style>
  @page { margin: 24mm 18mm; }
  * { box-sizing: border-box; }
  body { font-family: Georgia, 'Times New Roman', serif; color: #1a1a1a; margin: 0; padding: 40px; }
  .logo { height: 72px; display: block; margin-bottom: 10px; }
  .tagline { font-family: Arial, sans-serif; font-size: 11px; font-weight: 700; color: #155830; letter-spacing: 1.5px; margin-bottom: 14px; }
  .doc-title { font-family: Arial, sans-serif; font-size: 15px; font-weight: 700; letter-spacing: 2px; text-align: center; margin: 24px 0 4px; text-transform: uppercase; color: #155830; }
  .doc-sub { font-family: Arial, sans-serif; font-size: 13px; text-align: center; color: #555; margin-bottom: 28px; }
  .rule { border: none; border-top: 2px solid #155830; margin: 0 0 20px; }
  .section-title { font-family: Arial, sans-serif; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 1px; color: #155830; margin: 28px 0 10px; }
  .meta { width: 100%; border-collapse: collapse; margin-bottom: 8px; font-family: Arial, sans-serif; font-size: 12px; }
  .meta td { padding: 6px 0; }
  .meta td.label { color: #888; width: 160px; text-transform: uppercase; letter-spacing: 0.5px; font-size: 10px; }
  .meta td.value { font-weight: 600; color: #1a1a1a; }
  table.results { width: 100%; border-collapse: collapse; font-family: Arial, sans-serif; font-size: 11px; margin-bottom: 8px; }
  table.results th { text-align: left; background: #F3F5F4; padding: 8px 10px; font-size: 9px; text-transform: uppercase; letter-spacing: 0.5px; color: #555; border-bottom: 2px solid #155830; }
  table.results td { padding: 8px 10px; border-bottom: 1px solid #e5e5e5; vertical-align: top; }
  table.results td.num { font-family: 'Courier New', monospace; }
  table.results td.num.pass { color: #2E9E5B; }
  .status { font-weight: 700; letter-spacing: 0.5px; font-size: 11px; }
  .status.pass { color: #2E9E5B; }
  .status.fail { color: #D1453B; }
  .footer { margin-top: 40px; font-family: Arial, sans-serif; font-size: 10px; color: #999; display: flex; justify-content: space-between; border-top: 1px solid #eee; padding-top: 14px; }
  .disclaimer { margin-top: 28px; font-family: Arial, sans-serif; font-size: 10px; color: #999; text-align: center; font-style: italic; }
  .print-bar { text-align: center; margin-bottom: 24px; }
  .print-bar button { font-family: Arial, sans-serif; background: #155830; color: #fff; border: none; padding: 10px 22px; border-radius: 6px; font-size: 13px; cursor: pointer; }
  @media print { .print-bar { display: none; } body { padding: 0; } }
</style>
</head>
<body>
  <div class="print-bar"><button onclick="window.print()">Print / Save as PDF</button></div>

  <img class="logo" src="${window.location.origin}/logo-urbnfettch.png" alt="URBNFETTCH — a unit of Sanil Chemicals" />
  <div class="tagline">${brandLabel.toUpperCase()}</div>

  <hr class="rule" />

  <div class="doc-title">Item Report</div>
  <div class="doc-sub">${item.name}</div>

  <table class="meta">
    <tr><td class="label">Category</td><td class="value">${item.category}</td></tr>
    <tr><td class="label">Current Stock</td><td class="value">${fmtQty(item.qty)}${item.unit}${item.qty < 0 ? " (negative)" : ""}</td></tr>
    <tr><td class="label">Reorder Point</td><td class="value">${item.threshold}${item.unit}</td></tr>
    <tr><td class="label">Status</td><td class="value"><span class="status ${low ? "fail" : "pass"}">${low ? "LOW STOCK" : "OK"}</span></td></tr>
    ${item.supplier?.name ? `<tr><td class="label">Supplier</td><td class="value">${item.supplier.name}${item.supplier.contact ? ` (${item.supplier.contact})` : ""}</td></tr>` : ""}
    ${canViewCosting && avg > 0 ? `<tr><td class="label">Avg Cost</td><td class="value">₹${avg.toFixed(2)}/${item.unit}</td></tr>` : ""}
    ${item.shared ? `<tr><td class="label">Shared</td><td class="value">Yes — stock pooled across all divisions</td></tr>` : ""}
  </table>

  ${lotRows ? `
  <div class="section-title">Lot-wise Breakdown</div>
  <table class="results">
    <thead><tr><th>Lot</th><th>Date</th><th>Price</th><th>Used In</th><th>Remaining</th></tr></thead>
    <tbody>${lotRows}</tbody>
  </table>` : ""}

  ${batchRows ? `
  <div class="section-title">Production Batches</div>
  <table class="results">
    <thead><tr><th>Batch</th><th>Date</th><th>Produced</th><th>Sold / Sampled To</th><th>Remaining (est.)</th></tr></thead>
    <tbody>${batchRows}</tbody>
  </table>` : ""}

  <div class="section-title">Movement History</div>
  <table class="results">
    <thead><tr><th>Date</th><th>Note</th><th>Qty</th><th>Balance</th><th>By</th></tr></thead>
    <tbody>${historyRows || `<tr><td colspan="5" style="text-align:center;color:#999;padding:16px;">No movements yet.</td></tr>`}</tbody>
  </table>

  <div class="disclaimer">This is a system-generated report and does not require a signature.</div>

  <div class="footer">
    <span>Generated ${fmtDate(new Date().toISOString())}</span>
    <span>System-generated report — URBNFETTCH ERP System</span>
  </div>
</body>
</html>`;
}

function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

function Wordmark({ size = "text-lg" }) {
  return (
    <span className={`font-bold tracking-tight ${size}`} style={{ fontFamily: "'Space Grotesk', sans-serif" }}>
      <span style={{ color: DARK_GREEN }}>URBN</span><span style={{ color: LIGHT_GREEN }}>FETTCH</span>
    </span>
  );
}

function useInventory(brand) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    const ref = doc(db, "inventory", brand);
    const unsub = onSnapshot(
      ref,
      (snap) => {
        setItems(snap.exists() ? snap.data().items || [] : []);
        setLoading(false);
      },
      (err) => {
        console.error("Firestore read failed", err);
        setLoading(false);
      }
    );
    return () => unsub();
  }, [brand]);

  const save = async (next, opts) => {
    setItems(next);
    if (opts && opts.persist === false) return;
    try {
      await setDoc(doc(db, "inventory", brand), { items: sanitize(next) });
    } catch (e) {
      console.error("Failed to save inventory", e);
    }
  };

  return { items, save, loading };
}

function isOfflineError(error) {
  const code = error && error.code;
  if (code === "unavailable" || code === "deadline-exceeded") return true;
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

// Re-reads inventory/shared inside a transaction and writes back only the
// items this edit changed. A concurrent update from another division stays
// on the document. Offline, Firestore cannot run the transaction, so the
// write falls back to the previous whole-document save and still queues.
async function commitSharedPatch(before, after) {
  const ref = doc(db, "inventory", "shared");
  const online = typeof navigator === "undefined" || navigator.onLine !== false;
  if (!online) {
    await setDoc(ref, { items: sanitize(after) });
    return;
  }
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const serverItems = snap.exists() ? snap.data().items || [] : [];
    tx.set(ref, { items: sanitize(patchSharedItems(serverItems, before, after)) });
  });
}

function useSharedInventory() {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    const ref = doc(db, "inventory", "shared");
    const unsub = onSnapshot(
      ref,
      (snap) => {
        setItems(snap.exists() ? snap.data().items || [] : []);
        setLoading(false);
      },
      (err) => {
        console.error("Firestore read failed", err);
        setLoading(false);
      }
    );
    return () => unsub();
  }, []);

  const save = async (next, opts) => {
    const before = items;
    setItems(next);
    if (opts && opts.persist === false) return;
    try {
      await commitSharedPatch(before, next);
    } catch (e) {
      if (isOfflineError(e)) {
        try {
          await setDoc(doc(db, "inventory", "shared"), { items: sanitize(next) });
          return;
        } catch (fallbackError) {
          console.error("Failed to save shared inventory", fallbackError);
          return;
        }
      }
      console.error("Failed to save shared inventory", e);
    }
  };

  return { items, save, loading };
}

function useBrandDoc(collectionName, brand, field) {
  const [rows, setRows] = useState([]);

  useEffect(() => {
    const ref = doc(db, collectionName, brand);
    const unsub = onSnapshot(ref, (snap) => {
      setRows(snap.exists() ? snap.data()[field] || [] : []);
    }, (err) => {
      console.error(`Firestore read failed (${collectionName}/${brand})`, err);
    });
    return () => unsub();
  }, [collectionName, brand, field]);

  const save = async (next, opts) => {
    setRows(next);
    if (opts && opts.persist === false) return;
    try {
      await setDoc(doc(db, collectionName, brand), { [field]: sanitize(next) });
    } catch (e) {
      console.error(`Failed to save ${collectionName}`, e);
    }
  };

  return { rows, save };
}

const EMPTY_BOOKS = {
  customers: [],
  purchaseOrders: [],
  goodsReceipts: [],
  purchaseBills: [],
  salesOrders: [],
  challans: [],
  invoices: [],
  vouchers: [],
  notes: [],
  journals: [],
  accounts: [],
  godowns: [],
  transfers: [],
  periodLock: null,
};

function useBooks(brand) {
  const [books, setBooks] = useState(EMPTY_BOOKS);

  useEffect(() => {
    const ref = doc(db, "books", brand);
    const unsub = onSnapshot(ref, (snap) => {
      const data = snap.exists() ? snap.data() : {};
      setBooks({
        customers: data.customers || [],
        purchaseOrders: data.purchaseOrders || [],
        goodsReceipts: data.goodsReceipts || [],
        purchaseBills: data.purchaseBills || [],
        salesOrders: data.salesOrders || [],
        challans: data.challans || [],
        invoices: data.invoices || [],
        vouchers: data.vouchers || [],
        notes: data.notes || [],
        journals: data.journals || [],
        accounts: data.accounts || [],
        godowns: data.godowns || [],
        transfers: data.transfers || [],
        periodLock: data.periodLock || null,
      });
    }, (err) => {
      console.error(`Firestore read failed (books/${brand})`, err);
    });
    return () => unsub();
  }, [brand]);

  const save = async (patch, opts) => {
    setBooks((prev) => ({ ...prev, ...patch }));
    if (opts && opts.persist === false) return;
    try {
      await setDoc(doc(db, "books", brand), sanitize(patch), { merge: true });
    } catch (e) {
      console.error("Failed to save books", e);
    }
  };

  return { books, save };
}

function useProduction(brand) {
  const [batches, setBatches] = useState([]);

  useEffect(() => {
    const ref = doc(db, "production", brand);
    const unsub = onSnapshot(ref, (snap) => {
      setBatches(snap.exists() ? snap.data().batches || [] : []);
    });
    return () => unsub();
  }, [brand]);

  const save = async (next, opts) => {
    setBatches(next);
    if (opts && opts.persist === false) return;
    try {
      await setDoc(doc(db, "production", brand), { batches: sanitize(next) });
    } catch (e) {
      console.error("Failed to save production log", e);
    }
  };

  return { batches, save };
}

function useSales(brand) {
  const [sales, setSales] = useState([]);

  useEffect(() => {
    const ref = doc(db, "sales", brand);
    const unsub = onSnapshot(ref, (snap) => {
      setSales(snap.exists() ? snap.data().sales || [] : []);
    });
    return () => unsub();
  }, [brand]);

  const save = async (next, opts) => {
    setSales(next);
    if (opts && opts.persist === false) return;
    try {
      await setDoc(doc(db, "sales", brand), { sales: sanitize(next) });
    } catch (e) {
      console.error("Failed to save sales log", e);
    }
  };

  return { sales, save };
}

function useOrders(brand) {
  const [orders, setOrders] = useState([]);

  useEffect(() => {
    const ref = doc(db, "orders", brand);
    const unsub = onSnapshot(ref, (snap) => {
      setOrders(snap.exists() ? snap.data().orders || [] : []);
    });
    return () => unsub();
  }, [brand]);

  const save = async (next) => {
    setOrders(next);
    try {
      await setDoc(doc(db, "orders", brand), { orders: sanitize(next) });
    } catch (e) {
      console.error("Failed to save orders", e);
    }
  };

  return { orders, save };
}

function useLab(brand) {
  const [tests, setTests] = useState([]);

  useEffect(() => {
    const ref = doc(db, "lab", brand);
    const unsub = onSnapshot(ref, (snap) => {
      setTests(snap.exists() ? snap.data().tests || [] : []);
    });
    return () => unsub();
  }, [brand]);

  const save = async (next) => {
    setTests(next);
    try {
      await setDoc(doc(db, "lab", brand), { tests: sanitize(next) });
    } catch (e) {
      console.error("Failed to save lab log", e);
    }
  };

  return { tests, save };
}

function useSamples(brand) {
  const [samples, setSamples] = useState([]);

  useEffect(() => {
    const ref = doc(db, "samples", brand);
    const unsub = onSnapshot(ref, (snap) => {
      setSamples(snap.exists() ? snap.data().samples || [] : []);
    });
    return () => unsub();
  }, [brand]);

  const save = async (next) => {
    setSamples(next);
    try {
      await setDoc(doc(db, "samples", brand), { samples: sanitize(next) });
    } catch (e) {
      console.error("Failed to save sample log", e);
    }
  };

  return { samples, save };
}

function useLoginLog() {
  const [logins, setLogins] = useState([]);

  useEffect(() => {
    const ref = doc(db, "activity", "logins");
    const unsub = onSnapshot(ref, (snap) => {
      setLogins(snap.exists() ? snap.data().entries || [] : []);
    });
    return () => unsub();
  }, []);

  const record = async (name, role) => {
    const entry = { id: uid(), name, role, date: new Date().toISOString() };
    const next = [entry, ...logins].slice(0, 200);
    setLogins(next);
    try {
      await setDoc(doc(db, "activity", "logins"), { entries: next });
    } catch (e) {
      console.error("Failed to log login", e);
    }
  };

  return { logins, record };
}

function useAnonAuth() {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      if (user) {
        setReady(true);
      } else {
        signInAnonymously(auth).catch((e) => {
          console.error("Anonymous sign-in failed", e);
          setError(e.message);
        });
      }
    });
    return () => unsub();
  }, []);

  return { ready, error };
}

function useSession() {
  const [session, setSession] = useState(() => {
    try {
      const raw = localStorage.getItem("my-session");
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });

  const save = (s) => {
    try {
      if (s === null) localStorage.removeItem("my-session");
      else localStorage.setItem("my-session", JSON.stringify(s));
    } catch {
      /* ignore */
    }
    setSession(s);
  };

  return { session, save };
}

function GaugeDot({ pct, accent, size = 36 }) {
  const r = size / 2 - 4;
  const c = 2 * Math.PI * r;
  const dash = Math.max(0, Math.min(100, pct)) / 100 * c;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="shrink-0">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#00000014" strokeWidth="4" />
      <circle
        cx={size / 2} cy={size / 2} r={r} fill="none" stroke={accent} strokeWidth="4"
        strokeDasharray={`${dash} ${c - dash}`} strokeLinecap="round"
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
    </svg>
  );
}

const inputCls =
  "w-full bg-white text-sm text-zinc-900 rounded-lg px-3 py-2 outline-none border border-zinc-200 focus:border-zinc-400 placeholder:text-zinc-400";

function PinGate({ onLogin }) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");

  const submit = () => {
    const user = USERS.find((u) => u.pin === pin.trim());
    if (!user) {
      setError("PIN not recognized. Try again.");
      setPin("");
      return;
    }
    onLogin(user);
  };

  return (
    <div className="min-h-screen w-full flex items-center justify-center px-6" style={{ background: "#ffffff", fontFamily: "'Inter', system-ui, sans-serif" }}>
      <div className="w-full max-w-xs text-center">
        <div className="mb-4"><Wordmark size="text-2xl" /></div>
        <h1 style={{ fontFamily: "'Space Grotesk', sans-serif" }} className="text-lg font-bold text-zinc-900 mb-1">Enter your PIN</h1>
        <p className="text-xs text-zinc-500 mb-4">Your PIN identifies you — every entry you make gets tagged with your name automatically.</p>
        <input
          autoFocus
          placeholder="4-digit PIN"
          type="password"
          inputMode="numeric"
          value={pin}
          onChange={(e) => { setPin(e.target.value); setError(""); }}
          onKeyDown={(e) => e.key === "Enter" && submit()}
          className={inputCls + " text-center tracking-[0.3em] text-lg"}
          maxLength={6}
        />
        {error && <p className="text-xs mt-2" style={{ color: "#E2574C" }}>{error}</p>}
        <button
          onClick={submit}
          className="mt-3 w-full rounded-lg py-2 text-sm font-semibold flex items-center justify-center gap-1.5"
          style={{ background: DARK_GREEN, color: "#ffffff" }}
        >
          <LogIn size={14} /> Continue
        </button>
      </div>
    </div>
  );
}

function ItemForm({ accent, name, canEnterPrice, onAdd, onClose }) {
  const [nm, setNm] = useState("");
  const [category, setCategory] = useState("Raw material");
  const [qty, setQty] = useState("");
  const [unit, setUnit] = useState("kg");
  const [threshold, setThreshold] = useState("");
  const [supplierName, setSupplierName] = useState("");
  const [supplierContact, setSupplierContact] = useState("");
  const [leadTime, setLeadTime] = useState("");
  const [shared, setShared] = useState(false);
  const [costPerUnit, setCostPerUnit] = useState("");
  const [capacityKg, setCapacityKg] = useState("");
  const [altUnit, setAltUnit] = useState("");
  const [altFactor, setAltFactor] = useState("");

  const submit = () => {
    if (!nm.trim() || !qty || !threshold) return;
    const q = Number(qty);
    const isRaw = category === "Raw material";
    const isPackaging = category === "Packaging";
    const price = costPerUnit ? Number(costPerUnit) : 0;
    onAdd({
      id: uid(),
      name: nm.trim(),
      category,
      qty: q,
      unit,
      threshold: Number(threshold),
      shared,
      costPerUnit: price,
      ...(isRaw && price > 0 ? { lastPurchase: { price, date: new Date().toISOString() } } : {}),
      capacityKg: isPackaging && capacityKg ? Number(capacityKg) : null,
      lots: isRaw && price ? [{ id: uid(), qty: q, price, date: new Date().toISOString() }] : null,
      supplier: {
        name: supplierName.trim(),
        contact: supplierContact.trim(),
        leadTime: leadTime ? Number(leadTime) : null,
      },
      history: [
        { id: uid(), type: "in", qty: q, date: new Date().toISOString(), note: "Initial stock", by: name, balance: q },
      ],
      ...(altUnit.trim() && Number(altFactor) > 0 ? { altUnit: altUnit.trim(), altFactor: Number(altFactor) } : {}),
    });
    onClose();
  };

  return (
    <div className="rounded-xl p-4 mb-3" style={{ background: "#F3F5F4", border: "1px solid #00000012" }}>
      <div className="flex justify-between items-center mb-3">
        <span className="text-sm font-semibold tracking-wide" style={{ color: accent }}>NEW ITEM</span>
        <button onClick={onClose} aria-label="Close form"><X size={16} className="text-zinc-400" /></button>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="col-span-2"><input placeholder="Item name" value={nm} onChange={(e) => setNm(e.target.value)} className={inputCls} /></div>
        <div className="col-span-2">
          <select value={category} onChange={(e) => setCategory(e.target.value)} className={inputCls}>
            {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
          </select>
        </div>
        <input placeholder="Current qty" type="number" value={qty} onChange={(e) => setQty(e.target.value)} className={inputCls} />
        <select value={unit} onChange={(e) => setUnit(e.target.value)} className={inputCls}>
          {UNITS.map((u) => <option key={u}>{u}</option>)}
        </select>
        <input placeholder="Alternate unit (optional)" value={altUnit} onChange={(e) => setAltUnit(e.target.value)} className={inputCls} />
        <input placeholder="1 alternate = this many base units" type="number" value={altFactor} onChange={(e) => setAltFactor(e.target.value)} className={inputCls} />
        <div className="col-span-2"><input placeholder="Reorder below" type="number" value={threshold} onChange={(e) => setThreshold(e.target.value)} className={inputCls} /></div>

        {canEnterPrice && (
          <div className="col-span-2">
            <input placeholder="Price for this stock (₹ per unit)" type="number" value={costPerUnit} onChange={(e) => setCostPerUnit(e.target.value)} className={inputCls} />
            {category === "Raw material" && (
              <p className="text-[10px] text-zinc-400 mt-1">This becomes the first lot. Future stock-ins at a different price add a new lot, consumed oldest-first.</p>
            )}
          </div>
        )}

        {category === "Packaging" && (
          <div className="col-span-2">
            <input placeholder="Capacity per unit (kg) — e.g. 50 for a can that holds 50kg" type="number" value={capacityKg} onChange={(e) => setCapacityKg(e.target.value)} className={inputCls} />
            <p className="text-[10px] text-zinc-400 mt-1">Set this if this item is a container (can/drum) used to package production output — lets Production auto-deduct the right number of units.</p>
          </div>
        )}

        <label className="col-span-2 flex items-center gap-2 text-xs text-zinc-600 mt-1">
          <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} className="w-3.5 h-3.5" />
          Shared material — same stock used across all divisions
        </label>

        <div className="col-span-2 text-[10px] uppercase tracking-wide text-zinc-400 mb-1 mt-1">Supplier (optional)</div>
        <div className="col-span-2"><input placeholder="Supplier name" value={supplierName} onChange={(e) => setSupplierName(e.target.value)} className={inputCls} /></div>
        <input placeholder="Phone / email" value={supplierContact} onChange={(e) => setSupplierContact(e.target.value)} className={inputCls} />
        <input placeholder="Lead time (days)" type="number" value={leadTime} onChange={(e) => setLeadTime(e.target.value)} className={inputCls} />
      </div>
      <button onClick={submit} className="mt-3 w-full rounded-lg py-2 text-sm font-semibold" style={{ background: accent, color: "#ffffff" }}>
        Add item
      </button>
    </div>
  );
}

function EditItemForm({ accent, item, canViewCosting, onSave, onClose }) {
  const [nm, setNm] = useState(item.name);
  const [category, setCategory] = useState(item.category);
  const [unit, setUnit] = useState(item.unit);
  const [threshold, setThreshold] = useState(String(item.threshold));
  const [supplierName, setSupplierName] = useState(item.supplier?.name || "");
  const [supplierContact, setSupplierContact] = useState(item.supplier?.contact || "");
  const [leadTime, setLeadTime] = useState(item.supplier?.leadTime != null ? String(item.supplier.leadTime) : "");
  const [shared, setShared] = useState(!!item.shared);
  const [costPerUnit, setCostPerUnit] = useState(item.costPerUnit != null ? String(item.costPerUnit) : "");
  const [capacityKg, setCapacityKg] = useState(item.capacityKg != null ? String(item.capacityKg) : "");
  const [altUnit, setAltUnit] = useState(item.altUnit || "");
  const [altFactor, setAltFactor] = useState(item.altFactor ? String(item.altFactor) : "");
  const [lots, setLots] = useState(item.lots ? item.lots.map((l) => ({ ...l })) : []);
  const [newLotQty, setNewLotQty] = useState("");
  const [newLotPrice, setNewLotPrice] = useState("");

  const showLots = canViewCosting && category === "Raw material";

  const addLot = () => {
    if (!newLotQty || !newLotPrice) return;
    setLots([...lots, { id: uid(), qty: Number(newLotQty), price: Number(newLotPrice), date: new Date().toISOString() }]);
    setNewLotQty("");
    setNewLotPrice("");
  };
  const removeLot = (id) => setLots(lots.filter((l) => l.id !== id));
  const updateLot = (id, patch) => setLots(lots.map((l) => (l.id === id ? { ...l, ...patch } : l)));

  const submit = () => {
    if (!nm.trim() || !threshold) return;
    const usingLots = showLots && lots.length > 0;
    const totalLotQty = lots.reduce((s, l) => s + Number(l.qty || 0), 0);
    const next = {
      ...item,
      name: nm.trim(),
      category,
      unit,
      threshold: Number(threshold),
      shared,
      qty: usingLots ? totalLotQty : item.qty,
      costPerUnit: costPerUnit ? Number(costPerUnit) : item.costPerUnit || 0,
      capacityKg: category === "Packaging" && capacityKg ? Number(capacityKg) : null,
      lots: showLots ? lots.map((l) => ({ ...l, qty: Number(l.qty), price: Number(l.price) })) : (item.lots || null),
      supplier: {
        name: supplierName.trim(),
        contact: supplierContact.trim(),
        leadTime: leadTime ? Number(leadTime) : null,
      },
    };
    if (altUnit.trim() && Number(altFactor) > 0) {
      next.altUnit = altUnit.trim();
      next.altFactor = Number(altFactor);
    } else {
      delete next.altUnit;
      delete next.altFactor;
    }
    onSave(next);
    onClose();
  };

  return (
    <div className="rounded-xl p-4 mt-3" style={{ background: "#F3F5F4", border: "1px solid #00000012" }}>
      <div className="flex justify-between items-center mb-3">
        <span className="text-sm font-semibold tracking-wide" style={{ color: accent }}>EDIT ITEM</span>
        <button onClick={onClose} aria-label="Close form"><X size={16} className="text-zinc-400" /></button>
      </div>
      <p className="text-[10px] text-zinc-500 mb-2">History is untouched — this edits item details{showLots ? " and lots" : ""}.</p>
      <div className="grid grid-cols-2 gap-2">
        <div className="col-span-2"><input placeholder="Item name" value={nm} onChange={(e) => setNm(e.target.value)} className={inputCls} /></div>
        <div className="col-span-2">
          <select value={category} onChange={(e) => setCategory(e.target.value)} className={inputCls}>
            {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
          </select>
        </div>
        <select value={unit} onChange={(e) => setUnit(e.target.value)} className={inputCls}>
          {UNITS.map((u) => <option key={u}>{u}</option>)}
        </select>
        <input placeholder="Reorder below" type="number" value={threshold} onChange={(e) => setThreshold(e.target.value)} className={inputCls} />
        <input placeholder="Alternate unit (optional)" value={altUnit} onChange={(e) => setAltUnit(e.target.value)} className={inputCls} />
        <input placeholder="1 alternate = this many base units" type="number" value={altFactor} onChange={(e) => setAltFactor(e.target.value)} className={inputCls} />

        {!showLots && canViewCosting && (
          <div className="col-span-2"><input placeholder="Cost per unit (₹)" type="number" value={costPerUnit} onChange={(e) => setCostPerUnit(e.target.value)} className={inputCls} /></div>
        )}

        {category === "Packaging" && (
          <div className="col-span-2">
            <input placeholder="Capacity per unit (kg) — e.g. 50 for a can that holds 50kg" type="number" value={capacityKg} onChange={(e) => setCapacityKg(e.target.value)} className={inputCls} />
            <p className="text-[10px] text-zinc-400 mt-1">Set this if this item is a container (can/drum) used to package production output.</p>
          </div>
        )}

        <label className="col-span-2 flex items-center gap-2 text-xs text-zinc-600 mt-1">
          <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} className="w-3.5 h-3.5" />
          Shared material — same stock used across all divisions
        </label>

        <div className="col-span-2 text-[10px] uppercase tracking-wide text-zinc-400 mb-1 mt-1">Supplier (optional)</div>
        <div className="col-span-2"><input placeholder="Supplier name" value={supplierName} onChange={(e) => setSupplierName(e.target.value)} className={inputCls} /></div>
        <input placeholder="Phone / email" value={supplierContact} onChange={(e) => setSupplierContact(e.target.value)} className={inputCls} />
        <input placeholder="Lead time (days)" type="number" value={leadTime} onChange={(e) => setLeadTime(e.target.value)} className={inputCls} />
      </div>

      {showLots && (
        <div className="mt-3">
          <div className="text-[10px] uppercase tracking-wide text-zinc-400 mb-1.5">
            Lots (oldest at top — consumed first) · Total: {lots.reduce((s, l) => s + Number(l.qty || 0), 0)}{unit}
          </div>
          {/* Exhausted (qty 0) lots stay in the saved data for the lot
              breakdown on the item card, but are hidden here so editing
              stock doesn't mean scrolling past every used-up lot ever
              logged. */}
          <div className="space-y-1.5">
            {lots.filter((l) => Number(l.qty) > 0).map((l) => (
              <div key={l.id} className="flex gap-2 items-center">
                <input
                  type="number" value={l.qty}
                  onChange={(e) => updateLot(l.id, { qty: e.target.value })}
                  className={inputCls} placeholder="Qty"
                />
                <input
                  type="number" value={l.price}
                  onChange={(e) => updateLot(l.id, { price: e.target.value })}
                  className={inputCls} placeholder="₹/unit"
                />
                <button onClick={() => removeLot(l.id)} aria-label="Remove lot" className="shrink-0">
                  <X size={16} className="text-zinc-400" />
                </button>
              </div>
            ))}
            {lots.filter((l) => Number(l.qty) > 0).length === 0 && (
              <p className="text-xs text-zinc-500">No lots set up yet — add your current stock below, oldest first.</p>
            )}
          </div>
          <div className="flex gap-2 mt-2">
            <input placeholder="Qty" type="number" value={newLotQty} onChange={(e) => setNewLotQty(e.target.value)} className={inputCls} />
            <input placeholder="₹/unit" type="number" value={newLotPrice} onChange={(e) => setNewLotPrice(e.target.value)} className={inputCls} />
            <button onClick={addLot} className="px-3 rounded-lg text-xs font-semibold shrink-0" style={{ background: accent, color: "#ffffff" }}>
              Add lot
            </button>
          </div>
        </div>
      )}

      <button onClick={submit} className="mt-3 w-full rounded-lg py-2 text-sm font-semibold" style={{ background: accent, color: "#ffffff" }}>
        Save changes
      </button>
    </div>
  );
}

function MovementRow({ h, showItem, canViewCosting, unit }) {
  const u = unit || h.unit || "";
  const inbound = h.type === "in" || (h.type === "reversal" && h.direction !== "out");
  const outbound = h.type === "out" || (h.type === "reversal" && h.direction === "out");
  const Icon = h.type === "reversal" ? RotateCcw : h.type === "edit" ? Pencil : inbound ? ArrowDownCircle : outbound ? ArrowUpCircle : Truck;
  const color = h.negative || (h.balance != null && h.balance < 0)
    ? "#D1453B"
    : h.type === "reversal"
      ? "#A8672A"
      : inbound
        ? "#2E9E5B"
        : outbound
          ? "#D1453B"
          : "#3E8E86";
  return (
    <div className="flex items-center gap-2 py-1.5">
      <Icon size={13} style={{ color }} className="shrink-0" />
      <div className="flex-1 min-w-0">
        <div className="text-xs text-zinc-600 truncate">
          {showItem && <span className="text-zinc-800 font-medium">{showItem} · </span>}
          {h.note || h.type}
          {canViewCosting && h.priceNote ? ` · ${h.priceNote}` : ""}
          {h.negative ? " · negative" : ""}
        </div>
        <div className="text-[10px] text-zinc-400 flex items-center gap-1">
          <User size={9} /> {h.by || "Unknown"} · {fmtDate(h.date)}
        </div>
      </div>
      <div className="text-right shrink-0">
        <div className="mono-font text-xs" style={{ color }}>
          {historyQtyPrefix(h)}{h.type === "edit" ? "—" : fmtQty(h.qty)}{u}
        </div>
        {h.balance != null && (
          <div className="mono-font text-[10px]" style={{ color: h.balance < 0 ? "#D1453B" : "#A1A1AA" }}>→ {fmtQty(h.balance)}{u}</div>
        )}
      </div>
    </div>
  );
}

function ItemCard({ item, accent, name, isBoss, canViewCosting, canEnterPrice, batches, sales, brandLabel, onUpdate, onDelete, godowns = [] }) {
  const [open, setOpen] = useState(false);
  const [activeAction, setActiveAction] = useState(null);
  const [moveQty, setMoveQty] = useState("");
  const [moveUnit, setMoveUnit] = useState(item.unit);
  const [godownId, setGodownId] = useState("");
  const [mfgDate, setMfgDate] = useState("");
  const [expiryDate, setExpiryDate] = useState("");
  const [lotPrice, setLotPrice] = useState("");
  const [moveError, setMoveError] = useState("");
  const [editing, setEditing] = useState(false);
  const [renamingName, setRenamingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(item.name);
  const [showAllBatches, setShowAllBatches] = useState(false);
  const low = item.qty <= item.threshold;
  const pct = item.threshold > 0 ? Math.min(100, (item.qty / (item.threshold * 2)) * 100) : 100;
  const isRawWithLots = item.category === "Raw material" && item.lots && item.lots.length > 0;
  const isFinishedGood = item.category === "Finished good";
  const [showAllLots, setShowAllLots] = useState(false);
  // Lots are never deleted once exhausted (see consumeLotsFIFO), so the
  // "N lots" badge and the default collapsed view only count/show ones
  // that still have stock left — an item used for years shouldn't read
  // as "47 lots" when 45 of them are long since used up.
  const activeLotCount = isRawWithLots ? item.lots.filter((l) => l.qty > 0).length : 0;

  // Per lot, which batches drew from it and how much, plus what's left.
  // Built from the batches that currently exist, so a deleted/edited batch
  // simply isn't counted anymore — no separate "reversed" bookkeeping needed.
  const lotBreakdown = useMemo(() => {
    if (!isRawWithLots) return [];
    return item.lots.map((lot, idx) => {
      const usedByBatch = new Map();
      (batches || []).forEach((b) => {
        (b.materials || []).forEach((m) => {
          if (m.itemId !== item.id || !m.lotsUsed) return;
          const hit = m.lotsUsed.find((u) => u.lotId === lot.id);
          if (hit) usedByBatch.set(b.batchNumber, round2((usedByBatch.get(b.batchNumber) || 0) + hit.qty));
        });
      });
      return {
        ...lot,
        lotNumber: idx + 1,
        label: lot.kind === "reversal-restore" ? "Reversal restore" : `Lot ${idx + 1}`,
        usedByBatch: Array.from(usedByBatch.entries()).map(([batchNumber, qty]) => ({ batchNumber, qty })),
      };
    });
  }, [item.lots, item.id, batches, isRawWithLots]);

  // For a finished good, reconstructs — per production batch that made it —
  // how big that batch was and, from sales/sample-issues that logged the
  // same batch number, roughly where it went. Not a hard FIFO truth (sales
  // without a batch number logged aren't attributed to any batch), so this
  // is presented as an estimate, not an audited trail.
  const itemBatches = useMemo(() => {
    if (!isFinishedGood) return [];
    const key = normName(item.name);
    const matching = (batches || []).filter((b) => normName(b.productName) === key);

    // Two production runs can end up sharing a batch number (re-used
    // numbering, typo) — merge them so a sale tagged to that number is
    // counted once instead of against each run separately.
    const groups = new Map();
    matching.forEach((b) => {
      const bKey = normName(b.batchNumber);
      if (!groups.has(bKey)) groups.set(bKey, []);
      groups.get(bKey).push(b);
    });

    return Array.from(groups.entries())
      .map(([bKey, group]) => {
        const first = group.reduce((a, b) => (new Date(b.createdAt || b.date) < new Date(a.createdAt || a.date) ? b : a));
        const outputQty = round2(group.reduce((sum, b) => sum + b.outputQty, 0));
        const taggedSales = (sales || []).filter(
          (s) => normName(s.productName) === key && s.batchNumber && normName(s.batchNumber) === bKey
        );
        const totalTagged = round2(taggedSales.reduce((sum, s) => sum + s.qty, 0));
        return { ...first, outputQty, runs: group.length, taggedSales, totalTagged, remaining: round2(outputQty - totalTagged) };
      })
      .sort((a, b) => new Date(b.createdAt || b.date) - new Date(a.createdAt || a.date));
  }, [batches, sales, item.name, isFinishedGood]);

  const move = (type) => {
    const entered = toBaseQty(item, Number(moveQty), moveUnit);
    if (!entered.ok || !(entered.qty > 0)) return;
    const q = entered.qty;
    setMoveError("");

    if (type === "in") {
      const result = stockIn(item, q, lotPrice, {
        canEnterPrice,
        canViewCosting,
        by: name,
        ...(godownId ? { godownId } : {}),
        ...(mfgDate ? { mfgDate } : {}),
        ...(expiryDate ? { expiryDate } : {}),
      });
      if (!result.ok) {
        setMoveError(result.reason === "no-rate"
          ? "No purchase price on file. Someone with price access needs to stock this in."
          : "Enter a price for this raw-material stock-in.");
        return;
      }
      onUpdate(result.item);
    } else {
      onUpdate(stockOut(item, q, { by: name, canViewCosting, ...(godownId ? { godownId } : {}) }));
    }
    setMoveQty("");
    setLotPrice("");
    setActiveAction(null);
  };

  const logReorder = () => {
    const q = Number(moveQty);
    if (!q || q <= 0) return;
    onUpdate({
      ...item,
      history: [
        { id: uid(), type: "reorder", qty: q, date: new Date().toISOString(), note: `Ordered from ${item.supplier?.name || "supplier"}`, by: name, balance: item.qty },
        ...item.history,
      ],
    });
    setMoveQty("");
    setActiveAction(null);
  };

  const toggleAction = (action) => {
    if (activeAction === action) {
      setActiveAction(null);
      setMoveQty("");
      setLotPrice("");
      setMoveError("");
    } else {
      setActiveAction(action);
      setMoveQty("");
      setLotPrice("");
      setMoveError("");
    }
  };

  const saveName = () => {
    const trimmed = nameDraft.trim();
    if (trimmed && trimmed !== item.name) onUpdate({ ...item, name: trimmed });
    setRenamingName(false);
  };

  const avg = avgCostOf(item);

  return (
    <div className="rounded-xl overflow-hidden" style={{ background: "#FFFFFF", border: `1px solid ${low ? "#D1453B55" : "#00000014"}` }}>
      <button className="w-full px-3.5 py-3 flex items-center gap-3 text-left" onClick={() => setOpen(!open)}>
        <GaugeDot pct={pct} accent={low ? "#D1453B" : accent} />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-zinc-900 truncate">{item.name}</div>
          <div className="text-xs text-zinc-500 mt-0.5 truncate flex items-center gap-1">
            {item.category}{item.supplier?.name ? ` · ${item.supplier.name}` : ""}
            {item.shared && (
              <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded-full shrink-0" style={{ background: "#3E8E8618", color: "#3E8E86" }}>SHARED</span>
            )}
            {item.category === "Packaging" && item.capacityKg > 0 && (
              <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded-full shrink-0" style={{ background: "#59A24918", color: LIGHT_GREEN }}>{item.capacityKg}kg/unit</span>
            )}
            {canViewCosting && avg > 0 && (
              <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded-full shrink-0" style={{ background: "#15583014", color: DARK_GREEN }}>
                ₹{avg.toFixed(2)}/{item.unit}{isRawWithLots ? ` · ${activeLotCount} lot${activeLotCount !== 1 ? "s" : ""}` : ""}
              </span>
            )}
          </div>
        </div>
        <span className="mono-font text-xs shrink-0" style={{ color: item.qty < 0 || low ? "#D1453B" : "#27292E" }}>
          {fmtQty(item.qty)}{item.unit}
          {item.qty < 0 && <span className="ml-1 text-[9px] font-semibold">NEG</span>}
        </span>
        {open ? <ChevronUp size={16} className="text-zinc-400" /> : <ChevronDown size={16} className="text-zinc-400" />}
      </button>

      {open && (
        <div className="px-3.5 pb-3.5" style={{ borderTop: "1px solid #00000010" }}>
          {item.qty < 0 && (
            <div className="flex items-center gap-1.5 mt-3 mb-1 text-[11px]" style={{ color: "#D1453B" }}>
              <AlertTriangle size={11} /> Negative stock — the shortage stays on the balance
            </div>
          )}
          {low && item.qty >= 0 && (
            <div className="flex items-center gap-1.5 mt-3 mb-1 text-[11px]" style={{ color: "#D1453B" }}>
              <AlertTriangle size={11} /> Below reorder point ({item.threshold}{item.unit})
            </div>
          )}

          {item.supplier?.name && (
            <div className="mt-3 rounded-lg px-3 py-2 text-xs text-zinc-600" style={{ background: "#F7F8F7" }}>
              <div className="flex items-center gap-1.5 text-zinc-800 font-medium"><Truck size={12} /> {item.supplier.name}</div>
              {item.supplier.contact && <div className="mt-0.5">{item.supplier.contact}</div>}
              {item.supplier.leadTime != null && <div className="mt-0.5 flex items-center gap-1"><Clock size={11} /> {item.supplier.leadTime} day lead time</div>}
            </div>
          )}

          {canViewCosting && isRawWithLots && (() => {
            const usedUpCount = lotBreakdown.filter((l) => l.qty <= 0).length;
            const visibleLots = showAllLots ? lotBreakdown : lotBreakdown.filter((l) => l.qty > 0);
            return (
              <div className="mt-3 rounded-lg px-3 py-2" style={{ background: "#F7F8F7" }}>
                <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wide text-zinc-400 mb-1.5"><Layers size={11} /> Lots (oldest first)</div>
                {visibleLots.length === 0 && (
                  <p className="text-xs text-zinc-400">No stock left in any lot.</p>
                )}
                <div className="space-y-2.5">
                  {visibleLots.map((l) => (
                    <div key={l.id} className="text-xs">
                      <div className="flex justify-between items-baseline">
                        <span className="font-medium text-zinc-800">{l.label}</span>
                        <span className="text-[10px] text-zinc-400">{fmtDate(l.date)}</span>
                      </div>
                      <div className="flex justify-between text-zinc-500 mt-0.5">
                        <span>Price</span><span className="mono-font">₹{l.price}/{item.unit}</span>
                      </div>
                      {l.usedByBatch.length > 0 ? (
                        <div className="mt-1 space-y-0.5 pl-2" style={{ borderLeft: "2px solid #00000010" }}>
                          {l.usedByBatch.map((u) => (
                            <div key={u.batchNumber} className="flex justify-between text-[11px] text-zinc-500">
                              <span>→ Batch {u.batchNumber}</span>
                              <span className="mono-font">{fmtQty(u.qty)}{item.unit}</span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="text-[11px] text-zinc-400 mt-0.5 pl-2">Not used in any batch yet</div>
                      )}
                      <div className="flex justify-between font-medium mt-0.5 pt-0.5" style={{ borderTop: "1px solid #00000010", color: l.qty > 0 ? "#2E9E5B" : "#8A8F98" }}>
                        <span>{l.qty > 0 ? "Remaining" : "Fully used"}</span><span className="mono-font">{fmtQty(l.qty)}{item.unit}</span>
                      </div>
                    </div>
                  ))}
                </div>
                {usedUpCount > 0 && (
                  <button onClick={() => setShowAllLots(!showAllLots)} className="mt-2 text-[11px]" style={{ color: accent }}>
                    {showAllLots ? "Hide used-up lots" : `Show ${usedUpCount} used-up lot${usedUpCount !== 1 ? "s" : ""} too`}
                  </button>
                )}
              </div>
            );
          })()}

          {isFinishedGood && itemBatches.length > 0 && (
            <div className="mt-3 rounded-lg px-3 py-2" style={{ background: "#F7F8F7" }}>
              <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wide text-zinc-400 mb-1.5"><Layers size={11} /> Batches</div>
              <div className="space-y-2.5">
                {(showAllBatches ? itemBatches : itemBatches.slice(0, 5)).map((b) => (
                  <div key={b.id} className="text-xs">
                    <div className="flex justify-between items-baseline">
                      <span className="font-medium text-zinc-800">Batch {b.batchNumber}</span>
                      <span className="text-[10px] text-zinc-400">{b.date}</span>
                    </div>
                    <div className="flex justify-between text-zinc-500 mt-0.5">
                      <span>Produced{b.runs > 1 ? ` (${b.runs} runs combined)` : ""}</span><span className="mono-font">{fmtQty(b.outputQty)}{b.outputUnit}</span>
                    </div>
                    {b.taggedSales.length > 0 ? (
                      <div className="mt-1 space-y-0.5 pl-2" style={{ borderLeft: "2px solid #00000010" }}>
                        {b.taggedSales.map((s) => (
                          <div key={s.id} className="flex justify-between text-[11px] text-zinc-500">
                            <span>→ {s.customerName}{s.type === "sample" ? " (sample)" : ""}</span>
                            <span className="mono-font">{fmtQty(s.qty)}{s.unit}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="text-[11px] text-zinc-400 mt-0.5 pl-2">No sales tagged to this batch yet</div>
                    )}
                    <div className="flex justify-between font-medium mt-0.5 pt-0.5" style={{ borderTop: "1px solid #00000010", color: b.remaining < 0 ? "#D1453B" : "#2E9E5B" }}>
                      <span>Remaining (est.)</span><span className="mono-font">{fmtQty(b.remaining)}{b.outputUnit}</span>
                    </div>
                  </div>
                ))}
              </div>
              {itemBatches.length > 5 && (
                <button onClick={() => setShowAllBatches(!showAllBatches)} className="mt-2 text-[11px]" style={{ color: accent }}>
                  {showAllBatches ? "Show less" : `Show all ${itemBatches.length} batches`}
                </button>
              )}
              <p className="text-[10px] text-zinc-400 mt-2">Based on batch numbers logged on sales — sales without one aren't attributed to a batch.{item.shared ? ` This item is shared across divisions — only batches/sales logged under ${brandLabel} are counted here.` : ""}</p>
            </div>
          )}

          <div className="flex gap-2 mt-3">
            <button onClick={() => toggleAction("in")} className="flex-1 flex items-center justify-center gap-1 rounded-lg py-2 text-xs font-medium" style={{ background: activeAction === "in" ? "#2E9E5B2a" : "#2E9E5B15", color: "#2E9E5B" }}>
              <ArrowDownCircle size={13} /> Stock in
            </button>
            <button onClick={() => toggleAction("out")} className="flex-1 flex items-center justify-center gap-1 rounded-lg py-2 text-xs font-medium" style={{ background: activeAction === "out" ? "#D1453B2a" : "#D1453B15", color: "#D1453B" }}>
              <ArrowUpCircle size={13} /> Stock out
            </button>
            <button onClick={() => toggleAction("reorder")} className="flex-1 flex items-center justify-center gap-1 rounded-lg py-2 text-xs font-medium" style={{ background: activeAction === "reorder" ? "#3E8E862a" : "#3E8E8615", color: "#3E8E86" }}>
              <RotateCcw size={13} /> Reorder
            </button>
          </div>

          {activeAction && (
            <div className="mt-2 space-y-2">
              <div className="flex gap-2">
                <input
                  autoFocus
                  placeholder={`Qty in ${moveUnit || item.unit}`}
                  type="number"
                  inputMode="decimal"
                  value={moveQty}
                  onChange={(e) => setMoveQty(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !(activeAction === "in" && canEnterPrice && item.category === "Raw material")) {
                      if (activeAction === "reorder") logReorder();
                      else move(activeAction);
                    }
                  }}
                  className={inputCls}
                />
                <button
                  onClick={() => (activeAction === "reorder" ? logReorder() : move(activeAction))}
                  className="px-4 rounded-lg text-xs font-semibold shrink-0"
                  style={{ background: accent, color: "#ffffff" }}
                >
                  Confirm
                </button>
              </div>
              {activeAction === "in" && canEnterPrice && item.category === "Raw material" && (
                <input
                  placeholder={`Price for this lot, ₹/${item.unit} (required)`}
                  type="number"
                  inputMode="decimal"
                  value={lotPrice}
                  onChange={(e) => { setLotPrice(e.target.value); setMoveError(""); }}
                  onKeyDown={(e) => e.key === "Enter" && move("in")}
                  className={inputCls}
                />
              )}
              {activeAction === "in" && !canEnterPrice && item.category === "Raw material" && (
                <p className="text-[10px] text-zinc-500">
                  {latestPurchasePrice(item)
                    ? `Recorded as a new lot at the last purchase rate, ₹${latestPurchasePrice(item)}/${item.unit}.`
                    : "No purchase price on file. Someone with price access needs to stock this in."}
                </p>
              )}
              {item.altUnit && Number(item.altFactor) > 0 && (
                <select value={moveUnit} onChange={(e) => setMoveUnit(e.target.value)} className={inputCls}>
                  <option value={item.unit}>{item.unit}</option>
                  <option value={item.altUnit}>{item.altUnit} (= {item.altFactor} {item.unit})</option>
                </select>
              )}
              {godowns.length > 0 && (
                <select value={godownId} onChange={(e) => setGodownId(e.target.value)} className={inputCls}>
                  <option value="">Main store</option>
                  {godowns.filter((row) => !row.isDefault).map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
                </select>
              )}
              {activeAction === "in" && item.category === "Raw material" && (
                <div className="grid grid-cols-2 gap-2">
                  <input type="date" value={mfgDate} onChange={(e) => setMfgDate(e.target.value)} className={inputCls} />
                  <input type="date" value={expiryDate} onChange={(e) => setExpiryDate(e.target.value)} className={inputCls} />
                </div>
              )}
              {moveError && <p className="text-[10px]" style={{ color: "#D1453B" }}>{moveError}</p>}
            </div>
          )}

          <button
            onClick={() => {
              const win = window.open("", "_blank");
              if (!win) return;
              win.document.write(buildItemReportHTML(item, lotBreakdown, itemBatches, brandLabel, canViewCosting));
              win.document.close();
            }}
            className="mt-3 flex items-center gap-1.5 text-xs text-zinc-500"
          >
            <Download size={12} /> Download report
          </button>

          {!renamingName ? (
            <button
              onClick={() => { setNameDraft(item.name); setRenamingName(true); }}
              className="mt-3 flex items-center gap-1.5 text-xs text-zinc-500"
            >
              <Pencil size={12} /> Fix spelling
            </button>
          ) : (
            <div className="mt-3 flex gap-2">
              <input
                autoFocus
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && saveName()}
                className={inputCls}
              />
              <button onClick={saveName} className="px-3 rounded-lg text-xs font-semibold shrink-0" style={{ background: accent, color: "#ffffff" }}>
                Save
              </button>
              <button onClick={() => setRenamingName(false)} className="px-3 rounded-lg text-xs font-medium shrink-0 text-zinc-500" style={{ background: "#00000008" }}>
                Cancel
              </button>
            </div>
          )}

          {isBoss && !editing && (
            <div className="mt-3 flex items-center gap-4">
              <button onClick={() => setEditing(true)} className="flex items-center gap-1.5 text-xs text-zinc-500">
                <Pencil size={12} /> Edit item
              </button>
              <button onClick={() => onDelete(item.id)} className="flex items-center gap-1.5 text-xs text-zinc-400">
                <Trash2 size={12} /> Remove item
              </button>
            </div>
          )}

          {isBoss && editing && (
            <EditItemForm
              accent={accent}
              item={item}
              canViewCosting={canViewCosting}
              onClose={() => setEditing(false)}
              onSave={(updated) => onUpdate(updated)}
            />
          )}
        </div>
      )}
    </div>
  );
}

function BulkImportForm({ accent, name, onImport, onClose }) {
  const [text, setText] = useState("");
  const [result, setResult] = useState(null);

  const submit = () => {
    const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
    const newItems = [];
    let skipped = 0;

    for (const line of lines) {
      const parts = line.split(",").map((p) => p.trim());
      if (parts.length < 5) { skipped++; continue; }
      const [nm, category, qtyStr, unit, thresholdStr] = parts;
      const qty = Number(qtyStr);
      const threshold = Number(thresholdStr);
      if (!nm || !CATEGORIES.includes(category) || isNaN(qty) || isNaN(threshold)) { skipped++; continue; }
      newItems.push({
        id: uid(),
        name: nm,
        category,
        qty,
        unit: unit || "kg",
        threshold,
        supplier: { name: "", contact: "", leadTime: null },
        history: [
          { id: uid(), type: "in", qty, date: new Date().toISOString(), note: "Bulk import", by: name, balance: qty },
        ],
      });
    }

    if (newItems.length > 0) onImport(newItems);
    setResult({ added: newItems.length, skipped });
  };

  return (
    <div className="rounded-xl p-4 mb-3" style={{ background: "#F3F5F4", border: "1px solid #00000012" }}>
      <div className="flex justify-between items-center mb-3">
        <span className="text-sm font-semibold tracking-wide" style={{ color: accent }}>BULK IMPORT ITEMS</span>
        <button onClick={onClose} aria-label="Close form"><X size={16} className="text-zinc-400" /></button>
      </div>
      <p className="text-[10px] text-zinc-500 mb-2">
        One item per line: <span className="text-zinc-600">Name, Category, Qty, Unit, Reorder threshold</span><br />
        Category must be exactly: Raw material / Packaging / Finished good. Bulk-imported items don't get lot tracking — add lots later via Edit item if you want FIFO costing on them.
      </p>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={"SLURRY, Raw material, 3026, kg, 700\nUREA, Raw material, 2168, kg, 700"}
        rows={8}
        className={inputCls + " font-mono text-xs resize-none"}
      />
      {result && (
        <p className="text-xs mt-2" style={{ color: result.added > 0 ? "#2E9E5B" : "#D1453B" }}>
          Added {result.added} item{result.added !== 1 ? "s" : ""}{result.skipped > 0 ? `, skipped ${result.skipped} (bad format)` : ""}.
        </p>
      )}
      <button onClick={submit} className="mt-3 w-full rounded-lg py-2 text-sm font-semibold" style={{ background: accent, color: "#ffffff" }}>
        Import items
      </button>
    </div>
  );
}

function ProductionForm({ accent, name, rawMaterials, containers, finishedGoods, batches, recipes, canViewCosting, editingBatch, onSubmit, onClose }) {
  const matchedProduct = (finishedGoods || []).find((product) => (
    editingBatch?.productId
      ? product.id === editingBatch.productId
      : normName(product.name) === normName(editingBatch?.productName)
  ));
  const [productId, setProductId] = useState(matchedProduct?.id || editingBatch?.productId || "");
  const [productName, setProductName] = useState(editingBatch?.productName || "");
  const [creatingProduct, setCreatingProduct] = useState(false);
  const [draftProductId, setDraftProductId] = useState("");
  const [newUnit, setNewUnit] = useState(editingBatch?.outputUnit || "kg");
  const [batchNumber, setBatchNumber] = useState(editingBatch?.batchNumber || "");
  const [date, setDate] = useState(editingBatch?.date || todayStr());
  const [mfgDate, setMfgDate] = useState(editingBatch?.mfgDate || "");
  const [expiryDate, setExpiryDate] = useState(editingBatch?.expiryDate || "");
  const [machineNumber, setMachineNumber] = useState(editingBatch?.machineNumber || "");
  const [outputQty, setOutputQty] = useState(editingBatch ? String(editingBatch.outputQty) : "");
  // Once the output qty has an explicit value (typed by hand, restored from
  // an edit, or copied from a past batch), stop auto-recalculating it from
  // material rows — only a fresh batch with an untouched field auto-fills.
  const [outputTouched, setOutputTouched] = useState(!!editingBatch);
  const [outputUnit, setOutputUnit] = useState(editingBatch?.outputUnit || "kg");
  const [containerId, setContainerId] = useState(editingBatch?.containerUsed?.itemId || "");
  const [overheadMode, setOverheadMode] = useState(editingBatch?.overheadMode || "percent");
  const [overheadValue, setOverheadValue] = useState(
    editingBatch?.overheadValue != null ? String(editingBatch.overheadValue) : String(DEFAULT_OVERHEAD_PERCENT)
  );
  const [rows, setRows] = useState(
    editingBatch && editingBatch.materials.length > 0
      ? editingBatch.materials.map((m) => ({ id: uid(), itemId: m.itemId, qty: String(m.qty) }))
      : [{ id: uid(), itemId: "", qty: "" }]
  );
  const [copiedFrom, setCopiedFrom] = useState(null);
  const [processNotes, setProcessNotes] = useState(editingBatch?.processNotes || "");
  const [recipeId, setRecipeId] = useState(editingBatch?.recipeId || "");
  const [recipeVersion, setRecipeVersion] = useState(editingBatch?.recipeVersion || null);
  const [activeRecipe, setActiveRecipe] = useState(null);
  const [rowsTouched, setRowsTouched] = useState(!!editingBatch);

  const addRow = () => { setRowsTouched(true); setRows([...rows, { id: uid(), itemId: "", qty: "" }]); };
  const removeRow = (id) => { setRowsTouched(true); setRows(rows.filter((r) => r.id !== id)); };
  const updateRow = (id, patch) => { setRowsTouched(true); setRows(rows.map((r) => (r.id === id ? { ...r, ...patch } : r))); };

  // Sum of raw material quantities entered so far — the production output
  // for a blend is normally the total of what went in.
  const materialsTotal = round2(rows.reduce((s, r) => s + (Number(r.qty) || 0), 0));

  useEffect(() => {
    if (!outputTouched) setOutputQty(materialsTotal > 0 ? String(materialsTotal) : "");
  }, [materialsTotal, outputTouched]);

  const outputQtyChanged = (v) => {
    setOutputQty(v);
    setOutputTouched(v.trim() !== "");
    if (activeRecipe && !rowsTouched) {
      const scaled = scaleRecipe(activeRecipe, Number(v));
      if (scaled.ok) setRows(scaled.lines.map((line) => ({ id: uid(), itemId: line.itemId, qty: String(line.qty) })));
    }
  };

  const productRecipes = recipeChoices(recipes, creatingProduct ? "" : productId, creatingProduct ? "" : productName);

  const startFromRecipe = (recipe) => {
    const qty = Number(outputQty) > 0 ? Number(outputQty) : recipe.standardBatchQty;
    const scaled = fillBatchFromRecipe(recipe, qty);
    if (!scaled.ok) return;
    setActiveRecipe(recipe);
    setRecipeId(recipe.id);
    setRecipeVersion(recipe.version || 1);
    setMachineNumber(recipe.machine || "");
    setOutputUnit(recipe.standardBatchUnit || "kg");
    setOutputQty(String(scaled.outputQty));
    setOutputTouched(true);
    setRows(scaled.lines.map((line) => ({ id: uid(), itemId: line.itemId, qty: String(line.qty) })));
    setRowsTouched(false);
    setProcessNotes(recipe.processNotes || "");
    setCopiedFrom(null);
  };

  const selectedContainer = containers.find((c) => c.id === containerId);
  const unitsNeeded = selectedContainer && outputQty ? Math.ceil(Number(outputQty) / selectedContainer.capacityKg) : 0;

  // The most recent past batch of the exact same product (by normalized
  // name), regardless of what was produced in between — used to offer a
  // one-tap prefill instead of rebuilding the whole form from memory.
  const lastMatchingBatch = useMemo(() => {
    if (editingBatch) return null;
    const key = normName(productName);
    if (!key) return null;
    const matches = (batches || [])
      .filter((b) => normName(b.productName) === key)
      .sort((a, b) => new Date(b.createdAt || b.date) - new Date(a.createdAt || a.date));
    return matches[0] || null;
  }, [productName, batches, editingBatch]);

  const copyLastBatch = () => {
    if (!lastMatchingBatch) return;
    setMachineNumber(lastMatchingBatch.machineNumber || "");
    setOutputQty(String(lastMatchingBatch.outputQty));
    setOutputTouched(true);
    setOutputUnit(lastMatchingBatch.outputUnit || "kg");
    setContainerId(lastMatchingBatch.containerUsed?.itemId || "");
    setOverheadMode(lastMatchingBatch.overheadMode || "percent");
    setOverheadValue(
      lastMatchingBatch.overheadValue != null ? String(lastMatchingBatch.overheadValue) : String(DEFAULT_OVERHEAD_PERCENT)
    );
    setRows(
      lastMatchingBatch.materials.length > 0
        ? lastMatchingBatch.materials.map((m) => ({ id: uid(), itemId: m.itemId, qty: String(m.qty) }))
        : [{ id: uid(), itemId: "", qty: "" }]
    );
    setRowsTouched(true);
    setActiveRecipe(null);
    setRecipeId("");
    setRecipeVersion(null);
    setCopiedFrom(lastMatchingBatch);
  };

  const submit = () => {
    const resolvedName = productName.trim().replace(/\s+/g, " ");
    const resolvedId = creatingProduct ? (draftProductId || productId) : productId;
    if ((!resolvedId && !editingBatch) || !resolvedName || !batchNumber.trim() || !outputQty) return;
    if (!creatingProduct && !resolvedId && !editingBatch) return;
    const materials = rows
      .filter((r) => r.itemId && r.qty)
      .map((r) => {
        const item = rawMaterials.find((m) => m.id === r.itemId);
        return item ? { itemId: item.id, itemName: item.name, qty: Number(r.qty), unit: item.unit } : null;
      })
      .filter(Boolean);
    if (materials.length === 0) return;

    const payload = {
      ...(editingBatch || {}),
      id: editingBatch ? editingBatch.id : uid(),
      productName: resolvedName,
      batchNumber: batchNumber.trim(),
      date,
      machineNumber: machineNumber.trim(),
      outputQty: Number(outputQty),
      outputUnit: creatingProduct ? (newUnit || outputUnit) : outputUnit,
      materials,
      containerId: containerId || null,
      overheadMode,
      overheadValue: Number(overheadValue) || 0,
      by: editingBatch ? editingBatch.by : name,
      createdAt: editingBatch ? editingBatch.createdAt : new Date().toISOString(),
    };
    if (resolvedId) payload.productId = resolvedId;
    else delete payload.productId;
    if (recipeId) {
      payload.recipeId = recipeId;
      payload.recipeVersion = recipeVersion || 1;
    } else {
      delete payload.recipeId;
      delete payload.recipeVersion;
    }
    if (processNotes.trim()) payload.processNotes = processNotes.trim();
    else delete payload.processNotes;
    if (mfgDate) payload.mfgDate = mfgDate;
    if (expiryDate) payload.expiryDate = expiryDate;
    onSubmit(payload);
    onClose();
  };

  return (
    <div className="rounded-xl p-4 mb-3" style={{ background: "#F3F5F4", border: "1px solid #00000012" }}>
      <div className="flex justify-between items-center mb-3">
        <span className="text-sm font-semibold tracking-wide" style={{ color: accent }}>{editingBatch ? "EDIT PRODUCTION BATCH" : "NEW PRODUCTION BATCH"}</span>
        <button onClick={onClose} aria-label="Close form"><X size={16} className="text-zinc-400" /></button>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="col-span-2">
          <FinishedGoodPicker
            accent={accent}
            products={finishedGoods}
            productId={creatingProduct ? "" : productId}
            productName={productName}
            onChange={(pick) => {
              setCopiedFrom(null);
              const id = pick.creating ? (draftProductId || uid()) : (pick.productId || "");
              if (id !== productId) {
                setActiveRecipe(null);
                setRecipeId("");
                setRecipeVersion(null);
              }
              if (pick.creating) {
                if (!draftProductId) setDraftProductId(id);
                setCreatingProduct(true);
                setProductId(id);
                setProductName(pick.productName || "");
                setNewUnit(pick.unit || "kg");
                setOutputUnit(pick.unit || "kg");
              } else if (pick.productId) {
                setCreatingProduct(false);
                setProductId(pick.productId);
                setProductName(pick.productName || "");
                if (pick.unit) setOutputUnit(pick.unit);
              } else {
                setCreatingProduct(false);
                setProductId("");
                setProductName(pick.productName || "");
              }
            }}
          />
          {!productId && productName.trim() && !creatingProduct && (
            <p className="text-[10px] text-zinc-400 mt-1">Pick a product from the list, or choose Create new product.</p>
          )}
          {productRecipes.length > 0 && !editingBatch && (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {productRecipes.map((recipe) => (
                <button
                  key={recipe.id}
                  onClick={() => startFromRecipe(recipe)}
                  className="text-[11px] px-2 py-1 rounded-full"
                  style={{ color: accent, border: `1px solid ${accent}55` }}
                >
                  Start from recipe {recipe.code || recipe.name} · v{recipe.version || 1}
                </button>
              ))}
            </div>
          )}
          {activeRecipe && (
            <div className="mt-1.5 text-[11px] text-zinc-500">
              Filled from {activeRecipe.code || activeRecipe.name} v{activeRecipe.version || 1}. Materials can still be edited.
            </div>
          )}
          {lastMatchingBatch && !copiedFrom && !activeRecipe && (
            <button
              onClick={copyLastBatch}
              className="mt-1.5 flex items-center gap-1.5 text-[11px]"
              style={{ color: accent }}
            >
              <RotateCcw size={11} /> Copy last {productName.trim()} batch (#{lastMatchingBatch.batchNumber} · {lastMatchingBatch.date})
            </button>
          )}
          {copiedFrom && (
            <div className="mt-1.5 text-[11px] text-zinc-500">
              Copied from batch #{copiedFrom.batchNumber} ({copiedFrom.date}) — adjust as needed.
            </div>
          )}
        </div>
        <input placeholder="Batch number" value={batchNumber} onChange={(e) => setBatchNumber(e.target.value)} className={inputCls} />
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} />
        <input type="date" value={mfgDate} onChange={(e) => setMfgDate(e.target.value)} className={inputCls} title="Mfg date (optional)" />
        <input type="date" value={expiryDate} onChange={(e) => setExpiryDate(e.target.value)} className={inputCls} title="Expiry (optional)" />
        <input placeholder="Machine number" value={machineNumber} onChange={(e) => setMachineNumber(e.target.value)} className={inputCls} />
        <div>
          <div className="flex gap-2">
            <input placeholder="Output qty" type="number" value={outputQty} onChange={(e) => outputQtyChanged(e.target.value)} className={inputCls} />
            <select value={outputUnit} onChange={(e) => setOutputUnit(e.target.value)} className={inputCls} style={{ maxWidth: "5.5rem" }}>
              {UNITS.map((u) => <option key={u}>{u}</option>)}
            </select>
          </div>
          {!outputTouched && materialsTotal > 0 && (
            <p className="text-[10px] text-zinc-400 mt-1">Auto-calculated from materials total.</p>
          )}
          {outputTouched && materialsTotal > 0 && outputQty.trim() !== String(materialsTotal) && (
            <button onClick={() => setOutputTouched(false)} className="text-[10px] mt-1" style={{ color: accent }}>
              Use materials total ({fmtQty(materialsTotal)}{outputUnit})
            </button>
          )}
        </div>
        <div className="col-span-2">
          <select value={containerId} onChange={(e) => setContainerId(e.target.value)} className={inputCls}>
            <option value="">No container / not applicable</option>
            {containers.map((c) => (
              <option key={c.id} value={c.id}>{c.name} ({c.capacityKg}kg/unit · {fmtQty(c.qty)} available)</option>
            ))}
          </select>
          {containers.length === 0 && (
            <p className="text-[10px] text-zinc-400 mt-1">No container items set up — add a Packaging item with a capacity (kg) in the Items tab to track can usage here.</p>
          )}
          {selectedContainer && outputQty && (
            <p className="text-[10px] text-zinc-500 mt-1">
              Will deduct {unitsNeeded} unit{unitsNeeded !== 1 ? "s" : ""} of {selectedContainer.name} ({fmtQty(selectedContainer.qty)} in stock).
            </p>
          )}
        </div>

        {canViewCosting && (
          <div className="col-span-2">
            <div className="text-[10px] uppercase tracking-wide text-zinc-400 mb-1.5">Labor / overhead</div>
            <div className="flex gap-2">
              <div className="flex gap-1 shrink-0">
                {[{ key: "percent", label: "% of material" }, { key: "perKg", label: `₹/${outputUnit}` }].map((o) => (
                  <button
                    key={o.key}
                    onClick={() => {
                      setOverheadMode(o.key);
                      setOverheadValue(o.key === "percent" ? String(DEFAULT_OVERHEAD_PERCENT) : "");
                    }}
                    className="px-2.5 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap"
                    style={{
                      background: overheadMode === o.key ? accent : "transparent",
                      color: overheadMode === o.key ? "#ffffff" : "#6B7280",
                      border: overheadMode === o.key ? "none" : "1px solid #00000014",
                    }}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
              <input
                placeholder={overheadMode === "perKg" ? `₹ per ${outputUnit}` : "%"}
                type="number"
                value={overheadValue}
                onChange={(e) => setOverheadValue(e.target.value)}
                className={inputCls + " flex-1"}
              />
            </div>
          </div>
        )}
      </div>

      <div className="mt-3">
        <div className="text-[10px] uppercase tracking-wide text-zinc-400 mb-1.5">Raw materials used</div>
        {rawMaterials.length === 0 && (
          <p className="text-xs text-zinc-500 mb-2">No raw materials tracked yet for this brand — add some in the Items tab first.</p>
        )}
        <div className="space-y-2">
          {rows.map((row) => {
            const selected = rawMaterials.find((m) => m.id === row.itemId);
            return (
              <div key={row.id} className="flex gap-2">
                <select
                  value={row.itemId}
                  onChange={(e) => updateRow(row.id, { itemId: e.target.value })}
                  className={inputCls + " flex-1"}
                >
                  <option value="">Select material…</option>
                  {rawMaterials.map((m) => (
                    <option key={m.id} value={m.id}>{m.name} ({fmtQty(m.qty)}{m.unit} available)</option>
                  ))}
                </select>
                <input
                  placeholder={selected ? selected.unit : "qty"}
                  type="number"
                  value={row.qty}
                  onChange={(e) => updateRow(row.id, { qty: e.target.value })}
                  className={inputCls}
                  style={{ maxWidth: "5.5rem" }}
                />
                {rows.length > 1 && (
                  <button onClick={() => removeRow(row.id)} aria-label="Remove row" className="shrink-0">
                    <X size={16} className="text-zinc-400" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <button onClick={addRow} className="mt-2 text-xs flex items-center gap-1" style={{ color: accent }}>
          <Plus size={12} /> Add material
        </button>
      </div>

      <div className="mt-3">
        <div className="text-[10px] uppercase tracking-wide text-zinc-400 mb-1.5">Process notes</div>
        <textarea
          value={processNotes}
          onChange={(e) => setProcessNotes(e.target.value)}
          placeholder="What happened on this batch"
          rows={2}
          className={inputCls}
        />
      </div>

      <button onClick={submit} className="mt-4 w-full rounded-lg py-2 text-sm font-semibold" style={{ background: accent, color: "#ffffff" }}>
        {editingBatch ? "Save changes & update stock" : "Log production & update stock"}
      </button>
    </div>
  );
}

// A pure what-if calculator for trying a new formula's cost — same costing
// math as a real production batch (material cost at current average lot
// price, labor/overhead, packaging, GST), but it never touches stock,
// lots, or logs anything. Nothing here is saved; closing or navigating
// away loses the trial, by design.
function CostCalculator({ accent, rawMaterials, containers }) {
  const [outputQty, setOutputQty] = useState("");
  const [outputTouched, setOutputTouched] = useState(false);
  const [outputUnit, setOutputUnit] = useState("kg");
  const [containerId, setContainerId] = useState("");
  const [overheadMode, setOverheadMode] = useState("percent");
  const [overheadValue, setOverheadValue] = useState(String(DEFAULT_OVERHEAD_PERCENT));
  const [rows, setRows] = useState([{ id: uid(), itemId: "", qty: "" }]);

  const addRow = () => setRows([...rows, { id: uid(), itemId: "", qty: "" }]);
  const removeRow = (id) => setRows(rows.filter((r) => r.id !== id));
  const updateRow = (id, patch) => setRows(rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  const reset = () => {
    setOutputQty("");
    setOutputTouched(false);
    setOutputUnit("kg");
    setContainerId("");
    setOverheadMode("percent");
    setOverheadValue(String(DEFAULT_OVERHEAD_PERCENT));
    setRows([{ id: uid(), itemId: "", qty: "" }]);
  };

  const materialsTotal = round2(rows.reduce((s, r) => s + (Number(r.qty) || 0), 0));
  useEffect(() => {
    if (!outputTouched) setOutputQty(materialsTotal > 0 ? String(materialsTotal) : "");
  }, [materialsTotal, outputTouched]);
  const outputQtyChanged = (v) => {
    setOutputQty(v);
    setOutputTouched(v.trim() !== "");
  };

  const selectedContainer = containers.find((c) => c.id === containerId);
  const outputQtyNum = Number(outputQty) || 0;
  const unitsNeeded = selectedContainer && outputQtyNum ? Math.ceil(outputQtyNum / selectedContainer.capacityKg) : 0;

  // Priced at each material's current weighted-average cost (avgCostOf) —
  // not a FIFO simulation, since nothing is actually being consumed.
  const materialLines = rows
    .map((r) => {
      const item = rawMaterials.find((m) => m.id === r.itemId);
      const qty = Number(r.qty) || 0;
      if (!item || qty <= 0) return null;
      const unitCost = avgCostOf(item);
      return { id: r.id, name: item.name, qty, unit: item.unit, unitCost, cost: round2(qty * unitCost) };
    })
    .filter(Boolean);

  const materialCost = round2(materialLines.reduce((s, m) => s + m.cost, 0));
  const laborCost = round2(computeLaborCost({ overheadMode, overheadValue: Number(overheadValue) || 0, outputQty: outputQtyNum }, materialCost));
  const canCost = selectedContainer ? round2(unitsNeeded * avgCostOf(selectedContainer)) : 0;
  const totalCost = round2(materialCost + laborCost + canCost);
  const costPerUnit = outputQtyNum > 0 ? totalCost / outputQtyNum : 0;
  const gstAmount = round2(totalCost * GST_RATE);
  const costPerUnitWithGst = outputQtyNum > 0 ? (totalCost + gstAmount) / outputQtyNum : 0;

  return (
    <div className="space-y-3">
      <div className="rounded-xl p-3 flex items-start gap-2" style={{ background: "#3E8E8614", border: "1px solid #3E8E8630" }}>
        <Calculator size={14} style={{ color: "#3E8E86" }} className="shrink-0 mt-0.5" />
        <p className="text-xs text-zinc-600">
          Trial only — this doesn't deduct stock, create a batch, or log anything. Try a formula, see the cost, and nothing changes unless you log it for real in Production.
        </p>
      </div>

      <div className="rounded-xl p-4" style={{ background: "#F3F5F4", border: "1px solid #00000012" }}>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <div className="flex gap-2">
              <input placeholder="Output qty" type="number" value={outputQty} onChange={(e) => outputQtyChanged(e.target.value)} className={inputCls} />
              <select value={outputUnit} onChange={(e) => setOutputUnit(e.target.value)} className={inputCls} style={{ maxWidth: "5.5rem" }}>
                {UNITS.map((u) => <option key={u}>{u}</option>)}
              </select>
            </div>
            {!outputTouched && materialsTotal > 0 && (
              <p className="text-[10px] text-zinc-400 mt-1">Auto-calculated from materials total.</p>
            )}
          </div>
          <div className="col-span-2">
            <select value={containerId} onChange={(e) => setContainerId(e.target.value)} className={inputCls}>
              <option value="">No container / not applicable</option>
              {containers.map((c) => (
                <option key={c.id} value={c.id}>{c.name} ({c.capacityKg}kg/unit · ₹{avgCostOf(c).toFixed(2)}/unit)</option>
              ))}
            </select>
            {selectedContainer && outputQtyNum > 0 && (
              <p className="text-[10px] text-zinc-500 mt-1">Would use {unitsNeeded} unit{unitsNeeded !== 1 ? "s" : ""} of {selectedContainer.name}.</p>
            )}
          </div>

          <div className="col-span-2">
            <div className="text-[10px] uppercase tracking-wide text-zinc-400 mb-1.5">Labor / overhead</div>
            <div className="flex gap-2">
              <div className="flex gap-1 shrink-0">
                {[{ key: "percent", label: "% of material" }, { key: "perKg", label: `₹/${outputUnit}` }].map((o) => (
                  <button
                    key={o.key}
                    onClick={() => {
                      setOverheadMode(o.key);
                      setOverheadValue(o.key === "percent" ? String(DEFAULT_OVERHEAD_PERCENT) : "");
                    }}
                    className="px-2.5 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap"
                    style={{
                      background: overheadMode === o.key ? accent : "transparent",
                      color: overheadMode === o.key ? "#ffffff" : "#6B7280",
                      border: overheadMode === o.key ? "none" : "1px solid #00000014",
                    }}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
              <input
                placeholder={overheadMode === "perKg" ? `₹ per ${outputUnit}` : "%"}
                type="number"
                value={overheadValue}
                onChange={(e) => setOverheadValue(e.target.value)}
                className={inputCls + " flex-1"}
              />
            </div>
          </div>
        </div>

        <div className="mt-3">
          <div className="text-[10px] uppercase tracking-wide text-zinc-400 mb-1.5">Raw materials in this trial formula</div>
          {rawMaterials.length === 0 && (
            <p className="text-xs text-zinc-500 mb-2">No raw materials tracked yet for this brand — add some in the Items tab first.</p>
          )}
          <div className="space-y-2">
            {rows.map((row) => {
              const selected = rawMaterials.find((m) => m.id === row.itemId);
              return (
                <div key={row.id} className="flex gap-2">
                  <select
                    value={row.itemId}
                    onChange={(e) => updateRow(row.id, { itemId: e.target.value })}
                    className={inputCls + " flex-1"}
                  >
                    <option value="">Select material…</option>
                    {rawMaterials.map((m) => (
                      <option key={m.id} value={m.id}>{m.name} (₹{avgCostOf(m).toFixed(2)}/{m.unit})</option>
                    ))}
                  </select>
                  <input
                    placeholder={selected ? selected.unit : "qty"}
                    type="number"
                    value={row.qty}
                    onChange={(e) => updateRow(row.id, { qty: e.target.value })}
                    className={inputCls}
                    style={{ maxWidth: "5.5rem" }}
                  />
                  {rows.length > 1 && (
                    <button onClick={() => removeRow(row.id)} aria-label="Remove row" className="shrink-0">
                      <X size={16} className="text-zinc-400" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          <button onClick={addRow} className="mt-2 text-xs flex items-center gap-1" style={{ color: accent }}>
            <Plus size={12} /> Add material
          </button>
        </div>

        <button onClick={reset} className="mt-4 text-xs flex items-center gap-1.5 text-zinc-500">
          <RotateCcw size={12} /> Clear trial
        </button>
      </div>

      <div className="rounded-xl p-4" style={{ background: "#FFFFFF", border: "1px solid #00000014" }}>
        <div className="text-[10px] uppercase tracking-wide text-zinc-400 mb-2">Estimated cost</div>
        {materialLines.length > 0 && (
          <div className="space-y-1 mb-2 pb-2" style={{ borderBottom: "1px solid #00000010" }}>
            {materialLines.map((m) => (
              <div key={m.id} className="flex justify-between text-xs text-zinc-600">
                <span>{m.name} · {fmtQty(m.qty)}{m.unit} @ ₹{m.unitCost.toFixed(2)}</span>
                <span className="mono-font">₹{m.cost.toFixed(2)}</span>
              </div>
            ))}
          </div>
        )}
        <div className="space-y-1 text-xs text-zinc-600">
          <div className="flex justify-between"><span>Material cost</span><span className="mono-font">₹{materialCost.toFixed(2)}</span></div>
          <div className="flex justify-between"><span>Labor / overhead</span><span className="mono-font">₹{laborCost.toFixed(2)}</span></div>
          {canCost > 0 && <div className="flex justify-between"><span>Packaging</span><span className="mono-font">₹{canCost.toFixed(2)}</span></div>}
          <div className="flex justify-between font-semibold text-zinc-800 pt-1" style={{ borderTop: "1px solid #00000010" }}>
            <span>Total cost</span><span className="mono-font">₹{totalCost.toFixed(2)}</span>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2 text-center mt-3 pt-3" style={{ borderTop: "1px solid #00000010" }}>
          <div>
            <div className="text-base font-bold" style={{ color: accent }}>₹{costPerUnit.toFixed(2)}</div>
            <div className="text-[10px] text-zinc-500">Cost / {outputUnit}</div>
          </div>
          <div>
            <div className="text-base font-bold text-zinc-700">₹{costPerUnitWithGst.toFixed(2)}</div>
            <div className="text-[10px] text-zinc-500">Cost / {outputUnit} incl. GST (18%)</div>
          </div>
        </div>
      </div>
    </div>
  );
}

function ProductionCard({ batch, accent, isBoss, canViewCosting, canEditProduction, tests, recipes, onDelete, onUpdateCosting, onEdit }) {
  const [open, setOpen] = useState(false);
  const [editingCosting, setEditingCosting] = useState(false);
  const [priceEdits, setPriceEdits] = useState({});
  const c = batch.costing || {};
  const materialCost = c.materialCost || 0;
  const laborCost = c.laborCost || 0;
  const canCost = c.canCost || 0;
  const totalCost = c.totalCost || (materialCost + laborCost + canCost);
  const costPerKg = c.costPerKg || (batch.outputQty > 0 ? totalCost / batch.outputQty : 0);
  const gstAmount = c.gstAmount != null ? c.gstAmount : totalCost * GST_RATE;
  const costPerKgWithGst = c.costPerKgWithGst != null
    ? c.costPerKgWithGst
    : (batch.outputQty > 0 ? (totalCost + gstAmount) / batch.outputQty : 0);

  const startEditingCosting = () => {
    const init = {};
    (batch.materials || []).forEach((m) => {
      init[m.itemId] = m.unitCostUsed != null ? String(m.unitCostUsed) : "0";
    });
    setPriceEdits(init);
    setEditingCosting(true);
  };

  const saveCosting = () => {
    const prices = {};
    Object.entries(priceEdits).forEach(([itemId, val]) => {
      prices[itemId] = Number(val) || 0;
    });
    onUpdateCosting(batch.id, prices);
    setEditingCosting(false);
  };

  return (
    <div className="rounded-xl overflow-hidden" style={{ background: "#FFFFFF", border: "1px solid #00000014" }}>
      <button className="w-full px-3.5 py-3 flex items-center gap-3 text-left" onClick={() => setOpen(!open)}>
        <Factory size={18} style={{ color: accent }} className="shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-zinc-900 truncate">{batch.productName}</div>
          <div className="text-xs text-zinc-500 mt-0.5 truncate">
            Batch {batch.batchNumber} · {batch.date}{batch.machineNumber ? ` · Machine ${batch.machineNumber}` : ""}
          </div>
        </div>
        <span className="mono-font text-xs shrink-0 text-zinc-700">+{batch.outputQty}{batch.outputUnit}</span>
        {open ? <ChevronUp size={16} className="text-zinc-400" /> : <ChevronDown size={16} className="text-zinc-400" />}
      </button>
      {open && (
        <div className="px-3.5 pb-3.5" style={{ borderTop: "1px solid #00000010" }}>
          <div className="mt-3 text-[10px] uppercase tracking-wide text-zinc-400 mb-1">Materials consumed</div>
          <div className="space-y-1">
            {(batch.materials || []).map((m, i) => (
              <div key={i} className="flex items-center justify-between text-xs">
                <span className="text-zinc-600">
                  {m.itemName}
                  {canViewCosting && m.unitCostUsed != null && (
                    <span className="text-zinc-400"> (₹{m.unitCostUsed.toFixed(2)}/{m.unit})</span>
                  )}
                </span>
                <span className="mono-font" style={{ color: "#D1453B" }}>−{fmtQty(m.qty)}{m.unit}</span>
              </div>
            ))}
            {batch.containerUsed && (
              <div className="flex items-center justify-between text-xs">
                <span className="text-zinc-600">
                  {batch.containerUsed.itemName} (container)
                  {canViewCosting && batch.containerUsed.unitCostUsed != null && (
                    <span className="text-zinc-400"> (₹{batch.containerUsed.unitCostUsed.toFixed(2)}/unit)</span>
                  )}
                </span>
                <span className="mono-font" style={{ color: "#D1453B" }}>−{batch.containerUsed.unitsUsed} unit{batch.containerUsed.unitsUsed !== 1 ? "s" : ""}</span>
              </div>
            )}
          </div>

          {isBoss && canViewCosting && !editingCosting && (batch.materials || []).length > 0 && (
            <button onClick={startEditingCosting} className="mt-2 flex items-center gap-1.5 text-xs" style={{ color: accent }}>
              <Pencil size={12} /> Correct raw material prices
            </button>
          )}

          {editingCosting && (
            <div className="mt-2 rounded-lg p-3" style={{ background: "#F3F5F4", border: "1px solid #00000012" }}>
              <div className="text-[10px] uppercase tracking-wide text-zinc-400 mb-2">Correct ₹/unit used for this batch</div>
              <div className="space-y-2">
                {(batch.materials || []).map((m) => (
                  <div key={m.itemId} className="flex items-center gap-2">
                    <span className="text-xs text-zinc-600 flex-1 truncate">{m.itemName}</span>
                    <input
                      type="number"
                      value={priceEdits[m.itemId] ?? ""}
                      onChange={(e) => setPriceEdits({ ...priceEdits, [m.itemId]: e.target.value })}
                      className={inputCls}
                      style={{ maxWidth: "6rem" }}
                      placeholder={`₹/${m.unit}`}
                    />
                  </div>
                ))}
              </div>
              <div className="flex gap-2 mt-3">
                <button onClick={saveCosting} className="flex-1 rounded-lg py-2 text-xs font-semibold" style={{ background: accent, color: "#ffffff" }}>
                  Save
                </button>
                <button onClick={() => setEditingCosting(false)} className="flex-1 rounded-lg py-2 text-xs font-medium text-zinc-500" style={{ background: "#00000008" }}>
                  Cancel
                </button>
              </div>
            </div>
          )}

          {canViewCosting && (
            <div className="mt-3 rounded-lg px-3 py-2.5" style={{ background: "#F7F8F7" }}>
              <div className="text-[10px] uppercase tracking-wide text-zinc-400 mb-1.5">Costing</div>
              <div className="space-y-1 text-xs text-zinc-600">
                <div className="flex justify-between"><span>Material cost (FIFO)</span><span className="mono-font">₹{materialCost.toFixed(2)}</span></div>
                <div className="flex justify-between">
                  <span>Labor / overhead ({batch.overheadMode === "perKg" ? `₹${batch.overheadValue ?? DEFAULT_OVERHEAD_PERCENT}/${batch.outputUnit || "kg"}` : `${batch.overheadValue ?? DEFAULT_OVERHEAD_PERCENT}%`})</span>
                  <span className="mono-font">₹{laborCost.toFixed(2)}</span>
                </div>
                <div className="flex justify-between"><span>Can / packaging</span><span className="mono-font">₹{canCost.toFixed(2)}</span></div>
                <div className="flex justify-between font-semibold text-zinc-800 pt-1" style={{ borderTop: "1px solid #00000010" }}>
                  <span>Total cost</span><span className="mono-font">₹{totalCost.toFixed(2)}</span>
                </div>
                <div className="flex justify-between font-semibold">
                  <span>Cost / {batch.outputUnit}</span><span className="mono-font">₹{costPerKg.toFixed(2)}</span>
                </div>
                <div className="flex justify-between pt-1" style={{ borderTop: "1px solid #00000010" }}>
                  <span>GST (18%)</span><span className="mono-font">₹{gstAmount.toFixed(2)}</span>
                </div>
                <div className="flex justify-between font-semibold" style={{ color: accent }}>
                  <span>Cost / {batch.outputUnit} incl. GST</span><span className="mono-font">₹{costPerKgWithGst.toFixed(2)}</span>
                </div>
              </div>
            </div>
          )}

          <BatchQcSummary batch={batch} tests={tests || []} recipes={recipes || []} />

          <div className="text-[10px] text-zinc-400 flex items-center gap-1 mt-3">
            <User size={9} /> Logged by {batch.by} · {fmtDate(batch.createdAt)}
            {batch.editedBy && ` · edited by ${batch.editedBy} · ${fmtDate(batch.editedAt)}`}
          </div>
          <div className="mt-3 flex items-center gap-4">
            {canEditProduction && (
              <button onClick={() => onEdit(batch)} className="flex items-center gap-1.5 text-xs text-zinc-500">
                <Pencil size={12} /> Edit batch
              </button>
            )}
            {isBoss && (
              <button onClick={() => onDelete(batch.id)} className="flex items-center gap-1.5 text-xs text-zinc-400">
                <Trash2 size={12} /> Remove batch (reverses stock used &amp; produced)
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function SalesForm({ accent, name, finishedGoods, batches, editingSale, onSubmit, onClose }) {
  const [customerName, setCustomerName] = useState(editingSale?.customerName || "");
  const [productId, setProductId] = useState(editingSale?.productId || "");
  const [productName, setProductName] = useState(editingSale?.productName || "");
  const [creatingProduct, setCreatingProduct] = useState(false);
  const [draftProductId, setDraftProductId] = useState("");
  const [newUnit, setNewUnit] = useState(editingSale?.unit || "kg");
  const [qty, setQty] = useState(editingSale ? String(editingSale.qty) : "");
  const [pricePerUnit, setPricePerUnit] = useState(editingSale ? String(editingSale.pricePerUnit) : "");
  const [batchNumber, setBatchNumber] = useState(editingSale?.batchNumber || "");
  const [date, setDate] = useState(editingSale?.date || todayStr());

  const selectedProduct = finishedGoods.find((p) => p.id === productId);
  // Suggests batch numbers from production of the selected product, most
  // recent first, so "which batch was this sold from" can be picked rather
  // than remembered — still free text since stock isn't lot-tracked.
  // Deduped since two production runs can share a batch number.
  const batchOptions = useMemo(() => {
    if (!selectedProduct) return [];
    const key = normName(selectedProduct.name);
    const sorted = (batches || [])
      .filter((b) => normName(b.productName) === key)
      .sort((a, b) => new Date(b.createdAt || b.date) - new Date(a.createdAt || a.date))
      .map((b) => b.batchNumber);
    return Array.from(new Set(sorted));
  }, [batches, selectedProduct]);

  const submit = () => {
    const product = creatingProduct ? null : finishedGoods.find((p) => p.id === productId);
    const resolvedName = (creatingProduct ? productName : (product && product.name) || "").trim();
    const resolvedId = creatingProduct ? (draftProductId || productId) : productId;
    if (!customerName.trim() || !resolvedName || !resolvedId || !qty || !pricePerUnit) return;
    const q = Number(qty);
    const price = Number(pricePerUnit);
    onSubmit({
      id: editingSale ? editingSale.id : uid(),
      customerName: customerName.trim(),
      productId: resolvedId,
      productName: resolvedName,
      qty: q,
      unit: creatingProduct ? newUnit : product.unit,
      pricePerUnit: price,
      totalAmount: q * price,
      batchNumber: batchNumber.trim() || null,
      date,
      by: editingSale ? editingSale.by : name,
      createdAt: editingSale ? editingSale.createdAt : new Date().toISOString(),
      ...(creatingProduct ? { createProduct: true } : {}),
    });
    onClose();
  };

  return (
    <div className="rounded-xl p-4 mb-3" style={{ background: "#F3F5F4", border: "1px solid #00000012" }}>
      <div className="flex justify-between items-center mb-3">
        <span className="text-sm font-semibold tracking-wide" style={{ color: accent }}>{editingSale ? "EDIT SALE" : "NEW SALE"}</span>
        <button onClick={onClose} aria-label="Close form"><X size={16} className="text-zinc-400" /></button>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="col-span-2"><input placeholder="Customer name" value={customerName} onChange={(e) => setCustomerName(e.target.value)} className={inputCls} /></div>
        <div className="col-span-2">
          <FinishedGoodPicker
            accent={accent}
            products={finishedGoods}
            productId={creatingProduct ? "" : productId}
            productName={productName}
            onChange={(pick) => {
              if (pick.creating) {
                const id = draftProductId || uid();
                if (!draftProductId) setDraftProductId(id);
                setCreatingProduct(true);
                setProductId(id);
                setProductName(pick.productName || "");
                setNewUnit(pick.unit || "kg");
              } else if (pick.productId) {
                setCreatingProduct(false);
                setProductId(pick.productId);
                setProductName(pick.productName || "");
              } else {
                setCreatingProduct(false);
                setProductId("");
                setProductName(pick.productName || "");
              }
            }}
          />
        </div>
        <input placeholder="Qty sold" type="number" value={qty} onChange={(e) => setQty(e.target.value)} className={inputCls} />
        <input placeholder="Price per unit (₹)" type="number" value={pricePerUnit} onChange={(e) => setPricePerUnit(e.target.value)} className={inputCls} />
        <div className="col-span-2">
          <input placeholder="Batch number sold (optional)" list="sales-batch-numbers" value={batchNumber} onChange={(e) => setBatchNumber(e.target.value)} className={inputCls} />
          <datalist id="sales-batch-numbers">
            {batchOptions.map((b) => <option key={b} value={b} />)}
          </datalist>
        </div>
        <div className="col-span-2"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} /></div>
      </div>
      <button onClick={submit} className="mt-3 w-full rounded-lg py-2 text-sm font-semibold" style={{ background: accent, color: "#ffffff" }}>
        {editingSale ? "Save changes & update stock" : "Log sale & deduct stock"}
      </button>
    </div>
  );
}

function SampleIssueForm({ accent, name, finishedGoods, batches, editingSale, onSubmit, onClose }) {
  const [recipient, setRecipient] = useState(editingSale?.customerName || "");
  const [productId, setProductId] = useState(editingSale?.productId || "");
  const [productName, setProductName] = useState(editingSale?.productName || "");
  const [creatingProduct, setCreatingProduct] = useState(false);
  const [draftProductId, setDraftProductId] = useState("");
  const [newUnit, setNewUnit] = useState(editingSale?.unit || "kg");
  const [qty, setQty] = useState(editingSale ? String(editingSale.qty) : "");
  const [batchNumber, setBatchNumber] = useState(editingSale?.batchNumber || "");
  const [date, setDate] = useState(editingSale?.date || todayStr());

  const selectedProduct = finishedGoods.find((p) => p.id === productId);
  // Deduped since two production runs can share a batch number.
  const batchOptions = useMemo(() => {
    if (!selectedProduct) return [];
    const key = normName(selectedProduct.name);
    const sorted = (batches || [])
      .filter((b) => normName(b.productName) === key)
      .sort((a, b) => new Date(b.createdAt || b.date) - new Date(a.createdAt || a.date))
      .map((b) => b.batchNumber);
    return Array.from(new Set(sorted));
  }, [batches, selectedProduct]);

  const submit = () => {
    const product = creatingProduct ? null : finishedGoods.find((p) => p.id === productId);
    const resolvedName = (creatingProduct ? productName : (product && product.name) || "").trim();
    const resolvedId = creatingProduct ? (draftProductId || productId) : productId;
    if (!recipient.trim() || !resolvedName || !resolvedId || !qty) return;
    const q = Number(qty);
    onSubmit({
      id: editingSale ? editingSale.id : uid(),
      type: "sample",
      customerName: recipient.trim(),
      productId: resolvedId,
      productName: resolvedName,
      qty: q,
      unit: creatingProduct ? newUnit : product.unit,
      pricePerUnit: 0,
      totalAmount: 0,
      batchNumber: batchNumber.trim() || null,
      date,
      by: editingSale ? editingSale.by : name,
      createdAt: editingSale ? editingSale.createdAt : new Date().toISOString(),
      ...(creatingProduct ? { createProduct: true } : {}),
    });
    onClose();
  };

  return (
    <div className="rounded-xl p-4 mb-3" style={{ background: "#F3F5F4", border: "1px solid #00000012" }}>
      <div className="flex justify-between items-center mb-3">
        <span className="text-sm font-semibold tracking-wide" style={{ color: accent }}>{editingSale ? "EDIT SAMPLE ISSUE" : "ISSUE SAMPLE"}</span>
        <button onClick={onClose} aria-label="Close form"><X size={16} className="text-zinc-400" /></button>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="col-span-2"><input placeholder="Given to (customer / purpose)" value={recipient} onChange={(e) => setRecipient(e.target.value)} className={inputCls} /></div>
        <div className="col-span-2">
          <FinishedGoodPicker
            accent={accent}
            products={finishedGoods}
            productId={creatingProduct ? "" : productId}
            productName={productName}
            onChange={(pick) => {
              if (pick.creating) {
                const id = draftProductId || uid();
                if (!draftProductId) setDraftProductId(id);
                setCreatingProduct(true);
                setProductId(id);
                setProductName(pick.productName || "");
                setNewUnit(pick.unit || "kg");
              } else if (pick.productId) {
                setCreatingProduct(false);
                setProductId(pick.productId);
                setProductName(pick.productName || "");
              } else {
                setCreatingProduct(false);
                setProductId("");
                setProductName(pick.productName || "");
              }
            }}
          />
        </div>
        <div className="col-span-2"><input placeholder="Sample qty (e.g. 0.5 for 500g, if unit is kg)" type="number" value={qty} onChange={(e) => setQty(e.target.value)} className={inputCls} /></div>
        <div className="col-span-2">
          <input placeholder="Batch number issued (optional)" list="sample-issue-batch-numbers" value={batchNumber} onChange={(e) => setBatchNumber(e.target.value)} className={inputCls} />
          <datalist id="sample-issue-batch-numbers">
            {batchOptions.map((b) => <option key={b} value={b} />)}
          </datalist>
        </div>
        <div className="col-span-2"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} /></div>
      </div>
      <button onClick={submit} className="mt-3 w-full rounded-lg py-2 text-sm font-semibold" style={{ background: accent, color: "#ffffff" }}>
        {editingSale ? "Save changes & update stock" : "Issue sample & deduct stock"}
      </button>
    </div>
  );
}

function SalesCard({ sale, accent, isBoss, canEditSales, onEdit, onDelete }) {
  const [open, setOpen] = useState(false);
  const isSample = sale.type === "sample";
  return (
    <div className="rounded-xl overflow-hidden" style={{ background: "#FFFFFF", border: "1px solid #00000014" }}>
      <button className="w-full px-3.5 py-3 flex items-center gap-3 text-left" onClick={() => setOpen(!open)}>
        {isSample ? <FlaskConical size={18} style={{ color: accent }} className="shrink-0" /> : <ShoppingCart size={18} style={{ color: accent }} className="shrink-0" />}
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-zinc-900 truncate">{sale.customerName}</div>
          <div className="text-xs text-zinc-500 mt-0.5 truncate">
            {sale.productName} · {fmtQty(sale.qty)}{sale.unit}{sale.batchNumber ? ` · Batch ${sale.batchNumber}` : ""} · {sale.date}
          </div>
        </div>
        {isSample ? (
          <span className="text-[10px] font-semibold px-2 py-1 rounded-full shrink-0" style={{ background: `${accent}18`, color: accent }}>SAMPLE</span>
        ) : (
          <span className="mono-font text-xs shrink-0 text-zinc-700">₹{sale.totalAmount.toFixed(0)}</span>
        )}
        {open ? <ChevronUp size={16} className="text-zinc-400" /> : <ChevronDown size={16} className="text-zinc-400" />}
      </button>
      {open && (
        <div className="px-3.5 pb-3.5" style={{ borderTop: "1px solid #00000010" }}>
          <div className="mt-3 space-y-1 text-xs text-zinc-600">
            {!isSample && <div className="flex justify-between"><span>Price per {sale.unit}</span><span className="mono-font">₹{sale.pricePerUnit}</span></div>}
            <div className="flex justify-between"><span>Quantity</span><span className="mono-font">{fmtQty(sale.qty)}{sale.unit}</span></div>
            {sale.batchNumber && (
              <div className="flex justify-between"><span>Batch number</span><span className="mono-font">{sale.batchNumber}</span></div>
            )}
            {!isSample && (
              <div className="flex justify-between font-semibold text-zinc-800 pt-1" style={{ borderTop: "1px solid #00000010" }}>
                <span>Total</span><span className="mono-font">₹{sale.totalAmount.toFixed(2)}</span>
              </div>
            )}
          </div>
          <div className="text-[10px] text-zinc-400 flex items-center gap-1 mt-3">
            <User size={9} /> Logged by {sale.by} · {fmtDate(sale.createdAt)}
            {sale.editedBy && ` · edited by ${sale.editedBy} · ${fmtDate(sale.editedAt)}`}
          </div>
          <div className="mt-3 flex items-center gap-4">
            {(isBoss || canEditSales) && (
              <button onClick={() => onEdit(sale)} className="flex items-center gap-1.5 text-xs text-zinc-500">
                <Pencil size={12} /> Edit
              </button>
            )}
            {isBoss && (
              <button onClick={() => onDelete(sale.id)} className="flex items-center gap-1.5 text-xs text-zinc-400">
                <Trash2 size={12} /> Remove log entry (restores stock)
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function daysUntil(dateStr) {
  if (!dateStr) return null;
  const ms = new Date(dateStr).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0);
  return Math.round(ms / 86400000);
}

// Orders logged before multi-item support only have productName/qty/unit
// directly on the order; normalize those into the same items[] shape.
function getOrderItems(order) {
  if (order.items && order.items.length > 0) return order.items;
  return [{ id: order.id, productName: order.productName, qty: order.qty, unit: order.unit }];
}

function OrderForm({ accent, name, finishedGoods, onSubmit, onClose }) {
  const [customerName, setCustomerName] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [notes, setNotes] = useState("");
  const [rows, setRows] = useState([{ id: uid(), productName: "", qty: "", unit: "kg" }]);

  const addRow = () => setRows([...rows, { id: uid(), productName: "", qty: "", unit: "kg" }]);
  const removeRow = (id) => setRows(rows.filter((r) => r.id !== id));
  const updateRow = (id, patch) => setRows(rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  const submit = () => {
    if (!customerName.trim()) return;
    const items = rows
      .filter((r) => r.productName.trim() && r.qty)
      .map((r) => ({ id: uid(), productName: r.productName.trim(), qty: Number(r.qty), unit: r.unit }));
    if (items.length === 0) return;
    onSubmit({
      id: uid(),
      customerName: customerName.trim(),
      items,
      dueDate: dueDate || null,
      notes: notes.trim(),
      status: "pending",
      by: name,
      createdAt: new Date().toISOString(),
    });
    onClose();
  };

  return (
    <div className="rounded-xl p-4 mb-3" style={{ background: "#F3F5F4", border: "1px solid #00000012" }}>
      <div className="flex justify-between items-center mb-3">
        <span className="text-sm font-semibold tracking-wide" style={{ color: accent }}>NEW ORDER</span>
        <button onClick={onClose} aria-label="Close form"><X size={16} className="text-zinc-400" /></button>
      </div>
      <div className="col-span-2"><input placeholder="Customer name" value={customerName} onChange={(e) => setCustomerName(e.target.value)} className={inputCls} /></div>

      <div className="mt-3">
        <div className="text-[10px] uppercase tracking-wide text-zinc-400 mb-1.5">Items ordered</div>
        <div className="space-y-2">
          {rows.map((row) => (
            <div key={row.id} className="flex gap-2">
              <input
                placeholder="Product name"
                value={row.productName}
                onChange={(e) => updateRow(row.id, { productName: e.target.value })}
                className={inputCls + " flex-1"}
                list="order-product-suggestions"
              />
              <input
                placeholder="Qty"
                type="number"
                value={row.qty}
                onChange={(e) => updateRow(row.id, { qty: e.target.value })}
                className={inputCls}
                style={{ maxWidth: "5.5rem" }}
              />
              <select
                value={row.unit}
                onChange={(e) => updateRow(row.id, { unit: e.target.value })}
                className={inputCls}
                style={{ maxWidth: "5.5rem" }}
              >
                {UNITS.map((u) => <option key={u}>{u}</option>)}
              </select>
              {rows.length > 1 && (
                <button onClick={() => removeRow(row.id)} aria-label="Remove item" className="shrink-0">
                  <X size={16} className="text-zinc-400" />
                </button>
              )}
            </div>
          ))}
        </div>
        <datalist id="order-product-suggestions">
          {finishedGoods.map((p) => <option key={p.id} value={p.name} />)}
        </datalist>
        <button onClick={addRow} className="mt-2 text-xs flex items-center gap-1" style={{ color: accent }}>
          <Plus size={12} /> Add item
        </button>
      </div>

      <div className="mt-3">
        <label className="text-[10px] uppercase tracking-wide text-zinc-400 mb-1 block">Needed by (optional)</label>
        <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} className={inputCls} />
      </div>
      <div className="mt-2"><textarea placeholder="Notes (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} className={inputCls + " resize-none"} /></div>

      <button onClick={submit} className="mt-3 w-full rounded-lg py-2 text-sm font-semibold" style={{ background: accent, color: "#ffffff" }}>
        Log order
      </button>
    </div>
  );
}

function OrderCard({ order, accent, isBoss, onUpdateStatus, onDelete }) {
  const [open, setOpen] = useState(false);
  const status = ORDER_STATUSES[order.status] || ORDER_STATUSES.pending;
  const dLeft = daysUntil(order.dueDate);
  const overdue = dLeft != null && dLeft < 0 && order.status !== "completed";
  const items = getOrderItems(order);
  const summary = items.map((it) => `${it.productName} ×${fmtQty(it.qty)}${it.unit}`).join(", ");

  return (
    <div className="rounded-xl overflow-hidden" style={{ background: "#FFFFFF", border: `1px solid ${overdue ? "#D1453B55" : "#00000014"}` }}>
      <button className="w-full px-3.5 py-3 flex items-center gap-3 text-left" onClick={() => setOpen(!open)}>
        <ClipboardList size={18} style={{ color: accent }} className="shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-zinc-900 truncate">{order.customerName}</div>
          <div className="text-xs text-zinc-500 mt-0.5 truncate">
            {summary}{order.dueDate ? ` · due ${order.dueDate}` : ""}
          </div>
        </div>
        <span
          className="text-[10px] font-semibold px-2 py-1 rounded-full shrink-0"
          style={{ background: `${status.color}18`, color: status.color }}
        >
          {status.label}
        </span>
        {open ? <ChevronUp size={16} className="text-zinc-400" /> : <ChevronDown size={16} className="text-zinc-400" />}
      </button>
      {open && (
        <div className="px-3.5 pb-3.5" style={{ borderTop: "1px solid #00000010" }}>
          {overdue && (
            <div className="flex items-center gap-1.5 mt-3 mb-1 text-[11px]" style={{ color: "#D1453B" }}>
              <AlertTriangle size={11} /> {Math.abs(dLeft)} day{Math.abs(dLeft) !== 1 ? "s" : ""} overdue
            </div>
          )}
          {!overdue && dLeft != null && order.status !== "completed" && (
            <div className="flex items-center gap-1.5 mt-3 mb-1 text-[11px] text-zinc-500">
              <CalendarClock size={11} /> {dLeft === 0 ? "Due today" : `Due in ${dLeft} day${dLeft !== 1 ? "s" : ""}`}
            </div>
          )}

          <div className="mt-2 text-[10px] uppercase tracking-wide text-zinc-400 mb-1">Items ordered</div>
          <div className="space-y-1">
            {items.map((it, i) => (
              <div key={it.id || i} className="flex items-center justify-between text-xs text-zinc-600">
                <span>{it.productName}</span>
                <span className="mono-font">{fmtQty(it.qty)}{it.unit}</span>
              </div>
            ))}
          </div>

          {order.notes && (
            <div className="mt-2 rounded-lg px-3 py-2 text-xs text-zinc-600" style={{ background: "#F7F8F7" }}>
              {order.notes}
            </div>
          )}
          <div className="text-[10px] text-zinc-400 flex items-center gap-1 mt-3">
            <User size={9} /> Logged by {order.by} · {fmtDate(order.createdAt)}
          </div>

          {onUpdateStatus && (
            <div className="flex gap-2 mt-3">
              {Object.entries(ORDER_STATUSES).map(([key, s]) => (
                <button
                  key={key}
                  onClick={() => onUpdateStatus(order.id, key)}
                  className="flex-1 rounded-lg py-2 text-xs font-medium"
                  style={{
                    background: order.status === key ? `${s.color}2a` : `${s.color}15`,
                    color: s.color,
                  }}
                >
                  {s.label}
                </button>
              ))}
            </div>
          )}

          {isBoss && (
            <button onClick={() => onDelete(order.id)} className="mt-3 flex items-center gap-1.5 text-xs text-zinc-400">
              <Trash2 size={12} /> Remove order
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// A spec bound or result can be a number (for range comparisons) or free
// text (for qualitative tests like Appearance, compared as an exact match).
function parseSpecValue(raw) {
  const trimmed = (raw ?? "").toString().trim();
  if (trimmed === "") return { value: null, isNumeric: false, isEmpty: true };
  const num = Number(trimmed);
  const isNumeric = !isNaN(num) && isFinite(num);
  return { value: isNumeric ? num : trimmed, isNumeric, isEmpty: false };
}

function LabForm({ accent, name, editingTest, batches, recipes, finishedGoods, onSubmit, onClose, hideClose }) {
  const [testingNumber, setTestingNumber] = useState(editingTest?.testingNumber || "");
  const [batchNumber, setBatchNumber] = useState(editingTest?.batchNumber || "");
  const [batchId, setBatchId] = useState(editingTest?.batchId || "");
  const [productId, setProductId] = useState(editingTest?.productId || "");
  const [productName, setProductName] = useState(editingTest?.productName || "");
  const [date, setDate] = useState(editingTest?.date || todayStr());
  const [params, setParams] = useState(
    editingTest && editingTest.parameters.length > 0
      ? editingTest.parameters.map((p) => ({
          id: p.id,
          name: p.name,
          testMethod: p.testMethod || "",
          result: String(p.result),
          unit: p.unit || "",
          specMin: p.specMin != null ? String(p.specMin) : "",
          specMax: p.specMax != null ? String(p.specMax) : "",
          override: p.override || "auto",
        }))
      : [{ id: uid(), name: "", testMethod: "", result: "", unit: "", specMin: "", specMax: "", override: "auto" }]
  );

  const addParam = () => setParams([...params, { id: uid(), name: "", testMethod: "", result: "", unit: "", specMin: "", specMax: "", override: "auto" }]);
  const removeParam = (id) => setParams(params.filter((p) => p.id !== id));
  const updateParam = (id, patch) => setParams(params.map((p) => (p.id === id ? { ...p, ...patch } : p)));

  const submit = () => {
    if (!testingNumber.trim() || !productName.trim()) return;
    const finalParams = params
      .filter((p) => p.name.trim() && p.result.trim() !== "")
      .map((p) => {
        const result = parseSpecValue(p.result);
        const min = parseSpecValue(p.specMin);
        const max = parseSpecValue(p.specMax);
        const hasSpec = !min.isEmpty || !max.isEmpty;

        let autoPass = null;
        if (hasSpec) {
          if (result.isNumeric && (min.isEmpty || min.isNumeric) && (max.isEmpty || max.isNumeric)) {
            // Numeric range comparison.
            autoPass = (min.isEmpty || result.value >= min.value) && (max.isEmpty || result.value <= max.value);
          } else {
            // Qualitative comparison — spec min (or max, if min is blank) is
            // treated as the expected value and matched exactly. Text specs
            // are inherently a judgment call (e.g. Appearance), so this is a
            // starting point — the override below is what actually decides it.
            const expected = !min.isEmpty ? min.value : max.value;
            autoPass = String(result.value).trim().toLowerCase() === String(expected).trim().toLowerCase();
          }
        }
        // A manual override (set by whoever actually looked at/tested the
        // sample) always wins over the auto-comparison.
        const pass = p.override === "pass" ? true : p.override === "fail" ? false : autoPass;

        return {
          id: p.id,
          name: p.name.trim(),
          testMethod: p.testMethod.trim(),
          result: result.value,
          unit: p.unit.trim(),
          specMin: min.isEmpty ? null : min.value,
          specMax: max.isEmpty ? null : max.value,
          override: p.override !== "auto" ? p.override : null,
          pass,
        };
      });
    if (finalParams.length === 0) return;
    const specced = finalParams.filter((p) => p.pass !== null);
    const overallPass = specced.length === 0 ? null : specced.every((p) => p.pass);

    onSubmit({
      id: editingTest ? editingTest.id : uid(),
      testingNumber: testingNumber.trim(),
      batchNumber: batchNumber.trim(),
      ...(batchId ? { batchId } : {}),
      ...(linkedProductId ? { productId: linkedProductId } : {}),
      productName: productName.trim(),
      date,
      parameters: finalParams,
      overallPass,
      by: editingTest ? editingTest.by : name,
      createdAt: editingTest ? editingTest.createdAt : new Date().toISOString(),
    });
    onClose();
  };

  const matchedProduct = (finishedGoods || []).find((item) => productId ? item.id === productId : normName(item.name) === normName(productName));
  const linkedProductId = productId || matchedProduct?.id || "";
  const recentLabBatches = recentBatchesForProduct(batches, linkedProductId, productName);
  const recipeForLab = recipeChoices(recipes, linkedProductId, productName)
    .slice()
    .sort((a, b) => (b.version || 1) - (a.version || 1))[0] || null;
  const liveFlags = recipeForLab
    ? flagQcAgainstRecipe({ parameters: params.map((p) => ({ name: p.name, result: p.result })) }, recipeForLab)
    : [];

  const fillFromRecipe = () => {
    if (!recipeForLab) return;
    setParams((recipeForLab.qcSpecs || []).map((spec) => ({
      id: uid(),
      name: spec.name || "",
      testMethod: spec.method || "",
      result: "",
      unit: spec.unit || "",
      specMin: spec.specMin != null ? String(spec.specMin) : "",
      specMax: spec.specMax != null ? String(spec.specMax) : "",
      override: "auto",
    })));
  };

  return (
    <div className="rounded-xl p-4 mb-3" style={{ background: "#F3F5F4", border: "1px solid #00000012" }}>
      <div className="flex justify-between items-center mb-3">
        <span className="text-sm font-semibold tracking-wide" style={{ color: accent }}>{editingTest ? "EDIT LAB TEST" : "NEW LAB TEST"}</span>
        {!hideClose && <button onClick={onClose} aria-label="Close form"><X size={16} className="text-zinc-400" /></button>}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <input placeholder="Testing number" value={testingNumber} onChange={(e) => setTestingNumber(e.target.value)} className={inputCls} />
        <div className="col-span-2">
          <input
            placeholder="Product / sample name"
            value={productName}
            onChange={(e) => {
              const value = e.target.value;
              setProductName(value);
              const match = (finishedGoods || []).find((item) => normName(item.name) === normName(value));
              setProductId(match ? match.id : "");
              setBatchId("");
            }}
            list="lab-product-names"
            className={inputCls}
          />
          <datalist id="lab-product-names">
            {(finishedGoods || []).filter((item) => !item.merged).map((item) => <option key={item.id} value={item.name} />)}
          </datalist>
        </div>
        <div className="col-span-2">
          <select
            value={batchId}
            onChange={(e) => {
              const next = (recentLabBatches || []).find((batch) => batch.id === e.target.value);
              setBatchId(e.target.value);
              if (next) {
                setBatchNumber(next.batchNumber || "");
                if (!productId && next.productId) setProductId(next.productId);
                if (next.productName) setProductName(next.productName);
              }
            }}
            className={inputCls}
          >
            <option value="">{productName.trim() ? "Link a recent batch…" : "Enter a product to see its batches"}</option>
            {(recentLabBatches || []).map((batch) => (
              <option key={batch.id} value={batch.id}>
                Batch {batch.batchNumber} · {batch.date} · {fmtQty(batch.outputQty)}{batch.outputUnit}
              </option>
            ))}
          </select>
          {!batchId && (
            <input placeholder="Batch number, if it is not in the list" value={batchNumber} onChange={(e) => setBatchNumber(e.target.value)} className={inputCls + " mt-1.5"} />
          )}
        </div>
        <div className="col-span-2"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} /></div>
      </div>

      <div className="mt-3">
        <div className="flex items-center justify-between mb-1.5">
          <div className="text-[10px] uppercase tracking-wide text-zinc-400">Test parameters</div>
          {recipeForLab && (
            <button onClick={fillFromRecipe} className="text-[11px]" style={{ color: accent }}>
              Fill spec from {recipeForLab.code || recipeForLab.name} v{recipeForLab.version || 1}
            </button>
          )}
        </div>
        <p className="text-[10px] text-zinc-400 mb-1.5">Spec min/max are optional and can be numbers or text (e.g. an expected Appearance) — leave both blank to just log a result, with no pass/fail forced on it.</p>
        <div className="space-y-2">
          {params.map((p) => (
            <div key={p.id} className="rounded-lg p-2" style={{ background: "#FFFFFF", border: "1px solid #00000012" }}>
              <div className="flex gap-2 mb-1.5">
                <input placeholder="Test name (e.g. Viscosity)" value={p.name} onChange={(e) => updateParam(p.id, { name: e.target.value })} className={inputCls + " flex-1"} />
                {params.length > 1 && (
                  <button onClick={() => removeParam(p.id)} aria-label="Remove parameter" className="shrink-0">
                    <X size={16} className="text-zinc-400" />
                  </button>
                )}
              </div>
              <div className="mb-1.5">
                <input placeholder="Test method (e.g. ASTM D445, optional)" value={p.testMethod} onChange={(e) => updateParam(p.id, { testMethod: e.target.value })} className={inputCls} />
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <input placeholder="Result (number or text, e.g. Clear liquid)" value={p.result} onChange={(e) => updateParam(p.id, { result: e.target.value })} className={inputCls} />
                <input placeholder="Unit (e.g. cP)" value={p.unit} onChange={(e) => updateParam(p.id, { unit: e.target.value })} className={inputCls} />
                <input placeholder="Spec min (or expected value)" value={p.specMin} onChange={(e) => updateParam(p.id, { specMin: e.target.value })} className={inputCls} />
                <input placeholder="Spec max (optional)" value={p.specMax} onChange={(e) => updateParam(p.id, { specMax: e.target.value })} className={inputCls} />
              </div>
              <div className="flex items-center gap-1.5 mt-1.5">
                <span className="text-[10px] uppercase tracking-wide text-zinc-400">Result</span>
                {[
                  { key: "auto", label: "Auto" },
                  { key: "pass", label: "Pass" },
                  { key: "fail", label: "Fail" },
                ].map((o) => (
                  <button
                    key={o.key}
                    onClick={() => updateParam(p.id, { override: o.key })}
                    className="px-2.5 py-1 rounded-full text-[10px] font-semibold"
                    style={{
                      background: p.override === o.key ? accent : "#00000008",
                      color: p.override === o.key ? "#ffffff" : "#6B7280",
                    }}
                  >
                    {o.label}
                  </button>
                ))}
                {p.override !== "auto" && (
                  <span className="text-[10px] text-zinc-400">— overrides the spec comparison</span>
                )}
                {liveFlags[params.indexOf(p)]?.recipeOutOfSpec === true && (
                  <span className="text-[10px] font-semibold" style={{ color: "#D1453B" }}>Out of recipe spec</span>
                )}
              </div>
            </div>
          ))}
        </div>
        <button onClick={addParam} className="mt-2 text-xs flex items-center gap-1" style={{ color: accent }}>
          <Plus size={12} /> Add test parameter
        </button>
      </div>

      <button onClick={submit} className="mt-4 w-full rounded-lg py-2 text-sm font-semibold" style={{ background: accent, color: "#ffffff" }}>
        {editingTest ? "Save changes" : "Log test result"}
      </button>
    </div>
  );
}

function LabCard({ test, accent, brandLabel, isBoss, onDelete, onEdit }) {
  const [open, setOpen] = useState(false);
  const [reportOptionsOpen, setReportOptionsOpen] = useState(false);
  const [customerName, setCustomerName] = useState("");
  const [totalQty, setTotalQty] = useState("");
  const generateReport = () => {
    const win = window.open("", "_blank");
    if (!win) return;
    win.document.write(buildLabReportHTML(test, brandLabel, {
      customerName: customerName.trim(),
      totalQty: totalQty.trim(),
    }));
    win.document.close();
  };
  const overallColor = test.overallPass === true ? "#2E9E5B" : test.overallPass === false ? "#D1453B" : "#8A8F98";
  const overallLabel = test.overallPass === true ? "PASS" : test.overallPass === false ? "FAIL" : "LOGGED";

  return (
    <div className="rounded-xl overflow-hidden" style={{ background: "#FFFFFF", border: `1px solid ${test.overallPass === false ? "#D1453B55" : "#00000014"}` }}>
      <button className="w-full px-3.5 py-3 flex items-center gap-3 text-left" onClick={() => setOpen(!open)}>
        <FlaskConical size={18} style={{ color: accent }} className="shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-zinc-900 truncate">{test.productName}</div>
          <div className="text-xs text-zinc-500 mt-0.5 truncate">
            Test #{test.testingNumber}{test.batchNumber ? ` · Batch ${test.batchNumber}` : ""} · {test.date}
          </div>
        </div>
        <span
          className="text-[10px] font-semibold px-2 py-1 rounded-full shrink-0 flex items-center gap-1"
          style={{ background: `${overallColor}18`, color: overallColor }}
        >
          {test.overallPass === true ? <CheckCircle2 size={11} /> : test.overallPass === false ? <XCircle size={11} /> : <MinusCircle size={11} />}
          {overallLabel}
        </span>
        {open ? <ChevronUp size={16} className="text-zinc-400" /> : <ChevronDown size={16} className="text-zinc-400" />}
      </button>
      {open && (
        <div className="px-3.5 pb-3.5" style={{ borderTop: "1px solid #00000010" }}>
          <div className="mt-3 text-[10px] uppercase tracking-wide text-zinc-400 mb-1.5">Parameters</div>
          <div className="space-y-1.5">
            {test.parameters.map((p) => {
              const pColor = p.pass === true ? "#2E9E5B" : p.pass === false ? "#D1453B" : "#8A8F98";
              return (
                <div key={p.id} className="flex items-center justify-between text-xs">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {p.pass === true ? <CheckCircle2 size={12} style={{ color: pColor }} className="shrink-0" /> : p.pass === false ? <XCircle size={12} style={{ color: pColor }} className="shrink-0" /> : <MinusCircle size={12} style={{ color: pColor }} className="shrink-0" />}
                    <div className="min-w-0">
                      <div className="text-zinc-700 truncate">{p.name}</div>
                      {p.testMethod && <div className="text-[10px] text-zinc-400 truncate">{p.testMethod}</div>}
                    </div>
                  </div>
                  <div className="text-right shrink-0 ml-2">
                    <span className="mono-font font-semibold" style={{ color: pColor }}>{p.result}{typeof p.result === "number" ? p.unit : ""}</span>
                    {p.specMin != null && p.specMax != null ? (
                      <span className="text-zinc-400 ml-1">(spec {p.specMin}–{p.specMax})</span>
                    ) : p.specMin != null || p.specMax != null ? (
                      <span className="text-zinc-400 ml-1">(expected {p.specMin != null ? p.specMin : p.specMax})</span>
                    ) : (
                      <span className="text-zinc-400 ml-1">(no spec)</span>
                    )}
                    {p.override && (
                      <span className="ml-1" style={{ color: pColor }}>· manual</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="text-[10px] text-zinc-400 flex items-center gap-1 mt-3">
            <User size={9} /> Logged by {test.by} · {fmtDate(test.createdAt)}
            {test.editedBy && ` · edited by ${test.editedBy} · ${fmtDate(test.editedAt)}`}
          </div>
          <div className="mt-3 flex items-center gap-4">
            <button onClick={() => setReportOptionsOpen(!reportOptionsOpen)} className="flex items-center gap-1.5 text-xs" style={{ color: accent }}>
              <Download size={12} /> Download report
            </button>
            {isBoss && (
              <button onClick={() => onEdit(test)} className="flex items-center gap-1.5 text-xs text-zinc-500">
                <Pencil size={12} /> Edit test
              </button>
            )}
            {isBoss && (
              <button onClick={() => onDelete(test.id)} className="flex items-center gap-1.5 text-xs text-zinc-400">
                <Trash2 size={12} /> Remove test record
              </button>
            )}
          </div>
          {reportOptionsOpen && (
            <div className="mt-3 p-2.5 rounded-lg space-y-2" style={{ background: "#F7F8F9" }}>
              <div className="text-[10px] uppercase tracking-wide text-zinc-400">Certificate details (not saved)</div>
              <input
                placeholder="Customer name (optional)"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg text-xs border border-zinc-200 bg-white"
              />
              <input
                placeholder="Total quantity (optional)"
                value={totalQty}
                onChange={(e) => setTotalQty(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg text-xs border border-zinc-200 bg-white"
              />
              <button
                onClick={generateReport}
                className="w-full py-1.5 rounded-lg text-xs font-medium text-white"
                style={{ background: accent }}
              >
                Generate PDF
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function SampleForm({ accent, name, editingSample, onSubmit, onClose }) {
  const [source, setSource] = useState(editingSample?.source || "");
  const [description, setDescription] = useState(editingSample?.description || "");
  const [qty, setQty] = useState(editingSample ? String(editingSample.qtyReceived) : "");
  const [unit, setUnit] = useState(editingSample?.unit || "g");
  const [dateReceived, setDateReceived] = useState(editingSample?.dateReceived || todayStr());
  const [notes, setNotes] = useState(editingSample?.notes || "");

  const submit = () => {
    if (!source.trim() || !description.trim() || !qty) return;
    const q = Number(qty);
    onSubmit({
      id: editingSample ? editingSample.id : uid(),
      source: source.trim(),
      description: description.trim(),
      qtyReceived: q,
      unit,
      dateReceived,
      notes: notes.trim(),
      status: editingSample ? editingSample.status : "received",
      history: editingSample ? editingSample.history : [],
      by: editingSample ? editingSample.by : name,
      createdAt: editingSample ? editingSample.createdAt : new Date().toISOString(),
    });
    onClose();
  };

  return (
    <div className="rounded-xl p-4 mb-3" style={{ background: "#F3F5F4", border: "1px solid #00000012" }}>
      <div className="flex justify-between items-center mb-3">
        <span className="text-sm font-semibold tracking-wide" style={{ color: accent }}>{editingSample ? "EDIT SAMPLE RECEIVED" : "NEW SAMPLE RECEIVED"}</span>
        <button onClick={onClose} aria-label="Close form"><X size={16} className="text-zinc-400" /></button>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="col-span-2"><input placeholder="Received from (customer / supplier)" value={source} onChange={(e) => setSource(e.target.value)} className={inputCls} /></div>
        <div className="col-span-2"><input placeholder="Sample description (e.g. Antitack they're currently using)" value={description} onChange={(e) => setDescription(e.target.value)} className={inputCls} /></div>
        <input placeholder="Qty received" type="number" value={qty} onChange={(e) => setQty(e.target.value)} className={inputCls} />
        <select value={unit} onChange={(e) => setUnit(e.target.value)} className={inputCls}>
          {UNITS.map((u) => <option key={u}>{u}</option>)}
        </select>
        <div className="col-span-2"><input type="date" value={dateReceived} onChange={(e) => setDateReceived(e.target.value)} className={inputCls} /></div>
        <div className="col-span-2"><textarea placeholder="Notes (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} className={inputCls + " resize-none"} /></div>
        {editingSample && (
          <p className="col-span-2 text-[10px] text-zinc-400">
            Currently {fmtQty(editingSample.qtyRemaining != null ? editingSample.qtyRemaining : editingSample.qtyReceived)}{editingSample.unit} remaining — changing qty received adjusts what's remaining by the same amount; usage history stays as logged.
          </p>
        )}
      </div>
      <button onClick={submit} className="mt-3 w-full rounded-lg py-2 text-sm font-semibold" style={{ background: accent, color: "#ffffff" }}>
        {editingSample ? "Save changes" : "Log sample"}
      </button>
    </div>
  );
}

function SampleCard({ sample, accent, isBoss, onUpdateStatus, onLogUsage, onEdit, onDelete }) {
  const [open, setOpen] = useState(false);
  const [useQty, setUseQty] = useState("");
  const [useNote, setUseNote] = useState("");
  const [useType, setUseType] = useState("used");
  const status = SAMPLE_STATUSES[sample.status] || SAMPLE_STATUSES.received;
  const remaining = sample.qtyRemaining != null ? sample.qtyRemaining : sample.qtyReceived;

  const logUsage = () => {
    const q = Number(useQty);
    if (!q || q <= 0) return;
    onLogUsage(sample.id, Math.min(q, remaining), useNote.trim(), useType);
    setUseQty("");
    setUseNote("");
    setUseType("used");
  };

  return (
    <div className="rounded-xl overflow-hidden" style={{ background: "#FFFFFF", border: "1px solid #00000014" }}>
      <button className="w-full px-3.5 py-3 flex items-center gap-3 text-left" onClick={() => setOpen(!open)}>
        <Inbox size={18} style={{ color: accent }} className="shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-zinc-900 truncate">{sample.source}</div>
          <div className="text-xs text-zinc-500 mt-0.5 truncate">
            {sample.description} · {sample.dateReceived}
          </div>
        </div>
        <span className="mono-font text-xs shrink-0 text-zinc-700">{remaining}/{sample.qtyReceived}{sample.unit}</span>
        <span
          className="text-[10px] font-semibold px-2 py-1 rounded-full shrink-0"
          style={{ background: `${status.color}18`, color: status.color }}
        >
          {status.label}
        </span>
        {open ? <ChevronUp size={16} className="text-zinc-400" /> : <ChevronDown size={16} className="text-zinc-400" />}
      </button>
      {open && (
        <div className="px-3.5 pb-3.5" style={{ borderTop: "1px solid #00000010" }}>
          {sample.notes && (
            <div className="mt-3 rounded-lg px-3 py-2 text-xs text-zinc-600" style={{ background: "#F7F8F7" }}>
              {sample.notes}
            </div>
          )}

          <div className="mt-3 text-[10px] uppercase tracking-wide text-zinc-400 mb-1">
            Remaining: {remaining}{sample.unit} of {sample.qtyReceived}{sample.unit} received
          </div>
          {remaining > 0 && (
            <div className="mt-1">
              <div className="flex gap-1.5 mb-1.5">
                {[{ key: "used", label: "Used" }, { key: "issued", label: "Issued to someone" }].map((o) => (
                  <button
                    key={o.key}
                    onClick={() => setUseType(o.key)}
                    className="px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors"
                    style={{
                      background: useType === o.key ? accent : "transparent",
                      color: useType === o.key ? "#ffffff" : "#8A8F98",
                      border: useType === o.key ? "none" : "1px solid #00000014",
                    }}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
              <div className="flex gap-2">
                <input
                  placeholder={`Qty, ${sample.unit}`}
                  type="number"
                  value={useQty}
                  onChange={(e) => setUseQty(e.target.value)}
                  className={inputCls}
                  style={{ maxWidth: "7rem" }}
                />
                <input
                  placeholder={useType === "issued" ? "Given to (name)" : "For (e.g. test #123)"}
                  value={useNote}
                  onChange={(e) => setUseNote(e.target.value)}
                  className={inputCls + " flex-1"}
                />
                <button onClick={logUsage} className="px-3 rounded-lg text-xs font-semibold shrink-0" style={{ background: accent, color: "#ffffff" }}>
                  {useType === "issued" ? "Log issue" : "Log use"}
                </button>
              </div>
            </div>
          )}

          {sample.history && sample.history.length > 0 && (
            <div className="mt-3">
              <div className="text-[10px] uppercase tracking-wide text-zinc-400 mb-1">Usage history</div>
              {sample.history.map((h) => (
                <div key={h.id} className="flex items-center justify-between text-xs py-1">
                  <span className="text-zinc-600 truncate">
                    {h.type === "issued" ? `Issued to ${h.note || "someone"}` : h.note || "Used"}
                  </span>
                  <span className="mono-font shrink-0 ml-2" style={{ color: "#D1453B" }}>−{fmtQty(h.qty)}{sample.unit}</span>
                </div>
              ))}
            </div>
          )}

          <div className="text-[10px] text-zinc-400 flex items-center gap-1 mt-3">
            <User size={9} /> Logged by {sample.by} · {fmtDate(sample.createdAt)}
          </div>

          <div className="flex gap-2 mt-3">
            {Object.entries(SAMPLE_STATUSES).map(([key, s]) => (
              <button
                key={key}
                onClick={() => onUpdateStatus(sample.id, key)}
                className="flex-1 rounded-lg py-2 text-xs font-medium"
                style={{
                  background: sample.status === key ? `${s.color}2a` : `${s.color}15`,
                  color: s.color,
                }}
              >
                {s.label}
              </button>
            ))}
          </div>

          <div className="mt-3 flex items-center gap-4">
            {isBoss && (
              <button onClick={() => onEdit(sample)} className="flex items-center gap-1.5 text-xs text-zinc-500">
                <Pencil size={12} /> Edit
              </button>
            )}
            {isBoss && (
              <button onClick={() => onDelete(sample.id)} className="flex items-center gap-1.5 text-xs text-zinc-400">
                <Trash2 size={12} /> Remove sample record
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// Groups a { name: value } map into the top N entries plus a bucketed
// "Other" slice, for pie/bar charts that shouldn't grow unbounded with SKUs.
function topNWithOther(map, limit = 6) {
  const entries = Object.entries(map).sort((a, b) => b[1] - a[1]);
  const top = entries.slice(0, limit).map(([name, value]) => ({ name, value }));
  const otherSum = entries.slice(limit).reduce((s, [, v]) => s + v, 0);
  if (otherSum > 0) top.push({ name: "Other", value: otherSum });
  return top;
}

function Dashboard({ meta, items, batches, sales, canViewCosting }) {
  const [profitView, setProfitView] = useState("revenue"); // revenue | profit
  const lowStockItems = items.filter((i) => i.qty <= i.threshold && !(i.category === "Finished good" && round2(i.qty) === 0));
  const rawCount = items.filter((i) => i.category === "Raw material").length;
  const packCount = items.filter((i) => i.category === "Packaging").length;
  const fgCount = items.filter((i) => i.category === "Finished good").length;

  const totalOutput = batches.reduce((s, b) => s + (b.outputQty || 0), 0);
  const totalProdCost = batches.reduce((s, b) => s + (b.costing?.totalCost || 0), 0);

  const totalRevenue = sales.reduce((s, x) => s + (x.totalAmount || 0), 0);
  const totalUnitsSold = sales.reduce((s, x) => s + (x.qty || 0), 0);
  // Group by normalized name so name-typo variants ("Antitack AT-30" vs
  // "Antitack  AT-30") don't split into separate chart entries, while
  // still showing a clean display label (the first-seen spelling).
  const productLabelByKey = {};
  const labelFor = (key, raw) => (productLabelByKey[key] = productLabelByKey[key] || (raw || "").trim());
  const withLabels = (chart) => chart.map((e) => ({ ...e, name: productLabelByKey[e.name] || e.name }));

  const revenueByProduct = {};
  sales.forEach((x) => {
    const key = normName(x.productName);
    labelFor(key, x.productName);
    revenueByProduct[key] = (revenueByProduct[key] || 0) + x.totalAmount;
  });
  const topProductsChart = withLabels(topNWithOther(revenueByProduct));

  // Blended cost/kg per product, from all logged production batches for
  // that product — used to estimate profit on each sale of it.
  const costTotalsByProduct = {};
  batches.forEach((b) => {
    if (!b.productName) return;
    const key = normName(b.productName);
    if (!costTotalsByProduct[key]) costTotalsByProduct[key] = { cost: 0, qty: 0 };
    costTotalsByProduct[key].cost += b.costing?.totalCost || 0;
    costTotalsByProduct[key].qty += b.outputQty || 0;
  });
  const costPerKgByProduct = {};
  Object.entries(costTotalsByProduct).forEach(([key, v]) => {
    if (v.qty > 0) costPerKgByProduct[key] = v.cost / v.qty;
  });

  let totalCost = 0;
  let costDataMissing = false;
  const profitByProduct = {};
  sales.forEach((x) => {
    const key = normName(x.productName);
    const costPerKg = costPerKgByProduct[key];
    if (costPerKg == null) costDataMissing = true;
    const cost = (costPerKg || 0) * x.qty;
    totalCost += cost;
    profitByProduct[key] = (profitByProduct[key] || 0) + (x.totalAmount - cost);
  });
  const totalProfit = totalRevenue - totalCost;
  const margin = totalRevenue > 0 ? (totalProfit / totalRevenue) * 100 : 0;
  const profitProductChart = withLabels(topNWithOther(profitByProduct));
  const activeChart = profitView === "revenue" ? topProductsChart : profitProductChart;
  const activeLabel = profitView === "revenue" ? "Revenue" : "Profit";

  const outputByDate = {};
  batches.forEach((b) => {
    outputByDate[b.date] = (outputByDate[b.date] || 0) + (b.outputQty || 0);
  });
  const productionChart = Object.entries(outputByDate)
    .map(([date, output]) => ({ date, output }))
    .sort((a, b) => new Date(a.date) - new Date(b.date));

  const revenueByDate = {};
  sales.forEach((s) => {
    revenueByDate[s.date] = (revenueByDate[s.date] || 0) + (s.totalAmount || 0);
  });
  const salesChart = Object.entries(revenueByDate)
    .map(([date, revenue]) => ({ date, revenue }))
    .sort((a, b) => new Date(a.date) - new Date(b.date));

  const cardStyle = { background: "#FFFFFF", border: "1px solid #00000014" };
  const shortDate = (d) => {
    const dt = new Date(d);
    return dt.toLocaleDateString(undefined, { day: "numeric", month: "short" });
  };

  return (
    <div className="space-y-3">
      <div className="rounded-xl p-4" style={cardStyle}>
        <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wide text-zinc-400 mb-2">
          <Package size={12} /> Stock overview
        </div>
        <div className="grid grid-cols-3 gap-2 text-center">
          <div>
            <div className="text-lg font-bold text-zinc-900">{rawCount}</div>
            <div className="text-[10px] text-zinc-500">Raw materials</div>
          </div>
          <div>
            <div className="text-lg font-bold text-zinc-900">{packCount}</div>
            <div className="text-[10px] text-zinc-500">Packaging</div>
          </div>
          <div>
            <div className="text-lg font-bold text-zinc-900">{fgCount}</div>
            <div className="text-[10px] text-zinc-500">Finished goods</div>
          </div>
        </div>
        {lowStockItems.length > 0 && (
          <div className="mt-3 pt-3" style={{ borderTop: "1px solid #00000010" }}>
            <div className="flex items-center gap-1.5 text-xs mb-1.5" style={{ color: "#D1453B" }}>
              <AlertTriangle size={12} /> {lowStockItems.length} item{lowStockItems.length > 1 ? "s" : ""} at or below reorder point
            </div>
            {lowStockItems.slice(0, 4).map((i) => (
              <div key={i.id} className="flex justify-between text-xs text-zinc-600 py-0.5">
                <span>{i.name}</span>
                <span className="mono-font" style={{ color: "#D1453B" }}>{fmtQty(i.qty)}{i.unit}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="rounded-xl p-4" style={cardStyle}>
        <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wide text-zinc-400 mb-2">
          <Factory size={12} /> Production
        </div>
        <div className="grid grid-cols-2 gap-2 text-center mb-2">
          <div>
            <div className="text-lg font-bold text-zinc-900">{batches.length}</div>
            <div className="text-[10px] text-zinc-500">Batches logged</div>
          </div>
          <div>
            <div className="text-lg font-bold text-zinc-900">{totalOutput.toFixed(0)}</div>
            <div className="text-[10px] text-zinc-500">Total output (kg)</div>
          </div>
        </div>
        {canViewCosting && (
          <div className="pb-2 text-center">
            <div className="text-sm font-semibold" style={{ color: meta.accent }}>₹{totalProdCost.toFixed(2)}</div>
            <div className="text-[10px] text-zinc-500">Total production cost</div>
          </div>
        )}
        {productionChart.length > 0 ? (
          <div style={{ width: "100%", height: 160 }}>
            <ResponsiveContainer>
              <BarChart data={productionChart} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#00000010" vertical={false} />
                <XAxis dataKey="date" tickFormatter={shortDate} tick={{ fontSize: 10, fill: "#9CA3AF" }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 10, fill: "#9CA3AF" }} axisLine={false} tickLine={false} width={32} />
                <Tooltip
                  labelFormatter={shortDate}
                  formatter={(v) => [`${v} kg`, "Output"]}
                  contentStyle={{ fontSize: 12, borderRadius: 8, border: "1px solid #00000014" }}
                />
                <Bar dataKey="output" fill={meta.accent} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <p className="text-xs text-zinc-400 text-center py-4">No production data yet to chart.</p>
        )}
      </div>

      <div className="rounded-xl p-4" style={cardStyle}>
        <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wide text-zinc-400 mb-2">
          <TrendingUp size={12} /> Sales
        </div>
        <div className="grid grid-cols-2 gap-2 text-center mb-2">
          <div>
            <div className="text-lg font-bold text-zinc-900">{totalUnitsSold.toFixed(0)}</div>
            <div className="text-[10px] text-zinc-500">Units sold</div>
          </div>
          <div>
            <div className="text-lg font-bold" style={{ color: meta.accent }}>₹{totalRevenue.toFixed(0)}</div>
            <div className="text-[10px] text-zinc-500">Total revenue</div>
          </div>
        </div>
        {salesChart.length > 0 ? (
          <div style={{ width: "100%", height: 160 }}>
            <ResponsiveContainer>
              <LineChart data={salesChart} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#00000010" vertical={false} />
                <XAxis dataKey="date" tickFormatter={shortDate} tick={{ fontSize: 10, fill: "#9CA3AF" }} axisLine={false} tickLine={false} />
                <YAxis tickFormatter={compactINR} tick={{ fontSize: 10, fill: "#9CA3AF" }} axisLine={false} tickLine={false} width={44} />
                <Tooltip
                  labelFormatter={shortDate}
                  formatter={(v) => [`₹${v.toFixed(0)}`, "Revenue"]}
                  contentStyle={{ fontSize: 12, borderRadius: 8, border: "1px solid #00000014" }}
                />
                <Line type="monotone" dataKey="revenue" stroke={meta.accent} strokeWidth={2} dot={{ r: 3 }} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <p className="text-xs text-zinc-400 text-center py-4">No sales data yet to chart.</p>
        )}
      </div>

      <div className="rounded-xl p-4" style={cardStyle}>
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wide text-zinc-400">
            <TrendingUp size={12} /> Profit
          </div>
          <div className="flex gap-1">
            {[{ key: "revenue", label: "Revenue" }, { key: "profit", label: "Profit" }].map((o) => (
              <button
                key={o.key}
                onClick={() => setProfitView(o.key)}
                className="px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors"
                style={{
                  background: profitView === o.key ? meta.accent : "transparent",
                  color: profitView === o.key ? "#ffffff" : "#8A8F98",
                  border: profitView === o.key ? "none" : "1px solid #00000014",
                }}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2 text-center mb-2">
          <div>
            <div className="text-lg font-bold" style={{ color: totalProfit >= 0 ? meta.accent : "#D1453B" }}>₹{totalProfit.toFixed(0)}</div>
            <div className="text-[10px] text-zinc-500">Total profit</div>
          </div>
          <div>
            <div className="text-lg font-bold text-zinc-900">{margin.toFixed(1)}%</div>
            <div className="text-[10px] text-zinc-500">Margin</div>
          </div>
        </div>
        {costDataMissing && (
          <p className="text-[10px] text-zinc-400 text-center mb-2">
            Profit is estimated from logged production costing — products with no batches logged yet are counted at ₹0 cost.
          </p>
        )}

        {activeChart.length > 0 ? (
          <>
            <div style={{ width: "100%", height: 200 }}>
              <ResponsiveContainer>
                <PieChart>
                  <Pie data={activeChart} dataKey="value" nameKey="name" cx="50%" cy="50%" innerRadius={40} outerRadius={70} paddingAngle={2} isAnimationActive={false}>
                    {activeChart.map((entry, i) => (
                      <Cell key={entry.name} fill={PIE_COLORS[i % PIE_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip
                    formatter={(v) => [`₹${v.toFixed(0)}`, activeLabel]}
                    contentStyle={{ fontSize: 12, borderRadius: 8, border: "1px solid #00000014" }}
                  />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="flex flex-wrap justify-center gap-x-3 gap-y-1 mt-1">
              {activeChart.map((entry, i) => (
                <div key={entry.name} className="flex items-center gap-1 text-[10px] text-zinc-600">
                  <span className="inline-block rounded-sm" style={{ width: 8, height: 8, background: PIE_COLORS[i % PIE_COLORS.length] }} />
                  {entry.name}
                </div>
              ))}
            </div>

            <div className="mt-2 pt-3" style={{ borderTop: "1px solid #00000010" }}>
              <div className="text-[10px] uppercase tracking-wide text-zinc-400 mb-1.5">{activeLabel} by product</div>
              <div style={{ width: "100%", height: Math.max(120, activeChart.length * 32) }}>
                <ResponsiveContainer>
                  <BarChart data={activeChart} layout="vertical" margin={{ top: 0, right: 16, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#00000010" horizontal={false} />
                    <XAxis type="number" tickFormatter={compactINR} tick={{ fontSize: 10, fill: "#9CA3AF" }} axisLine={false} tickLine={false} />
                    <YAxis type="category" dataKey="name" tick={{ fontSize: 10, fill: "#4B5563" }} axisLine={false} tickLine={false} width={90} />
                    <Tooltip
                      formatter={(v) => [`₹${v.toFixed(0)}`, activeLabel]}
                      contentStyle={{ fontSize: 12, borderRadius: 8, border: "1px solid #00000014" }}
                    />
                    <Bar dataKey="value" fill={meta.accent} radius={[0, 4, 4, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </>
        ) : (
          <p className="text-xs text-zinc-400 text-center py-4">No sales data yet to chart.</p>
        )}
      </div>
    </div>
  );
}

// Company-wide view across all three divisions, separate from each
// division's own Dashboard tab. `brandsData` is one entry per division —
// { key, meta, items, batches, sales } — all already loaded by
// AuthenticatedApp regardless of which division tab is active.
function CombinedDashboard({ brandsData, sharedItems, canViewCosting }) {
  const [profitView, setProfitView] = useState("revenue");

  const allItems = useMemo(
    () => [...brandsData.flatMap((b) => b.items), ...sharedItems],
    [brandsData, sharedItems]
  );
  const lowStockItems = allItems.filter((i) => i.qty <= i.threshold && !(i.category === "Finished good" && round2(i.qty) === 0));
  const rawCount = allItems.filter((i) => i.category === "Raw material").length;
  const packCount = allItems.filter((i) => i.category === "Packaging").length;
  const fgCount = allItems.filter((i) => i.category === "Finished good").length;

  const divisionForItem = (item) => {
    const owner = brandsData.find((b) => b.items.some((i) => i.id === item.id));
    return owner ? owner.meta.label : "Shared";
  };

  const allBatches = brandsData.flatMap((b) => b.batches);
  const totalOutput = allBatches.reduce((s, b) => s + (b.outputQty || 0), 0);
  const totalProdCost = allBatches.reduce((s, b) => s + (b.costing?.totalCost || 0), 0);

  const outputByDivision = brandsData.map((b) => ({
    key: b.key,
    label: b.meta.label,
    accent: b.meta.accent,
    batchCount: b.batches.length,
    output: round2(b.batches.reduce((s, x) => s + (x.outputQty || 0), 0)),
  }));

  const outputByDate = {};
  allBatches.forEach((b) => {
    outputByDate[b.date] = (outputByDate[b.date] || 0) + (b.outputQty || 0);
  });
  const productionChart = Object.entries(outputByDate)
    .map(([date, output]) => ({ date, output }))
    .sort((a, b) => new Date(a.date) - new Date(b.date));

  const allSales = brandsData.flatMap((b) => b.sales);
  const totalRevenue = allSales.reduce((s, x) => s + (x.totalAmount || 0), 0);
  const totalUnitsSold = allSales.reduce((s, x) => s + (x.qty || 0), 0);

  const revenueByDivision = brandsData
    .map((b) => ({ name: b.meta.label, value: round2(b.sales.reduce((s, x) => s + (x.totalAmount || 0), 0)), accent: b.meta.accent }))
    .filter((d) => d.value > 0);

  const revenueByDate = {};
  allSales.forEach((s) => {
    revenueByDate[s.date] = (revenueByDate[s.date] || 0) + (s.totalAmount || 0);
  });
  const salesChart = Object.entries(revenueByDate)
    .map(([date, revenue]) => ({ date, revenue }))
    .sort((a, b) => new Date(a.date) - new Date(b.date));

  // Profit is worked out per division — not pooled across all batches/sales
  // first — so a cost-per-kg derived in one division never gets applied to
  // a same-named product sold in another.
  let totalCost = 0;
  let costDataMissing = false;
  const profitByDivision = brandsData.map((b) => {
    const costTotalsByProduct = {};
    b.batches.forEach((bt) => {
      if (!bt.productName) return;
      const key = normName(bt.productName);
      if (!costTotalsByProduct[key]) costTotalsByProduct[key] = { cost: 0, qty: 0 };
      costTotalsByProduct[key].cost += bt.costing?.totalCost || 0;
      costTotalsByProduct[key].qty += bt.outputQty || 0;
    });
    const costPerKgByProduct = {};
    Object.entries(costTotalsByProduct).forEach(([key, v]) => {
      if (v.qty > 0) costPerKgByProduct[key] = v.cost / v.qty;
    });

    let divCost = 0;
    let divRevenue = 0;
    b.sales.forEach((s) => {
      const key = normName(s.productName);
      const costPerKg = costPerKgByProduct[key];
      if (costPerKg == null) costDataMissing = true;
      divCost += (costPerKg || 0) * s.qty;
      divRevenue += s.totalAmount || 0;
    });
    totalCost += divCost;
    return { name: b.meta.label, value: round2(divRevenue - divCost), accent: b.meta.accent };
  }).filter((d) => d.value !== 0);
  const totalProfit = totalRevenue - totalCost;
  const margin = totalRevenue > 0 ? (totalProfit / totalRevenue) * 100 : 0;

  const byDivisionChart = canViewCosting && profitView === "profit" ? profitByDivision : revenueByDivision;
  const byDivisionLabel = canViewCosting && profitView === "profit" ? "Profit" : "Revenue";

  const cardStyle = { background: "#FFFFFF", border: "1px solid #00000014" };
  const shortDate = (d) => {
    const dt = new Date(d);
    return dt.toLocaleDateString(undefined, { day: "numeric", month: "short" });
  };

  return (
    <div className="space-y-3">
      <div className="rounded-xl p-4" style={cardStyle}>
        <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wide text-zinc-400 mb-2">
          <Layers size={12} /> All divisions · Stock overview
        </div>
        <div className="grid grid-cols-3 gap-2 text-center">
          <div>
            <div className="text-lg font-bold text-zinc-900">{rawCount}</div>
            <div className="text-[10px] text-zinc-500">Raw materials</div>
          </div>
          <div>
            <div className="text-lg font-bold text-zinc-900">{packCount}</div>
            <div className="text-[10px] text-zinc-500">Packaging</div>
          </div>
          <div>
            <div className="text-lg font-bold text-zinc-900">{fgCount}</div>
            <div className="text-[10px] text-zinc-500">Finished goods</div>
          </div>
        </div>
        {lowStockItems.length > 0 && (
          <div className="mt-3 pt-3" style={{ borderTop: "1px solid #00000010" }}>
            <div className="flex items-center gap-1.5 text-xs mb-1.5" style={{ color: "#D1453B" }}>
              <AlertTriangle size={12} /> {lowStockItems.length} item{lowStockItems.length > 1 ? "s" : ""} at or below reorder point
            </div>
            {lowStockItems.slice(0, 6).map((i) => (
              <div key={i.id} className="flex justify-between text-xs text-zinc-600 py-0.5">
                <span>{i.name} <span className="text-zinc-400">· {divisionForItem(i)}</span></span>
                <span className="mono-font" style={{ color: "#D1453B" }}>{fmtQty(i.qty)}{i.unit}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="rounded-xl p-4" style={cardStyle}>
        <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wide text-zinc-400 mb-2">
          <Factory size={12} /> All divisions · Production
        </div>
        <div className="grid grid-cols-2 gap-2 text-center mb-2">
          <div>
            <div className="text-lg font-bold text-zinc-900">{allBatches.length}</div>
            <div className="text-[10px] text-zinc-500">Batches logged</div>
          </div>
          <div>
            <div className="text-lg font-bold text-zinc-900">{totalOutput.toFixed(0)}</div>
            <div className="text-[10px] text-zinc-500">Total output (kg)</div>
          </div>
        </div>
        {canViewCosting && (
          <div className="pb-2 text-center">
            <div className="text-sm font-semibold text-zinc-800">₹{totalProdCost.toFixed(2)}</div>
            <div className="text-[10px] text-zinc-500">Total production cost</div>
          </div>
        )}
        <div className="grid grid-cols-3 gap-2 text-center mb-2 pt-2" style={{ borderTop: "1px solid #00000010" }}>
          {outputByDivision.map((d) => (
            <div key={d.key}>
              <div className="text-sm font-bold" style={{ color: d.accent }}>{d.output.toFixed(0)}kg</div>
              <div className="text-[10px] text-zinc-500">{d.label}</div>
              <div className="text-[9px] text-zinc-400">{d.batchCount} batch{d.batchCount !== 1 ? "es" : ""}</div>
            </div>
          ))}
        </div>
        {productionChart.length > 0 ? (
          <div style={{ width: "100%", height: 160 }}>
            <ResponsiveContainer>
              <BarChart data={productionChart} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#00000010" vertical={false} />
                <XAxis dataKey="date" tickFormatter={shortDate} tick={{ fontSize: 10, fill: "#9CA3AF" }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 10, fill: "#9CA3AF" }} axisLine={false} tickLine={false} width={32} />
                <Tooltip
                  labelFormatter={shortDate}
                  formatter={(v) => [`${v} kg`, "Output"]}
                  contentStyle={{ fontSize: 12, borderRadius: 8, border: "1px solid #00000014" }}
                />
                <Bar dataKey="output" fill={DARK_GREEN} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <p className="text-xs text-zinc-400 text-center py-4">No production data yet to chart.</p>
        )}
      </div>

      <div className="rounded-xl p-4" style={cardStyle}>
        <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wide text-zinc-400 mb-2">
          <TrendingUp size={12} /> All divisions · Sales
        </div>
        <div className="grid grid-cols-2 gap-2 text-center mb-2">
          <div>
            <div className="text-lg font-bold text-zinc-900">{totalUnitsSold.toFixed(0)}</div>
            <div className="text-[10px] text-zinc-500">Units sold</div>
          </div>
          <div>
            <div className="text-lg font-bold text-zinc-800">₹{totalRevenue.toFixed(0)}</div>
            <div className="text-[10px] text-zinc-500">Total revenue</div>
          </div>
        </div>
        {salesChart.length > 0 ? (
          <div style={{ width: "100%", height: 160 }}>
            <ResponsiveContainer>
              <LineChart data={salesChart} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#00000010" vertical={false} />
                <XAxis dataKey="date" tickFormatter={shortDate} tick={{ fontSize: 10, fill: "#9CA3AF" }} axisLine={false} tickLine={false} />
                <YAxis tickFormatter={compactINR} tick={{ fontSize: 10, fill: "#9CA3AF" }} axisLine={false} tickLine={false} width={44} />
                <Tooltip
                  labelFormatter={shortDate}
                  formatter={(v) => [`₹${v.toFixed(0)}`, "Revenue"]}
                  contentStyle={{ fontSize: 12, borderRadius: 8, border: "1px solid #00000014" }}
                />
                <Line type="monotone" dataKey="revenue" stroke={DARK_GREEN} strokeWidth={2} dot={{ r: 3 }} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <p className="text-xs text-zinc-400 text-center py-4">No sales data yet to chart.</p>
        )}
      </div>

      <div className="rounded-xl p-4" style={cardStyle}>
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wide text-zinc-400">
            <TrendingUp size={12} /> By division
          </div>
          {canViewCosting && (
            <div className="flex gap-1">
              {[{ key: "revenue", label: "Revenue" }, { key: "profit", label: "Profit" }].map((o) => (
                <button
                  key={o.key}
                  onClick={() => setProfitView(o.key)}
                  className="px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors"
                  style={{
                    background: profitView === o.key ? DARK_GREEN : "transparent",
                    color: profitView === o.key ? "#ffffff" : "#8A8F98",
                    border: profitView === o.key ? "none" : "1px solid #00000014",
                  }}
                >
                  {o.label}
                </button>
              ))}
            </div>
          )}
        </div>
        {canViewCosting && (
          <div className="grid grid-cols-2 gap-2 text-center mb-2">
            <div>
              <div className="text-lg font-bold" style={{ color: totalProfit >= 0 ? DARK_GREEN : "#D1453B" }}>₹{totalProfit.toFixed(0)}</div>
              <div className="text-[10px] text-zinc-500">Total profit</div>
            </div>
            <div>
              <div className="text-lg font-bold text-zinc-900">{margin.toFixed(1)}%</div>
              <div className="text-[10px] text-zinc-500">Margin</div>
            </div>
          </div>
        )}
        {canViewCosting && costDataMissing && profitView === "profit" && (
          <p className="text-[10px] text-zinc-400 text-center mb-2">
            Profit is estimated from logged production costing — products with no batches logged yet are counted at ₹0 cost.
          </p>
        )}
        {byDivisionChart.length > 0 ? (
          <>
            <div style={{ width: "100%", height: 180 }}>
              <ResponsiveContainer>
                <PieChart>
                  <Pie data={byDivisionChart} dataKey="value" nameKey="name" cx="50%" cy="50%" innerRadius={40} outerRadius={70} paddingAngle={2} isAnimationActive={false}>
                    {byDivisionChart.map((entry) => (
                      <Cell key={entry.name} fill={entry.accent} />
                    ))}
                  </Pie>
                  <Tooltip
                    formatter={(v) => [`₹${v.toFixed(0)}`, byDivisionLabel]}
                    contentStyle={{ fontSize: 12, borderRadius: 8, border: "1px solid #00000014" }}
                  />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="flex flex-wrap justify-center gap-x-3 gap-y-1 mt-1">
              {byDivisionChart.map((entry) => (
                <div key={entry.name} className="flex items-center gap-1 text-[10px] text-zinc-600">
                  <span className="inline-block rounded-sm" style={{ width: 8, height: 8, background: entry.accent }} />
                  {entry.name}
                </div>
              ))}
            </div>
          </>
        ) : (
          <p className="text-xs text-zinc-400 text-center py-4">No sales data yet to chart.</p>
        )}
      </div>
    </div>
  );
}

// A single browsable stock list across all three divisions, instead of
// switching the division tab to see each one separately. Sectioned by
// division, with Shared items (pooled across all divisions, and otherwise
// repeated inside every division's own Items tab) broken out as their own
// section instead of appearing redundantly under each one. Read-only —
// editing/stock-in/out stays in each division's own Items tab, which
// already knows which brand's data to update.
function StockListView({ brandsData, sharedItems, canViewCosting }) {
  const [filter, setFilter] = useState("All");

  const matches = (item) => {
    if (filter === "Low stock") return item.qty <= item.threshold;
    if (filter === "All") return true;
    return item.category === filter;
  };

  const sections = [
    ...brandsData.map((b) => ({ key: b.key, label: b.meta.label, accent: b.meta.accent, items: b.items })),
    { key: "shared", label: "Shared", accent: "#3E8E86", items: sharedItems },
  ].map((s) => ({ ...s, rows: [...s.items].filter(matches).sort((a, b) => a.name.localeCompare(b.name)) }));

  const totalMatching = sections.reduce((n, s) => n + s.rows.length, 0);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex gap-1.5 overflow-x-auto pb-1">
          {["All", "Low stock", ...CATEGORIES].map((f) => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className="px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition-colors"
              style={{
                background: filter === f ? "#155830" : "transparent",
                color: filter === f ? "#ffffff" : "#6B7280",
                border: filter === f ? "none" : "1px solid #00000014",
              }}
            >
              {f}
            </button>
          ))}
        </div>
        <button
          onClick={() => {
            const win = window.open("", "_blank");
            if (!win) return;
            win.document.write(buildStockListReportHTML(sections.map((s) => ({ label: s.label, items: s.rows })), filter, canViewCosting));
            win.document.close();
          }}
          className="flex items-center gap-1 text-[11px] text-zinc-500 shrink-0"
        >
          <Download size={13} /> Save PDF
        </button>
      </div>

      {totalMatching === 0 && (
        <p className="text-sm text-zinc-400 text-center py-10">No items match this filter.</p>
      )}

      {sections.map((s) => {
        if (s.rows.length === 0) return null;
        return (
          <div key={s.key}>
            <div className="flex items-center justify-between px-1 mb-1.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: s.accent }}>
                {s.key === "shared" && <Layers size={12} />}
                {s.label}
              </div>
              <span className="text-[10px] text-zinc-400">{s.rows.length} item{s.rows.length !== 1 ? "s" : ""}</span>
            </div>
            <div className="rounded-xl overflow-hidden" style={{ border: "1px solid #00000014" }}>
              {s.rows.map((item, i) => {
                const low = item.qty <= item.threshold;
                const pct = item.threshold > 0 ? Math.min(100, (item.qty / (item.threshold * 2)) * 100) : 100;
                const avg = canViewCosting ? avgCostOf(item) : 0;
                return (
                  <div
                    key={item.id}
                    className="flex items-center gap-3 px-3.5 py-2.5"
                    style={{ background: "#FFFFFF", borderTop: i > 0 ? "1px solid #00000010" : "none" }}
                  >
                    <GaugeDot pct={pct} accent={low ? "#D1453B" : s.accent} size={28} />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium text-zinc-900 truncate">{item.name}</div>
                      <div className="text-[11px] text-zinc-500 truncate">
                        {item.category}{item.supplier?.name ? ` · ${item.supplier.name}` : ""}
                        {canViewCosting && avg > 0 ? ` · ₹${avg.toFixed(2)}/${item.unit}` : ""}
                      </div>
                    </div>
                    <span className="mono-font text-xs shrink-0" style={{ color: item.qty < 0 || low ? "#D1453B" : "#27292E" }}>
                      {fmtQty(item.qty)}{item.unit}
                      {item.qty < 0 && <span className="ml-1 text-[9px] font-semibold">NEG</span>}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function SecretaryWidget({ name, accent }) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState([
    { role: "assistant", text: "Hi, I'm your AI secretary. Ask me about stock, orders or samples, tell me to log something, or ask me to remind you of something later." },
  ]);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  const send = async () => {
    const msg = text.trim();
    if (!msg || sending) return;
    if (!SECRETARY_WEBHOOK_URL) {
      setError("The AI secretary isn't connected yet — ask the admin to set VITE_SECRETARY_WEBHOOK_URL.");
      return;
    }
    setMessages((m) => [...m, { role: "user", text: msg }]);
    setText("");
    setSending(true);
    setError("");
    try {
      const res = await fetch(SECRETARY_WEBHOOK_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "chat", user: name, text: msg }),
      });
      if (!res.ok) throw new Error("bad status");
      const data = await res.json();
      setMessages((m) => [...m, { role: "assistant", text: data.reply || "Done." }]);
    } catch {
      setMessages((m) => [...m, { role: "assistant", text: "Sorry, I couldn't reach the secretary. Try again in a moment." }]);
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      <button
        onClick={() => setOpen((o) => !o)}
        className="fixed bottom-24 right-6 w-12 h-12 rounded-full flex items-center justify-center shadow-lg z-40"
        style={{ background: accent }}
        aria-label="AI secretary"
      >
        {open ? <X size={20} color="#ffffff" strokeWidth={2.5} /> : <Bot size={22} color="#ffffff" strokeWidth={2.5} />}
      </button>

      {open && (
        <div
          className="fixed bottom-40 left-4 right-4 sm:left-auto sm:right-6 sm:w-96 rounded-2xl shadow-xl flex flex-col z-40"
          style={{ background: "#ffffff", border: "1px solid #00000014", height: "60vh", maxHeight: 480 }}
        >
          <div className="flex items-center gap-2 px-4 py-3" style={{ borderBottom: "1px solid #00000010" }}>
            <Bot size={16} style={{ color: accent }} />
            <span className="text-sm font-semibold text-zinc-900">AI Secretary</span>
          </div>

          <div className="flex-1 overflow-y-auto px-4 py-3 space-y-2.5">
            {messages.map((m, i) => (
              <div key={i} className={"flex " + (m.role === "user" ? "justify-end" : "justify-start")}>
                <div
                  className="rounded-xl px-3 py-2 text-xs max-w-[85%] whitespace-pre-wrap"
                  style={m.role === "user" ? { background: accent, color: "#ffffff" } : { background: "#F7F8F7", color: "#27272a" }}
                >
                  {m.text}
                </div>
              </div>
            ))}
            {sending && <div className="text-[11px] text-zinc-400 px-1">Thinking…</div>}
            {error && <div className="text-[11px] px-1" style={{ color: "#E2574C" }}>{error}</div>}
          </div>

          <div className="flex items-center gap-2 px-3 py-3" style={{ borderTop: "1px solid #00000010" }}>
            <input
              autoFocus
              placeholder="Ask, log, or say 'remind me...'"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && send()}
              className={inputCls}
              disabled={sending}
            />
            <button
              onClick={send}
              disabled={sending || !text.trim()}
              className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0 disabled:opacity-40"
              style={{ background: accent }}
              aria-label="Send"
            >
              <Send size={15} color="#ffffff" />
            </button>
          </div>
        </div>
      )}
    </>
  );
}

export default function App() {
  const { ready: authReady, error: authError } = useAnonAuth();

  if (authError) {
    return (
      <div className="min-h-screen w-full flex items-center justify-center px-6 text-center" style={{ background: "#ffffff", fontFamily: "'Inter', system-ui, sans-serif" }}>
        <p className="text-sm text-zinc-500">Couldn't connect. Check your internet connection and reload.</p>
      </div>
    );
  }

  if (!authReady) {
    return (
      <div className="min-h-screen w-full flex items-center justify-center" style={{ background: "#ffffff" }}>
        <p className="text-sm text-zinc-400">Loading…</p>
      </div>
    );
  }

  return <AuthenticatedApp />;
}

function AuthenticatedApp() {
  const [brand, setBrand] = useState("urbnfettch");
  const [tab, setTab] = useState("items");
  const [showForm, setShowForm] = useState(false);
  const [showBulkImport, setShowBulkImport] = useState(false);
  const [showProdForm, setShowProdForm] = useState(false);
  const [editingBatch, setEditingBatch] = useState(null);
  const [showSalesForm, setShowSalesForm] = useState(false);
  const [showSampleIssueForm, setShowSampleIssueForm] = useState(false);
  const [editingSale, setEditingSale] = useState(null);
  const [backupState, setBackupState] = useState("idle"); // idle | saving | done | error
  const [showLabForm, setShowLabForm] = useState(false);
  const [editingTest, setEditingTest] = useState(null);
  const [showSampleForm, setShowSampleForm] = useState(false);
  const [editingSample, setEditingSample] = useState(null);
  const [labSubTab, setLabSubTab] = useState("tests");
  const [showOrderForm, setShowOrderForm] = useState(false);
  const [showMerge, setShowMerge] = useState(false);
  const [costView, setCostView] = useState("dashboard");
  const [filter, setFilter] = useState("All");
  const { items, save, loading } = useInventory(brand);
  const { items: sharedItems, save: saveShared, loading: sharedLoading } = useSharedInventory();
  const { batches, save: saveBatches } = useProduction(brand);
  const { sales, save: saveSales } = useSales(brand);
  const { tests, save: saveTests } = useLab(brand);
  const { samples, save: saveSamples } = useSamples(brand);
  const { orders, save: saveOrders } = useOrders(brand);
  const { session, save: saveSession } = useSession();
  const { logins, record } = useLoginLog();
  const meta = BRANDS[brand];

  // For the cross-division "All divisions" dashboard — loaded for every
  // division regardless of which one is active, since that view needs all
  // three at once rather than whichever brand tab happens to be selected.
  const urbnfettchInv = useInventory("urbnfettch");
  const homecareInv = useInventory("homecare");
  const textilesInv = useInventory("textiles");
  const urbnfettchProd = useProduction("urbnfettch");
  const homecareProd = useProduction("homecare");
  const textilesProd = useProduction("textiles");
  const urbnfettchSales = useSales("urbnfettch");
  const homecareSales = useSales("homecare");
  const textilesSales = useSales("textiles");
  // Also loaded for all three divisions — needed so renaming a shared item
  // (see renameProductEverywhere below) can reach every division's orders
  // and lab records too, not just whichever one is currently active.
  const urbnfettchOrders = useOrders("urbnfettch");
  const homecareOrders = useOrders("homecare");
  const textilesOrders = useOrders("textiles");
  const urbnfettchLab = useLab("urbnfettch");
  const homecareLab = useLab("homecare");
  const textilesLab = useLab("textiles");
  const urbnfettchRecipes = useBrandDoc("recipes", "urbnfettch", "recipes");
  const homecareRecipes = useBrandDoc("recipes", "homecare", "recipes");
  const textilesRecipes = useBrandDoc("recipes", "textiles", "recipes");
  const urbnfettchSuppliers = useBrandDoc("suppliers", "urbnfettch", "suppliers");
  const homecareSuppliers = useBrandDoc("suppliers", "homecare", "suppliers");
  const textilesSuppliers = useBrandDoc("suppliers", "textiles", "suppliers");
  const urbnfettchPurchases = useBrandDoc("purchases", "urbnfettch", "purchases");
  const homecarePurchases = useBrandDoc("purchases", "homecare", "purchases");
  const textilesPurchases = useBrandDoc("purchases", "textiles", "purchases");
  const urbnfettchBooks = useBooks("urbnfettch");
  const homecareBooks = useBooks("homecare");
  const textilesBooks = useBooks("textiles");
  const booksByBrand = {
    urbnfettch: urbnfettchBooks,
    homecare: homecareBooks,
    textiles: textilesBooks,
  };
  const books = booksByBrand[brand].books;
  const saveBooks = booksByBrand[brand].save;
  const { rows: auditEntries, save: saveAudit } = useBrandDoc("audit", brand, "entries");
  const mastersByBrand = {
    urbnfettch: { recipes: urbnfettchRecipes, suppliers: urbnfettchSuppliers, purchases: urbnfettchPurchases },
    homecare: { recipes: homecareRecipes, suppliers: homecareSuppliers, purchases: homecarePurchases },
    textiles: { recipes: textilesRecipes, suppliers: textilesSuppliers, purchases: textilesPurchases },
  };
  const recipes = mastersByBrand[brand].recipes.rows;
  const saveRecipes = mastersByBrand[brand].recipes.save;
  const suppliers = mastersByBrand[brand].suppliers.rows;
  const saveSuppliers = mastersByBrand[brand].suppliers.save;
  const purchases = mastersByBrand[brand].purchases.rows;
  const savePurchases = mastersByBrand[brand].purchases.save;
  const allBrandsData = useMemo(
    () => [
      { key: "urbnfettch", meta: BRANDS.urbnfettch, items: urbnfettchInv.items.filter((item) => !item.merged), batches: urbnfettchProd.batches, sales: urbnfettchSales.sales },
      { key: "homecare", meta: BRANDS.homecare, items: homecareInv.items.filter((item) => !item.merged), batches: homecareProd.batches, sales: homecareSales.sales },
      { key: "textiles", meta: BRANDS.textiles, items: textilesInv.items.filter((item) => !item.merged), batches: textilesProd.batches, sales: textilesSales.sales },
    ],
    [
      urbnfettchInv.items, homecareInv.items, textilesInv.items,
      urbnfettchProd.batches, homecareProd.batches, textilesProd.batches,
      urbnfettchSales.sales, homecareSales.sales, textilesSales.sales,
    ]
  );

  const isBoss = session?.role === "boss";
  const canViewCosting = !!session?.canViewCosting;
  const canEnterPrice = canViewCosting || !!session?.canEnterPrice;
  const canEditProduction = isBoss || !!session?.canEditProduction;
  const canEditSales = isBoss || !!session?.canEditSales;
  const canIssueSample = isBoss || !!session?.canIssueSample;
  const canBackupData = isBoss || !!session?.canBackupData;
  const access = moduleAccess(session);
  const isLabOnly = session?.role === "lab";
  const isHomecareOrdersOnly = session?.role === "homecare_orders";
  const canSeeLabTab = canViewCosting || isLabOnly;
  const samplesOnly = !!session?.canLogSamples && !canSeeLabTab;
  const [labResetKey, setLabResetKey] = useState(0);

  const TAB_META = {
    dashboard: { label: meta.label, icon: LayoutDashboard },
    overview: { label: "All Divisions", icon: Layers },
    stocklist: { label: "Stock List", icon: Package },
    items: { label: "Items", icon: Package },
    orders: { label: "Orders", icon: ClipboardList },
    production: { label: "Production", icon: Factory },
    recipes: { label: "Recipes", icon: BookOpen },
    purchases: { label: "Purchases", icon: Receipt },
    costing: { label: "Costing", icon: Calculator },
    sales: { label: "Sales", icon: ShoppingCart },
    billing: { label: "Billing", icon: FileText },
    accounts: { label: "Accounts", icon: Wallet },
    today: { label: "Today", icon: CalendarClock },
    reminders: { label: "Reminders", icon: MessageCircle },
    books: { label: "Books", icon: BookOpen },
    reports: { label: "Reports", icon: FileText },
    corrections: { label: "Corrections", icon: Pencil },
    godowns: { label: "Godowns", icon: Layers },
    expiry: { label: "Expiry", icon: CalendarClock },
    audit: { label: "Audit", icon: Shield },
    lab: { label: canSeeLabTab ? "Lab" : "Samples", icon: canSeeLabTab ? FlaskConical : Inbox },
    history: { label: "History", icon: HistoryIcon },
    logins: { label: "Logins", icon: Shield },
  };
  const navGroups = isLabOnly
    ? [{ key: "lab", label: "Lab", icon: FlaskConical, tabs: ["lab"] }]
    : isHomecareOrdersOnly
    ? [{ key: "orders", label: "Orders", icon: ClipboardList, tabs: ["orders"] }]
    : [
        ...(isBoss ? [{ key: "dashboard", label: "Dashboard", icon: LayoutDashboard, tabs: ["dashboard", "overview", "stocklist"] }] : []),
        { key: "operations", label: "Operations", icon: Layers, tabs: ["orders", "items", "production", "recipes", "godowns", "expiry", ...(access.purchases ? ["purchases"] : []), ...(access.reports ? ["costing"] : [])] },
        { key: "sales", label: "Sales", icon: ShoppingCart, tabs: ["sales", "billing"] },
        { key: "accounts", label: "Accounts", icon: Wallet, tabs: ["accounts", "today", "reminders", ...(access.reports ? ["books", "reports"] : []), "corrections", ...(access.admin ? ["audit"] : [])] },
        ...(canSeeLabTab || samplesOnly ? [{ key: "lab", label: TAB_META.lab.label, icon: TAB_META.lab.icon, tabs: ["lab"] }] : []),
        { key: "records", label: "Records", icon: HistoryIcon, tabs: isBoss ? ["history", "logins"] : ["history"] },
      ];
  const activeGroup = navGroups.find((g) => g.tabs.includes(tab)) || navGroups[0];

  useEffect(() => {
    if (session?.role === "lab") setTab("lab");
    if (session?.role === "homecare_orders") {
      setTab("orders");
      setBrand("homecare");
    }
    if (samplesOnly) setLabSubTab("samples");
    if ((tab === "dashboard" || tab === "overview" || tab === "stocklist") && !isBoss) setTab("items");
  }, [session]);

  const handleLogin = (user) => {
    saveSession({ name: user.name, role: user.role, canViewCosting: !!user.canViewCosting, canEnterPrice: !!user.canEnterPrice, canLogSamples: !!user.canLogSamples, canEditProduction: !!user.canEditProduction, canIssueSample: !!user.canIssueSample, canBackupData: !!user.canBackupData, canEditSales: !!user.canEditSales });
    record(user.name, user.role);
  };

  const combined = [...items, ...sharedItems].filter((item) => !item.merged);
  const liveShared = sharedItems.filter((item) => !item.merged);

  // Sold-out finished goods shouldn't show up anywhere in Items once they
  // hit 0 — they're just sold, not something needing action like a raw
  // material running low.
  const isSoldOutFG = (i) => i.category === "Finished good" && round2(i.qty) === 0;
  const lowStock = combined.filter((i) => i.qty <= i.threshold && !isSoldOutFG(i));
  const visible = filter === "All"
    ? combined.filter((i) => !isSoldOutFG(i))
    : filter === "Low stock"
    ? lowStock
    : combined.filter((i) => i.category === filter && !isSoldOutFG(i));
  const rawMaterials = combined.filter((i) => i.category === "Raw material");
  const finishedGoods = combined.filter((i) => i.category === "Finished good");
  const containers = combined.filter((i) => i.category === "Packaging" && i.capacityKg > 0);
  const visibleOrders = isHomecareOrdersOnly ? orders.filter((o) => o.by === session.name) : orders;

  const allHistory = useMemo(() => {
    const rows = [];
    combined.forEach((i) => (i.history || []).forEach((h) => rows.push({ ...h, itemName: i.name, unit: i.unit })));
    return rows.sort((a, b) => new Date(b.date) - new Date(a.date));
  }, [items, sharedItems]);

  // Renaming an item only touches the item's own name field — every
  // production batch, sale, order and lab test that already referenced the
  // old name by text is left untouched otherwise. This cascades the new
  // name into all of them. A shared item is the same stock seen from every
  // division, so its rename reaches all three; an unshared item only
  // touches the division it already lives in.
  const renameProductEverywhere = (item, oldName, newName) => {
    const oldKey = normName(oldName);
    if (!oldKey || oldKey === normName(newName)) return;

    const dataByBrand = {
      urbnfettch: { prod: urbnfettchProd, sales: urbnfettchSales, orders: urbnfettchOrders, lab: urbnfettchLab },
      homecare: { prod: homecareProd, sales: homecareSales, orders: homecareOrders, lab: homecareLab },
      textiles: { prod: textilesProd, sales: textilesSales, orders: textilesOrders, lab: textilesLab },
    };
    const brandsToTouch = item.shared ? ["urbnfettch", "homecare", "textiles"] : [brand];

    brandsToTouch.forEach((bKey) => {
      const d = dataByBrand[bKey];

      const matchesMaterial = (m) => (m.itemId ? m.itemId === item.id : normName(m.itemName) === oldKey);
      const nextBatches = d.prod.batches.map((b) => {
        let next = b;
        if (normName(b.productName) === oldKey) next = { ...next, productName: newName };
        if (next.materials?.some(matchesMaterial)) {
          next = { ...next, materials: next.materials.map((m) => (matchesMaterial(m) ? { ...m, itemName: newName } : m)) };
        }
        if (next.containerUsed && (next.containerUsed.itemId === item.id || normName(next.containerUsed.itemName) === oldKey)) {
          next = { ...next, containerUsed: { ...next.containerUsed, itemName: newName } };
        }
        return next;
      });
      if (nextBatches.some((b, i) => b !== d.prod.batches[i])) d.prod.save(nextBatches);

      const nextSales = d.sales.sales.map((s) =>
        (s.productId === item.id || normName(s.productName) === oldKey) ? { ...s, productName: newName } : s
      );
      if (nextSales.some((s, i) => s !== d.sales.sales[i])) d.sales.save(nextSales);

      const nextOrders = d.orders.orders.map((o) => {
        if (o.items && o.items.length > 0) {
          if (!o.items.some((row) => normName(row.productName) === oldKey)) return o;
          return { ...o, items: o.items.map((row) => (normName(row.productName) === oldKey ? { ...row, productName: newName } : row)) };
        }
        return normName(o.productName) === oldKey ? { ...o, productName: newName } : o;
      });
      if (nextOrders.some((o, i) => o !== d.orders.orders[i])) d.orders.save(nextOrders);

      const nextTests = d.lab.tests.map((t) => (normName(t.productName) === oldKey ? { ...t, productName: newName } : t));
      if (nextTests.some((t, i) => t !== d.lab.tests[i])) d.lab.save(nextTests);

      const masters = mastersByBrand[bKey];
      const nextRecipes = masters.recipes.rows.map((recipe) => {
        let next = recipe;
        if (recipe.productId === item.id || normName(recipe.productName) === oldKey) next = { ...next, productName: newName };
        if ((next.ingredients || []).some(matchesMaterial)) {
          next = { ...next, ingredients: next.ingredients.map((row) => (matchesMaterial(row) ? { ...row, itemName: newName } : row)) };
        }
        return next;
      });
      if (nextRecipes.some((recipe, i) => recipe !== masters.recipes.rows[i])) masters.recipes.save(nextRecipes);

      const nextPurchases = masters.purchases.rows.map((purchase) => {
        if (!(purchase.lines || []).some(matchesMaterial)) return purchase;
        return { ...purchase, lines: purchase.lines.map((line) => (matchesMaterial(line) ? { ...line, itemName: newName } : line)) };
      });
      if (nextPurchases.some((purchase, i) => purchase !== masters.purchases.rows[i])) masters.purchases.save(nextPurchases);

      const nextSuppliers = masters.suppliers.rows.map((supplier) => {
        const ids = supplier.materialIds || [];
        const names = supplier.materialNames || [];
        if (!ids.includes(item.id) && !names.some((label) => normName(label) === oldKey)) return supplier;
        return { ...supplier, materialNames: ids.map((id, index) => (id === item.id || normName(names[index]) === oldKey ? newName : names[index] || "")) };
      });
      if (nextSuppliers.some((supplier, i) => supplier !== masters.suppliers.rows[i])) masters.suppliers.save(nextSuppliers);

      const bookHook = booksByBrand[bKey];
      const bookPatch = {};
      ["purchaseOrders", "goodsReceipts", "purchaseBills", "salesOrders", "challans", "invoices", "notes"].forEach((field) => {
        const rows = bookHook.books[field] || [];
        if (!rows.some((doc) => (doc.lines || []).some(matchesMaterial))) return;
        bookPatch[field] = rows.map((doc) => {
          if (!(doc.lines || []).some(matchesMaterial)) return doc;
          return { ...doc, lines: doc.lines.map((line) => (matchesMaterial(line) ? { ...line, itemName: newName } : line)) };
        });
      });
      if (Object.keys(bookPatch).length) bookHook.save(bookPatch);
    });
  };

  const updateItem = (updated) => {
    const inBrand = items.some((i) => i.id === updated.id);
    const inShared = sharedItems.some((i) => i.id === updated.id);
    const previous = (inBrand ? items : sharedItems).find((i) => i.id === updated.id);

    if (updated.shared) {
      if (inShared) {
        saveShared(sharedItems.map((i) => (i.id === updated.id ? updated : i)));
      } else if (inBrand) {
        save(items.filter((i) => i.id !== updated.id));
        saveShared([updated, ...sharedItems]);
      }
    } else {
      if (inBrand) {
        save(items.map((i) => (i.id === updated.id ? updated : i)));
      } else if (inShared) {
        saveShared(sharedItems.filter((i) => i.id !== updated.id));
        save([updated, ...items]);
      }
    }

    if (previous && previous.name !== updated.name) {
      renameProductEverywhere(updated, previous.name, updated.name);
    }
  };

  const deleteItem = (id) => {
    if (!isBoss) return;
    if (items.some((i) => i.id === id)) save(items.filter((i) => i.id !== id));
    else if (sharedItems.some((i) => i.id === id)) saveShared(sharedItems.filter((i) => i.id !== id));
  };

  const addItem = (item) => {
    if (item.shared) saveShared([item, ...sharedItems]);
    else save([item, ...items]);
  };
  const bulkAddItems = (newItems) => save([...newItems, ...items]);

  // Division inventory, the batch or sale, and a purchase land in one write.
  // Shared stock is re-read in a transaction and only the changed items are
  // written back. Offline, that transaction cannot run, so the same documents
  // queue as a normal batch and shared is saved whole, as before.
  const commitDocs = async (parts) => {
    const itemsChanged = !!(parts.items && listChanged(items, parts.items));
    const sharedChanged = !!(parts.sharedItems && listChanged(sharedItems, parts.sharedItems));
    const hasBatches = !!parts.batches;
    const hasSales = !!parts.sales;
    const hasPurchases = !!parts.purchases;
    const booksPatch = parts.books || null;
    if (!itemsChanged && !sharedChanged && !hasBatches && !hasSales && !hasPurchases && !booksPatch) return;
    if (itemsChanged) save(parts.items, { persist: false });
    if (sharedChanged) saveShared(parts.sharedItems, { persist: false });
    if (hasBatches) saveBatches(parts.batches, { persist: false });
    if (hasSales) saveSales(parts.sales, { persist: false });
    if (hasPurchases) savePurchases(parts.purchases, { persist: false });
    if (booksPatch) saveBooks(booksPatch, { persist: false });

    const writeAll = (writer, sharedPayload) => {
      if (itemsChanged) writer.set(doc(db, "inventory", brand), { items: sanitize(parts.items) });
      if (sharedChanged) writer.set(doc(db, "inventory", "shared"), { items: sanitize(sharedPayload) });
      if (hasBatches) writer.set(doc(db, "production", brand), { batches: sanitize(parts.batches) });
      if (hasSales) writer.set(doc(db, "sales", brand), { sales: sanitize(parts.sales) });
      if (hasPurchases) writer.set(doc(db, "purchases", brand), { purchases: sanitize(parts.purchases) });
      if (booksPatch) writer.set(doc(db, "books", brand), sanitize(booksPatch), { merge: true });
    };

    const queueWhole = async () => {
      const wb = writeBatch(db);
      writeAll(wb, parts.sharedItems);
      await wb.commit();
    };

    try {
      if (sharedChanged && (typeof navigator === "undefined" || navigator.onLine !== false)) {
        await runTransaction(db, async (tx) => {
          const snap = await tx.get(doc(db, "inventory", "shared"));
          const serverItems = snap.exists() ? snap.data().items || [] : [];
          writeAll(tx, patchSharedItems(serverItems, sharedItems, parts.sharedItems));
        });
        return;
      }
      await queueWhole();
    } catch (e) {
      console.error("Failed to commit Firestore batch", e);
      if (sharedChanged && isOfflineError(e)) {
        try {
          await queueWhole();
        } catch (fallbackError) {
          console.error("Failed to queue offline stock write", fallbackError);
        }
      }
    }
  };

  const logProduction = (batch) => {
    const { finalBatch, nextItems, nextSharedItems } = applyBatchStock(batch, items, sharedItems, batch.by);
    commitDocs({
      items: nextItems,
      sharedItems: nextSharedItems,
      batches: [finalBatch, ...batches],
    });
  };

  const deleteBatch = (id) => {
    if (!isBoss) return;
    const batch = batches.find((b) => b.id === id);
    if (!batch) return;
    if (!window.confirm(`Remove batch ${batch.batchNumber} and reverse the stock it used/produced?`)) return;

    const { nextItems, nextSharedItems } = reverseBatchStock(batch, items, sharedItems, session.name);
    commitDocs({
      items: nextItems,
      sharedItems: nextSharedItems,
      batches: batches.filter((b) => b.id !== id),
    });
  };

  // Edits an existing batch by the quantity difference only. Unchanged
  // materials, cans, and output are not posted back onto stock.
  const updateBatch = (editedBatch) => {
    if (!canEditProduction) return;
    const original = batches.find((b) => b.id === editedBatch.id);
    if (!original) return;

    const editTag = uid();
    const { finalBatch, nextItems, nextSharedItems } = editBatchStock(original, editedBatch, items, sharedItems, session.name, editTag);
    const finalBatchWithEditTrail = { ...finalBatch, editedBy: session.name, editedAt: new Date().toISOString() };

    commitDocs({
      items: collapseEditHistory(nextItems, editTag, `batch ${editedBatch.batchNumber}`),
      sharedItems: collapseEditHistory(nextSharedItems, editTag, `batch ${editedBatch.batchNumber}`),
      batches: batches.map((b) => (b.id === editedBatch.id ? finalBatchWithEditTrail : b)),
    });
  };

  // Corrects the recorded ₹/unit for a batch's materials after the fact
  // (e.g. it was logged as ₹0 due to a missing price at the time) and
  // recomputes that batch's costing. Does not touch live inventory stock.
  const updateBatchCosting = (batchId, prices) => {
    if (!isBoss) return;
    saveBatches(
      batches.map((b) => {
        if (b.id !== batchId) return b;
        const materials = (b.materials || []).map((m) =>
          prices[m.itemId] != null ? { ...m, unitCostUsed: prices[m.itemId] } : m
        );
        const materialCost = materials.reduce((s, m) => s + m.qty * (m.unitCostUsed || 0), 0);
        const laborCost = computeLaborCost(b, materialCost);
        const canCost = b.costing?.canCost || 0;
        const totalCost = materialCost + laborCost + canCost;
        const costPerKg = b.outputQty > 0 ? totalCost / b.outputQty : 0;
        const gstAmount = totalCost * GST_RATE;
        const costPerKgWithGst = b.outputQty > 0 ? (totalCost + gstAmount) / b.outputQty : 0;
        return {
          ...b,
          materials,
          costing: { materialCost, laborCost, canCost, totalCost, costPerKg, gstAmount, costPerKgWithGst },
        };
      })
    );
  };

  const saleNote = (sale, reversed) => {
    const who = sale.type === "sample" ? `sample to ${sale.customerName}` : `sale to ${sale.customerName}`;
    return reversed ? `Reversed — ${who}` : (sale.type === "sample" ? `Sample issued to ${sale.customerName}` : `Sold to ${sale.customerName}`);
  };

  const storedSale = (sale, extra) => {
    const { createProduct, ...rest } = sale;
    return extra ? { ...rest, ...extra } : rest;
  };

  const sellStock = (sale) => {
    const prepared = sale.createProduct
      ? ensureFinishedGood(items, sharedItems, { productId: sale.productId, productName: sale.productName, unit: sale.unit })
      : { items, sharedItems };
    const moved = applyFinishedGoodDelta(prepared.items, prepared.sharedItems, {
      productId: sale.productId,
      productName: sale.productName,
      delta: -sale.qty,
      note: saleNote(sale, false),
      by: sale.by,
      refSale: sale.id,
    });
    commitDocs({
      items: moved.items,
      sharedItems: moved.sharedItems,
      sales: [storedSale(sale), ...sales],
    });
  };

  const deleteSale = (id) => {
    if (!isBoss) return;
    const sale = sales.find((s) => s.id === id);
    if (!sale) return;
    const restored = applyFinishedGoodDelta(items, sharedItems, {
      productId: sale.productId,
      productName: sale.productName,
      delta: sale.qty,
      note: saleNote(sale, true),
      by: session.name,
      reversal: true,
      refSale: sale.id,
    });
    commitDocs({
      items: restored.items,
      sharedItems: restored.sharedItems,
      sales: sales.filter((s) => s.id !== id),
    });
  };

  // Edits a sale or sample issue. The restore is a reversal, the new
  // deduction is not floored, and a zero net keeps one edit line.
  const updateSale = (editedSale) => {
    if (!isBoss && !canEditSales) return;
    const original = sales.find((s) => s.id === editedSale.id);
    if (!original) return;

    const editTag = uid();
    const reversed = applyFinishedGoodDelta(items, sharedItems, {
      productId: original.productId,
      productName: original.productName,
      delta: original.qty,
      note: saleNote(original, true),
      by: session.name,
      editTag,
      reversal: true,
      refSale: editedSale.id,
    });
    const prepared = editedSale.createProduct
      ? ensureFinishedGood(reversed.items, reversed.sharedItems, { productId: editedSale.productId, productName: editedSale.productName, unit: editedSale.unit })
      : { items: reversed.items, sharedItems: reversed.sharedItems };
    const applied = applyFinishedGoodDelta(prepared.items, prepared.sharedItems, {
      productId: editedSale.productId,
      productName: editedSale.productName,
      delta: -editedSale.qty,
      note: saleNote(editedSale, false),
      by: session.name,
      editTag,
      refSale: editedSale.id,
    });
    const noteSuffix = editedSale.type === "sample" ? `sample to ${editedSale.customerName}` : `sale to ${editedSale.customerName}`;
    commitDocs({
      items: collapseEditHistory(applied.items, editTag, noteSuffix),
      sharedItems: collapseEditHistory(applied.sharedItems, editTag, noteSuffix),
      sales: sales.map((s) => (s.id === editedSale.id ? storedSale(editedSale, { editedBy: session.name, editedAt: new Date().toISOString() }) : s)),
    });
  };

  const saveRecipe = (recipe) => {
    const exists = recipes.some((row) => row.id === recipe.id);
    saveRecipes(exists ? recipes.map((row) => (row.id === recipe.id ? recipe : row)) : [recipe, ...recipes]);
  };

  const saveSupplier = (supplier) => {
    const exists = suppliers.some((row) => row.id === supplier.id);
    saveSuppliers(exists ? suppliers.map((row) => (row.id === supplier.id ? supplier : row)) : [supplier, ...suppliers]);
  };

  const createFinishedGood = ({ name, unit }) => {
    const item = {
      id: uid(),
      name: name.trim(),
      category: "Finished good",
      qty: 0,
      unit: unit || "kg",
      threshold: 0,
      costPerUnit: 0,
      supplier: { name: "", contact: "", leadTime: null },
      history: [],
    };
    addItem(item);
    return item;
  };

  const docNumber = (rows, date, suffix) => {
    const prefix = suffix ? `${divisionPrefix(brand)}/${suffix}` : divisionPrefix(brand);
    return nextDocNumber((rows || []).map((row) => row.number), date, prefix);
  };

  const rejectPlan = (plan) => {
    if (plan.reason === "over") window.alert("That quantity is more than what is still open.");
    else if (plan.reason === "price") window.alert("Each line needs a rate.");
    else if (plan.reason === "amount" || plan.reason === "over-voucher" || plan.reason === "bill" || plan.reason === "over-bill") window.alert("That allocation is more than the voucher or the open bill.");
    else window.alert("Add a quantity that is still open.");
    return false;
  };

  const saveCustomer = (customer) => {
    const list = books.customers;
    const exists = list.some((row) => row.id === customer.id);
    saveBooks({ customers: exists ? list.map((row) => (row.id === customer.id ? customer : row)) : [customer, ...list] });
  };

  const postPurchaseOrder = (draft) => {
    if (!dateAllowed(draft.date)) return false;
    const order = {
      id: uid(),
      number: docNumber(books.purchaseOrders, draft.date, "PO"),
      date: draft.date,
      supplierId: draft.supplierId,
      supplierName: draft.supplierName,
      lines: draft.lines,
      by: session.name,
      createdAt: new Date().toISOString(),
    };
    saveBooks({ purchaseOrders: [order, ...books.purchaseOrders] });
    recordAudit("create", "po", order.id, null, order);
  };

  const postGoodsReceipt = (draft) => {
    if (!dateAllowed(draft.date)) return false;
    const po = books.purchaseOrders.find((row) => row.id === draft.poId);
    const plan = planGoodsReceipt(po, books.goodsReceipts, draft.lines);
    if (!plan.ok) return rejectPlan(plan);
    const grn = {
      id: uid(),
      number: docNumber(books.goodsReceipts, draft.date, "GRN"),
      date: draft.date,
      poId: po.id,
      poNumber: po.number,
      supplierId: po.supplierId,
      supplierName: po.supplierName,
      lines: plan.lines.map((line) => ({ ...line, id: uid() })),
      by: session.name,
      createdAt: new Date().toISOString(),
    };
    const result = applyGoodsReceipt(grn, items, sharedItems, session.name);
    const lines = grn.lines.map((line) => {
      const posted = result.posted.find((row) => row.poLineId === line.poLineId);
      return posted ? { ...line, qty: posted.qty, rate: posted.rate, lotId: posted.lotId || null } : null;
    }).filter(Boolean);
    if (!lines.length) {
      window.alert("Nothing was received. The item needs to still be on the stock list.");
      return false;
    }
    commitDocs({
      items: result.nextItems,
      sharedItems: result.nextSharedItems,
      books: { goodsReceipts: [{ ...grn, lines }, ...books.goodsReceipts] },
    });
    recordAudit("create", "grn", grn.id, null, { ...grn, lines });
  };

  const postPurchaseBill = (draft) => {
    if (!dateAllowed(draft.date)) return false;
    const mine = books.goodsReceipts.filter((grn) => grn.supplierId === draft.supplierId);
    const plan = planPurchaseBill(mine, books.purchaseBills, draft.lines);
    if (!plan.ok) return rejectPlan(plan);
    const grnIds = [];
    plan.lines.forEach((line) => {
      const grn = mine.find((row) => (row.lines || []).some((item) => item.id === line.grnLineId));
      if (grn && !grnIds.includes(grn.id)) grnIds.push(grn.id);
    });
    const bill = {
      id: uid(),
      number: docNumber(books.purchaseBills, draft.date, "PB"),
      date: draft.date,
      supplierId: draft.supplierId,
      supplierName: draft.supplierName,
      grnIds,
      lines: plan.lines.map((line) => ({ ...line, id: uid() })),
      freight: Number(draft.freight) || 0,
      by: session.name,
      createdAt: new Date().toISOString(),
    };
    saveBooks({ purchaseBills: [bill, ...books.purchaseBills] });
    recordAudit("create", "bill", bill.id, null, bill);
  };

  const postSalesOrder = (draft) => {
    if (!dateAllowed(draft.date)) return false;
    const order = {
      id: uid(),
      number: docNumber(books.salesOrders, draft.date, "SO"),
      date: draft.date,
      customerId: draft.customerId || null,
      customerName: draft.customerName,
      lines: draft.lines,
      by: session.name,
      createdAt: new Date().toISOString(),
    };
    saveBooks({ salesOrders: [order, ...books.salesOrders] });
    recordAudit("create", "so", order.id, null, order);
  };

  const postChallan = (draft) => {
    if (!dateAllowed(draft.date)) return false;
    const order = books.salesOrders.find((row) => row.id === draft.soId);
    const plan = planChallan(order, books.challans, draft.lines);
    if (!plan.ok) return rejectPlan(plan);
    const challan = {
      id: uid(),
      number: docNumber(books.challans, draft.date, "DC"),
      date: draft.date,
      soId: order.id,
      soNumber: order.number,
      customerId: order.customerId || null,
      customerName: order.customerName,
      lines: plan.lines.map((line) => ({ ...line, id: uid() })),
      by: session.name,
      createdAt: new Date().toISOString(),
    };
    const result = applyChallanStock(challan, items, sharedItems, session.name);
    const lines = result.lines.filter((line) => line.posted);
    if (!lines.length) {
      window.alert("Nothing was delivered. The item needs to still be on the stock list.");
      return false;
    }
    commitDocs({
      items: result.nextItems,
      sharedItems: result.nextSharedItems,
      books: { challans: [{ ...challan, lines }, ...books.challans] },
    });
    recordAudit("create", "challan", challan.id, null, { ...challan, lines });
  };

  const postInvoice = (draft) => {
    if (!dateAllowed(draft.date)) return false;
    const mine = books.challans.filter((challan) => (draft.customerId ? challan.customerId === draft.customerId : challan.customerName === draft.customerName));
    const plan = planSalesInvoice(mine, books.invoices, draft.lines);
    if (!plan.ok) return rejectPlan(plan);
    const challanIds = [];
    plan.lines.forEach((line) => {
      const challan = mine.find((row) => (row.lines || []).some((item) => item.id === line.challanLineId));
      if (challan && !challanIds.includes(challan.id)) challanIds.push(challan.id);
    });
    const invoice = {
      id: uid(),
      number: docNumber(books.invoices, draft.date, ""),
      date: draft.date,
      customerId: draft.customerId || null,
      customerName: draft.customerName,
      challanIds,
      lines: plan.lines.map((line) => ({ ...line, id: uid() })),
      by: session.name,
      createdAt: new Date().toISOString(),
    };
    saveBooks({ invoices: [invoice, ...books.invoices] });
    recordAudit("create", "invoice", invoice.id, null, invoice);
  };

  const postVoucher = (draft) => {
    if (!dateAllowed(draft.date)) return false;
    const ledger = buildPartyLedger({
      party: draft.party,
      partyKind: draft.partyKind,
      sales,
      invoices: books.invoices,
      purchases,
      bills: books.purchaseBills,
      vouchers: books.vouchers,
      notes: books.notes,
      asOf: draft.date,
    });
    const plan = planVoucher({ amount: draft.amount, allocations: draft.allocations, openBills: ledger.bills });
    if (!plan.ok) return rejectPlan(plan);
    const voucher = {
      id: uid(),
      type: draft.type,
      number: docNumber(books.vouchers, draft.date, draft.type === "payment" ? "PV" : "RV"),
      date: draft.date,
      partyKind: draft.partyKind,
      partyId: draft.partyId || null,
      partyName: draft.partyName,
      amount: round2(Number(draft.amount) || 0),
      mode: draft.mode || "cash",
      ref: (draft.ref || "").trim(),
      allocations: plan.allocations,
      by: session.name,
      createdAt: new Date().toISOString(),
    };
    saveBooks({ vouchers: [voucher, ...books.vouchers] });
    recordAudit("create", "voucher", voucher.id, null, voucher);
  };

  const postNote = (draft) => {
    if (!dateAllowed(draft.date)) return false;
    let line = null;
    if (draft.effect === "rate") {
      if (!(Number(draft.amount) > 0)) {
        window.alert("Enter the amount of the rate difference.");
        return false;
      }
      line = { id: uid(), effect: "rate", amount: round2(draft.amount), itemName: "Rate difference" };
    } else if (draft.partyKind === "supplier") {
      const plan = planSupplierReturn(draft.sourceLine, books.notes, draft.qty);
      if (!plan.ok) return rejectPlan(plan);
      line = { ...plan.line, id: uid() };
    } else {
      const plan = planCustomerReturn(draft.sourceLine, books.notes, draft.qty);
      if (!plan.ok) return rejectPlan(plan);
      line = { ...plan.line, id: uid() };
    }
    const note = {
      id: uid(),
      kind: draft.kind,
      number: docNumber(books.notes, draft.date, draft.kind === "debit" ? "DN" : "CN"),
      date: draft.date,
      partyKind: draft.partyKind,
      partyId: draft.partyId || null,
      partyName: draft.partyName,
      againstId: draft.againstId || null,
      lines: [line],
      by: session.name,
      createdAt: new Date().toISOString(),
    };
    const result = applyNoteStock(note, items, sharedItems, session.name);
    const patch = { notes: [note, ...books.notes] };
    if (result.itemsChanged || result.sharedChanged) {
      commitDocs({ items: result.nextItems, sharedItems: result.nextSharedItems, books: patch });
    } else {
      saveBooks(patch);
    }
    recordAudit("create", "note", note.id, null, note);
  };

  const printInvoice = (invoice) => {
    const party = books.customers.find((row) => row.id && row.id === invoice.customerId) || { name: invoice.customerName, address: "" };
    const html = buildInvoiceHTML({ invoice, party, divisionLabel: meta.label });
    const win = window.open("", "_blank");
    if (!win) return;
    win.document.write(html);
    win.document.close();
  };

  const recordAudit = (action, docType, docId, before, after) => {
    const entry = auditEntry({ by: session?.name, role: session?.role, action, docType, docId, before, after });
    saveAudit([entry, ...(auditEntries || [])].slice(0, 500));
  };

  const dateAllowed = (date) => {
    if (!periodLocked(date, books.periodLock)) return true;
    window.alert("That date is in a locked period.");
    return false;
  };

  const bookField = {
    po: "purchaseOrders",
    grn: "goodsReceipts",
    bill: "purchaseBills",
    so: "salesOrders",
    challan: "challans",
    invoice: "invoices",
    voucher: "vouchers",
    note: "notes",
  };

  const cancelDocument = (kind, doc) => {
    if (!dateAllowed(doc.date)) return;
    const reason = cancelBlocker(kind, doc, books);
    if (reason) {
      window.alert("This is already used by a later document, so cancel that one first.");
      return;
    }
    let stock = null;
    if (kind === "grn") stock = reverseGoodsReceipt(doc, items, sharedItems, session.name);
    else if (kind === "challan") stock = reverseChallanStock(doc, items, sharedItems, session.name);
    else if (kind === "note") stock = reverseNoteStock(doc, items, sharedItems, session.name);
    if (stock && !stock.ok) {
      window.alert("The stock is no longer on the same lots, so this cannot be cancelled.");
      return;
    }
    const next = prepareCancel(doc, session.name, new Date().toISOString());
    const field = bookField[kind];
    const patch = { [field]: (books[field] || []).map((row) => (row.id === doc.id ? next : row)) };
    if (stock) commitDocs({ items: stock.nextItems, sharedItems: stock.nextSharedItems, books: patch });
    else saveBooks(patch);
    recordAudit("cancel", kind, doc.id, doc, next);
  };

  const editGrn = (doc, lines) => {
    if (!dateAllowed(doc.date)) return;
    const result = reviseGoodsReceipt(doc, lines, items, sharedItems, session.name);
    if (!result.ok) {
      window.alert("That quantity is no longer on the same lot.");
      return;
    }
    const next = prepareEdit(doc, { lines: result.lines }, session.name, new Date().toISOString());
    commitDocs({
      items: result.nextItems,
      sharedItems: result.nextSharedItems,
      books: { goodsReceipts: books.goodsReceipts.map((row) => (row.id === doc.id ? next : row)) },
    });
    recordAudit("edit", "grn", doc.id, doc, next);
  };

  const editVoucher = (doc, amount) => {
    if (!dateAllowed(doc.date)) return;
    const allocated = round2((doc.allocations || []).reduce((sum, row) => sum + (Number(row.amount) || 0), 0));
    if (amount + 1e-9 < allocated) {
      window.alert("That amount is less than what is already allocated to bills.");
      return;
    }
    const next = prepareEdit(doc, { amount: round2(amount) }, session.name, new Date().toISOString());
    saveBooks({ vouchers: (books.vouchers || []).map((row) => (row.id === doc.id ? next : row)) });
    recordAudit("edit", "voucher", doc.id, doc, next);
  };

  const saveJournal = (draft) => {
    if (!dateAllowed(draft.date)) return;
    const amount = round2(Number(draft.amount) || 0);
    const voucher = {
      id: uid(),
      type: draft.type,
      number: docNumber(books.journals, draft.date, draft.type === "contra" ? "CV" : draft.type === "journal" ? "JV" : "EV"),
      date: draft.date,
      amount,
      narration: draft.narration || "",
      accountId: draft.accountId,
      paidFrom: draft.paidFrom || "cash",
      fromAccount: draft.fromAccount || draft.paidFrom || "cash",
      toAccount: draft.toAccount || "bank",
      by: session.name,
      createdAt: new Date().toISOString(),
    };
    if (draft.type === "journal") {
      voucher.lines = [
        { accountId: draft.accountId, debit: amount, credit: 0 },
        { accountId: draft.paidFrom || "cash", debit: 0, credit: amount },
      ];
    }
    saveBooks({ journals: [voucher, ...(books.journals || [])] });
    recordAudit("create", draft.type, voucher.id, null, voucher);
  };

  const saveAccountHead = (head) => {
    saveBooks({ accounts: [...(books.accounts || []).filter((row) => row.id !== head.id), head] });
  };

  const saveGodown = (name) => {
    const row = { id: uid(), name, isDefault: false };
    const stored = (books.godowns || []).some((item) => item.isDefault || item.id === "main") ? books.godowns : [{ id: "main", name: "Main store", isDefault: true }, ...(books.godowns || [])];
    saveBooks({ godowns: [...stored, row] });
    recordAudit("create", "godown", row.id, null, row);
  };

  const saveTransfer = (draft) => {
    if (!dateAllowed(draft.date)) return;
    const transfer = { id: uid(), number: docNumber(books.transfers, draft.date, "GT"), ...draft, by: session.name, createdAt: new Date().toISOString() };
    saveBooks({ transfers: [transfer, ...(books.transfers || [])] });
    recordAudit("create", "transfer", transfer.id, null, transfer);
  };

  const lockPeriod = (until) => {
    if (!access.admin || !until) return;
    const periodLock = { until, by: session.name, at: new Date().toISOString() };
    saveBooks({ periodLock });
    recordAudit("create", "periodLock", until, books.periodLock, periodLock);
  };

  const applyMerge = async (keepId, duplicateIds) => {
    if (!isBoss) return;
    if (!window.confirm("Merge these items? Duplicates stay in the data, marked merged, and drop off the lists.")) return;
    const prodHooks = { urbnfettch: urbnfettchProd, homecare: homecareProd, textiles: textilesProd };
    const salesHooks = { urbnfettch: urbnfettchSales, homecare: homecareSales, textiles: textilesSales };
    const recordsByBrand = {};
    Object.keys(BRANDS).forEach((key) => {
      recordsByBrand[key] = {
        batches: prodHooks[key].batches,
        sales: salesHooks[key].sales,
        recipes: mastersByBrand[key].recipes.rows,
        purchases: mastersByBrand[key].purchases.rows,
        suppliers: mastersByBrand[key].suppliers.rows,
      };
    });
    const result = applyItemMerge({ keepId, duplicateIds, items, sharedItems, recordsByBrand });
    if (!result.ok) return;

    const itemsChanged = listChanged(items, result.items);
    const sharedChanged = listChanged(sharedItems, result.sharedItems);
    if (itemsChanged) save(result.items, { persist: false });
    if (sharedChanged) saveShared(result.sharedItems, { persist: false });

    const docWrites = [];
    Object.keys(BRANDS).forEach((key) => {
      const prev = recordsByBrand[key];
      const next = result.recordsByBrand[key];
      if (listChanged(prev.batches, next.batches)) {
        prodHooks[key].save(next.batches, { persist: false });
        if (key === brand) saveBatches(next.batches, { persist: false });
        docWrites.push(["production", key, { batches: sanitize(next.batches) }]);
      }
      if (listChanged(prev.sales, next.sales)) {
        salesHooks[key].save(next.sales, { persist: false });
        if (key === brand) saveSales(next.sales, { persist: false });
        docWrites.push(["sales", key, { sales: sanitize(next.sales) }]);
      }
      if (listChanged(prev.recipes, next.recipes)) {
        mastersByBrand[key].recipes.save(next.recipes, { persist: false });
        docWrites.push(["recipes", key, { recipes: sanitize(next.recipes) }]);
      }
      if (listChanged(prev.purchases, next.purchases)) {
        mastersByBrand[key].purchases.save(next.purchases, { persist: false });
        docWrites.push(["purchases", key, { purchases: sanitize(next.purchases) }]);
      }
      if (listChanged(prev.suppliers, next.suppliers)) {
        mastersByBrand[key].suppliers.save(next.suppliers, { persist: false });
        docWrites.push(["suppliers", key, { suppliers: sanitize(next.suppliers) }]);
      }
    });

    const writeAll = (writer, sharedPayload) => {
      if (itemsChanged) writer.set(doc(db, "inventory", brand), { items: sanitize(result.items) });
      if (sharedChanged) writer.set(doc(db, "inventory", "shared"), { items: sanitize(sharedPayload) });
      docWrites.forEach(([collectionName, id, data]) => writer.set(doc(db, collectionName, id), data));
    };
    try {
      if (sharedChanged && (typeof navigator === "undefined" || navigator.onLine !== false)) {
        await runTransaction(db, async (tx) => {
          const snap = await tx.get(doc(db, "inventory", "shared"));
          const serverItems = snap.exists() ? snap.data().items || [] : [];
          writeAll(tx, patchSharedItems(serverItems, sharedItems, result.sharedItems));
        });
      } else {
        const wb = writeBatch(db);
        writeAll(wb, result.sharedItems);
        await wb.commit();
      }
      setShowMerge(false);
    } catch (e) {
      console.error("Failed to save merge", e);
      if (!sharedChanged || !isOfflineError(e)) return;
      try {
        const wb = writeBatch(db);
        writeAll(wb, result.sharedItems);
        await wb.commit();
        setShowMerge(false);
      } catch (fallbackError) {
        console.error("Failed to queue offline merge", fallbackError);
      }
    }
  };

  const downloadBackup = async () => {
    if (!canBackupData || backupState === "saving") return;
    setBackupState("saving");
    try {
      const readDoc = async (collection, id) => {
        const snap = await getDoc(doc(db, collection, id));
        return snap.exists() ? snap.data() : null;
      };
      const brandKeys = Object.keys(BRANDS);
      const brandsData = {};
      for (const b of brandKeys) {
        brandsData[b] = {
          items: (await readDoc("inventory", b))?.items || [],
          production: (await readDoc("production", b))?.batches || [],
          sales: (await readDoc("sales", b))?.sales || [],
          orders: (await readDoc("orders", b))?.orders || [],
          labTests: (await readDoc("lab", b))?.tests || [],
          samples: (await readDoc("samples", b))?.samples || [],
          recipes: (await readDoc("recipes", b))?.recipes || [],
          suppliers: (await readDoc("suppliers", b))?.suppliers || [],
          purchases: (await readDoc("purchases", b))?.purchases || [],
          books: (await readDoc("books", b)) || {},
          audit: (await readDoc("audit", b))?.entries || [],
        };
      }
      const backup = {
        generatedAt: new Date().toISOString(),
        generatedBy: session.name,
        sharedItems: (await readDoc("inventory", "shared"))?.items || [],
        logins: (await readDoc("activity", "logins"))?.entries || [],
        brands: brandsData,
      };
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `urbnfettch-backup-${todayStr()}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setBackupState("done");
    } catch (e) {
      console.error("Backup failed", e);
      setBackupState("error");
    } finally {
      setTimeout(() => setBackupState("idle"), 2500);
    }
  };

  const addLabTest = (test) => {
    saveTests([test, ...tests]);
    setLabResetKey((k) => k + 1);
  };
  const deleteLabTest = (id) => {
    if (!isBoss) return;
    saveTests(tests.filter((t) => t.id !== id));
  };
  const updateLabTest = (editedTest) => {
    if (!isBoss) return;
    const finalTest = { ...editedTest, editedBy: session.name, editedAt: new Date().toISOString() };
    saveTests(tests.map((t) => (t.id === editedTest.id ? finalTest : t)));
  };

  const addSample = (sample) => saveSamples([{ ...sample, qtyRemaining: sample.qtyReceived }, ...samples]);
  // Adjusts qtyRemaining by the same delta as the qty-received correction,
  // so already-logged usage/issue history isn't reset or disturbed by the edit.
  const updateSample = (editedSample) => {
    if (!isBoss) return;
    const original = samples.find((s) => s.id === editedSample.id);
    if (!original) return;
    const oldRemaining = original.qtyRemaining != null ? original.qtyRemaining : original.qtyReceived;
    const newRemaining = round2(oldRemaining + (editedSample.qtyReceived - original.qtyReceived));
    saveSamples(samples.map((s) => (s.id === editedSample.id ? { ...editedSample, qtyRemaining: newRemaining } : s)));
  };
  const updateSampleStatus = (id, status) => saveSamples(samples.map((s) => (s.id === id ? { ...s, status } : s)));
  const logSampleUsage = (id, qty, note, type = "used") => {
    saveSamples(
      samples.map((s) => {
        if (s.id !== id) return s;
        const remaining = s.qtyRemaining != null ? s.qtyRemaining : s.qtyReceived;
        return {
          ...s,
          qtyRemaining: round2(Math.max(0, remaining - qty)),
          history: [
            { id: uid(), qty, note, type, date: new Date().toISOString(), by: session.name },
            ...(s.history || []),
          ],
        };
      })
    );
  };
  // Incoming lab samples are not finished-goods stock, so removing one does
  // not put product back. A sample issued from stock is a sales row
  // (type "sample") and deleteSale restores that.
  const deleteSample = (id) => {
    if (!isBoss) return;
    saveSamples(samples.filter((s) => s.id !== id));
  };

  const addOrder = (order) => saveOrders([order, ...orders]);
  const updateOrderStatus = (id, status) => saveOrders(orders.map((o) => (o.id === id ? { ...o, status } : o)));
  const deleteOrder = (id) => {
    if (!isBoss) return;
    saveOrders(orders.filter((o) => o.id !== id));
  };

  useEffect(() => {
    if (!canBackupData || !session) return;
    const key = "urbnfettch-auto-backup-date";
    const today = todayStr();
    try {
      if (localStorage.getItem(key) === today) return;
      localStorage.setItem(key, today);
    } catch {
      return;
    }
    downloadBackup();
  }, [canBackupData, session]);

  if (!session) return <PinGate onLogin={handleLogin} />;

  return (
    <div className="min-h-screen w-full" style={{ background: "#ffffff", fontFamily: "'Inter', system-ui, sans-serif" }}>
      <div className="px-4 pt-6 pb-4" style={{ borderBottom: "1px solid #00000010" }}>
        <div className="flex items-center justify-between mb-4">
          <Wordmark />
          <div className="flex items-center gap-3">
            {canBackupData && (
              <button
                onClick={downloadBackup}
                disabled={backupState === "saving"}
                aria-label="Backup all data"
                title="Backup all data"
                className="flex items-center gap-1 text-[11px]"
                style={{ color: backupState === "done" ? "#2E9E5B" : backupState === "error" ? "#D1453B" : "#6B7280" }}
              >
                <Download size={11} />
                {backupState === "saving" ? "Saving…" : backupState === "done" ? "Saved" : backupState === "error" ? "Failed" : "Backup"}
              </button>
            )}
            <button onClick={() => saveSession(null)} className="flex items-center gap-1 text-[11px] text-zinc-500">
              {isBoss && <Shield size={11} style={{ color: meta.accent }} />}
              <User size={11} /> {session.name}
            </button>
          </div>
        </div>
        {!isHomecareOrdersOnly && (
          <div className="flex gap-2">
            {Object.entries(BRANDS).map(([key, b]) => (
              <button
                key={key}
                onClick={() => { setBrand(key); setFilter("All"); }}
                className="flex-1 text-left rounded-xl px-3 py-2.5 transition-colors"
                style={{
                  background: brand === key ? b.accentDim : "#F7F8F7",
                  border: `1px solid ${brand === key ? b.accent : "#00000012"}`,
                }}
              >
                <div className="text-sm font-bold" style={{ color: brand === key ? b.accent : "#6B7280" }}>
                  {b.label}
                </div>
                <div className="text-[10px] text-zinc-500 mt-0.5 leading-tight">{b.sub}</div>
              </button>
            ))}
          </div>
        )}
      </div>

      {lowStock.length > 0 && !isHomecareOrdersOnly && (
        <div className="mx-4 mt-3 rounded-lg px-3 py-2 flex items-center gap-2" style={{ background: "#D1453B14", border: "1px solid #D1453B30" }}>
          <AlertTriangle size={14} style={{ color: "#D1453B" }} />
          <span className="text-xs text-zinc-700">
            {lowStock.length} item{lowStock.length > 1 ? "s" : ""} at or below reorder point
          </span>
        </div>
      )}

      <div className="flex gap-1 px-4 mt-4 overflow-x-auto">
        {navGroups.map((g) => (
          <button
            key={g.key}
            onClick={() => setTab(g.tabs.includes(tab) ? tab : g.tabs[0])}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium transition-colors whitespace-nowrap"
            style={{ background: activeGroup.key === g.key ? meta.accent : "transparent", color: activeGroup.key === g.key ? "#ffffff" : "#6B7280" }}
          >
            <g.icon size={12} /> {g.label}
          </button>
        ))}
      </div>

      {activeGroup.tabs.length > 1 && (
        <div className="flex gap-1 px-4 mt-1.5 overflow-x-auto">
          {activeGroup.tabs.map((tKey) => {
            const t = TAB_META[tKey];
            return (
              <button
                key={tKey}
                onClick={() => setTab(tKey)}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors whitespace-nowrap"
                style={{
                  background: tab === tKey ? `${meta.accent}18` : "transparent",
                  color: tab === tKey ? meta.accent : "#8A8F98",
                  border: tab === tKey ? `1px solid ${meta.accent}40` : "1px solid transparent",
                }}
              >
                <t.icon size={11} /> {t.label}
              </button>
            );
          })}
        </div>
      )}

      {tab === "items" && (
        <div className="flex items-center justify-between gap-2 px-4 mt-3">
          <div className="flex gap-1.5 overflow-x-auto">
            {["All", "Low stock", ...CATEGORIES].map((f) => (
              <button
                key={f}
                onClick={() => setFilter(f)}
                className="px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition-colors"
                style={{
                  background: filter === f ? meta.accent : "transparent",
                  color: filter === f ? "#ffffff" : "#6B7280",
                  border: filter === f ? "none" : "1px solid #00000014",
                }}
              >
                {f}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <button
              onClick={() => {
                const filterLabel = filter === "All" ? "All Items" : filter === "Low stock" ? "Low Stock Items" : `${filter} Items`;
                const win = window.open("", "_blank");
                if (!win) return;
                win.document.write(buildItemsReportHTML(visible, meta.label, filterLabel, canViewCosting));
                win.document.close();
              }}
              className="flex items-center gap-1 text-[11px] text-zinc-500"
            >
              <Download size={13} /> Save PDF
            </button>
            {isBoss && (
              <button
                onClick={() => setShowMerge(!showMerge)}
                className="flex items-center gap-1 text-[11px] text-zinc-500"
              >
                <GitMerge size={13} /> Merge
              </button>
            )}
            {isBoss && (
              <button
                onClick={() => setShowBulkImport(!showBulkImport)}
                className="flex items-center gap-1 text-[11px] text-zinc-500"
              >
                <UploadCloud size={13} /> Bulk import
              </button>
            )}
          </div>
        </div>
      )}

      <div className="px-4 py-4 pb-40">
        {loading || sharedLoading ? (
          <div className="text-center text-zinc-400 text-sm py-10">Loading…</div>
        ) : tab === "dashboard" && isBoss ? (
          <Dashboard meta={meta} items={combined} batches={batches} sales={sales} canViewCosting={canViewCosting} />
        ) : tab === "overview" && isBoss ? (
          <CombinedDashboard brandsData={allBrandsData} sharedItems={liveShared} canViewCosting={canViewCosting} />
        ) : tab === "stocklist" && isBoss ? (
          <StockListView brandsData={allBrandsData} sharedItems={liveShared} canViewCosting={canViewCosting} />
        ) : tab === "items" ? (
          <>
            {showMerge && (
              <MergeItemsTool
                accent={meta.accent}
                items={items}
                sharedItems={sharedItems}
                recordsByBrand={Object.fromEntries(Object.keys(BRANDS).map((key) => {
                  const prodHooks = { urbnfettch: urbnfettchProd, homecare: homecareProd, textiles: textilesProd };
                  const salesHooks = { urbnfettch: urbnfettchSales, homecare: homecareSales, textiles: textilesSales };
                  return [key, {
                    batches: prodHooks[key].batches,
                    sales: salesHooks[key].sales,
                    recipes: mastersByBrand[key].recipes.rows,
                    purchases: mastersByBrand[key].purchases.rows,
                    suppliers: mastersByBrand[key].suppliers.rows,
                  }];
                }))}
                onApply={applyMerge}
              />
            )}
            {showBulkImport && (
              <BulkImportForm
                accent={meta.accent}
                name={session.name}
                onClose={() => setShowBulkImport(false)}
                onImport={bulkAddItems}
              />
            )}
            {showForm && <ItemForm accent={meta.accent} name={session.name} canEnterPrice={canEnterPrice} onClose={() => setShowForm(false)} onAdd={addItem} />}
            {visible.length === 0 && !showForm && (
              <div className="text-center py-14">
                <Package size={28} className="mx-auto text-zinc-300 mb-2" />
                <p className="text-sm text-zinc-500">
                  {combined.length === 0
                    ? `No inventory tracked for ${meta.label} yet.`
                    : (filter === "All" || filter === "Finished good") && combined.some(isSoldOutFG)
                    ? "All finished goods are sold out right now."
                    : "Nothing matches this filter."}
                </p>
                {combined.length === 0 && (
                  <p className="text-xs text-zinc-400 mt-1">Tap + to add your first item.</p>
                )}
              </div>
            )}
            <div className="space-y-2">
              {visible.map((item) => (
                <ItemCard key={item.id} item={item} accent={meta.accent} name={session.name} isBoss={isBoss} canViewCosting={canViewCosting} canEnterPrice={canEnterPrice} batches={batches} sales={sales} brandLabel={meta.label} godowns={godownList(books.godowns)} onUpdate={updateItem} onDelete={deleteItem} />
              ))}
            </div>
          </>
        ) : tab === "orders" ? (
          <>
            {showOrderForm && (
              <OrderForm
                accent={meta.accent}
                name={session.name}
                finishedGoods={finishedGoods}
                onClose={() => setShowOrderForm(false)}
                onSubmit={addOrder}
              />
            )}
            {visibleOrders.length === 0 && !showOrderForm && (
              <div className="text-center py-14">
                <ClipboardList size={28} className="mx-auto text-zinc-300 mb-2" />
                <p className="text-sm text-zinc-500">
                  {isHomecareOrdersOnly ? "You haven't logged any orders yet." : `No orders logged yet for ${meta.label}.`}
                </p>
                <p className="text-xs text-zinc-400 mt-1">Tap + to log a new customer order.</p>
              </div>
            )}
            <div className="space-y-2">
              {visibleOrders.map((order) => (
                <OrderCard
                  key={order.id}
                  order={order}
                  accent={meta.accent}
                  isBoss={isBoss}
                  onUpdateStatus={isHomecareOrdersOnly ? null : updateOrderStatus}
                  onDelete={deleteOrder}
                />
              ))}
            </div>
          </>
        ) : tab === "production" ? (
          <>
            {(showProdForm || editingBatch) && (
              <ProductionForm
                accent={meta.accent}
                name={session.name}
                rawMaterials={rawMaterials}
                containers={containers}
                finishedGoods={finishedGoods}
                batches={batches}
                recipes={recipes}
                canViewCosting={canViewCosting}
                editingBatch={editingBatch}
                onClose={() => { setShowProdForm(false); setEditingBatch(null); }}
                onSubmit={editingBatch ? updateBatch : logProduction}
              />
            )}
            {batches.length === 0 && !showProdForm && !editingBatch && (
              <div className="text-center py-14">
                <Factory size={28} className="mx-auto text-zinc-300 mb-2" />
                <p className="text-sm text-zinc-500">No production logged yet for {meta.label}.</p>
                <p className="text-xs text-zinc-400 mt-1">Tap + to log your first batch.</p>
              </div>
            )}
            <div className="space-y-2">
              {batches.map((batch) => (
                <ProductionCard
                  key={batch.id}
                  batch={batch}
                  accent={meta.accent}
                  isBoss={isBoss}
                  canViewCosting={canViewCosting}
                  canEditProduction={canEditProduction}
                  tests={tests}
                  recipes={recipes}
                  onDelete={deleteBatch}
                  onUpdateCosting={updateBatchCosting}
                  onEdit={(b) => { setEditingBatch(b); setShowProdForm(false); }}
                />
              ))}
            </div>
          </>
        ) : tab === "recipes" ? (
          <RecipeBook
            accent={meta.accent}
            name={session.name}
            recipes={recipes}
            finishedGoods={finishedGoods}
            rawMaterials={rawMaterials}
            onCreateProduct={createFinishedGood}
            onSave={saveRecipe}
          />
        ) : tab === "purchases" && canEnterPrice ? (
          <PurchasesScreen
            accent={meta.accent}
            suppliers={suppliers}
            purchases={purchases}
            items={combined}
            onSaveSupplier={saveSupplier}
            purchaseOrders={books.purchaseOrders}
            goodsReceipts={books.goodsReceipts}
            purchaseBills={books.purchaseBills}
            onSavePo={postPurchaseOrder}
            onSaveGrn={postGoodsReceipt}
            onSaveBill={postPurchaseBill}
          />
        ) : tab === "costing" && canViewCosting ? (
          <div className="space-y-3">
            <div className="flex gap-1.5">
              {[{ key: "dashboard", label: "Dashboard" }, { key: "trial", label: "Trial calculator" }].map((view) => (
                <button
                  key={view.key}
                  onClick={() => setCostView(view.key)}
                  className="px-3 py-1.5 rounded-full text-xs font-medium"
                  style={{
                    background: costView === view.key ? meta.accent : "transparent",
                    color: costView === view.key ? "#ffffff" : "#6B7280",
                    border: costView === view.key ? "none" : "1px solid #00000014",
                  }}
                >
                  {view.label}
                </button>
              ))}
            </div>
            {costView === "trial" ? (
              <CostCalculator accent={meta.accent} rawMaterials={rawMaterials} containers={containers} />
            ) : (
              <CostingDashboard accent={meta.accent} items={combined} batches={batches} purchases={purchases} />
            )}
          </div>
        ) : tab === "sales" ? (
          <>
            {canIssueSample && (
              <div className="flex justify-end mb-3">
                <button
                  onClick={() => { setShowSalesForm(false); setEditingSale(null); setShowSampleIssueForm(true); }}
                  className="flex items-center gap-1 text-[11px] text-zinc-500"
                >
                  <FlaskConical size={13} /> Issue sample
                </button>
              </div>
            )}
            {(showSalesForm || (editingSale && editingSale.type !== "sample")) && (
              <SalesForm
                accent={meta.accent}
                name={session.name}
                finishedGoods={finishedGoods}
                batches={batches}
                editingSale={editingSale && editingSale.type !== "sample" ? editingSale : null}
                onClose={() => { setShowSalesForm(false); setEditingSale(null); }}
                onSubmit={editingSale ? updateSale : sellStock}
              />
            )}
            {(showSampleIssueForm || (editingSale && editingSale.type === "sample")) && (
              <SampleIssueForm
                accent={meta.accent}
                name={session.name}
                finishedGoods={finishedGoods}
                batches={batches}
                editingSale={editingSale && editingSale.type === "sample" ? editingSale : null}
                onClose={() => { setShowSampleIssueForm(false); setEditingSale(null); }}
                onSubmit={editingSale ? updateSale : sellStock}
              />
            )}
            {sales.length === 0 && !showSalesForm && !showSampleIssueForm && !editingSale && (
              <div className="text-center py-14">
                <ShoppingCart size={28} className="mx-auto text-zinc-300 mb-2" />
                <p className="text-sm text-zinc-500">No sales logged yet for {meta.label}.</p>
                <p className="text-xs text-zinc-400 mt-1">Tap + to log your first sale.</p>
              </div>
            )}
            <div className="space-y-2">
              {sales.map((sale) => (
                <SalesCard key={sale.id} sale={sale} accent={meta.accent} isBoss={isBoss} canEditSales={canEditSales} onEdit={(s) => { setEditingSale(s); setShowSalesForm(false); setShowSampleIssueForm(false); }} onDelete={deleteSale} />
              ))}
            </div>
          </>
        ) : tab === "billing" ? (
          <SalesDesk
            accent={meta.accent}
            brandLabel={meta.label}
            customers={books.customers}
            sales={sales}
            orders={orders}
            salesOrders={books.salesOrders}
            challans={books.challans}
            invoices={books.invoices}
            items={combined}
            onSaveOrder={postSalesOrder}
            onSaveChallan={postChallan}
            onSaveInvoice={postInvoice}
            onPrint={printInvoice}
          />
        ) : tab === "accounts" ? (
          <AccountsDesk
            accent={meta.accent}
            customers={books.customers}
            suppliers={suppliers}
            sales={sales}
            orders={orders}
            purchases={purchases}
            books={books}
            canSeePurchaseMoney={canEnterPrice}
            onSaveCustomer={saveCustomer}
            onSaveVoucher={postVoucher}
            onSaveNote={postNote}
          />
        ) : tab === "today" ? (
          <DailySummaryScreen sales={sales} vouchers={books.vouchers} batches={batches} items={combined} customers={books.customers} invoices={books.invoices} notes={books.notes} />
        ) : tab === "reminders" ? (
          <RemindersScreen accent={meta.accent} customers={books.customers} sales={sales} orders={orders} invoices={books.invoices} vouchers={books.vouchers} notes={books.notes} />
        ) : tab === "books" && access.reports ? (
          <BooksScreen accent={meta.accent} books={books} sales={sales} purchases={purchases} onSaveJournal={saveJournal} onSaveAccount={saveAccountHead} />
        ) : tab === "reports" && access.reports ? (
          <ReportsScreen accent={meta.accent} books={books} sales={sales} purchases={purchases} items={combined} />
        ) : tab === "corrections" ? (
          <CorrectionsScreen accent={meta.accent} books={books} onCancel={cancelDocument} onEditGrn={editGrn} onEditVoucher={editVoucher} />
        ) : tab === "godowns" ? (
          <GodownScreen accent={meta.accent} books={books} items={combined} onSaveGodown={saveGodown} onSaveTransfer={saveTransfer} />
        ) : tab === "expiry" ? (
          <ExpiryScreen items={combined} batches={batches} />
        ) : tab === "audit" && access.admin ? (
          <AuditScreen accent={meta.accent} entries={auditEntries} lock={books.periodLock} onLock={lockPeriod} />
        ) : tab === "lab" ? (
          <>
            {!samplesOnly && (
              <div className="flex gap-1.5 mb-3">
                {[{ key: "tests", label: "Tests" }, { key: "samples", label: "Samples" }].map((s) => (
                  <button
                    key={s.key}
                    onClick={() => setLabSubTab(s.key)}
                    className="px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition-colors"
                    style={{
                      background: labSubTab === s.key ? meta.accent : "transparent",
                      color: labSubTab === s.key ? "#ffffff" : "#6B7280",
                      border: labSubTab === s.key ? "none" : "1px solid #00000014",
                    }}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            )}

            {labSubTab === "tests" && !samplesOnly ? (
              <>
                {(showLabForm || editingTest) && (
                  <LabForm
                    accent={meta.accent}
                    name={session.name}
                    editingTest={editingTest}
                    batches={batches}
                    recipes={recipes}
                    finishedGoods={finishedGoods}
                    onClose={() => { setShowLabForm(false); setEditingTest(null); }}
                    onSubmit={editingTest ? updateLabTest : addLabTest}
                  />
                )}
                {tests.length === 0 && !showLabForm && !editingTest && (
                  <div className="text-center py-14">
                    <FlaskConical size={28} className="mx-auto text-zinc-300 mb-2" />
                    <p className="text-sm text-zinc-500">No lab tests logged yet for {meta.label}.</p>
                    <p className="text-xs text-zinc-400 mt-1">Tap + to log your first test.</p>
                  </div>
                )}
                <div className="space-y-2">
                  {tests.map((test) => (
                    <LabCard
                      key={test.id}
                      test={test}
                      accent={meta.accent}
                      brandLabel={meta.label}
                      isBoss={isBoss}
                      onDelete={deleteLabTest}
                      onEdit={(t) => { setEditingTest(t); setShowLabForm(false); }}
                    />
                  ))}
                </div>
              </>
            ) : (
              <>
                {(showSampleForm || editingSample) && (
                  <SampleForm
                    accent={meta.accent}
                    name={session.name}
                    editingSample={editingSample}
                    onClose={() => { setShowSampleForm(false); setEditingSample(null); }}
                    onSubmit={editingSample ? updateSample : addSample}
                  />
                )}
                {samples.length === 0 && !showSampleForm && !editingSample && (
                  <div className="text-center py-14">
                    <Inbox size={28} className="mx-auto text-zinc-300 mb-2" />
                    <p className="text-sm text-zinc-500">No incoming samples logged yet for {meta.label}.</p>
                    <p className="text-xs text-zinc-400 mt-1">Tap + to log a sample you've received.</p>
                  </div>
                )}
                <div className="space-y-2">
                  {samples.map((sample) => (
                    <SampleCard
                      key={sample.id}
                      sample={sample}
                      accent={meta.accent}
                      isBoss={isBoss}
                      onUpdateStatus={updateSampleStatus}
                      onLogUsage={logSampleUsage}
                      onEdit={(s) => { setEditingSample(s); setShowSampleForm(false); }}
                      onDelete={deleteSample}
                    />
                  ))}
                </div>
              </>
            )}
          </>
        ) : tab === "history" ? (
          <div className="rounded-xl px-3.5 py-2" style={{ background: "#FFFFFF", border: "1px solid #00000014" }}>
            {allHistory.length === 0 ? (
              <div className="text-center py-10">
                <HistoryIcon size={24} className="mx-auto text-zinc-300 mb-2" />
                <p className="text-sm text-zinc-500">No activity logged yet for {meta.label}.</p>
              </div>
            ) : (
              <div>
                {allHistory.map((h) => (
                  <div key={h.id + h.itemName}>
                    <MovementRow h={h} showItem={h.itemName} canViewCosting={canViewCosting} />
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="rounded-xl px-3.5 py-2" style={{ background: "#FFFFFF", border: "1px solid #00000014" }}>
            {logins.length === 0 ? (
              <div className="text-center py-10">
                <Shield size={24} className="mx-auto text-zinc-300 mb-2" />
                <p className="text-sm text-zinc-500">No logins recorded yet.</p>
              </div>
            ) : (
              <div>
                {logins.map((l) => (
                  <div key={l.id} className="flex items-center gap-2 py-1.5">
                    {l.role === "boss" ? <Shield size={13} style={{ color: meta.accent }} className="shrink-0" /> : <User size={13} className="text-zinc-400 shrink-0" />}
                    <span className="text-xs text-zinc-700 flex-1">{l.name}</span>
                    <span className="text-[10px] text-zinc-400">{fmtDate(l.date)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {tab === "items" && (
        <button
          onClick={() => setShowForm(true)}
          className="fixed bottom-6 right-6 w-12 h-12 rounded-full flex items-center justify-center shadow-lg"
          style={{ background: meta.accent }}
          aria-label="Add new item"
        >
          <Plus size={22} color="#ffffff" strokeWidth={2.5} />
        </button>
      )}

      {tab === "orders" && (
        <button
          onClick={() => setShowOrderForm(true)}
          className="fixed bottom-6 right-6 w-12 h-12 rounded-full flex items-center justify-center shadow-lg"
          style={{ background: meta.accent }}
          aria-label="Log new order"
        >
          <Plus size={22} color="#ffffff" strokeWidth={2.5} />
        </button>
      )}

      {tab === "production" && (
        <button
          onClick={() => { setEditingBatch(null); setShowProdForm(true); }}
          className="fixed bottom-6 right-6 w-12 h-12 rounded-full flex items-center justify-center shadow-lg"
          style={{ background: meta.accent }}
          aria-label="Log new production batch"
        >
          <Plus size={22} color="#ffffff" strokeWidth={2.5} />
        </button>
      )}

      {tab === "sales" && (
        <button
          onClick={() => { setShowSampleIssueForm(false); setEditingSale(null); setShowSalesForm(true); }}
          className="fixed bottom-6 right-6 w-12 h-12 rounded-full flex items-center justify-center shadow-lg"
          style={{ background: meta.accent }}
          aria-label="Log new sale"
        >
          <Plus size={22} color="#ffffff" strokeWidth={2.5} />
        </button>
      )}

      {tab === "lab" && (
        <button
          onClick={() => {
            if (labSubTab === "tests") { setEditingTest(null); setShowLabForm(true); }
            else { setEditingSample(null); setShowSampleForm(true); }
          }}
          className="fixed bottom-6 right-6 w-12 h-12 rounded-full flex items-center justify-center shadow-lg"
          style={{ background: meta.accent }}
          aria-label={labSubTab === "tests" ? "Log new lab test" : "Log new sample"}
        >
          <Plus size={22} color="#ffffff" strokeWidth={2.5} />
        </button>
      )}

      <SecretaryWidget name={session.name} accent={meta.accent} />
    </div>
  );
}
