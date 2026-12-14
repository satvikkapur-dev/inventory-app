import test from "node:test";
import assert from "node:assert/strict";
import {
  addStockInLot,
  applyBatchStock,
  applyFinishedGoodDelta,
  collapseEditHistory,
  consumeMaterial,
  editBatchStock,
  latestPurchasePrice,
  restoreLotsExact,
  reverseBatchStock,
  stockIn,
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
