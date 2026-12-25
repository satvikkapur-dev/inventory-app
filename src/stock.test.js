import test from "node:test";
import assert from "node:assert/strict";
import {
  addStockInLot,
  applyBatchStock,
  applyFinishedGoodDelta,
  applyItemMerge,
  applyPurchase,
  canSeeItemRate,
  collapseEditHistory,
  consumeMaterial,
  editBatchStock,
  finishedGoodPricing,
  flagQcAgainstRecipe,
  ingredientPercents,
  lastFinishedGoodSellingPrice,
  latestFinishedGoodProductionCost,
  latestPurchasePrice,
  patchSharedItems,
  priceVisibility,
  previewItemMerge,
  purchaseRateChange,
  restoreLotsExact,
  reverseBatchStock,
  scaleRecipe,
  stockIn,
  stockOut,
  testsForBatch,
  trialLotMaterialSummary,
} from "./stock.js";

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

function batch(partial) {
  return {
    id: "batch-1",
    batchNumber: "B1",
    productName: "Antitack AT-30",
    outputQty: 10,
    outputUnit: "kg",
    materials: [{ itemId: "rm", itemName: "Slurry", qty: 10, unit: "kg" }],
    containerId: null,
    overheadMode: "percent",
    overheadValue: 0,
    ...partial,
  };
}

test("item price visibility is split from manufacturing costing", () => {
  const angad = { canViewCosting: false, canEnterPrice: true };
  const vijay = { canViewCosting: false, canEnterPrice: false };
  const costing = { canViewCosting: true };
  const rawItem = raw();
  const can = { id: "can", name: "Can", category: "Packaging", qty: 6, unit: "units", costPerUnit: 50 };
  const fg = { id: "fg", name: "AT30", category: "Finished good", qty: 10, unit: "kg", costPerUnit: 80 };

  assert.deepEqual(priceVisibility(angad), { canViewCosting: false, canEnterPrice: true, canSeeItemPrices: true });
  assert.deepEqual(priceVisibility(vijay), { canViewCosting: false, canEnterPrice: false, canSeeItemPrices: false });
  assert.equal(priceVisibility(costing).canSeeItemPrices, true);
  assert.equal(priceVisibility(true).canViewCosting, true);

  assert.equal(canSeeItemRate(rawItem, angad), true);
  assert.equal(canSeeItemRate(can, angad), true);
  assert.equal(canSeeItemRate(fg, angad), false);
  assert.equal(canSeeItemRate(rawItem, vijay), false);
  assert.equal(canSeeItemRate(fg, vijay), false);
  assert.equal(canSeeItemRate(fg, costing), true);
  assert.equal(canSeeItemRate(rawItem, costing), true);
});

test("stock-in with no price does not merge into the last lot", () => {
  const item = raw();
  const result = addStockInLot(item, 5, "");
  assert.equal(result.rejected, true);
  assert.equal(result.qty, 20);
  assert.equal(result.lots[1].qty, 10);
  assert.equal(result.lots.length, 2);
});

test("priced stock-in opens a new lot and a user without price rights reuses last purchase", () => {
  const priced = stockIn(raw(), 5, 9, { canEnterPrice: true, canViewCosting: true, by: "Angad" });
  assert.equal(priced.ok, true);
  assert.equal(priced.item.lots.length, 3);
  assert.equal(priced.item.lots[1].qty, 10);
  assert.equal(priced.item.lots[2].qty, 5);
  assert.equal(priced.item.lots[2].price, 9);
  assert.equal(priced.item.lots[2].kind, undefined);
  assert.equal(priced.item.qty, 25);
  assert.equal(priced.item.lastPurchase.price, 9);
  assert.ok(Math.abs(priced.item.costPerUnit - ((10 * 10 + 10 * 30 + 5 * 9) / 25)) < 1e-9);

  const standing = raw({ lastPurchase: { price: 4, date: "2020-01-01T00:00:00.000Z" } });
  const reused = stockIn(standing, 5, "", { canEnterPrice: false, by: "Vijay" });
  assert.equal(reused.ok, true);
  assert.equal(reused.item.lots.length, 3);
  assert.equal(reused.item.lots[1].qty, 10);
  assert.equal(reused.item.lots[2].price, 4);
  assert.equal(reused.item.lastPurchase.price, 4);
  assert.notEqual(reused.item.lastPurchase.date, "2020-01-01T00:00:00.000Z");

  const blocked = stockIn(raw(), 5, "", { canEnterPrice: true });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, "price");
});

test("stock movements keep purchase-rate notes even when the actor cannot view costing", () => {
  const priced = stockIn(raw(), 5, 9, { canEnterPrice: true, canViewCosting: false, by: "Angad" });
  assert.equal(priced.ok, true);
  assert.equal(priced.item.history[0].priceNote, "₹9/kg (new lot)");

  const reused = stockIn(raw({ lastPurchase: { price: 4, date: "2020-01-01T00:00:00.000Z" } }), 5, "", { canEnterPrice: false, by: "Vijay" });
  assert.equal(reused.ok, true);
  assert.equal(reused.item.history[0].priceNote, "₹4/kg (last purchase rate)");

  const out = stockOut(raw(), 5, { by: "Angad", canViewCosting: false });
  assert.match(out.history[0].priceNote, /₹10\.00\/kg \(FIFO\)/);
});

test("latest rate ignores reversal history and reversal-restore lots", () => {
  const item = raw({
    lastPurchase: null,
    lots: [
      { id: "real", qty: 2, price: 10, date: "2024-01-01T00:00:00.000Z" },
      { id: "art", qty: 8, price: 99, date: "2024-12-01T00:00:00.000Z", kind: "reversal-restore" },
    ],
    history: [
      { type: "reversal", note: "Reversed — batch 1", priceNote: "₹80/kg", direction: "in" },
      { type: "in", note: "Reversed — batch 2", priceNote: "₹70/kg" },
      { type: "in", note: "Produced — batch 3", priceNote: "₹60/kg" },
      { type: "in", note: "Stock in", priceNote: "₹15/kg (new lot)" },
    ],
  });
  assert.equal(latestPurchasePrice(item), 10);

  const onlyArtefact = raw({
    lastPurchase: null,
    lots: [{ id: "art", qty: 8, price: 99, date: "2024-12-01T00:00:00.000Z", kind: "reversal-restore" }],
    history: [{ type: "in", note: "Reversed — batch 2", priceNote: "₹70/kg" }],
  });
  assert.equal(latestPurchasePrice(onlyArtefact), null);
  assert.equal(stockIn(onlyArtefact, 1, "", { canEnterPrice: false }).ok, false);
});

test("consume does not floor and flags a negative balance", () => {
  const item = raw({ qty: 4, lots: [{ id: "a", qty: 4, price: 10, date: "2024-01-01T00:00:00.000Z" }] });
  const consumed = consumeMaterial(item, 10);
  assert.equal(consumed.newQty, -6);
  assert.equal(consumed.shortfall, 6);
  assert.equal(consumed.newLots[0].qty, 0);
  assert.deepEqual(consumed.lotsUsed, [{ lotId: "a", qty: 4 }]);
});

test("apply then reverse restores the original lots and does not open a purchase lot", () => {
  const item = raw();
  const fg = { id: "fg", name: "Antitack AT-30", category: "Finished good", qty: 0, unit: "kg", threshold: 0, history: [], costPerUnit: 0 };
  const can = {
    id: "can",
    name: "Can",
    category: "Packaging",
    qty: 6,
    unit: "units",
    capacityKg: 10,
    history: [],
    lots: [{ id: "c1", qty: 6, price: 50, date: "2024-03-01T00:00:00.000Z" }],
  };
  const applied = applyBatchStock(batch({ containerId: "can", outputQty: 20 }), [item, fg, can], [], "Angad");
  const posted = applied.finalBatch;
  assert.deepEqual(posted.materials[0].lotsUsed, [{ lotId: "a", qty: 10 }]);
  assert.deepEqual(posted.containerUsed.lotsUsed, [{ lotId: "c1", qty: 2 }]);
  const slurry = applied.nextItems.find((i) => i.id === "rm");
  assert.equal(slurry.lots[0].qty, 0);
  assert.equal(slurry.lots[0].date, "2024-01-01T00:00:00.000Z");
  assert.equal(slurry.costPerUnit, 30);
  assert.equal(slurry.lots.length, 2);
  assert.equal(applied.nextItems.find((i) => i.id === "can").lots[0].qty, 4);

  const reversed = reverseBatchStock(posted, applied.nextItems, applied.nextSharedItems, "Satvik");
  const back = reversed.nextItems.find((i) => i.id === "rm");
  assert.equal(back.lots.length, 2);
  assert.equal(back.lots[0].qty, 10);
  assert.equal(back.lots[0].price, 10);
  assert.equal(back.lots[0].date, "2024-01-01T00:00:00.000Z");
  assert.equal(back.lots[1].qty, 10);
  assert.equal(back.qty, 20);
  assert.equal(back.costPerUnit, 20);
  assert.equal(back.lastPurchase, undefined);
  const reversal = back.history[0];
  assert.equal(reversal.type, "reversal");
  assert.equal(reversal.direction, "in");
  assert.equal(reversal.refBatch, "batch-1");
  assert.deepEqual(reversal.lotIds, ["a"]);
  const canBack = reversed.nextItems.find((i) => i.id === "can");
  assert.equal(canBack.lots.length, 1);
  assert.equal(canBack.lots[0].qty, 6);
  assert.equal(canBack.history[0].type, "reversal");
  const fgBack = reversed.nextItems.find((i) => i.id === "fg");
  assert.equal(fgBack.qty, 0);
  assert.equal(fgBack.history[0].type, "reversal");
  assert.equal(fgBack.history[0].direction, "out");
});

test("legacy reversal joins a real lot instead of dating a new one", () => {
  const item = raw({ qty: 0, lots: [
    { id: "a", qty: 0, price: 10, date: "2024-01-01T00:00:00.000Z" },
    { id: "b", qty: 0, price: 30, date: "2024-06-01T00:00:00.000Z" },
  ] });
  const restored = restoreLotsExact(item, 10, 10, null);
  assert.equal(restored.lots.length, 2);
  assert.equal(restored.lots[0].qty, 10);
  assert.equal(restored.lots[0].price, 10);
  assert.equal(restored.lots[0].date, "2024-01-01T00:00:00.000Z");
  assert.equal(restored.lots[1].qty, 0);
  assert.equal(restored.lots.some((l) => l.kind === "reversal-restore"), false);

  const noMatch = restoreLotsExact(item, 4, 99, null);
  assert.equal(noMatch.lots.length, 2);
  assert.equal(noMatch.lots[1].qty, 4);
  assert.equal(noMatch.lots[1].price, 30);
  assert.equal(noMatch.lots[1].date, "2024-06-01T00:00:00.000Z");
});

test("a missing lot falls back to a real lot, and an empty lot list is the only new reversal lot", () => {
  const item = raw();
  const restored = restoreLotsExact(item, 6, 10, [{ lotId: "gone", qty: 6 }]);
  assert.equal(restored.lots.length, 2);
  assert.equal(restored.lots[0].qty, 16);
  assert.equal(restored.lots[0].kind, undefined);

  const empty = raw({ qty: 0, lots: [] });
  const created = restoreLotsExact(empty, 3, 12, null);
  assert.equal(created.lots.length, 1);
  assert.equal(created.lots[0].kind, "reversal-restore");
  assert.equal(created.lots[0].qty, 3);
  assert.equal(created.lots[0].price, 12);
  assert.equal(latestPurchasePrice({ ...empty, lots: created.lots, qty: created.qty, history: [] }), null);

  const untracked = raw({ qty: 5, lots: null });
  const flat = restoreLotsExact(untracked, 2, 12, null);
  assert.equal(flat.lots, null);
  assert.equal(flat.qty, 7);
});

test("an explicit empty lotsUsed does not invent lot quantity", () => {
  const item = raw({ qty: 6 });
  const restored = restoreLotsExact(item, 4, 10, []);
  assert.equal(restored.qty, 10);
  assert.equal(restored.lots[0].qty, 10);
  assert.equal(restored.lots[1].qty, 10);
  assert.equal(restored.lots.length, 2);
});

test("editing a batch with the same quantities does not touch stock", () => {
  const item = raw({ qty: 10, lots: [
    { id: "a", qty: 0, price: 10, date: "2024-01-01T00:00:00.000Z" },
    { id: "b", qty: 10, price: 30, date: "2024-06-01T00:00:00.000Z" },
  ] });
  const fg = { id: "fg", name: "Antitack AT-30", category: "Finished good", qty: 10, unit: "kg", threshold: 0, history: [], costPerUnit: 0 };
  const original = batch({
    outputQty: 10,
    materials: [{ itemId: "rm", itemName: "Slurry", qty: 10, unit: "kg", unitCostUsed: 10, lotsUsed: [{ lotId: "a", qty: 10 }] }],
    containerId: "can",
    containerUsed: { itemId: "can", itemName: "Can", unitsUsed: 1, capacityKg: 10, unitCostUsed: 50, cost: 50, lotsUsed: [{ lotId: "c1", qty: 1 }] },
  });
  const can = { id: "can", name: "Can", category: "Packaging", qty: 5, unit: "units", capacityKg: 10, history: [], lots: [{ id: "c1", qty: 5, price: 50, date: "2024-03-01T00:00:00.000Z" }] };
  const edited = {
    ...original,
    machineNumber: "2",
    materials: [{ itemId: "rm", itemName: "Slurry", qty: 10, unit: "kg" }],
  };
  const result = editBatchStock(original, edited, [item, fg, can], [], "Angad", "edit-1");
  assert.equal(result.nextItems, result.nextItems);
  assert.equal(result.itemsChanged, false);
  assert.equal(result.nextItems[0], item);
  assert.equal(result.nextItems[2], can);
  assert.equal(result.finalBatch.materials[0].lotsUsed[0].lotId, "a");
  assert.equal(result.finalBatch.materials[0].unitCostUsed, 10);
  assert.equal(result.finalBatch.containerUsed.lotsUsed[0].qty, 1);
  assert.equal(item.lots[0].qty, 0);
  assert.equal(can.lots[0].qty, 5);
  assert.equal(fg.qty, 10);
});

test("editing a batch consumes or restores only the difference", () => {
  const item = raw({ qty: 5, lots: [
    { id: "a", qty: 0, price: 10, date: "2024-01-01T00:00:00.000Z" },
    { id: "b", qty: 5, price: 30, date: "2024-06-01T00:00:00.000Z" },
  ] });
  const fg = { id: "fg", name: "Antitack AT-30", category: "Finished good", qty: 10, unit: "kg", threshold: 0, history: [], costPerUnit: 0 };
  const original = batch({
    outputQty: 10,
    materials: [{ itemId: "rm", itemName: "Slurry", qty: 15, unit: "kg", unitCostUsed: 16, lotsUsed: [{ lotId: "a", qty: 10 }, { lotId: "b", qty: 5 }] }],
  });
  const up = editBatchStock(
    original,
    { ...original, outputQty: 12, materials: [{ itemId: "rm", itemName: "Slurry", qty: 17, unit: "kg" }] },
    [item, fg],
    [],
    "Angad",
    "up"
  );
  const slurryUp = up.nextItems.find((i) => i.id === "rm");
  assert.equal(slurryUp.qty, 3);
  assert.equal(slurryUp.lots[0].qty, 0);
  assert.equal(slurryUp.lots[1].qty, 3);
  assert.equal(slurryUp.lots.length, 2);
  assert.equal(slurryUp.history[0].type, "out");
  assert.equal(slurryUp.history[0].qty, 2);
  assert.deepEqual(up.finalBatch.materials[0].lotsUsed, [{ lotId: "a", qty: 10 }, { lotId: "b", qty: 7 }]);
  const fgUp = up.nextItems.find((i) => i.id === "fg");
  assert.equal(fgUp.qty, 12);
  assert.equal(fgUp.history[0].type, "in");
  assert.equal(fgUp.history[0].qty, 2);

  const down = editBatchStock(
    original,
    { ...original, outputQty: 8, materials: [{ itemId: "rm", itemName: "Slurry", qty: 12, unit: "kg" }] },
    [item, fg],
    [],
    "Angad",
    "down"
  );
  const slurryDown = down.nextItems.find((i) => i.id === "rm");
  assert.equal(slurryDown.qty, 8);
  assert.equal(slurryDown.lots[1].qty, 8);
  assert.equal(slurryDown.lots[0].qty, 0);
  assert.equal(slurryDown.lots.length, 2);
  assert.equal(slurryDown.history[0].type, "reversal");
  assert.deepEqual(down.finalBatch.materials[0].lotsUsed, [{ lotId: "a", qty: 10 }, { lotId: "b", qty: 2 }]);
  const fgDown = down.nextItems.find((i) => i.id === "fg");
  assert.equal(fgDown.qty, 8);
  assert.equal(fgDown.history[0].type, "reversal");
  assert.equal(fgDown.history[0].direction, "out");
});

test("a legacy edit keeps lotsUsed unset and a later full reversal still balances", () => {
  const item = raw({ qty: 10, lots: [
    { id: "a", qty: 0, price: 10, date: "2024-01-01T00:00:00.000Z" },
    { id: "b", qty: 10, price: 30, date: "2024-06-01T00:00:00.000Z" },
  ] });
  const fg = { id: "fg", name: "Antitack AT-30", category: "Finished good", qty: 10, unit: "kg", threshold: 0, history: [] };
  const original = batch({
    outputQty: 10,
    materials: [{ itemId: "rm", itemName: "Slurry", qty: 10, unit: "kg", unitCostUsed: 10 }],
  });
  const edited = editBatchStock(
    original,
    { ...original, materials: [{ itemId: "rm", itemName: "Slurry", qty: 12, unit: "kg" }], outputQty: 12 },
    [item, fg],
    [],
    "Angad",
    "leg"
  );
  assert.equal(edited.finalBatch.materials[0].lotsUsed, undefined);
  assert.equal(edited.nextItems.find((i) => i.id === "rm").lots[1].qty, 8);
  const reversed = reverseBatchStock(edited.finalBatch, edited.nextItems, [], "Satvik");
  const back = reversed.nextItems.find((i) => i.id === "rm");
  assert.equal(back.lots.length, 2);
  assert.equal(back.qty, 20);
  assert.equal(back.lots.reduce((s, l) => s + l.qty, 0), 20);
  assert.equal(back.lots.some((l) => l.kind === "reversal-restore"), false);
});

test("overselling and deleting a sale leaves a flagged negative, then restores it", () => {
  const fg = { id: "fg", name: "Antitack  AT-30", category: "Finished good", qty: 2, unit: "kg", threshold: 0, history: [], costPerUnit: 0 };
  const sold = applyFinishedGoodDelta([fg], [], {
    productId: "missing",
    productName: "Antitack AT-30",
    delta: -5,
    note: "Sold to Plant",
    by: "Angad",
    refSale: "sale-1",
  });
  assert.equal(sold.items[0].qty, -3);
  assert.equal(sold.items[0].negative, true);
  assert.equal(sold.items[0].history[0].type, "out");
  assert.equal(sold.items[0].history[0].negative, true);

  const restored = applyFinishedGoodDelta(sold.items, [], {
    productId: "fg",
    productName: "Antitack AT-30",
    delta: 5,
    note: "Reversed — sale to Plant",
    by: "Satvik",
    reversal: true,
    refSale: "sale-1",
  });
  assert.equal(restored.items[0].qty, 2);
  assert.equal(restored.items[0].negative, undefined);
  assert.equal(restored.items[0].history[0].type, "reversal");
  assert.equal(restored.items[0].history[0].direction, "in");
  assert.equal(restored.items[0].history[0].refSale, "sale-1");
});

test("a material whose item no longer exists is not posted onto the edited batch", () => {
  const item = raw();
  const original = batch({ materials: [] , outputQty: 0 });
  const edited = {
    ...original,
    outputQty: 0,
    materials: [{ itemId: "missing", itemName: "Gone", qty: 4, unit: "kg" }],
  };
  const result = editBatchStock(original, edited, [item], [], "Angad", "miss");
  assert.equal(result.itemsChanged, false);
  assert.equal(result.nextItems[0], item);
  assert.equal(result.finalBatch.materials.length, 0);
});

test("collapse keeps a no-change line instead of dropping the pair", () => {
  const item = {
    id: "fg",
    qty: 10,
    history: [
      { editTag: "e", type: "out", qty: 4, date: "d2", by: "A", balance: 10 },
      { editTag: "e", type: "reversal", direction: "in", qty: 4, date: "d1", by: "A", balance: 14 },
      { type: "in", qty: 1, note: "keep" },
    ],
  };
  const [collapsed] = collapseEditHistory([item], "e", "sale to Plant");
  assert.equal(collapsed.history.length, 2);
  assert.equal(collapsed.history[0].type, "edit");
  assert.equal(collapsed.history[0].note, "Edited, no stock change");
  assert.equal(collapsed.history[1].note, "keep");

  const changed = {
    ...item,
    history: [
      { editTag: "e", type: "out", qty: 6, date: "d2", by: "A", balance: 8 },
      { editTag: "e", type: "reversal", direction: "in", qty: 4, date: "d1", by: "A", balance: 14 },
      { type: "in", qty: 1, note: "keep" },
    ],
  };
  const [net] = collapseEditHistory([changed], "e", "sale to Plant");
  assert.equal(net.history[0].type, "out");
  assert.equal(net.history[0].qty, 2);
  assert.match(net.history[0].note, /^Adjusted —/);
  assert.equal(net.history.length, 2);
});

test("recipe scaling keeps the formula and converts g into kg for percent", () => {
  const recipe = {
    id: "rec-1",
    version: 3,
    standardBatchQty: 100,
    standardBatchUnit: "kg",
    processNotes: "Charge water first.",
    ingredients: [
      { itemId: "a", itemName: "Water", qty: 40, unit: "kg" },
      { itemId: "b", itemName: "Resin", qty: 60, unit: "kg" },
    ],
  };
  const scaled = scaleRecipe(recipe, 50);
  assert.equal(scaled.ok, true);
  assert.equal(scaled.recipeId, "rec-1");
  assert.equal(scaled.recipeVersion, 3);
  assert.equal(scaled.outputQty, 50);
  assert.equal(scaled.lines[0].qty, 20);
  assert.equal(scaled.lines[1].qty, 30);
  assert.equal(scaled.lines[0].percent, 40);
  assert.equal(scaled.lines[1].percent, 60);
  assert.equal(scaled.processNotes, "Charge water first.");

  const mixed = ingredientPercents([
    { itemId: "g", qty: 500, unit: "g" },
    { itemId: "kg", qty: 1, unit: "kg" },
  ]);
  assert.equal(mixed[0].percent, 33.33);
  assert.equal(mixed[1].percent, 66.67);
  assert.equal(scaleRecipe(recipe, 0).ok, false);
});

test("a purchase opens a priced lot and records lastPurchase without touching the previous lot", () => {
  const item = raw({ id: "rm", qty: 20 });
  const other = raw({ id: "other", name: "Other", qty: 3, lots: [{ id: "o", qty: 3, price: 2, date: "2024-01-01T00:00:00.000Z" }] });
  const purchase = {
    id: "pur-1",
    supplierId: "sup-1",
    supplierName: "Acme Chemicals",
    invoiceNo: "INV-19",
    date: "2026-12-01",
    freight: 150,
    lines: [
      { itemId: "rm", itemName: "Slurry", qty: 5, unit: "kg", rate: 12, gstPercent: 18 },
      { itemId: "missing", itemName: "Gone", qty: 1, unit: "kg", rate: 4, gstPercent: 18 },
      { itemId: "other", itemName: "Other", qty: 2, rate: 0, gstPercent: 0 },
    ],
  };
  const result = applyPurchase(purchase, [item, other], [], "Angad");
  assert.equal(result.ok, true);
  assert.equal(result.posted.length, 1);
  assert.equal(result.skipped.length, 2);
  const slurry = result.nextItems.find((i) => i.id === "rm");
  assert.equal(slurry.lots.length, 3);
  assert.equal(slurry.lots[0].qty, 10);
  assert.equal(slurry.lots[0].price, 10);
  assert.equal(slurry.lots[2].qty, 5);
  assert.equal(slurry.lots[2].price, 12);
  assert.equal(slurry.lots[2].kind, undefined);
  assert.equal(slurry.qty, 25);
  assert.equal(slurry.lastPurchase.price, 12);
  assert.equal(slurry.lastPurchase.invoiceNo, "INV-19");
  assert.equal(slurry.lastPurchase.supplierId, "sup-1");
  assert.equal(slurry.history[0].type, "in");
  assert.match(slurry.history[0].note, /^Purchase INV-19/);
  assert.equal(latestPurchasePrice(slurry), 12);
  const untouched = result.nextItems.find((i) => i.id === "other");
  assert.equal(untouched, other);
  assert.equal(result.itemsChanged, true);

  const change = purchaseRateChange(slurry, [purchase, {
    id: "pur-0",
    date: "2026-11-01",
    lines: [{ itemId: "rm", rate: 10 }],
  }]);
  assert.equal(change.latest, 12);
  assert.equal(change.previous, 10);
  assert.equal(change.jump, true);
  const small = purchaseRateChange(slurry, [
    { date: "2026-11-01", lines: [{ itemId: "rm", rate: 100 }] },
    { date: "2026-12-01", lines: [{ itemId: "rm", rate: 104 }] },
  ]);
  assert.equal(small.jump, false);
});

test("merge moves qty, lots, history and references, then hides the duplicate", () => {
  const keep = raw({
    id: "keep",
    name: "Resin",
    qty: 10,
    lots: [{ id: "k1", qty: 10, price: 5, date: "2024-01-01T00:00:00.000Z" }],
    history: [{ id: "h1", type: "in", qty: 10, note: "Stock in" }],
  });
  const dup = raw({
    id: "dup",
    name: "Resin old",
    qty: 4,
    lots: [{ id: "d1", qty: 4, price: 8, date: "2024-06-01T00:00:00.000Z" }],
    history: [{ id: "h2", type: "in", qty: 4, note: "Opening" }],
  });
  const batchDoc = {
    id: "b1",
    batchNumber: "AT-12",
    productName: "AT30",
    productId: "fg",
    materials: [{ itemId: "dup", itemName: "Resin old", qty: 4, unit: "kg" }],
    containerId: "dup",
    containerUsed: { itemId: "dup", itemName: "Resin old", unitsUsed: 1 },
  };
  const sale = { id: "s1", customerName: "Plant", productId: "dup", productName: "Resin old", qty: 1 };
  const recipe = {
    id: "r1",
    code: "AT30",
    productId: "fg",
    productName: "AT30",
    ingredients: [{ itemId: "dup", itemName: "Resin old", qty: 60, unit: "kg" }],
  };
  const input = {
    keepId: "keep",
    duplicateIds: ["dup"],
    items: [keep, dup],
    sharedItems: [],
    recordsByBrand: { urbnfettch: { batches: [batchDoc], sales: [sale], recipes: [recipe] } },
    now: "2026-12-01T00:00:00.000Z",
  };
  const preview = previewItemMerge(input);
  assert.equal(preview.ok, true);
  assert.equal(preview.keep.qtyBefore, 10);
  assert.equal(preview.keep.qtyAfter, 14);
  assert.equal(preview.keep.lotsAfter, 2);
  assert.equal(preview.duplicates[0].qty, 4);
  assert.equal(preview.references.batches, 1);
  assert.equal(preview.references.sales, 1);
  assert.equal(preview.references.recipes, 1);
  assert.equal(keep.qty, 10);
  assert.equal(dup.merged, undefined);

  const merged = applyItemMerge(input);
  assert.equal(merged.ok, true);
  const kept = merged.items.find((i) => i.id === "keep");
  const hidden = merged.items.find((i) => i.id === "dup");
  assert.equal(kept.qty, 14);
  assert.equal(kept.lots.length, 2);
  assert.equal(kept.lots[0].id, "k1");
  assert.equal(kept.lots[0].qty, 10);
  assert.equal(kept.lots[1].id, "d1");
  assert.equal(kept.lots[1].qty, 4);
  assert.equal(kept.lots[1].price, 8);
  assert.equal(kept.history[0].note, "Merged stock from Resin old");
  assert.equal(kept.history.some((h) => h.id === "h2" && h.mergedFrom === "dup"), true);
  assert.equal(kept.history.some((h) => h.id === "h1"), true);
  assert.equal(hidden.merged, true);
  assert.equal(hidden.mergedInto, "keep");
  assert.equal(hidden.qty, 0);
  assert.equal(hidden.lots[0].qty, 0);
  assert.equal(hidden.name, "Resin old");
  const movedBatch = merged.recordsByBrand.urbnfettch.batches[0];
  assert.equal(movedBatch.materials[0].itemId, "keep");
  assert.equal(movedBatch.materials[0].itemName, "Resin");
  assert.equal(movedBatch.containerId, "keep");
  assert.equal(movedBatch.containerUsed.itemId, "keep");
  assert.equal(movedBatch.productId, "fg");
  assert.equal(merged.recordsByBrand.urbnfettch.sales[0].productId, "keep");
  assert.equal(merged.recordsByBrand.urbnfettch.sales[0].productName, "Resin");
  assert.equal(merged.recordsByBrand.urbnfettch.recipes[0].ingredients[0].itemId, "keep");
  assert.equal(merged.recordsByBrand.urbnfettch.recipes[0].productId, "fg");
  assert.equal(applyItemMerge({ ...input, duplicateIds: [] }).ok, false);
});

test("shared patch writes changed items and leaves another division's edit in place", () => {
  const beforeA = { id: "a", name: "A", qty: 1 };
  const beforeC = { id: "c", name: "C", qty: 3 };
  const afterA = { id: "a", name: "A", qty: 9 };
  const added = { id: "d", name: "D", qty: 4 };
  const serverB = { id: "b", name: "B from homecare", qty: 7 };
  const patched = patchSharedItems(
    [beforeA, serverB, beforeC],
    [beforeA, beforeC],
    [afterA, beforeC, added]
  );
  assert.deepEqual(patched.map((item) => item.id), ["d", "a", "b", "c"]);
  assert.equal(patched[1].qty, 9);
  assert.equal(patched[2], serverB);
  assert.equal(patched[3], beforeC);

  const removed = patchSharedItems([beforeA, beforeC], [beforeA, beforeC], [beforeC]);
  assert.deepEqual(removed.map((item) => item.id), ["c"]);
});

test("QC flags a result outside the recipe spec and a batch links by id", () => {
  const recipe = {
    qcSpecs: [
      { name: "Viscosity", specMin: 70, specMax: 90, unit: "s", method: "B4 cup" },
      { name: "pH", specMin: 7.5, specMax: 9 },
    ],
  };
  const flagged = flagQcAgainstRecipe({
    parameters: [
      { name: "Viscosity", result: 95 },
      { name: "pH", result: 8 },
      { name: "Appearance", result: "Clear" },
    ],
  }, recipe);
  assert.equal(flagged[0].recipeOutOfSpec, true);
  assert.equal(flagged[0].recipeSpecMin, 70);
  assert.equal(flagged[1].recipeOutOfSpec, false);
  assert.equal(flagged[2].recipeOutOfSpec, null);

  const batchDoc = { id: "batch-9", batchNumber: "AT-9", productId: "fg", productName: "AT30" };
  const tests = [
    { id: "t1", batchId: "batch-9", batchNumber: "WRONG", productName: "Other" },
    { id: "t2", batchNumber: "AT-9", productName: "AT30" },
    { id: "t3", batchNumber: "AT-9", productId: "other", productName: "AT30" },
  ];
  const linked = testsForBatch(tests, batchDoc).map((test) => test.id);
  assert.deepEqual(linked, ["t1", "t2"]);
});

test("logging a batch stores output on the chosen finished-good id", () => {
  const item = raw();
  const applied = applyBatchStock(batch({ productId: "fg-new", productName: "AT40", outputQty: 10 }), [item], [], "Angad");
  const created = applied.nextItems.find((i) => i.id === "fg-new");
  assert.equal(created.name, "AT40");
  assert.equal(created.category, "Finished good");
  assert.equal(created.qty, 10);
  assert.equal(applied.finalBatch.productName, "AT40");
});

test("finished good production cost uses the latest costed batch, then manual cost", () => {
  const item = { id: "fg", name: "AT30", category: "Finished good", unit: "kg", costPerUnit: 12 };
  const batches = [
    { id: "old", productId: "fg", productName: "AT30", date: "2026-01-01", createdAt: "2026-01-01T10:00:00.000Z", outputQty: 10, costing: { costPerKg: 40 } },
    { id: "zero", productName: "AT30", date: "2026-03-01", createdAt: "2026-03-01T10:00:00.000Z", outputQty: 10, costing: { costPerKg: 0, totalCost: 0 } },
    { id: "new", productName: "AT30", date: "2026-02-01", createdAt: "2026-02-01T10:00:00.000Z", outputQty: 8, costing: { totalCost: 400, materialCost: 300, laborCost: 100 } },
    { id: "other", productName: "Other", date: "2026-04-01", createdAt: "2026-04-01T10:00:00.000Z", outputQty: 5, costing: { costPerKg: 99 } },
  ];
  const latest = latestFinishedGoodProductionCost(item, batches);
  assert.equal(latest.source, "batch");
  assert.equal(latest.batchId, "new");
  assert.equal(latest.costPerUnit, 50);

  const fallback = latestFinishedGoodProductionCost(item, [{ productName: "AT30", outputQty: 10, costing: { costPerKg: 0 } }]);
  assert.equal(fallback.source, "manual");
  assert.equal(fallback.costPerUnit, 12);

  const empty = latestFinishedGoodProductionCost({ ...item, costPerUnit: 0 }, []);
  assert.equal(empty, null);
});

test("last selling price skips samples and unpaid zero-price rows", () => {
  const item = { id: "fg", name: "AT30", unit: "kg" };
  const sales = [
    { id: "s1", productId: "fg", productName: "AT30", pricePerUnit: 80, qty: 2, date: "2026-01-10", createdAt: "2026-01-10T10:00:00.000Z", customerName: "A" },
    { id: "sample", type: "sample", productName: "AT30", pricePerUnit: 0, qty: 0.5, date: "2026-03-01", createdAt: "2026-03-01T10:00:00.000Z" },
    { id: "zero", productName: "AT30", pricePerUnit: 0, qty: 1, date: "2026-03-02", createdAt: "2026-03-02T10:00:00.000Z" },
    { id: "s2", productName: "AT30", pricePerUnit: 95, qty: 4, date: "2026-02-20", createdAt: "2026-02-20T10:00:00.000Z", customerName: "B" },
    { id: "other", productName: "Other", pricePerUnit: 200, qty: 1, date: "2026-04-01", createdAt: "2026-04-01T10:00:00.000Z" },
  ];
  const last = lastFinishedGoodSellingPrice(item, sales);
  assert.equal(last.saleId, "s2");
  assert.equal(last.pricePerUnit, 95);
  assert.equal(last.customerName, "B");

  const pricing = finishedGoodPricing(item, [], sales);
  assert.equal(pricing.production, null);
  assert.equal(pricing.selling.pricePerUnit, 95);
});

test("trial lot material summary stays short", () => {
  assert.equal(trialLotMaterialSummary({ materialLines: [{ name: "Slurry" }, { name: "Oil" }] }), "Slurry, Oil");
  assert.equal(
    trialLotMaterialSummary({ rows: [{ itemName: "A" }, { itemName: "B" }, { itemName: "C" }, { itemName: "D" }] }),
    "A, B, C +1"
  );
});
