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
  const real = (item.lots || []).filter(
    (lot) => lot && lot.kind !== "reversal-restore" && Number(lot.price) > 0
  );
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

function makeEntry({ type, qty, note, by, balance, editTag, priceNote, refBatch, refSale, lotIds, direction }) {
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
export function addStockInLot(item, qty, price) {
  if (item.category !== "Raw material") {
    return { qty: round2((item.qty || 0) + qty), lots: item.lots || null, rejected: false };
  }
  const numeric = typeof price === "number" ? price : (price === "" || price == null ? NaN : Number(price));
  if (!(numeric > 0)) {
    return { qty: item.qty, lots: item.lots || null, rejected: true };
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
  lots.push({ id: uid(), qty: round2(qty), price: numeric, date: new Date().toISOString() });
  return { qty: round2((item.qty || 0) + qty), lots, rejected: false };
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

  const added = addStockInLot(item, qty, price);
  if (added.rejected) return { ok: false, reason: "price" };
  const priceNote = opts.canViewCosting
    ? `₹${price}/${item.unit} (${fromLastRate ? "last purchase rate" : "new lot"})`
    : null;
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
      }),
    }),
  };
}

export function stockOut(item, qty, opts = {}) {
  const consumed = consumeMaterial(item, qty);
  const priceNote = opts.canViewCosting && consumed.unitCostUsed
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

function adjustFinishedGood(books, { productName, delta, batch, actorName, editTag, outputUnit, reversal }) {
  const amount = round2(delta);
  if (!amount) return;
  const key = normName(productName);
  const idx = books.state.items.findIndex(
    (i) => i.category === "Finished good" && normName(i.name) === key
  );
  const refBatch = batchRef(batch);

  if (idx < 0) {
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
      id: uid(),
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

  const fg = books.state.items[idx];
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
  books.write("items", idx, stampItem(fg, { qty: newQty, historyEntry: entry }));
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

  const sameProduct = normName(original.productName) === normName(edited.productName);
  const oldOut = round2(original.outputQty || 0);
  const newOut = round2(edited.outputQty || 0);
  if (sameProduct) {
    const delta = round2(newOut - oldOut);
    if (delta > 0) {
      adjustFinishedGood(books, {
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
