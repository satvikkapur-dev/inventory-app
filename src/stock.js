// Stock math for production batches, sales, and raw-material lots.
//
// Reversals put quantity back on the lots it came from. They never open a
// normal purchase lot. A brand-new lot is only created when lot tracking is
// already on and no lot is left to receive the quantity, and that lot is
// marked kind: "reversal-restore" so it is not a purchase or a latest rate.

export const DEFAULT_OVERHEAD_PERCENT = 15;
export const GST_RATE = 0.18;

export function uid() {
  return Math.random().toString(36).slice(2, 10);
}

export function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

export function normName(s) {
  return (s || "").trim().toLowerCase().replace(/\s+/g, " ");
}

// Item purchase/stock rates are visible to anyone who can enter prices.
// Manufacturing costing, profit, and finished-good production cost stay
// behind canViewCosting. A boolean is treated as the old "full costing" flag
// so existing print callers keep working.
export function priceVisibility(sessionOrFlag) {
  if (sessionOrFlag && typeof sessionOrFlag === "object") {
    const canViewCosting = !!sessionOrFlag.canViewCosting;
    const canEnterPrice = canViewCosting || !!sessionOrFlag.canEnterPrice || !!sessionOrFlag.canSeeItemPrices;
    return { canViewCosting, canEnterPrice, canSeeItemPrices: canEnterPrice };
  }
  const on = !!sessionOrFlag;
  return { canViewCosting: on, canEnterPrice: on, canSeeItemPrices: on };
}

export function canSeeItemRate(item, sessionOrFlag) {
  const vis = priceVisibility(sessionOrFlag);
  if (!item) return false;
  if (item.category === "Finished good") return vis.canViewCosting;
  return vis.canSeeItemPrices;
}

export function avgCostOf(item) {
  if (item.lots && item.lots.length > 0) {
    const totalQty = item.lots.reduce((s, l) => s + l.qty, 0);
    const totalCost = item.lots.reduce((s, l) => s + l.qty * l.price, 0);
    return totalQty > 0 ? totalCost / totalQty : (item.costPerUnit || 0);
  }
  return item.costPerUnit || 0;
}

// A purchase is a real priced receipt. Reversals, production output, and
// edit adjustments are not, even when an older reversal was stored as type "in".
export function isPurchaseMovement(entry) {
  if (!entry || entry.type !== "in") return false;
  const note = entry.note || "";
  if (/^(reversed|produced|adjusted)\b/i.test(note)) return false;
  return true;
}

function isRealPurchaseLot(lot) {
  return lot && lot.kind !== "reversal-restore" && lot.kind !== "merge-balance" && Number(lot.price) > 0;
}

function lotTime(lot) {
  const t = lot && lot.date ? new Date(lot.date).getTime() : 0;
  return Number.isNaN(t) ? 0 : t;
}

function newestLot(lots) {
  let best = lots[0];
  let bestIdx = 0;
  for (let i = 1; i < lots.length; i++) {
    const t = lotTime(lots[i]);
    const bt = lotTime(best);
    if (t > bt || (t === bt && i > bestIdx)) {
      best = lots[i];
      bestIdx = i;
    }
  }
  return best;
}

function priceFromNote(entry) {
  const match = /₹\s*([0-9]+(?:\.[0-9]+)?)/.exec((entry && entry.priceNote) || "");
  if (!match) return null;
  const n = Number(match[1]);
  return n > 0 ? n : null;
}

// Latest real purchase rate. Reversal history and kind "reversal-restore"
// lots are ignored — those are stock put back, not buys.
export function latestPurchasePrice(item) {
  if (!item) return null;
  const recorded = Number(item.lastPurchase && item.lastPurchase.price);
  if (recorded > 0) return recorded;
  const real = (item.lots || []).filter((lot) => isRealPurchaseLot(lot));
  if (real.length) return Number(newestLot(real).price);
  const history = item.history || [];
  for (const entry of history) {
    if (!isPurchaseMovement(entry)) continue;
    const price = priceFromNote(entry);
    if (price) return price;
  }
  return null;
}

export function historyQtyPrefix(entry) {
  if (!entry || entry.type === "edit" || entry.type === "reorder") return "";
  if (entry.type === "out") return "−";
  if (entry.type === "in") return "+";
  if (entry.type === "reversal") return entry.direction === "out" ? "−" : "+";
  return "";
}

export function listChanged(prev, next) {
  if (prev === next) return false;
  if (!prev || !next || prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i++) if (prev[i] !== next[i]) return true;
  return false;
}

function makeEntry({ type, qty, note, by, balance, editTag, priceNote, refBatch, refSale, lotIds, direction, godownId }) {
  const entry = {
    id: uid(),
    type,
    qty: round2(qty),
    date: new Date().toISOString(),
    note,
    balance: round2(balance),
  };
  if (by) entry.by = by;
  if (priceNote) entry.priceNote = priceNote;
  if (editTag) entry.editTag = editTag;
  if (refBatch) entry.refBatch = refBatch;
  if (refSale) entry.refSale = refSale;
  if (lotIds && lotIds.length) entry.lotIds = [...lotIds];
  if (godownId) entry.godownId = godownId;
  if (type === "reversal") entry.direction = direction === "out" ? "out" : "in";
  if (entry.balance < 0) entry.negative = true;
  return entry;
}

export function stampItem(item, changes = {}) {
  const next = { ...item };
  if (changes.lots !== undefined) next.lots = changes.lots;
  if (changes.qty !== undefined) next.qty = round2(changes.qty);
  next.costPerUnit = avgCostOf(next);
  if (next.qty < 0) next.negative = true;
  else delete next.negative;
  if (changes.lastPurchase) next.lastPurchase = changes.lastPurchase;
  if (changes.historyEntry) next.history = [changes.historyEntry, ...(item.history || [])];
  return next;
}

// Lots stay in the array after they hit zero — a lot is a purchase record.
// Zero-qty lots are skipped so they are not written into lotsUsed.
export function consumeLotsFIFO(lots, qtyNeeded) {
  let remaining = qtyNeeded;
  let cost = 0;
  const newLots = [];
  const breakdown = [];
  for (const lot of lots) {
    if (remaining <= 0 || lot.qty <= 0) {
      newLots.push(lot);
      continue;
    }
    if (lot.qty <= remaining) {
      cost += lot.qty * lot.price;
      breakdown.push({ lotId: lot.id, qty: round2(lot.qty) });
      remaining -= lot.qty;
      newLots.push({ ...lot, qty: 0 });
    } else {
      cost += remaining * lot.price;
      breakdown.push({ lotId: lot.id, qty: round2(remaining) });
      newLots.push({ ...lot, qty: round2(lot.qty - remaining) });
      remaining = 0;
    }
  }
  return {
    cost,
    remainingLots: newLots,
    shortfall: round2(Math.max(0, remaining)),
    breakdown,
  };
}

// Quantity is not floored. Asking for more than is on hand takes the balance
// negative and sets item.negative so the deficit stays visible.
export function consumeMaterial(item, qtyNeeded) {
  const need = round2(qtyNeeded);
  if (Array.isArray(item.lots) && item.lots.length > 0) {
    const { cost, remainingLots, shortfall, breakdown } = consumeLotsFIFO(item.lots, need);
    const consumedQty = round2(need - shortfall);
    return {
      cost,
      newQty: round2((item.qty || 0) - need),
      newLots: remainingLots,
      unitCostUsed: consumedQty > 0 ? cost / consumedQty : (item.costPerUnit || 0),
      lotsUsed: breakdown.filter((b) => b.qty > 0),
      shortfall,
    };
  }
  const cpu = item.costPerUnit || 0;
  const onHand = Math.max(0, item.qty || 0);
  return {
    cost: need * cpu,
    newQty: round2((item.qty || 0) - need),
    newLots: item.lots == null ? null : item.lots,
    unitCostUsed: cpu,
    lotsUsed: [],
    shortfall: need > onHand ? round2(need - onHand) : 0,
  };
}

// A raw-material receipt always opens its own lot at an explicit price.
// Missing price does not merge into the previous lot.
export function addStockInLot(item, qty, price, extra) {
  if (item.category !== "Raw material") {
    return { qty: round2((item.qty || 0) + qty), lots: item.lots || null, rejected: false, lot: null };
  }
  const numeric = typeof price === "number" ? price : (price === "" || price == null ? NaN : Number(price));
  if (!(numeric > 0)) {
    return { qty: item.qty, lots: item.lots || null, rejected: true, lot: null };
  }
  const lots = Array.isArray(item.lots) ? item.lots.map((l) => l) : [];
  if (!Array.isArray(item.lots) && item.qty > 0) {
    lots.push({
      id: uid(),
      qty: item.qty,
      price: item.costPerUnit || 0,
      date: new Date().toISOString(),
    });
  }
  const created = { id: uid(), qty: round2(qty), price: numeric, date: new Date().toISOString() };
  if (extra && extra.mfgDate) created.mfgDate = extra.mfgDate;
  if (extra && extra.expiryDate) created.expiryDate = extra.expiryDate;
  if (extra && extra.godownId) created.godownId = extra.godownId;
  lots.push(created);
  return { qty: round2((item.qty || 0) + qty), lots, rejected: false, lot: created };
}

export function stockIn(item, qty, enteredPrice, opts = {}) {
  if (item.category !== "Raw material") {
    const added = addStockInLot(item, qty, enteredPrice);
    return {
      ok: true,
      item: stampItem(item, {
        qty: added.qty,
        ...(added.lots != null ? { lots: added.lots } : {}),
        historyEntry: makeEntry({
          type: "in",
          qty,
          note: "Stock in",
          by: opts.by,
          balance: added.qty,
          godownId: opts.godownId,
        }),
      }),
    };
  }

  let price = null;
  let fromLastRate = false;
  if (opts.canEnterPrice) {
    price = Number(enteredPrice);
    if (!(price > 0)) return { ok: false, reason: "price" };
  } else {
    price = latestPurchasePrice(item);
    fromLastRate = true;
    if (!(price > 0)) return { ok: false, reason: "no-rate" };
  }

  const added = addStockInLot(item, qty, price, opts);
  if (added.rejected) return { ok: false, reason: "price" };
  // Persist the purchase rate on the movement. Display is gated separately
  // so price-entry users can see item rates without manufacturing costing.
  const priceNote = `₹${price}/${item.unit} (${fromLastRate ? "last purchase rate" : "new lot"})`;
  return {
    ok: true,
    price,
    item: stampItem(item, {
      qty: added.qty,
      lots: added.lots,
      lastPurchase: { price, date: new Date().toISOString() },
      historyEntry: makeEntry({
        type: "in",
        qty,
        note: "Stock in",
        by: opts.by,
        balance: added.qty,
        priceNote,
        godownId: opts.godownId,
      }),
    }),
  };
}

export function stockOut(item, qty, opts = {}) {
  const consumed = consumeMaterial(item, qty);
  const priceNote = consumed.unitCostUsed
    ? `₹${consumed.unitCostUsed.toFixed(2)}/${item.unit} (FIFO)`
    : null;
  return stampItem(item, {
    qty: consumed.newQty,
    ...(consumed.newLots != null ? { lots: consumed.newLots } : {}),
    historyEntry: makeEntry({
      type: "out",
      qty,
      note: "Stock out",
      by: opts.by,
      balance: consumed.newQty,
      priceNote,
      godownId: opts.godownId,
    }),
  });
}

function placeQty(lots, amount, unitCostUsed) {
  const add = round2(amount);
  if (!(add > 0)) return null;
  const real = lots.filter((l) => l.kind !== "reversal-restore");
  const price = Number(unitCostUsed);
  const priced = (arr) => (price > 0 ? arr.filter((l) => round2(Number(l.price)) === round2(price)) : []);
  let target = null;
  if (real.length) target = newestLot(priced(real).length ? priced(real) : real);
  else if (lots.length) target = newestLot(priced(lots).length ? priced(lots) : lots);
  if (target) {
    const idx = lots.findIndex((l) => l === target || l.id === target.id);
    lots[idx] = { ...lots[idx], qty: round2(lots[idx].qty + add) };
    return lots[idx].id;
  }
  const created = {
    id: uid(),
    qty: add,
    price: price > 0 ? price : 0,
    date: new Date().toISOString(),
    kind: "reversal-restore",
  };
  lots.push(created);
  return created.id;
}

// lotsUsed == null: legacy batch, the quantity left lots without a record.
// Put it on a real lot (matching price, else the newest), or open one
// reversal-restore lot if lot tracking is on and nothing can take it.
// lotsUsed array: put back only those lot quantities. A listed lot that is
// gone joins another real lot. Quantity that was never in a lot (shortfall)
// is not invented as lot stock. Item qty always increases by `qty` and is
// allowed to stay negative if it was negative by more than that.
export function restoreLotsExact(item, qty, unitCostUsed, lotsUsed) {
  const addQty = round2(qty);
  const tracked = Array.isArray(item.lots);
  let lots = tracked ? item.lots.map((l) => l) : (item.lots == null ? null : item.lots);
  const lotIds = [];

  if (tracked && addQty > 0) {
    if (lotsUsed == null) {
      const id = placeQty(lots, addQty, unitCostUsed);
      if (id) lotIds.push(id);
    } else {
      const addById = {};
      for (const used of lotsUsed) {
        if (!used || !used.lotId || !(used.qty > 0)) continue;
        addById[used.lotId] = round2((addById[used.lotId] || 0) + used.qty);
      }
      lots = lots.map((lot) => {
        const add = addById[lot.id];
        if (!add) return lot;
        delete addById[lot.id];
        lotIds.push(lot.id);
        return { ...lot, qty: round2(lot.qty + add) };
      });
      const missing = round2(Object.values(addById).reduce((s, n) => s + n, 0));
      if (missing > 0) {
        const id = placeQty(lots, missing, unitCostUsed);
        if (id && !lotIds.includes(id)) lotIds.push(id);
      }
    }
  }

  return {
    qty: round2((item.qty || 0) + addQty),
    lots: tracked ? lots : (item.lots == null ? null : item.lots),
    lotIds,
  };
}

export function mergeLotsUsed(a, b) {
  const map = new Map();
  for (const used of [...(a || []), ...(b || [])]) {
    if (!used || !used.lotId || !(used.qty > 0)) continue;
    map.set(used.lotId, round2((map.get(used.lotId) || 0) + used.qty));
  }
  return Array.from(map.entries()).map(([lotId, qty]) => ({ lotId, qty }));
}

// Undo the tail of a FIFO draw so a smaller quantity keeps the earlier lots.
export function peelLotsUsed(lotsUsed, qtyToRestore) {
  const rows = (lotsUsed || [])
    .map((u) => ({ lotId: u.lotId, qty: round2(u.qty) }))
    .filter((u) => u.lotId && u.qty > 0);
  let left = round2(qtyToRestore);
  const restored = [];
  for (let i = rows.length - 1; i >= 0 && left > 0; i--) {
    const take = round2(Math.min(rows[i].qty, left));
    if (!(take > 0)) continue;
    restored.push({ lotId: rows[i].lotId, qty: take });
    rows[i].qty = round2(rows[i].qty - take);
    left = round2(left - take);
  }
  return {
    kept: rows.filter((u) => u.qty > 0),
    restored: restored.reverse(),
    uncovered: left > 0 ? left : 0,
  };
}

function unitCostFromLots(item, lotsUsed, fallback) {
  let qty = 0;
  let cost = 0;
  const lots = (item && item.lots) || [];
  for (const used of lotsUsed || []) {
    const lot = lots.find((l) => l.id === used.lotId);
    const price = lot ? Number(lot.price) || 0 : (fallback || 0);
    qty += used.qty;
    cost += used.qty * price;
  }
  if (qty <= 0) return fallback || 0;
  return cost / qty;
}

export function computeLaborCost(batch, materialCost) {
  if (batch.overheadMode === "perKg") {
    return (batch.overheadValue || 0) * (batch.outputQty || 0);
  }
  const percent = batch.overheadValue != null ? batch.overheadValue : DEFAULT_OVERHEAD_PERCENT;
  return materialCost * (percent / 100);
}

function buildCosting(batch, materialCost, canCost) {
  const laborCost = computeLaborCost(batch, materialCost);
  const totalCost = materialCost + laborCost + canCost;
  const costPerKg = batch.outputQty > 0 ? totalCost / batch.outputQty : 0;
  const gstAmount = totalCost * GST_RATE;
  const costPerKgWithGst = batch.outputQty > 0 ? (totalCost + gstAmount) / batch.outputQty : 0;
  return { materialCost, laborCost, canCost, totalCost, costPerKg, gstAmount, costPerKgWithGst };
}

function openBooks(items, sharedItems) {
  const state = {
    items,
    shared: sharedItems,
    itemsChanged: false,
    sharedChanged: false,
  };

  function current(which) {
    return which === "items" ? state.items : state.shared;
  }

  function write(which, index, updated) {
    const list = current(which);
    if (list[index] === updated) return;
    if (which === "items") {
      if (!state.itemsChanged) state.items = state.items.slice();
      state.items[index] = updated;
      state.itemsChanged = true;
    } else {
      if (!state.sharedChanged) state.shared = state.shared.slice();
      state.shared[index] = updated;
      state.sharedChanged = true;
    }
  }

  function findId(itemId) {
    const inItems = state.items.findIndex((i) => i.id === itemId);
    if (inItems >= 0) return { which: "items", index: inItems };
    const inShared = state.shared.findIndex((i) => i.id === itemId);
    if (inShared >= 0) return { which: "shared", index: inShared };
    return null;
  }

  function updateId(itemId, updater) {
    const loc = findId(itemId);
    if (!loc) return null;
    const before = current(loc.which)[loc.index];
    const updated = updater(before);
    write(loc.which, loc.index, updated);
    return updated;
  }

  function getById(itemId) {
    return state.items.find((i) => i.id === itemId) || state.shared.find((i) => i.id === itemId) || null;
  }

  function prependItem(item) {
    state.items = [item, ...state.items];
    state.itemsChanged = true;
  }

  return { state, findId, updateId, getById, prependItem, write };
}

function batchRef(batch) {
  return (batch && (batch.id || batch.batchNumber)) || undefined;
}

function applyConsumption(books, itemId, qty, meta) {
  if (!books.findId(itemId)) return null;
  let consumed = null;
  books.updateId(itemId, (original) => {
    consumed = consumeMaterial(original, qty);
    const short = consumed.shortfall > 0 ? ` · short ${consumed.shortfall}` : "";
    return stampItem(original, {
      qty: consumed.newQty,
      ...(consumed.newLots != null ? { lots: consumed.newLots } : {}),
      historyEntry: makeEntry({
        type: "out",
        qty,
        note: `${meta.note}${short}`,
        by: meta.actorName,
        balance: consumed.newQty,
        editTag: meta.editTag,
        refBatch: meta.refBatch,
        priceNote: consumed.unitCostUsed ? `₹${consumed.unitCostUsed.toFixed(2)}/${meta.unit || original.unit || ""}` : null,
      }),
    });
  });
  return consumed;
}

function applyRestore(books, itemId, qty, unitCostUsed, lotsUsed, meta) {
  if (!books.findId(itemId)) return null;
  let restored = null;
  books.updateId(itemId, (original) => {
    restored = restoreLotsExact(original, qty, unitCostUsed, lotsUsed);
    return stampItem(original, {
      qty: restored.qty,
      ...(restored.lots != null ? { lots: restored.lots } : {}),
      historyEntry: makeEntry({
        type: "reversal",
        direction: "in",
        qty,
        note: meta.note,
        by: meta.actorName,
        balance: restored.qty,
        editTag: meta.editTag,
        refBatch: meta.refBatch,
        lotIds: restored.lotIds,
      }),
    });
  });
  return restored;
}

function adjustFinishedGood(books, { productId, productName, delta, batch, actorName, editTag, outputUnit, reversal }) {
  const amount = round2(delta);
  if (!amount) return;
  const refBatch = batchRef(batch);
  let loc = null;
  // An explicit product id wins, including a finished good that lives in
  // shared stock. Legacy batches have no id and still match by name inside
  // the division list only.
  if (productId) {
    const inItems = books.state.items.findIndex((i) => i.id === productId);
    if (inItems >= 0) loc = { which: "items", index: inItems };
    else {
      const inShared = books.state.shared.findIndex((i) => i.id === productId);
      if (inShared >= 0) loc = { which: "shared", index: inShared };
    }
  }
  if (!loc) {
    const key = normName(productName);
    const idx = books.state.items.findIndex(
      (i) => i.category === "Finished good" && normName(i.name) === key
    );
    if (idx >= 0) loc = { which: "items", index: idx };
  }

  if (!loc) {
    if (amount < 0) return;
    const entry = makeEntry({
      type: "in",
      qty: amount,
      note: `Produced — batch ${batch.batchNumber}`,
      by: actorName,
      balance: amount,
      editTag,
      refBatch,
    });
    books.prependItem({
      id: productId || uid(),
      name: productName,
      category: "Finished good",
      qty: amount,
      unit: outputUnit,
      threshold: 0,
      costPerUnit: 0,
      supplier: { name: "", contact: "", leadTime: null },
      history: [entry],
    });
    return;
  }

  const fg = (loc.which === "items" ? books.state.items : books.state.shared)[loc.index];
  const newQty = round2((fg.qty || 0) + amount);
  const entry = makeEntry({
    type: reversal ? "reversal" : (amount > 0 ? "in" : "out"),
    direction: reversal ? (amount > 0 ? "in" : "out") : undefined,
    qty: Math.abs(amount),
    note: reversal ? `Reversed — batch ${batch.batchNumber}` : `Produced — batch ${batch.batchNumber}`,
    by: actorName,
    balance: newQty,
    editTag,
    refBatch,
  });
  books.write(loc.which, loc.index, stampItem(fg, { qty: newQty, historyEntry: entry }));
}

export function applyBatchStock(batch, items, sharedItems, actorName, editTag) {
  const books = openBooks(items, sharedItems);
  let materialCost = 0;
  const finalMaterials = [];

  for (const material of batch.materials || []) {
    const consumed = applyConsumption(books, material.itemId, material.qty, {
      note: `Used in batch ${batch.batchNumber} (${batch.productName})`,
      actorName,
      editTag,
      refBatch: batchRef(batch),
      unit: material.unit,
    });
    if (!consumed) continue;
    materialCost += consumed.cost;
    const row = { ...material, unitCostUsed: consumed.unitCostUsed, lotsUsed: consumed.lotsUsed };
    finalMaterials.push(row);
  }

  let containerUsed = null;
  if (batch.containerId) {
    const container = books.getById(batch.containerId);
    if (container) {
      const capacityKg = container.capacityKg || 1;
      const unitsUsed = Math.ceil((batch.outputQty || 0) / capacityKg);
      const consumed = applyConsumption(books, container.id, unitsUsed, {
        note: `Used as container for batch ${batch.batchNumber} (${batch.productName})`,
        actorName,
        editTag,
        refBatch: batchRef(batch),
        unit: "unit",
      });
      if (consumed) {
        containerUsed = {
          itemId: container.id,
          itemName: container.name,
          unitsUsed,
          capacityKg,
          unitCostUsed: consumed.unitCostUsed,
          cost: consumed.cost,
          lotsUsed: consumed.lotsUsed,
        };
      }
    }
  }

  const canCost = containerUsed ? containerUsed.cost : 0;
  const finalBatch = {
    ...batch,
    materials: finalMaterials,
    containerUsed,
    costing: buildCosting(batch, materialCost, canCost),
  };

  if ((batch.outputQty || 0) > 0) {
    adjustFinishedGood(books, {
      productId: batch.productId,
      productName: batch.productName,
      delta: batch.outputQty,
      batch,
      actorName,
      editTag,
      outputUnit: batch.outputUnit,
      reversal: false,
    });
  }

  return {
    finalBatch,
    nextItems: books.state.items,
    nextSharedItems: books.state.shared,
    itemsChanged: books.state.itemsChanged,
    sharedChanged: books.state.sharedChanged,
  };
}

export function reverseBatchStock(batch, items, sharedItems, actorName, editTag) {
  const books = openBooks(items, sharedItems);
  const refBatch = batchRef(batch);
  const note = `Reversed — batch ${batch.batchNumber} (${batch.productName})`;

  for (const material of batch.materials || []) {
    applyRestore(books, material.itemId, material.qty, material.unitCostUsed, material.lotsUsed, {
      note,
      actorName,
      editTag,
      refBatch,
    });
  }

  if (batch.containerUsed) {
    applyRestore(
      books,
      batch.containerUsed.itemId,
      batch.containerUsed.unitsUsed,
      batch.containerUsed.unitCostUsed,
      batch.containerUsed.lotsUsed,
      { note, actorName, editTag, refBatch }
    );
  }

  if ((batch.outputQty || 0) > 0) {
    adjustFinishedGood(books, {
      productId: batch.productId,
      productName: batch.productName,
      delta: -batch.outputQty,
      batch,
      actorName,
      editTag,
      outputUnit: batch.outputUnit,
      reversal: true,
    });
  }

  return {
    nextItems: books.state.items,
    nextSharedItems: books.state.shared,
    itemsChanged: books.state.itemsChanged,
    sharedChanged: books.state.sharedChanged,
  };
}

function aggregateMaterials(materials) {
  const map = new Map();
  for (const material of materials || []) {
    if (!material || !material.itemId) continue;
    const qty = round2(Number(material.qty) || 0);
    let row = map.get(material.itemId);
    if (!row) {
      row = {
        itemId: material.itemId,
        itemName: material.itemName,
        unit: material.unit,
        qty: 0,
        cost: 0,
        unitCostUsed: material.unitCostUsed || 0,
        lotsUsed: null,
        seenLots: false,
      };
      map.set(material.itemId, row);
    }
    const unit = material.unitCostUsed != null ? material.unitCostUsed : (row.unitCostUsed || 0);
    row.cost += qty * unit;
    row.qty = round2(row.qty + qty);
    row.unitCostUsed = row.qty > 0 ? row.cost / row.qty : unit;
    if (material.lotsUsed != null) {
      row.seenLots = true;
      row.lotsUsed = mergeLotsUsed(row.lotsUsed || [], material.lotsUsed);
    }
    if (!row.itemName) row.itemName = material.itemName;
    if (!row.unit) row.unit = material.unit;
  }
  for (const row of map.values()) {
    if (!row.seenLots) row.lotsUsed = null;
  }
  return map;
}

function assignMaterialLots(materials, recordById) {
  const rows = (materials || []).map((m) => ({ ...m }));
  for (const [itemId, rec] of recordById) {
    const indexes = [];
    rows.forEach((row, i) => {
      if (row.itemId === itemId) indexes.push(i);
    });
    const pool = (rec.lotsUsed || []).map((u) => ({ ...u }));
    indexes.forEach((rowIndex, n) => {
      const last = n === indexes.length - 1;
      let left = round2(Number(rows[rowIndex].qty) || 0);
      const taken = [];
      while (pool.length && (last ? pool[0].qty > 0 : left > 0)) {
        const head = pool[0];
        const take = last ? head.qty : round2(Math.min(head.qty, left));
        if (!(take > 0)) break;
        taken.push({ lotId: head.lotId, qty: round2(take) });
        head.qty = round2(head.qty - take);
        left = round2(left - take);
        if (head.qty <= 0) pool.shift();
        if (!last && left <= 0) break;
      }
      const next = {
        ...rows[rowIndex],
        unitCostUsed: rec.unitCostUsed || 0,
      };
      if (indexes.length === 1) next.qty = rec.qty;
      if (rec.lotsUsed != null) next.lotsUsed = mergeLotsUsed(taken, []);
      rows[rowIndex] = next;
    });
  }
  return rows;
}

function containerPlan(original, edited, books) {
  const oldId = (original.containerUsed && original.containerUsed.itemId) || null;
  const newId = edited.containerId || null;
  const oldUnits = (original.containerUsed && original.containerUsed.unitsUsed) || 0;
  if (!newId) return { oldId, newId: null, oldUnits, newUnits: 0, capacityKg: null, item: null };
  const sameOutput = round2(edited.outputQty || 0) === round2(original.outputQty || 0);
  if (newId === oldId && sameOutput) {
    return {
      oldId,
      newId,
      oldUnits,
      newUnits: oldUnits,
      capacityKg: original.containerUsed ? original.containerUsed.capacityKg : null,
      item: books.getById(newId),
    };
  }
  const item = books.getById(newId);
  const capacityKg = (item && item.capacityKg)
    || (newId === oldId && original.containerUsed && original.containerUsed.capacityKg)
    || 1;
  return {
    oldId,
    newId,
    oldUnits,
    newUnits: Math.ceil((Number(edited.outputQty) || 0) / capacityKg),
    capacityKg,
    item,
  };
}

function sameFinishedProduct(original, edited) {
  if (original.productId && edited.productId) return original.productId === edited.productId;
  return normName(original.productName) === normName(edited.productName);
}

// Edit applies only the quantity difference. Identical quantities do not
// read or write lot balances.
export function editBatchStock(original, edited, items, sharedItems, actorName, editTag) {
  const books = openBooks(items, sharedItems);
  const oldMap = aggregateMaterials(original.materials);
  const newMap = aggregateMaterials(edited.materials);
  const ids = [];
  for (const id of oldMap.keys()) ids.push(id);
  for (const id of newMap.keys()) if (!oldMap.has(id)) ids.push(id);

  const recordById = new Map();
  const refBatch = batchRef(edited);

  for (const itemId of ids) {
    const oldRec = oldMap.get(itemId) || null;
    const newRec = newMap.get(itemId) || null;
    const oldQty = oldRec ? oldRec.qty : 0;
    const newQty = newRec ? newRec.qty : 0;
    const delta = round2(newQty - oldQty);
    const oldUnit = oldRec ? oldRec.unitCostUsed : 0;
    const oldLots = oldRec ? oldRec.lotsUsed : null;

    if (delta === 0 && newRec) {
      recordById.set(itemId, {
        ...newRec,
        unitCostUsed: oldUnit,
        lotsUsed: oldLots,
      });
      continue;
    }
    if (delta === 0) continue;

    if (delta > 0) {
      const consumed = applyConsumption(books, itemId, delta, {
        note: `Used in batch ${edited.batchNumber} (${edited.productName})`,
        actorName,
        editTag,
        refBatch,
        unit: (newRec && newRec.unit) || (oldRec && oldRec.unit),
      });
      // The item is gone. Keep the previously posted quantity so a later
      // reversal cannot put back stock this edit never took.
      if (!consumed) {
        if (oldRec && newRec) {
          recordById.set(itemId, { ...newRec, qty: oldRec.qty, unitCostUsed: oldUnit, lotsUsed: oldLots });
        }
        continue;
      }
      const blended = newQty > 0 ? ((oldQty * (oldUnit || 0)) + consumed.cost) / newQty : 0;
      // A legacy line has no lotsUsed. Leave it that way: recording only the
      // increment would make a full reversal restore the increment and drop
      // the original quantity. The lump legacy restore still balances.
      const lotsUsed = oldLots == null
        ? null
        : mergeLotsUsed(oldLots, consumed.lotsUsed || []);
      if (newRec) {
        recordById.set(itemId, {
          ...newRec,
          unitCostUsed: blended,
          lotsUsed,
        });
      }
      continue;
    }

    const restoreQty = round2(-delta);
    let kept = oldLots;
    if (oldLots == null) {
      applyRestore(books, itemId, restoreQty, oldUnit, null, {
        note: `Reversed — batch ${edited.batchNumber} (${edited.productName})`,
        actorName,
        editTag,
        refBatch,
      });
      kept = null;
    } else {
      const peeled = peelLotsUsed(oldLots, restoreQty);
      applyRestore(books, itemId, restoreQty, oldUnit, peeled.restored, {
        note: `Reversed — batch ${edited.batchNumber} (${edited.productName})`,
        actorName,
        editTag,
        refBatch,
      });
      kept = peeled.kept;
    }
    if (newRec) {
      const source = books.getById(itemId);
      const unit = kept && kept.length ? unitCostFromLots(source, kept, oldUnit) : (oldUnit || 0);
      recordById.set(itemId, {
        ...newRec,
        unitCostUsed: unit,
        lotsUsed: oldLots == null ? null : kept,
      });
    }
  }

  const plan = containerPlan(original, edited, books);
  let containerUsed = null;
  const containerMeta = {
    actorName,
    editTag,
    refBatch,
    unit: "unit",
  };
  if (!plan.newId || plan.newUnits <= 0) {
    if (plan.oldId && plan.oldUnits > 0 && original.containerUsed) {
      applyRestore(
        books,
        plan.oldId,
        plan.oldUnits,
        original.containerUsed.unitCostUsed,
        original.containerUsed.lotsUsed,
        {
          ...containerMeta,
          note: `Reversed — batch ${edited.batchNumber} (${edited.productName})`,
        }
      );
    }
  } else if (plan.newId === plan.oldId && plan.newUnits === plan.oldUnits) {
    containerUsed = original.containerUsed || null;
  } else if (plan.newId === plan.oldId) {
    const old = original.containerUsed || {};
    const delta = round2(plan.newUnits - plan.oldUnits);
    const oldUnit = old.unitCostUsed || 0;
    const oldCost = old.cost != null ? old.cost : plan.oldUnits * oldUnit;
    if (delta > 0) {
      const consumed = applyConsumption(books, plan.newId, delta, {
        ...containerMeta,
        note: `Used as container for batch ${edited.batchNumber} (${edited.productName})`,
      });
      const extra = consumed ? consumed.cost : 0;
      const cost = oldCost + extra;
      containerUsed = {
        itemId: plan.newId,
        itemName: (plan.item && plan.item.name) || old.itemName,
        unitsUsed: plan.newUnits,
        capacityKg: plan.capacityKg,
        unitCostUsed: plan.newUnits > 0 ? cost / plan.newUnits : 0,
        cost,
      };
      if (old.lotsUsed != null) {
        containerUsed.lotsUsed = mergeLotsUsed(old.lotsUsed, (consumed && consumed.lotsUsed) || []);
      }
    } else if (delta < 0) {
      const restoreQty = round2(-delta);
      let kept = null;
      if (old.lotsUsed == null) {
        applyRestore(books, plan.newId, restoreQty, oldUnit, null, {
          ...containerMeta,
          note: `Reversed — batch ${edited.batchNumber} (${edited.productName})`,
        });
      } else {
        const peeled = peelLotsUsed(old.lotsUsed, restoreQty);
        applyRestore(books, plan.newId, restoreQty, oldUnit, peeled.restored, {
          ...containerMeta,
          note: `Reversed — batch ${edited.batchNumber} (${edited.productName})`,
        });
        kept = peeled.kept;
      }
      const source = books.getById(plan.newId);
      const unit = kept && kept.length ? unitCostFromLots(source, kept, oldUnit) : oldUnit;
      containerUsed = {
        itemId: plan.newId,
        itemName: (plan.item && plan.item.name) || old.itemName,
        unitsUsed: plan.newUnits,
        capacityKg: plan.capacityKg,
        unitCostUsed: unit,
        cost: plan.newUnits * unit,
      };
      if (old.lotsUsed != null) containerUsed.lotsUsed = kept || [];
    }
  } else {
    if (plan.oldId && plan.oldUnits > 0 && original.containerUsed) {
      applyRestore(
        books,
        plan.oldId,
        plan.oldUnits,
        original.containerUsed.unitCostUsed,
        original.containerUsed.lotsUsed,
        {
          note: `Reversed — batch ${edited.batchNumber} (${edited.productName})`,
          actorName,
          editTag,
          refBatch,
        }
      );
    }
    if (plan.newId && plan.newUnits > 0) {
      const consumed = applyConsumption(books, plan.newId, plan.newUnits, {
        note: `Used as container for batch ${edited.batchNumber} (${edited.productName})`,
        actorName,
        editTag,
        refBatch,
        unit: "unit",
      });
      if (consumed && plan.item) {
        containerUsed = {
          itemId: plan.item.id,
          itemName: plan.item.name,
          unitsUsed: plan.newUnits,
          capacityKg: plan.capacityKg,
          unitCostUsed: consumed.unitCostUsed,
          cost: consumed.cost,
          lotsUsed: consumed.lotsUsed,
        };
      }
    }
  }

  const sameProduct = sameFinishedProduct(original, edited);
  const oldOut = round2(original.outputQty || 0);
  const newOut = round2(edited.outputQty || 0);
  if (sameProduct) {
    const delta = round2(newOut - oldOut);
    const productId = edited.productId || original.productId;
    if (delta > 0) {
      adjustFinishedGood(books, {
        productId,
        productName: edited.productName,
        delta,
        batch: edited,
        actorName,
        editTag,
        outputUnit: edited.outputUnit,
        reversal: false,
      });
    } else if (delta < 0) {
      adjustFinishedGood(books, {
        productId,
        productName: edited.productName,
        delta,
        batch: edited,
        actorName,
        editTag,
        outputUnit: edited.outputUnit,
        reversal: true,
      });
    }
  } else {
    if (oldOut > 0) {
      adjustFinishedGood(books, {
        productId: original.productId,
        productName: original.productName,
        delta: -oldOut,
        batch: edited,
        actorName,
        editTag,
        outputUnit: original.outputUnit,
        reversal: true,
      });
    }
    if (newOut > 0) {
      adjustFinishedGood(books, {
        productId: edited.productId,
        productName: edited.productName,
        delta: newOut,
        batch: edited,
        actorName,
        editTag,
        outputUnit: edited.outputUnit,
        reversal: false,
      });
    }
  }

  const finalMaterials = assignMaterialLots(edited.materials, recordById)
    .filter((material) => recordById.has(material.itemId));
  const materialCost = finalMaterials.reduce((s, m) => s + (Number(m.qty) || 0) * (m.unitCostUsed || 0), 0);
  const canCost = containerUsed ? (containerUsed.cost || 0) : 0;

  return {
    finalBatch: {
      ...edited,
      materials: finalMaterials,
      containerUsed,
      costing: buildCosting(edited, materialCost, canCost),
    },
    nextItems: books.state.items,
    nextSharedItems: books.state.shared,
    itemsChanged: books.state.itemsChanged,
    sharedChanged: books.state.sharedChanged,
  };
}

function signedQty(entry) {
  if (!entry) return 0;
  if (entry.type === "out") return -entry.qty;
  if (entry.type === "in") return entry.qty;
  if (entry.type === "reversal") return entry.direction === "out" ? -entry.qty : entry.qty;
  return 0;
}

// A zero-net edit used to delete both lines. Keep one explicit line so the
// log still shows that the record was edited.
export function collapseEditHistory(list, editTag, noteSuffix) {
  return (list || []).map((item) => {
    if (!item.history || item.history.length < 2) return item;
    const [top, second, ...rest] = item.history;
    if (top.editTag !== editTag || second.editTag !== editTag) return item;
    const net = round2(signedQty(top) + signedQty(second));
    if (net === 0) {
      const note = {
        id: uid(),
        type: "edit",
        qty: 0,
        date: top.date,
        note: "Edited, no stock change",
        by: top.by,
        balance: top.balance,
      };
      return { ...item, history: [note, ...rest] };
    }
    const merged = {
      id: uid(),
      type: net > 0 ? "in" : "out",
      qty: Math.abs(net),
      date: top.date,
      note: `Adjusted — ${noteSuffix} (edited)`,
      by: top.by,
      balance: top.balance,
    };
    return { ...item, history: [merged, ...rest] };
  });
}

export function locateFinishedGood(items, sharedItems, { productId, productName } = {}) {
  const byId = (list) => (productId ? (list || []).findIndex((i) => i.id === productId) : -1);
  const byName = (list) => {
    const key = normName(productName);
    if (!key) return -1;
    return (list || []).findIndex((i) => i.category === "Finished good" && normName(i.name) === key);
  };
  let index = byId(items);
  if (index >= 0) return { which: "items", index };
  index = byId(sharedItems);
  if (index >= 0) return { which: "shared", index };
  index = byName(items);
  if (index >= 0) return { which: "items", index };
  index = byName(sharedItems);
  if (index >= 0) return { which: "shared", index };
  return null;
}

// delta is a signed quantity change. Sales are not floored at zero.
export function applyFinishedGoodDelta(items, sharedItems, spec) {
  const amount = round2(spec.delta);
  if (!amount) return { items, sharedItems };
  const loc = locateFinishedGood(items, sharedItems, spec);
  if (!loc) return { items, sharedItems };
  const source = loc.which === "items" ? items : sharedItems;
  const current = source[loc.index];
  const newQty = round2((current.qty || 0) + amount);
  const entry = makeEntry({
    type: spec.reversal ? "reversal" : (amount > 0 ? "in" : "out"),
    direction: spec.reversal ? (amount > 0 ? "in" : "out") : undefined,
    qty: Math.abs(amount),
    note: spec.note,
    by: spec.by,
    balance: newQty,
    editTag: spec.editTag,
    refSale: spec.refSale,
    refBatch: spec.refBatch,
  });
  const updated = stampItem(current, { qty: newQty, historyEntry: entry });
  const next = source.slice();
  next[loc.index] = updated;
  if (loc.which === "items") return { items: next, sharedItems };
  return { items, sharedItems: next };
}

// A sale or batch can name a finished good that is not on the books yet.
// The new item starts at zero so the following stock movement is the one
// that gives it a balance. Existing items are left untouched.
export function ensureFinishedGood(items, sharedItems, spec) {
  const loc = locateFinishedGood(items, sharedItems, spec);
  if (loc) return { items, sharedItems, created: false };
  const item = {
    id: spec.productId || uid(),
    name: spec.productName,
    category: "Finished good",
    qty: 0,
    unit: spec.unit || "kg",
    threshold: 0,
    costPerUnit: 0,
    supplier: { name: "", contact: "", leadTime: null },
    history: [],
  };
  return { items: [item, ...(items || [])], sharedItems: sharedItems || [], created: true, item };
}

const MASS_IN_KG = { g: 0.001, kg: 1 };
const VOL_IN_L = { ml: 0.001, l: 1 };

function unitMeasure(unit) {
  const key = (unit || "").trim().toLowerCase();
  if (MASS_IN_KG[key] != null) return { dim: "mass", factor: MASS_IN_KG[key] };
  if (VOL_IN_L[key] != null) return { dim: "vol", factor: VOL_IN_L[key] };
  return { dim: "other", factor: 1 };
}

// Percent of the batch. g/kg and ml/L are converted first. Mixed dimensions
// fall back to the numbers as entered.
export function ingredientPercents(ingredients) {
  const rows = (ingredients || []).map((row) => ({
    ...row,
    qty: Number(row.qty) || 0,
  }));
  const measures = rows.map((row) => unitMeasure(row.unit));
  const dims = new Set(rows.map((row, i) => (row.qty > 0 ? measures[i].dim : null)).filter(Boolean));
  const convertible = dims.size === 1 && !dims.has("other");
  const bases = rows.map((row, i) => (convertible ? row.qty * measures[i].factor : row.qty));
  const total = bases.reduce((sum, n) => sum + n, 0);
  return rows.map((row, i) => ({
    ...row,
    percent: total > 0 ? round2((bases[i] / total) * 100) : 0,
  }));
}

// Scale a recipe's standard batch to a chosen output quantity. Lines stay
// editable after this — the helper only returns the filled quantities.
export function scaleRecipe(recipe, batchQty) {
  const standard = Number(recipe && recipe.standardBatchQty);
  const target = Number(batchQty);
  if (!(standard > 0) || !(target > 0)) return { ok: false, reason: "qty", lines: [] };
  const factor = target / standard;
  const lines = ingredientPercents((recipe.ingredients || []).map((ing) => ({
    itemId: ing.itemId,
    itemName: ing.itemName,
    unit: ing.unit,
    qty: round2((Number(ing.qty) || 0) * factor),
    standardQty: Number(ing.qty) || 0,
  })));
  return {
    ok: true,
    factor,
    lines,
    outputQty: round2(target),
    outputUnit: recipe.standardBatchUnit || "kg",
    processNotes: recipe.processNotes || "",
    recipeId: recipe.id || null,
    recipeVersion: recipe.version || 1,
  };
}

function purchaseStamp(purchase, rate) {
  const day = purchase && purchase.date;
  const date = day && String(day).length === 10 ? `${day}T00:00:00.000Z` : (day || new Date().toISOString());
  return {
    price: rate,
    date,
    supplierId: purchase.supplierId || null,
    supplierName: purchase.supplierName || null,
    invoiceNo: purchase.invoiceNo || null,
    purchaseId: purchase.id || null,
  };
}

function preferPurchase(current, incoming) {
  if (!incoming || !(Number(incoming.price) > 0)) return current || null;
  if (!current || !(Number(current.price) > 0)) return incoming;
  const left = new Date(current.date).getTime() || 0;
  const right = new Date(incoming.date).getTime() || 0;
  return right >= left ? incoming : current;
}

// One purchase receipt opens a priced lot per raw-material line via the
// same addStockInLot path as a manual stock-in. The lot price is the
// entered rate. GST and freight stay on the purchase document.
export function applyPurchase(purchase, items, sharedItems, actorName) {
  const books = openBooks(items || [], sharedItems || []);
  const posted = [];
  const skipped = [];
  for (const line of (purchase && purchase.lines) || []) {
    const qty = round2(Number(line.qty) || 0);
    const rate = Number(line.rate);
    if (!(qty > 0)) {
      skipped.push({ ...line, reason: "qty" });
      continue;
    }
    if (!(rate > 0)) {
      skipped.push({ ...line, reason: "price" });
      continue;
    }
    if (!books.findId(line.itemId)) {
      skipped.push({ ...line, reason: "missing" });
      continue;
    }
    let rejected = false;
    books.updateId(line.itemId, (original) => {
      const added = addStockInLot(original, qty, rate);
      if (added.rejected) {
        rejected = true;
        return original;
      }
      const changes = {
        qty: added.qty,
        lastPurchase: preferPurchase(original.lastPurchase, purchaseStamp(purchase, rate)),
        historyEntry: makeEntry({
          type: "in",
          qty,
          note: `Purchase ${purchase.invoiceNo || "—"} — ${purchase.supplierName || "supplier"}`.replace(/\s+/g, " ").trim(),
          by: actorName,
          balance: added.qty,
          priceNote: `₹${rate}/${original.unit || line.unit || ""}`.trim(),
        }),
      };
      if (original.category === "Raw material") changes.lots = added.lots;
      return stampItem(original, changes);
    });
    if (rejected) skipped.push({ ...line, reason: "price" });
    else posted.push({ ...line, qty, rate });
  }
  return {
    ok: posted.length > 0,
    posted,
    skipped,
    nextItems: books.state.items,
    nextSharedItems: books.state.shared,
    itemsChanged: books.state.itemsChanged,
    sharedChanged: books.state.sharedChanged,
  };
}

function consumePreferringLot(item, lotId, qtyNeeded) {
  const need = round2(qtyNeeded);
  if (!Array.isArray(item.lots) || item.lots.length === 0) return consumeMaterial(item, need);
  let remaining = need;
  const lots = item.lots.map((lot) => ({ ...lot }));
  const breakdown = [];
  const take = (lot, qty) => {
    const used = round2(Math.min(Math.max(0, lot.qty), qty));
    if (!(used > 0)) return 0;
    lot.qty = round2(lot.qty - used);
    breakdown.push({ lotId: lot.id, qty: used });
    return used;
  };
  if (lotId) {
    const preferred = lots.find((lot) => lot.id === lotId && lot.qty > 0);
    if (preferred) remaining = round2(remaining - take(preferred, remaining));
  }
  for (const lot of lots) {
    if (!(remaining > 0)) break;
    remaining = round2(remaining - take(lot, remaining));
  }
  const consumedQty = round2(need - Math.max(0, remaining));
  let cost = 0;
  for (const row of breakdown) {
    const source = item.lots.find((lot) => lot.id === row.lotId);
    cost += row.qty * (source ? Number(source.price) || 0 : 0);
  }
  return {
    cost,
    newQty: round2((item.qty || 0) - need),
    newLots: lots,
    unitCostUsed: consumedQty > 0 ? cost / consumedQty : (item.costPerUnit || 0),
    lotsUsed: breakdown,
    shortfall: round2(Math.max(0, remaining)),
  };
}

// A goods receipt opens one lot per raw-material line at the purchase-order
// rate. The bill does not call this — stock is counted on the GRN only.
export function applyGoodsReceipt(grn, items, sharedItems, actorName) {
  const books = openBooks(items || [], sharedItems || []);
  const posted = [];
  const skipped = [];
  for (const line of (grn && grn.lines) || []) {
    const qty = round2(Number(line.qty) || 0);
    const rate = Number(line.rate);
    if (!(qty > 0) || !(rate > 0) || !books.findId(line.itemId)) {
      skipped.push({ ...line, reason: !(qty > 0) ? "qty" : !(rate > 0) ? "price" : "missing" });
      continue;
    }
    let lotId = null;
    let rejected = false;
    books.updateId(line.itemId, (original) => {
      const added = addStockInLot(original, qty, rate, line);
      if (added.rejected) {
        rejected = true;
        return original;
      }
      lotId = added.lot ? added.lot.id : null;
      const changes = {
        qty: added.qty,
        lastPurchase: preferPurchase(original.lastPurchase, purchaseStamp({
          ...grn,
          invoiceNo: grn.number || grn.invoiceNo || null,
        }, rate)),
          historyEntry: makeEntry({
            type: "in",
            qty,
            note: `GRN ${grn.number || "—"} — ${grn.supplierName || "supplier"}`.replace(/\s+/g, " ").trim(),
            by: actorName,
            balance: added.qty,
            priceNote: `₹${rate}/${original.unit || line.unit || ""}`.trim(),
            godownId: line.godownId,
          }),
      };
      if (original.category === "Raw material") changes.lots = added.lots;
      return stampItem(original, changes);
    });
    if (rejected) skipped.push({ ...line, reason: "price" });
    else posted.push({ ...line, qty, rate, lotId });
  }
  return {
    ok: posted.length > 0,
    posted,
    skipped,
    nextItems: books.state.items,
    nextSharedItems: books.state.shared,
    itemsChanged: books.state.itemsChanged,
    sharedChanged: books.state.sharedChanged,
  };
}

// A delivery challan is the stock-out. Raw materials leave by FIFO lots.
// Finished goods use the same quantity movement as a direct sale.
export function applyChallanStock(challan, items, sharedItems, actorName) {
  const books = openBooks(items || [], sharedItems || []);
  const lines = [];
  for (const line of (challan && challan.lines) || []) {
    const qty = round2(Number(line.qty) || 0);
    if (!(qty > 0) || !books.findId(line.itemId)) {
      lines.push({ ...line, qty, posted: false });
      continue;
    }
    const current = books.getById(line.itemId);
    const tracked = Array.isArray(current.lots) && (current.category === "Raw material" || current.lots.length > 0);
    if (tracked) {
      let consumed = null;
      books.updateId(line.itemId, (original) => {
        consumed = consumeMaterial(original, qty);
        return stampItem(original, {
          qty: consumed.newQty,
          ...(consumed.newLots != null ? { lots: consumed.newLots } : {}),
          historyEntry: makeEntry({
            type: "out",
            qty,
            note: `Challan ${challan.number || "—"} — ${challan.customerName || "customer"}`.replace(/\s+/g, " ").trim(),
            by: actorName,
            balance: consumed.newQty,
            refSale: challan.id,
            priceNote: consumed.unitCostUsed ? `₹${consumed.unitCostUsed.toFixed(2)}/${original.unit || line.unit || ""}` : null,
            godownId: line.godownId,
          }),
        });
      });
      lines.push({
        ...line,
        qty,
        posted: true,
        lotsUsed: consumed.lotsUsed,
        unitCostUsed: consumed.unitCostUsed,
      });
    } else {
      books.updateId(line.itemId, (original) => {
        const newQty = round2((original.qty || 0) - qty);
        return stampItem(original, {
          qty: newQty,
          historyEntry: makeEntry({
            type: "out",
            qty,
            note: `Challan ${challan.number || "—"} — ${challan.customerName || "customer"}`.replace(/\s+/g, " ").trim(),
            by: actorName,
            balance: newQty,
            refSale: challan.id,
            godownId: line.godownId,
          }),
        });
      });
      lines.push({ ...line, qty, posted: true, lotsUsed: null });
    }
  }
  return {
    ok: lines.some((line) => line.posted),
    lines,
    nextItems: books.state.items,
    nextSharedItems: books.state.shared,
    itemsChanged: books.state.itemsChanged,
    sharedChanged: books.state.sharedChanged,
  };
}

// Customer credit-note returns put quantity back on the lots it left.
// Supplier debit-note returns take it off the GRN lot. A rate line does neither.
export function applyNoteStock(note, items, sharedItems, actorName) {
  const books = openBooks(items || [], sharedItems || []);
  const customerReturn = note && note.partyKind !== "supplier" && note.kind === "credit";
  const supplierReturn = note && note.partyKind === "supplier" && note.kind === "debit";
  for (const line of (note && note.lines) || []) {
    if (!line || line.effect !== "return") continue;
    const qty = round2(Number(line.qty) || 0);
    if (!(qty > 0) || !books.findId(line.itemId)) continue;
    if (customerReturn) {
      books.updateId(line.itemId, (original) => {
        if (Array.isArray(original.lots)) {
          const restored = restoreLotsExact(original, qty, line.unitCostUsed, line.lotsUsed == null ? null : line.lotsUsed);
          return stampItem(original, {
            qty: restored.qty,
            lots: restored.lots,
            historyEntry: makeEntry({
              type: "reversal",
              direction: "in",
              qty,
              note: `Credit note ${note.number || "—"} — ${note.partyName || "customer"}`.replace(/\s+/g, " ").trim(),
              by: actorName,
              balance: restored.qty,
              lotIds: restored.lotIds,
            }),
          });
        }
        const newQty = round2((original.qty || 0) + qty);
        return stampItem(original, {
          qty: newQty,
          historyEntry: makeEntry({
            type: "reversal",
            direction: "in",
            qty,
            note: `Credit note ${note.number || "—"} — ${note.partyName || "customer"}`.replace(/\s+/g, " ").trim(),
            by: actorName,
            balance: newQty,
          }),
        });
      });
    } else if (supplierReturn) {
      books.updateId(line.itemId, (original) => {
        const taken = consumePreferringLot(original, line.lotId, qty);
        return stampItem(original, {
          qty: taken.newQty,
          ...(taken.newLots != null ? { lots: taken.newLots } : {}),
          historyEntry: makeEntry({
            type: "out",
            qty,
            note: `Debit note ${note.number || "—"} — ${note.partyName || "supplier"}`.replace(/\s+/g, " ").trim(),
            by: actorName,
            balance: taken.newQty,
          }),
        });
      });
    }
  }
  return {
    nextItems: books.state.items,
    nextSharedItems: books.state.shared,
    itemsChanged: books.state.itemsChanged,
    sharedChanged: books.state.sharedChanged,
  };
}

// Reduce only the listed lots. A missing or short lot fails. No new lot is opened.
export function consumeLotsExact(item, lotsUsed) {
  const rows = (lotsUsed || []).filter((used) => used && used.lotId && used.qty > 0);
  const total = round2(rows.reduce((sum, used) => sum + Number(used.qty), 0));
  if (!Array.isArray(item.lots)) {
    return { ok: true, qty: round2((item.qty || 0) - total), lots: item.lots == null ? null : item.lots, total };
  }
  const lots = item.lots.map((lot) => ({ ...lot }));
  for (const used of rows) {
    const lot = lots.find((row) => row.id === used.lotId);
    if (!lot || lot.qty + 1e-9 < used.qty) return { ok: false, reason: "short" };
    lot.qty = round2(lot.qty - used.qty);
  }
  return { ok: true, qty: round2((item.qty || 0) - total), lots, total };
}

// Change quantity (and optionally price) on a lot that already exists.
export function adjustLotQty(item, lotId, delta, price) {
  if (!Array.isArray(item.lots)) return { ok: false, reason: "no-lots" };
  const index = item.lots.findIndex((lot) => lot.id === lotId);
  if (index < 0) return { ok: false, reason: "lot" };
  const nextQty = round2((item.lots[index].qty || 0) + delta);
  if (nextQty < -1e-9) return { ok: false, reason: "short" };
  const lots = item.lots.map((lot, i) => {
    if (i !== index) return lot;
    const next = { ...lot, qty: nextQty };
    if (Number(price) > 0) next.price = Number(price);
    return next;
  });
  return { ok: true, lots, qty: round2((item.qty || 0) + delta) };
}

function preflightSameLots(lines, items, sharedItems, check) {
  for (const line of lines) {
    const item = (items || []).find((row) => row.id === line.itemId) || (sharedItems || []).find((row) => row.id === line.itemId);
    if (!item) return { ok: false, reason: "missing" };
    const result = check(item, line);
    if (result && result.ok === false) return result;
  }
  return { ok: true };
}

function stockResult(books, ok, reason) {
  if (!ok) return { ok: false, reason: reason || "short" };
  return {
    ok: true,
    nextItems: books.state.items,
    nextSharedItems: books.state.shared,
    itemsChanged: books.state.itemsChanged,
    sharedChanged: books.state.sharedChanged,
  };
}

// Cancelling a receipt takes the quantity off the lot the receipt opened.
export function reverseGoodsReceipt(grn, items, sharedItems, actorName) {
  const lines = ((grn && grn.lines) || []).filter((line) => line && line.qty > 0);
  const ready = preflightSameLots(lines, items, sharedItems, (item, line) => {
    if (line.lotId && Array.isArray(item.lots)) {
      const lot = item.lots.find((row) => row.id === line.lotId);
      if (!lot || lot.qty + 1e-9 < line.qty) return { ok: false, reason: "short" };
    }
    return { ok: true };
  });
  if (!ready.ok) return ready;
  const books = openBooks(items || [], sharedItems || []);
  for (const line of lines) {
    let failed = false;
    books.updateId(line.itemId, (original) => {
      if (line.lotId && Array.isArray(original.lots)) {
        const adjusted = adjustLotQty(original, line.lotId, -line.qty);
        if (!adjusted.ok) {
          failed = true;
          return original;
        }
        return stampItem(original, {
          qty: adjusted.qty,
          lots: adjusted.lots,
          historyEntry: makeEntry({
            type: "reversal",
            direction: "out",
            qty: line.qty,
            note: `Reversed — GRN ${grn.number || ""}`.trim(),
            by: actorName,
            balance: adjusted.qty,
            lotIds: [line.lotId],
          }),
        });
      }
      const qty = round2((original.qty || 0) - line.qty);
      return stampItem(original, {
        qty,
        historyEntry: makeEntry({
          type: "reversal",
          direction: "out",
          qty: line.qty,
          note: `Reversed — GRN ${grn.number || ""}`.trim(),
          by: actorName,
          balance: qty,
        }),
      });
    });
    if (failed) return { ok: false, reason: "short" };
  }
  return stockResult(books, true);
}

// Put a challan's quantity back on the lots it left. Finished goods have no lots.
export function reverseChallanStock(challan, items, sharedItems, actorName) {
  const lines = ((challan && challan.lines) || []).filter((line) => line && line.posted !== false && line.qty > 0);
  const books = openBooks(items || [], sharedItems || []);
  for (const line of lines) {
    if (!books.findId(line.itemId)) return { ok: false, reason: "missing" };
    books.updateId(line.itemId, (original) => {
      if (Array.isArray(original.lots) && line.lotsUsed) {
        const restored = restoreLotsExact(original, line.qty, line.unitCostUsed, line.lotsUsed);
        return stampItem(original, {
          qty: restored.qty,
          lots: restored.lots,
          historyEntry: makeEntry({
            type: "reversal",
            direction: "in",
            qty: line.qty,
            note: `Reversed — challan ${challan.number || ""}`.trim(),
            by: actorName,
            balance: restored.qty,
            lotIds: restored.lotIds,
          }),
        });
      }
      const qty = round2((original.qty || 0) + line.qty);
      return stampItem(original, {
        qty,
        historyEntry: makeEntry({
          type: "reversal",
          direction: "in",
          qty: line.qty,
          note: `Reversed — challan ${challan.number || ""}`.trim(),
          by: actorName,
          balance: qty,
        }),
      });
    });
  }
  return stockResult(books, true);
}

export function reverseNoteStock(note, items, sharedItems, actorName) {
  const lines = ((note && note.lines) || []).filter((line) => line && line.effect === "return" && line.qty > 0);
  const customer = note && note.partyKind !== "supplier" && note.kind === "credit";
  const supplier = note && note.partyKind === "supplier" && note.kind === "debit";
  if (customer) {
    const ready = preflightSameLots(lines, items, sharedItems, (item, line) => consumeLotsExact(item, line.lotsUsed || (line.lotId ? [{ lotId: line.lotId, qty: line.qty }] : [])));
    if (!ready.ok) return ready;
  }
  const books = openBooks(items || [], sharedItems || []);
  for (const line of lines) {
    if (!books.findId(line.itemId)) continue;
    if (customer) {
      let failed = false;
      books.updateId(line.itemId, (original) => {
        const taken = consumeLotsExact(original, line.lotsUsed || (line.lotId ? [{ lotId: line.lotId, qty: line.qty }] : []));
        if (!taken.ok) {
          failed = true;
          return original;
        }
        return stampItem(original, {
          qty: taken.qty,
          ...(taken.lots != null ? { lots: taken.lots } : {}),
          historyEntry: makeEntry({
            type: "reversal",
            direction: "out",
            qty: line.qty,
            note: `Reversed — credit note ${note.number || ""}`.trim(),
            by: actorName,
            balance: taken.qty,
            lotIds: (line.lotsUsed || []).map((row) => row.lotId),
          }),
        });
      });
      if (failed) return { ok: false, reason: "short" };
    } else if (supplier) {
      books.updateId(line.itemId, (original) => {
        const used = line.lotId ? [{ lotId: line.lotId, qty: line.qty }] : (line.lotsUsed || null);
        if (Array.isArray(original.lots)) {
          const restored = restoreLotsExact(original, line.qty, line.rate, used);
          return stampItem(original, {
            qty: restored.qty,
            lots: restored.lots,
            historyEntry: makeEntry({
              type: "reversal",
              direction: "in",
              qty: line.qty,
              note: `Reversed — debit note ${note.number || ""}`.trim(),
              by: actorName,
              balance: restored.qty,
              lotIds: restored.lotIds,
            }),
          });
        }
        const qty = round2((original.qty || 0) + line.qty);
        return stampItem(original, {
          qty,
          historyEntry: makeEntry({
            type: "reversal",
            direction: "in",
            qty: line.qty,
            note: `Reversed — debit note ${note.number || ""}`.trim(),
            by: actorName,
            balance: qty,
          }),
        });
      });
    }
  }
  return stockResult(books, true);
}

// Edit a receipt by the quantity difference on the same lot. A higher quantity
// does not open a second lot.
export function reviseGoodsReceipt(original, nextLines, items, sharedItems, actorName) {
  const lines = nextLines || [];
  const ready = preflightSameLots(original.lines || [], items, sharedItems, (item, line) => {
    const next = lines.find((row) => row.id === line.id) || line;
    const delta = round2((Number(next.qty) || 0) - (Number(line.qty) || 0));
    const price = Number(next.rate) > 0 && Number(next.rate) !== Number(line.rate) ? Number(next.rate) : null;
    if (!delta && !price) return { ok: true };
    if (!line.lotId) return { ok: true };
    return adjustLotQty(item, line.lotId, delta, price);
  });
  if (!ready.ok) return ready;
  const books = openBooks(items || [], sharedItems || []);
  const posted = [];
  for (const line of original.lines || []) {
    const next = lines.find((row) => row.id === line.id);
    if (!next) continue;
    const delta = round2((Number(next.qty) || 0) - (Number(line.qty) || 0));
    const price = Number(next.rate) > 0 ? Number(next.rate) : line.rate;
    if (!books.findId(line.itemId) || (!delta && price === line.rate)) {
      posted.push({ ...line, ...next, qty: Number(next.qty) || line.qty, rate: price });
      continue;
    }
    books.updateId(line.itemId, (item) => {
      if (line.lotId && Array.isArray(item.lots)) {
        const adjusted = adjustLotQty(item, line.lotId, delta, price !== line.rate ? price : null);
        if (!adjusted.ok) return item;
        return stampItem(item, {
          qty: adjusted.qty,
          lots: adjusted.lots,
          historyEntry: makeEntry({
            type: delta < 0 ? "reversal" : "in",
            direction: delta < 0 ? "out" : undefined,
            qty: Math.abs(delta) || 0,
            note: `Edited — GRN ${original.number || ""}`.trim(),
            by: actorName,
            balance: adjusted.qty,
            lotIds: [line.lotId],
          }),
        });
      }
      const qty = round2((item.qty || 0) + delta);
      return stampItem(item, {
        qty,
        historyEntry: makeEntry({
          type: delta < 0 ? "reversal" : "in",
          direction: delta < 0 ? "out" : undefined,
          qty: Math.abs(delta),
          note: `Edited — GRN ${original.number || ""}`.trim(),
          by: actorName,
          balance: qty,
        }),
      });
    });
    posted.push({ ...line, qty: Number(next.qty), rate: price });
  }
  return { ...stockResult(books, true), lines: posted };
}

export const PURCHASE_JUMP = 0.05;

function sortedRealLots(item) {
  return ((item && item.lots) || [])
    .filter((lot) => isRealPurchaseLot(lot))
    .slice()
    .sort((a, b) => lotTime(a) - lotTime(b) || 0);
}

// Latest rate against the previous purchase. Jumps above 5% are flagged.
// Purchase lines win when the register has them; otherwise the two newest
// real lots are compared.
export function purchaseRateChange(item, purchases) {
  if (!item) return null;
  const rows = [];
  for (const purchase of purchases || []) {
    for (const line of purchase.lines || []) {
      if (line.itemId !== item.id) continue;
      const rate = Number(line.rate);
      if (!(rate > 0)) continue;
      rows.push({ rate, date: purchase.date || purchase.createdAt || "" });
    }
  }
  rows.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  let latest = null;
  let previous = null;
  let source = null;
  if (rows.length >= 2) {
    latest = rows[rows.length - 1].rate;
    previous = rows[rows.length - 2].rate;
    source = "purchases";
  } else if (rows.length === 1) {
    latest = rows[0].rate;
    const lots = sortedRealLots(item).filter((lot) => round2(Number(lot.price)) !== round2(latest));
    if (lots.length) {
      previous = Number(lots[lots.length - 1].price);
      source = "purchases";
    }
  } else {
    const lots = sortedRealLots(item);
    if (lots.length >= 2) {
      latest = Number(lots[lots.length - 1].price);
      previous = Number(lots[lots.length - 2].price);
      source = "lots";
    } else if (lots.length === 1) {
      latest = Number(lots[0].price);
      source = "lots";
    } else {
      const recorded = Number(item.lastPurchase && item.lastPurchase.price);
      if (recorded > 0) {
        latest = recorded;
        source = "lastPurchase";
      }
    }
  }
  if (!(latest > 0)) return null;
  const changePct = previous > 0 ? (latest - previous) / previous : null;
  return {
    latest,
    previous: previous > 0 ? previous : null,
    changePct,
    jump: changePct != null && Math.abs(changePct) > PURCHASE_JUMP,
    source,
  };
}

function specBound(value) {
  if (value == null || value === "") return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

// Compare a logged QC result with the recipe spec of the same parameter
// name. null means the recipe has no comparable spec for that line.
export function flagQcAgainstRecipe(test, recipe) {
  const specs = new Map(((recipe && recipe.qcSpecs) || []).map((spec) => [normName(spec.name), spec]));
  return ((test && test.parameters) || []).map((param) => {
    const spec = specs.get(normName(param.name));
    if (!spec) return { ...param, recipeOutOfSpec: null, recipeSpecMin: null, recipeSpecMax: null };
    const min = specBound(spec.specMin != null ? spec.specMin : spec.min);
    const max = specBound(spec.specMax != null ? spec.specMax : spec.max);
    const result = specBound(param.result);
    let recipeOutOfSpec = null;
    if (result != null && (min != null || max != null)) {
      recipeOutOfSpec = (min != null && result < min) || (max != null && result > max);
    }
    return {
      ...param,
      recipeSpecMin: min,
      recipeSpecMax: max,
      recipeUnit: spec.unit || "",
      recipeMethod: spec.method || "",
      recipeOutOfSpec,
    };
  });
}

export function testsForBatch(tests, batch) {
  if (!batch) return [];
  return (tests || []).filter((test) => {
    if (test.batchId && batch.id && test.batchId === batch.id) return true;
    if (!test.batchNumber || !batch.batchNumber) return false;
    if (normName(test.batchNumber) !== normName(batch.batchNumber)) return false;
    if (test.productId && batch.productId) return test.productId === batch.productId;
    return normName(test.productName) === normName(batch.productName);
  });
}

// Re-read inventory/shared, then replace only the items this edit changed
// and drop only the ids it removed. Items another division wrote stay put.
export function patchSharedItems(serverItems, localBefore, localAfter) {
  const beforeById = new Map((localBefore || []).map((item) => [item.id, item]));
  const afterById = new Map();
  for (const item of localAfter || []) afterById.set(item.id, item);
  const changed = new Set();
  for (const item of localAfter || []) {
    if (beforeById.get(item.id) !== item) changed.add(item.id);
  }
  const removed = new Set();
  for (const item of localBefore || []) {
    if (!afterById.has(item.id)) removed.add(item.id);
  }
  const server = serverItems || [];
  const serverIds = new Set(server.map((item) => item.id));
  const next = [];
  for (const item of server) {
    if (removed.has(item.id)) continue;
    if (changed.has(item.id) && afterById.has(item.id)) next.push(afterById.get(item.id));
    else next.push(item);
  }
  const added = [];
  for (const item of localAfter || []) {
    if (changed.has(item.id) && !serverIds.has(item.id)) added.push(item);
  }
  return [...added, ...next];
}

function locateAny(items, sharedItems, id) {
  const inItems = (items || []).findIndex((item) => item.id === id);
  if (inItems >= 0) return { which: "items", index: inItems, item: items[inItems] };
  const inShared = (sharedItems || []).findIndex((item) => item.id === id);
  if (inShared >= 0) return { which: "shared", index: inShared, item: sharedItems[inShared] };
  return null;
}

function retargetBatch(batch, idMap, nameOf) {
  let next = batch;
  let changed = false;
  const touch = (patch) => {
    if (next === batch) next = { ...batch };
    Object.assign(next, patch);
    changed = true;
  };
  if (batch.productId && idMap.has(batch.productId)) {
    const productId = idMap.get(batch.productId);
    touch({ productId, productName: nameOf(productId) || batch.productName });
  }
  if ((batch.materials || []).some((row) => row.itemId && idMap.has(row.itemId))) {
    touch({
      materials: batch.materials.map((row) => {
        if (!row.itemId || !idMap.has(row.itemId)) return row;
        const itemId = idMap.get(row.itemId);
        return { ...row, itemId, itemName: nameOf(itemId) || row.itemName };
      }),
    });
  }
  if (batch.containerId && idMap.has(batch.containerId)) touch({ containerId: idMap.get(batch.containerId) });
  if (batch.containerUsed && idMap.has(batch.containerUsed.itemId)) {
    const itemId = idMap.get(batch.containerUsed.itemId);
    touch({
      containerUsed: {
        ...batch.containerUsed,
        itemId,
        itemName: nameOf(itemId) || batch.containerUsed.itemName,
      },
    });
  }
  return changed ? next : batch;
}

function retargetSale(sale, idMap, nameOf) {
  if (!sale.productId || !idMap.has(sale.productId)) return sale;
  const productId = idMap.get(sale.productId);
  return { ...sale, productId, productName: nameOf(productId) || sale.productName };
}

function retargetRecipe(recipe, idMap, nameOf) {
  let next = recipe;
  let changed = false;
  const touch = (patch) => {
    if (next === recipe) next = { ...recipe };
    Object.assign(next, patch);
    changed = true;
  };
  if (recipe.productId && idMap.has(recipe.productId)) {
    const productId = idMap.get(recipe.productId);
    touch({ productId, productName: nameOf(productId) || recipe.productName });
  }
  if ((recipe.ingredients || []).some((row) => row.itemId && idMap.has(row.itemId))) {
    touch({
      ingredients: recipe.ingredients.map((row) => {
        if (!row.itemId || !idMap.has(row.itemId)) return row;
        const itemId = idMap.get(row.itemId);
        return { ...row, itemId, itemName: nameOf(itemId) || row.itemName };
      }),
    });
  }
  return changed ? next : recipe;
}

function retargetPurchase(purchase, idMap, nameOf) {
  if (!((purchase && purchase.lines) || []).some((line) => line.itemId && idMap.has(line.itemId))) return purchase;
  return {
    ...purchase,
    lines: purchase.lines.map((line) => {
      if (!line.itemId || !idMap.has(line.itemId)) return line;
      const itemId = idMap.get(line.itemId);
      return { ...line, itemId, itemName: nameOf(itemId) || line.itemName };
    }),
  };
}

function retargetSupplier(supplier, idMap, nameOf) {
  const ids = (supplier && supplier.materialIds) || [];
  const names = (supplier && supplier.materialNames) || [];
  if (!ids.some((id) => idMap.has(id))) return supplier;
  const materialIds = [];
  const materialNames = [];
  ids.forEach((id, index) => {
    const next = idMap.get(id) || id;
    if (materialIds.includes(next)) return;
    materialIds.push(next);
    materialNames.push(nameOf(next) || names[index] || "");
  });
  return { ...supplier, materialIds, materialNames };
}

function mergeLots(keepLots, extraLots) {
  const base = Array.isArray(keepLots) ? keepLots.map((lot) => ({ ...lot })) : [];
  const incoming = Array.isArray(extraLots) ? extraLots.map((lot) => ({ ...lot })) : [];
  if (!base.length && !incoming.length) return Array.isArray(keepLots) || Array.isArray(extraLots) ? [] : null;
  for (const lot of incoming) {
    const idx = base.findIndex((row) => row.id === lot.id);
    if (idx >= 0) base[idx] = { ...base[idx], qty: round2((base[idx].qty || 0) + (lot.qty || 0)) };
    else base.push(lot);
  }
  return base;
}

// Move qty, lots, history and references onto the kept item. Duplicates stay
// in place, marked merged and hidden, so existing documents are not dropped.
export function applyItemMerge(input) {
  const items = (input.items || []).slice();
  const sharedItems = (input.sharedItems || []).slice();
  const keepLoc = locateAny(items, sharedItems, input.keepId);
  if (!keepLoc) return { ok: false, reason: "keep-missing" };
  const duplicateIds = [];
  for (const id of input.duplicateIds || []) {
    if (id && id !== input.keepId && !duplicateIds.includes(id)) duplicateIds.push(id);
  }
  if (!duplicateIds.length) return { ok: false, reason: "none" };
  const dups = [];
  for (const id of duplicateIds) {
    const loc = locateAny(items, sharedItems, id);
    if (!loc) return { ok: false, reason: "duplicate-missing" };
    if (loc.item.merged) return { ok: false, reason: "already-merged" };
    if (loc.item.category !== keepLoc.item.category) return { ok: false, reason: "category" };
    dups.push(loc);
  }

  const now = input.now || new Date().toISOString();
  let seq = 0;
  const nextId = input.nextId || (() => {
    seq += 1;
    return `merge-${seq}`;
  });
  const idMap = new Map(dups.map((dup) => [dup.item.id, keepLoc.item.id]));
  const nameOf = (id) => (id === keepLoc.item.id ? keepLoc.item.name : null);

  let qty = round2(keepLoc.item.qty || 0);
  let lots = Array.isArray(keepLoc.item.lots) ? keepLoc.item.lots.map((lot) => ({ ...lot })) : keepLoc.item.lots;
  let history = [...(keepLoc.item.history || [])];
  let lastPurchase = keepLoc.item.lastPurchase || null;
  const qtyBefore = qty;
  const lotsBefore = Array.isArray(keepLoc.item.lots) ? keepLoc.item.lots.length : 0;
  const dupHasLots = dups.some((dup) => Array.isArray(dup.item.lots) && dup.item.lots.length);
  if (!Array.isArray(lots) && dupHasLots) {
    lots = qty !== 0 ? [{
      id: nextId(),
      qty,
      price: keepLoc.item.costPerUnit || 0,
      date: now,
      kind: "merge-balance",
    }] : [];
  }

  for (const dup of dups) {
    const movedQty = round2(dup.item.qty || 0);
    qty = round2(qty + movedQty);
    if (Array.isArray(dup.item.lots) && dup.item.lots.length) {
      lots = mergeLots(lots, dup.item.lots);
    }
    const copied = (dup.item.history || []).map((entry) => ({
      ...entry,
      mergedFrom: dup.item.id,
      mergedFromName: dup.item.name,
    }));
    history = [
      {
        id: nextId(),
        type: "edit",
        qty: movedQty,
        date: now,
        note: `Merged stock from ${dup.item.name}`,
        balance: qty,
      },
      ...copied,
      ...history,
    ];
    lastPurchase = preferPurchase(lastPurchase, dup.item.lastPurchase);
  }

  const keptItem = {
    ...keepLoc.item,
    qty,
    lots: Array.isArray(lots) ? lots : lots,
    history,
    costPerUnit: avgCostOf({ ...keepLoc.item, qty, lots }),
  };
  if (lastPurchase) keptItem.lastPurchase = lastPurchase;
  if (keptItem.qty < 0) keptItem.negative = true;
  else delete keptItem.negative;

  const place = (loc, item) => {
    if (loc.which === "items") items[loc.index] = item;
    else sharedItems[loc.index] = item;
  };
  place(keepLoc, keptItem);

  const marked = dups.map((dup) => {
    const item = {
      ...dup.item,
      merged: true,
      mergedInto: keepLoc.item.id,
      qty: 0,
      lots: Array.isArray(dup.item.lots) ? dup.item.lots.map((lot) => ({ ...lot, qty: 0 })) : dup.item.lots,
      history: [
        {
          id: nextId(),
          type: "edit",
          qty: round2(dup.item.qty || 0),
          date: now,
          note: `Merged into ${keepLoc.item.name}`,
          balance: 0,
        },
        ...(dup.item.history || []),
      ],
    };
    delete item.negative;
    place(dup, item);
    return item;
  });

  const recordsByBrand = {};
  const referenceCounts = { batches: 0, sales: 0, recipes: 0, purchases: 0, suppliers: 0 };
  const referenceDetails = [];
  for (const [brand, records] of Object.entries(input.recordsByBrand || {})) {
    const batches = (records.batches || []).map((batch) => {
      const next = retargetBatch(batch, idMap, nameOf);
      if (next !== batch) {
        referenceCounts.batches += 1;
        referenceDetails.push({ brand, kind: "batch", id: batch.id, label: `Batch ${batch.batchNumber || batch.id}` });
      }
      return next;
    });
    const sales = (records.sales || []).map((sale) => {
      const next = retargetSale(sale, idMap, nameOf);
      if (next !== sale) {
        referenceCounts.sales += 1;
        referenceDetails.push({ brand, kind: "sale", id: sale.id, label: sale.customerName || sale.id });
      }
      return next;
    });
    const recipes = (records.recipes || []).map((recipe) => {
      const next = retargetRecipe(recipe, idMap, nameOf);
      if (next !== recipe) {
        referenceCounts.recipes += 1;
        referenceDetails.push({ brand, kind: "recipe", id: recipe.id, label: recipe.code || recipe.name || recipe.id });
      }
      return next;
    });
    const purchases = (records.purchases || []).map((purchase) => {
      const next = retargetPurchase(purchase, idMap, nameOf);
      if (next !== purchase) {
        referenceCounts.purchases += 1;
        referenceDetails.push({ brand, kind: "purchase", id: purchase.id, label: purchase.invoiceNo || purchase.id });
      }
      return next;
    });
    const suppliers = (records.suppliers || []).map((supplier) => {
      const next = retargetSupplier(supplier, idMap, nameOf);
      if (next !== supplier) {
        referenceCounts.suppliers += 1;
        referenceDetails.push({ brand, kind: "supplier", id: supplier.id, label: supplier.name || supplier.id });
      }
      return next;
    });
    recordsByBrand[brand] = { batches, sales, recipes, purchases, suppliers };
  }

  return {
    ok: true,
    items,
    sharedItems,
    recordsByBrand,
    keptItem,
    duplicates: marked,
    referenceCounts,
    referenceDetails,
    qtyBefore,
    lotsBefore,
    lotsAfter: Array.isArray(keptItem.lots) ? keptItem.lots.length : 0,
  };
}

export function previewItemMerge(input) {
  const applied = applyItemMerge(input);
  if (!applied.ok) return applied;
  return {
    ok: true,
    keep: {
      id: applied.keptItem.id,
      name: applied.keptItem.name,
      category: applied.keptItem.category,
      qtyBefore: applied.qtyBefore,
      qtyAfter: applied.keptItem.qty,
      lotsBefore: applied.lotsBefore,
      lotsAfter: applied.lotsAfter,
      unit: applied.keptItem.unit,
    },
    duplicates: (input.duplicateIds || []).map((id) => {
      const loc = locateAny(input.items, input.sharedItems, id);
      const item = loc ? loc.item : null;
      return item ? {
        id: item.id,
        name: item.name,
        qty: round2(item.qty || 0),
        lots: Array.isArray(item.lots) ? item.lots.length : 0,
        unit: item.unit,
      } : { id, name: id, qty: 0, lots: 0 };
    }),
    references: applied.referenceCounts,
    referenceDetails: applied.referenceDetails,
  };
}

function recordTime(record) {
  const stamp = record && (record.createdAt || record.date);
  const t = stamp ? new Date(stamp).getTime() : 0;
  return Number.isNaN(t) ? 0 : t;
}

function matchesFinishedGood(item, record) {
  if (!item || !record) return false;
  if (record.productId && item.id && record.productId === item.id) return true;
  return normName(record.productName) === normName(item.name);
}

export function batchCostPerUnit(batch) {
  if (!batch) return 0;
  const costing = batch.costing || {};
  const stored = Number(costing.costPerKg);
  if (stored > 0) return stored;
  const total = Number(costing.totalCost) || (
    (Number(costing.materialCost) || 0) + (Number(costing.laborCost) || 0) + (Number(costing.canCost) || 0)
  );
  const outputQty = Number(batch.outputQty) || 0;
  return outputQty > 0 && total > 0 ? total / outputQty : 0;
}

// Latest production cost for a finished good. Prefer the newest batch that
// actually has a cost; fall back to a manually entered item.costPerUnit.
export function latestFinishedGoodProductionCost(item, batches) {
  if (!item) return null;
  const matching = (batches || [])
    .filter((batch) => matchesFinishedGood(item, batch))
    .slice()
    .sort((a, b) => recordTime(b) - recordTime(a));
  for (const batch of matching) {
    const costPerUnit = batchCostPerUnit(batch);
    if (costPerUnit > 0) {
      return {
        costPerUnit,
        source: "batch",
        batchId: batch.id || null,
        batchNumber: batch.batchNumber || "",
        date: batch.date || batch.createdAt || "",
        outputUnit: batch.outputUnit || item.unit || "kg",
      };
    }
  }
  const manual = Number(item.costPerUnit) || 0;
  if (manual > 0) {
    return {
      costPerUnit: manual,
      source: "manual",
      batchId: null,
      batchNumber: "",
      date: "",
      outputUnit: item.unit || "kg",
    };
  }
  return null;
}

// Last charged selling price from a real (non-sample) sale. Samples and
// zero-price rows are skipped so the card shows a usable ₹/unit.
export function lastFinishedGoodSellingPrice(item, sales) {
  if (!item) return null;
  const matching = (sales || [])
    .filter((sale) => {
      if (!sale || sale.type === "sample" || sale.cancelled) return false;
      if (!(Number(sale.pricePerUnit) > 0)) return false;
      return matchesFinishedGood(item, sale);
    })
    .slice()
    .sort((a, b) => recordTime(b) - recordTime(a));
  const sale = matching[0];
  if (!sale) return null;
  return {
    pricePerUnit: Number(sale.pricePerUnit),
    saleId: sale.id || null,
    customerName: sale.customerName || "",
    date: sale.date || sale.createdAt || "",
    unit: sale.unit || item.unit || "kg",
    qty: Number(sale.qty) || 0,
  };
}

export function finishedGoodPricing(item, batches, sales) {
  return {
    production: latestFinishedGoodProductionCost(item, batches),
    selling: lastFinishedGoodSellingPrice(item, sales),
  };
}

export function trialLotMaterialSummary(lot) {
  const lines = (lot && (lot.materialLines || lot.rows)) || [];
  const names = lines
    .map((line) => (line.name || line.itemName || "").trim())
    .filter(Boolean);
  if (names.length === 0) return "No materials";
  if (names.length <= 3) return names.join(", ");
  return `${names.slice(0, 3).join(", ")} +${names.length - 3}`;
}
