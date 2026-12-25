import test from "node:test";
import assert from "node:assert/strict";
import { buildBatchSheetHTML, buildItemReportHTML, buildItemsReportHTML, buildStockListReportHTML } from "./printdocs.js";

const raw = {
  id: "rm",
  name: "CAUSTIC SOL",
  category: "Raw material",
  qty: 20,
  unit: "kg",
  threshold: 5,
  costPerUnit: 18,
  lots: [
    { id: "a", qty: 10, price: 16, date: "2024-01-01T00:00:00.000Z" },
    { id: "b", qty: 10, price: 20, date: "2024-06-01T00:00:00.000Z" },
  ],
  history: [{ date: "2024-06-01T00:00:00.000Z", type: "in", note: "Stock in", qty: 10, balance: 20, by: "Angad", priceNote: "₹20/kg (new lot)" }],
};

const can = {
  id: "can",
  name: "50kg Can",
  category: "Packaging",
  qty: 8,
  unit: "units",
  threshold: 2,
  costPerUnit: 45,
  history: [],
};

const fg = {
  id: "fg",
  name: "AT30",
  category: "Finished good",
  qty: 12,
  unit: "kg",
  threshold: 0,
  costPerUnit: 92.5,
  history: [],
};

const angad = { canEnterPrice: true, canViewCosting: false };
const vijay = { canEnterPrice: false, canViewCosting: false };
const costing = { canViewCosting: true };

test("inventory and stock-list reports show item rates to price-entry users and hide finished-good cost", () => {
  const itemsHtml = buildItemsReportHTML([raw, can, fg], "UrbnFettch", "All Items", angad, { now: new Date("2026-12-25T00:00:00.000Z") });
  assert.match(itemsHtml, /Avg rate/);
  assert.match(itemsHtml, /18\.00\/kg|18\/kg/);
  assert.match(itemsHtml, /45\.00\/units|45\/units/);
  assert.doesNotMatch(itemsHtml, /92\.50\/kg|92\.5\/kg/);
  assert.doesNotMatch(itemsHtml, /Stock value/);
  assert.doesNotMatch(itemsHtml, /Value \(₹\)/);

  const listHtml = buildStockListReportHTML(
    [{ label: "Shared", items: [raw, fg] }],
    "All",
    angad,
    { now: new Date("2026-12-25T00:00:00.000Z") },
  );
  assert.match(listHtml, /CAUSTIC SOL/);
  assert.match(listHtml, /18\.00\/kg|18\/kg/);
  assert.doesNotMatch(listHtml, /92\.50\/kg|92\.5\/kg/);
  assert.doesNotMatch(listHtml, /Stock value/);
});

test("inventory reports hide every rate from users without price or costing access", () => {
  const html = buildItemsReportHTML([raw, fg], "UrbnFettch", "All Items", vijay, { now: new Date("2026-12-25T00:00:00.000Z") });
  assert.doesNotMatch(html, /Avg rate/);
  assert.doesNotMatch(html, /₹/);
  assert.doesNotMatch(html, /18\.00/);
  assert.doesNotMatch(html, /92\.50/);
});

test("costing users still see stock value on inventory reports", () => {
  const html = buildItemsReportHTML([raw], "UrbnFettch", "All Items", costing, { now: new Date("2026-12-25T00:00:00.000Z") });
  assert.match(html, /Avg rate/);
  assert.match(html, /Stock value/);
  assert.match(html, /Value \(₹\)/);
});

test("item reports show lot purchase rates to price-entry users without finished-good production cost", () => {
  const lots = raw.lots.map((lot, idx) => ({ ...lot, lotNumber: idx + 1, label: `Lot ${idx + 1}`, usedByBatch: [] }));
  const rawHtml = buildItemReportHTML(raw, lots, [], "UrbnFettch", angad, { now: new Date("2026-12-25T00:00:00.000Z") });
  assert.match(rawHtml, /16\.00\/kg|16\/kg/);
  assert.match(rawHtml, /20\.00\/kg|20\/kg/);
  assert.match(rawHtml, /₹20\/kg \(new lot\)/);
  assert.match(rawHtml, /Avg rate/);
  assert.doesNotMatch(rawHtml, /Stock value/);

  const hidden = buildItemReportHTML(raw, lots, [], "UrbnFettch", vijay, { now: new Date("2026-12-25T00:00:00.000Z") });
  assert.doesNotMatch(hidden, /16\.00\/kg|16\/kg/);
  assert.doesNotMatch(hidden, /₹20\/kg/);
  assert.match(hidden, /—/);

  const fgHtml = buildItemReportHTML(fg, [], [], "UrbnFettch", angad, { now: new Date("2026-12-25T00:00:00.000Z") });
  assert.doesNotMatch(fgHtml, /92\.50\/kg|92\.5\/kg/);
  assert.doesNotMatch(fgHtml, /Avg rate/);
});

test("batch sheets keep manufacturing costing hidden unless canViewCosting is true", () => {
  const batch = {
    batchNumber: "B1",
    productName: "AT30",
    outputQty: 10,
    outputUnit: "kg",
    date: "2026-12-01",
    materials: [{ itemName: "CAUSTIC SOL", qty: 10, unit: "kg", unitCostUsed: 18 }],
    containerUsed: { itemName: "50kg Can", unitsUsed: 1, unitCostUsed: 45 },
    costing: { materialCost: 180, laborCost: 27, canCost: 45, totalCost: 252, costPerKg: 25.2 },
  };
  const hidden = buildBatchSheetHTML({ batch, brandLabel: "UrbnFettch", canViewCosting: false, now: new Date("2026-12-25T00:00:00.000Z") });
  assert.doesNotMatch(hidden, /Costing/);
  assert.doesNotMatch(hidden, /25\.20|25\.2/);
  assert.doesNotMatch(hidden, /₹18/);
  assert.doesNotMatch(hidden, /Rate \(₹\)/);

  const shown = buildBatchSheetHTML({ batch, brandLabel: "UrbnFettch", canViewCosting: true, now: new Date("2026-12-25T00:00:00.000Z") });
  assert.match(shown, /Costing/);
  assert.match(shown, /Rate \(₹\)/);
});
