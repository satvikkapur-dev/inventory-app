import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle, Download, Pencil, Plus, X,
} from "lucide-react";
import {
  CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import {
  avgCostOf,
  flagQcAgainstRecipe,
  ingredientPercents,
  normName,
  previewItemMerge,
  purchaseRateChange,
  round2,
  scaleRecipe,
  testsForBatch,
} from "./stock";

const UNITS = ["g", "kg", "ml", "L", "units", "drums", "cartons"];
const inputCls =
  "w-full bg-white text-sm text-zinc-900 rounded-lg px-3 py-2 outline-none border border-zinc-200 focus:border-zinc-400 placeholder:text-zinc-400";

function uid() {
  return Math.random().toString(36).slice(2, 10);
}

function fmtQty(n) {
  return round2(n).toString();
}

function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

function csvEscape(value) {
  const text = value == null ? "" : String(value);
  if (/[",\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function downloadCsv(filename, rows) {
  const csv = rows.map((row) => row.map(csvEscape).join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function purchaseTotals(purchase) {
  let net = 0;
  let gst = 0;
  for (const line of purchase.lines || []) {
    const amount = (Number(line.qty) || 0) * (Number(line.rate) || 0);
    net += amount;
    gst += amount * ((Number(line.gstPercent) || 0) / 100);
  }
  const freight = Number(purchase.freight) || 0;
  return { net: round2(net), gst: round2(gst), freight: round2(freight), total: round2(net + gst + freight) };
}

export function FinishedGoodPicker({
  accent,
  products,
  productId,
  productName,
  allowCreate = true,
  onChange,
}) {
  const [query, setQuery] = useState(productName || "");
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newUnit, setNewUnit] = useState("kg");

  useEffect(() => {
    if (!creating) setQuery(productName || "");
  }, [productName, productId, creating]);

  const q = normName(query);
  const matches = (products || [])
    .filter((product) => !product.merged && (!q || normName(product.name).includes(q)))
    .slice(0, 8);

  const pickExisting = (product) => {
    setCreating(false);
    setQuery(product.name);
    setOpen(false);
    onChange({ productId: product.id, productName: product.name, unit: product.unit, creating: false });
  };

  const startCreate = () => {
    const name = (creating ? newName : query).trim();
    setCreating(true);
    setOpen(false);
    setNewName(name);
    onChange({ productId: null, productName: name, unit: newUnit, creating: true });
  };

  return (
    <div className="relative">
      <input
        placeholder="Search finished good"
        value={creating ? newName : query}
        onChange={(e) => {
          const value = e.target.value;
          if (creating) {
            setNewName(value);
            onChange({ productId: null, productName: value, unit: newUnit, creating: true });
          } else {
            setQuery(value);
            setOpen(true);
            onChange({ productId: null, productName: value, unit: newUnit, creating: false });
          }
        }}
        onFocus={() => { if (!creating) setOpen(true); }}
        onBlur={() => setTimeout(() => setOpen(false), 160)}
        className={inputCls}
      />
      {open && !creating && (
        <div
          className="absolute z-20 left-0 right-0 mt-1 rounded-lg overflow-hidden max-h-56 overflow-y-auto"
          style={{ background: "#ffffff", border: "1px solid #00000014", boxShadow: "0 8px 24px #00000014" }}
        >
          {matches.map((product) => (
            <button
              key={product.id}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pickExisting(product)}
              className="w-full text-left px-3 py-2 text-sm"
            >
              <span className="text-zinc-900">{product.name}</span>
              <span className="text-xs text-zinc-400"> · {fmtQty(product.qty)}{product.unit}{product.shared ? " · shared" : ""}</span>
            </button>
          ))}
          {matches.length === 0 && (
            <div className="px-3 py-2 text-xs text-zinc-400">No matching finished good.</div>
          )}
          {allowCreate && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={startCreate}
              className="w-full text-left px-3 py-2 text-xs font-medium"
              style={{ color: accent, borderTop: "1px solid #00000010" }}
            >
              + Create new product{query.trim() ? ` “${query.trim()}”` : ""}
            </button>
          )}
        </div>
      )}
      {creating && (
        <div className="mt-1.5 flex gap-2 items-center">
          <select
            value={newUnit}
            onChange={(e) => {
              setNewUnit(e.target.value);
              onChange({ productId: null, productName: newName, unit: e.target.value, creating: true });
            }}
            className={inputCls}
            style={{ maxWidth: "5.5rem" }}
          >
            {UNITS.map((unit) => <option key={unit}>{unit}</option>)}
          </select>
          <button
            type="button"
            className="text-[11px] text-zinc-500 shrink-0"
            onClick={() => {
              setCreating(false);
              setQuery("");
              setNewName("");
              onChange({ productId: null, productName: "", unit: "kg", creating: false });
            }}
          >
            Cancel new product
          </button>
        </div>
      )}
      {creating && (
        <p className="text-[10px] text-zinc-400 mt-1">New product. It is created when you save this entry.</p>
      )}
    </div>
  );
}

function blankSpec() {
  return { id: uid(), name: "", specMin: "", specMax: "", unit: "", method: "" };
}

function RecipeForm({ accent, name, recipe, finishedGoods, rawMaterials, onCreateProduct, onSave, onClose }) {
  const [productId, setProductId] = useState(recipe?.productId || "");
  const [productName, setProductName] = useState(recipe?.productName || "");
  const [creating, setCreating] = useState(false);
  const [newUnit, setNewUnit] = useState("kg");
  const [code, setCode] = useState(recipe?.code || recipe?.name || "");
  const [standardQty, setStandardQty] = useState(recipe ? String(recipe.standardBatchQty) : "");
  const [standardUnit, setStandardUnit] = useState(recipe?.standardBatchUnit || "kg");
  const [machine, setMachine] = useState(recipe?.machine || "");
  const [processNotes, setProcessNotes] = useState(recipe?.processNotes || "");
  const [rows, setRows] = useState(
    recipe?.ingredients?.length
      ? recipe.ingredients.map((row) => ({ id: uid(), itemId: row.itemId, qty: String(row.qty) }))
      : [{ id: uid(), itemId: "", qty: "" }]
  );
  const [specs, setSpecs] = useState(
    recipe?.qcSpecs?.length
      ? recipe.qcSpecs.map((spec) => ({
        id: spec.id || uid(),
        name: spec.name || "",
        specMin: spec.specMin != null ? String(spec.specMin) : "",
        specMax: spec.specMax != null ? String(spec.specMax) : "",
        unit: spec.unit || "",
        method: spec.method || "",
      }))
      : [blankSpec()]
  );

  const pricedRows = rows.map((row) => {
    const item = rawMaterials.find((material) => material.id === row.itemId);
    return { itemId: row.itemId, itemName: item?.name || "", qty: Number(row.qty) || 0, unit: item?.unit || "" };
  });
  const withPercent = ingredientPercents(pricedRows);

  const submit = () => {
    let nextProductId = productId;
    let nextProductName = productName.trim();
    if (creating) {
      if (!nextProductName) return;
      const created = onCreateProduct({ name: nextProductName, unit: newUnit });
      if (!created) return;
      nextProductId = created.id;
      nextProductName = created.name;
    }
    if (!nextProductId || !code.trim() || !(Number(standardQty) > 0)) return;
    const ingredients = withPercent
      .filter((row) => row.itemId && row.qty > 0)
      .map((row) => ({
        itemId: row.itemId,
        itemName: row.itemName,
        qty: round2(row.qty),
        unit: row.unit,
        percent: row.percent,
      }));
    if (!ingredients.length) return;
    const qcSpecs = specs
      .filter((spec) => spec.name.trim())
      .map((spec) => ({
        id: spec.id,
        name: spec.name.trim(),
        specMin: spec.specMin === "" ? null : Number(spec.specMin),
        specMax: spec.specMax === "" ? null : Number(spec.specMax),
        unit: spec.unit.trim(),
        method: spec.method.trim(),
      }));
    const now = new Date().toISOString();
    onSave({
      id: recipe?.id || uid(),
      productId: nextProductId,
      productName: nextProductName,
      code: code.trim(),
      name: code.trim(),
      standardBatchQty: Number(standardQty),
      standardBatchUnit: standardUnit,
      machine: machine.trim(),
      ingredients,
      processNotes: processNotes.trim(),
      qcSpecs,
      version: recipe?.id ? (recipe.version || 1) + 1 : 1,
      versionDate: todayStr(),
      createdAt: recipe?.createdAt || now,
      createdBy: recipe?.createdBy || name,
      updatedAt: now,
      updatedBy: name,
    });
    onClose();
  };

  return (
    <div className="rounded-xl p-4 mb-3" style={{ background: "#F3F5F4", border: "1px solid #00000012" }}>
      <div className="flex justify-between items-center mb-3">
        <span className="text-sm font-semibold tracking-wide" style={{ color: accent }}>
          {recipe?.id ? `EDIT RECIPE · v${recipe.version || 1}` : "NEW RECIPE"}
        </span>
        <button onClick={onClose} aria-label="Close form"><X size={16} className="text-zinc-400" /></button>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="col-span-2">
          <FinishedGoodPicker
            accent={accent}
            products={finishedGoods}
            productId={creating ? "" : productId}
            productName={productName}
            onChange={(pick) => {
              setCreating(!!pick.creating);
              setProductId(pick.productId || "");
              setProductName(pick.productName || "");
              if (pick.unit) setNewUnit(pick.unit);
            }}
          />
        </div>
        <input placeholder="Code (e.g. AT30)" value={code} onChange={(e) => setCode(e.target.value)} className={inputCls} />
        <input placeholder="Machine" value={machine} onChange={(e) => setMachine(e.target.value)} className={inputCls} />
        <div className="col-span-2">
          <div className="flex gap-2">
            <input placeholder="Standard batch size" type="number" value={standardQty} onChange={(e) => setStandardQty(e.target.value)} className={inputCls} />
            <select value={standardUnit} onChange={(e) => setStandardUnit(e.target.value)} className={inputCls} style={{ maxWidth: "5.5rem" }}>
              {UNITS.map((unit) => <option key={unit}>{unit}</option>)}
            </select>
          </div>
        </div>
      </div>

      <div className="mt-3">
        <div className="text-[10px] uppercase tracking-wide text-zinc-400 mb-1.5">Ingredients per standard batch</div>
        <div className="space-y-2">
          {rows.map((row, index) => {
            const selected = rawMaterials.find((material) => material.id === row.itemId);
            const percent = withPercent[index]?.percent || 0;
            return (
              <div key={row.id} className="flex gap-2 items-center">
                <select value={row.itemId} onChange={(e) => setRows(rows.map((r) => r.id === row.id ? { ...r, itemId: e.target.value } : r))} className={inputCls + " flex-1"}>
                  <option value="">Select material…</option>
                  {rawMaterials.map((material) => (
                    <option key={material.id} value={material.id}>{material.name} ({material.unit})</option>
                  ))}
                </select>
                <input
                  placeholder={selected ? selected.unit : "qty"}
                  type="number"
                  value={row.qty}
                  onChange={(e) => setRows(rows.map((r) => r.id === row.id ? { ...r, qty: e.target.value } : r))}
                  className={inputCls}
                  style={{ maxWidth: "5.5rem" }}
                />
                <span className="text-[11px] text-zinc-400 w-12 text-right shrink-0">{row.qty ? `${fmtQty(percent)}%` : ""}</span>
                {rows.length > 1 && (
                  <button onClick={() => setRows(rows.filter((r) => r.id !== row.id))} aria-label="Remove ingredient"><X size={16} className="text-zinc-400" /></button>
                )}
              </div>
            );
          })}
        </div>
        <button onClick={() => setRows([...rows, { id: uid(), itemId: "", qty: "" }])} className="mt-2 text-xs flex items-center gap-1" style={{ color: accent }}>
          <Plus size={12} /> Add ingredient
        </button>
      </div>

      <div className="mt-3">
        <div className="text-[10px] uppercase tracking-wide text-zinc-400 mb-1.5">Process notes</div>
        <textarea value={processNotes} onChange={(e) => setProcessNotes(e.target.value)} placeholder="Charge water first, mix 20 min…" rows={3} className={inputCls} />
      </div>

      <div className="mt-3">
        <div className="text-[10px] uppercase tracking-wide text-zinc-400 mb-1.5">QC specification</div>
        <div className="space-y-2">
          {specs.map((spec) => (
            <div key={spec.id} className="rounded-lg p-2 grid grid-cols-2 gap-1.5" style={{ background: "#ffffff", border: "1px solid #00000012" }}>
              <input placeholder="Parameter (e.g. Viscosity)" value={spec.name} onChange={(e) => setSpecs(specs.map((s) => s.id === spec.id ? { ...s, name: e.target.value } : s))} className={inputCls + " col-span-2"} />
              <input placeholder="Min" type="number" value={spec.specMin} onChange={(e) => setSpecs(specs.map((s) => s.id === spec.id ? { ...s, specMin: e.target.value } : s))} className={inputCls} />
              <input placeholder="Max" type="number" value={spec.specMax} onChange={(e) => setSpecs(specs.map((s) => s.id === spec.id ? { ...s, specMax: e.target.value } : s))} className={inputCls} />
              <input placeholder="Unit (e.g. s)" value={spec.unit} onChange={(e) => setSpecs(specs.map((s) => s.id === spec.id ? { ...s, unit: e.target.value } : s))} className={inputCls} />
              <input placeholder="Method (e.g. B4 cup)" value={spec.method} onChange={(e) => setSpecs(specs.map((s) => s.id === spec.id ? { ...s, method: e.target.value } : s))} className={inputCls} />
            </div>
          ))}
        </div>
        <button onClick={() => setSpecs([...specs, blankSpec()])} className="mt-2 text-xs flex items-center gap-1" style={{ color: accent }}>
          <Plus size={12} /> Add spec
        </button>
      </div>

      <button onClick={submit} className="mt-4 w-full rounded-lg py-2 text-sm font-semibold" style={{ background: accent, color: "#ffffff" }}>
        {recipe?.id ? "Save new version" : "Save recipe"}
      </button>
    </div>
  );
}

export function RecipeBook({ accent, name, recipes, finishedGoods, rawMaterials, onCreateProduct, onSave }) {
  const [editing, setEditing] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const sorted = [...(recipes || [])].sort((a, b) => (a.code || "").localeCompare(b.code || ""));

  return (
    <>
      {(showForm || editing) && (
        <RecipeForm
          key={editing?.id || (editing ? `copy-${editing.code}` : "new")}
          accent={accent}
          name={name}
          recipe={editing}
          finishedGoods={finishedGoods}
          rawMaterials={rawMaterials}
          onCreateProduct={onCreateProduct}
          onSave={onSave}
          onClose={() => { setShowForm(false); setEditing(null); }}
        />
      )}
      {sorted.length === 0 && !showForm && !editing && (
        <div className="text-center py-14">
          <p className="text-sm text-zinc-500">No recipes for this division yet.</p>
          <p className="text-xs text-zinc-400 mt-1">A recipe is the standard batch, its materials, and the QC spec.</p>
        </div>
      )}
      <div className="space-y-2">
        {sorted.map((recipe) => (
          <div key={recipe.id} className="rounded-xl p-3.5" style={{ background: "#ffffff", border: "1px solid #00000014" }}>
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-sm font-medium text-zinc-900 truncate">{recipe.code || recipe.name}</div>
                <div className="text-xs text-zinc-500 mt-0.5 truncate">
                  {recipe.productName} · {fmtQty(recipe.standardBatchQty)}{recipe.standardBatchUnit}
                  {recipe.machine ? ` · ${recipe.machine}` : ""} · v{recipe.version || 1}
                  {recipe.versionDate ? ` · ${recipe.versionDate}` : ""}
                </div>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <button
                  onClick={() => {
                    setEditing({ ...recipe, id: undefined, code: `${recipe.code || recipe.name} copy`, version: 1 });
                    setShowForm(false);
                  }}
                  className="text-[11px] text-zinc-500 flex items-center gap-1"
                >
                  <Pencil size={11} /> Duplicate
                </button>
                <button onClick={() => { setEditing(recipe); setShowForm(false); }} className="text-[11px]" style={{ color: accent }}>Edit</button>
              </div>
            </div>
            <div className="mt-2 space-y-0.5">
              {(recipe.ingredients || []).map((row, index) => (
                <div key={index} className="flex justify-between text-xs text-zinc-600">
                  <span>{row.itemName}</span>
                  <span className="mono-font">{fmtQty(row.qty)}{row.unit} · {fmtQty(row.percent)}%</span>
                </div>
              ))}
            </div>
            {(recipe.qcSpecs || []).length > 0 && (
              <div className="mt-2 text-[11px] text-zinc-500">
                {(recipe.qcSpecs || []).map((spec) => `${spec.name} ${spec.specMin ?? "–"}–${spec.specMax ?? "–"}${spec.unit || ""}${spec.method ? ` ${spec.method}` : ""}`).join(" · ")}
              </div>
            )}
          </div>
        ))}
      </div>
      <button
        onClick={() => { setEditing(null); setShowForm(true); }}
        className="fixed bottom-6 right-6 w-12 h-12 rounded-full flex items-center justify-center shadow-lg z-30"
        style={{ background: accent }}
        aria-label="Add recipe"
      >
        <Plus size={22} color="#ffffff" strokeWidth={2.5} />
      </button>
    </>
  );
}

export function fillBatchFromRecipe(recipe, batchQty) {
  return scaleRecipe(recipe, batchQty || recipe.standardBatchQty);
}

function SupplierForm({ accent, supplier, rawMaterials, onSave, onClose }) {
  const [name, setName] = useState(supplier?.name || "");
  const [gstin, setGstin] = useState(supplier?.gstin || "");
  const [contact, setContact] = useState(supplier?.contact || "");
  const [phone, setPhone] = useState(supplier?.phone || "");
  const [notes, setNotes] = useState(supplier?.notes || "");
  const [materialIds, setMaterialIds] = useState(supplier?.materialIds || []);

  const toggle = (id) => {
    setMaterialIds(materialIds.includes(id) ? materialIds.filter((row) => row !== id) : [...materialIds, id]);
  };

  const submit = () => {
    if (!name.trim()) return;
    const materials = rawMaterials.filter((item) => materialIds.includes(item.id));
    onSave({
      id: supplier?.id || uid(),
      name: name.trim(),
      gstin: gstin.trim(),
      contact: contact.trim(),
      phone: phone.trim(),
      notes: notes.trim(),
      materialIds: materials.map((item) => item.id),
      materialNames: materials.map((item) => item.name),
      createdAt: supplier?.createdAt || new Date().toISOString(),
    });
    onClose();
  };

  return (
    <div className="rounded-xl p-4 mb-3" style={{ background: "#F3F5F4", border: "1px solid #00000012" }}>
      <div className="flex justify-between items-center mb-3">
        <span className="text-sm font-semibold tracking-wide" style={{ color: accent }}>{supplier ? "EDIT SUPPLIER" : "NEW SUPPLIER"}</span>
        <button onClick={onClose} aria-label="Close form"><X size={16} className="text-zinc-400" /></button>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="col-span-2"><input placeholder="Supplier name" value={name} onChange={(e) => setName(e.target.value)} className={inputCls} /></div>
        <input placeholder="GSTIN" value={gstin} onChange={(e) => setGstin(e.target.value)} className={inputCls} />
        <input placeholder="Contact person" value={contact} onChange={(e) => setContact(e.target.value)} className={inputCls} />
        <div className="col-span-2"><input placeholder="Phone" value={phone} onChange={(e) => setPhone(e.target.value)} className={inputCls} /></div>
        <div className="col-span-2"><textarea placeholder="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} className={inputCls} /></div>
      </div>
      <div className="mt-3">
        <div className="text-[10px] uppercase tracking-wide text-zinc-400 mb-1.5">Materials supplied</div>
        <div className="max-h-36 overflow-y-auto rounded-lg" style={{ background: "#ffffff", border: "1px solid #00000012" }}>
          {rawMaterials.length === 0 && <p className="text-xs text-zinc-400 px-3 py-2">No raw materials yet.</p>}
          {rawMaterials.map((item) => (
            <label key={item.id} className="flex items-center gap-2 px-3 py-1.5 text-xs text-zinc-700">
              <input type="checkbox" checked={materialIds.includes(item.id)} onChange={() => toggle(item.id)} />
              {item.name}
            </label>
          ))}
        </div>
      </div>
      <button onClick={submit} className="mt-3 w-full rounded-lg py-2 text-sm font-semibold" style={{ background: accent, color: "#ffffff" }}>
        Save supplier
      </button>
    </div>
  );
}

function PurchaseForm({ accent, name, suppliers, items, onSave, onClose }) {
  const [supplierId, setSupplierId] = useState("");
  const [invoiceNo, setInvoiceNo] = useState("");
  const [date, setDate] = useState(todayStr());
  const [freight, setFreight] = useState("");
  const [rows, setRows] = useState([{ id: uid(), itemId: "", qty: "", rate: "", gstPercent: "18" }]);
  const stockable = (items || []).filter((item) => !item.merged && (item.category === "Raw material" || item.category === "Packaging"));
  const supplier = suppliers.find((row) => row.id === supplierId);
  const draft = {
    freight,
    lines: rows.map((row) => ({ qty: Number(row.qty) || 0, rate: Number(row.rate) || 0, gstPercent: Number(row.gstPercent) || 0 })),
  };
  const totals = purchaseTotals(draft);

  const submit = () => {
    if (!supplier || !invoiceNo.trim()) return;
    const lines = rows.map((row) => {
      const item = stockable.find((candidate) => candidate.id === row.itemId);
      if (!item || !(Number(row.qty) > 0) || !(Number(row.rate) > 0)) return null;
      return {
        itemId: item.id,
        itemName: item.name,
        unit: item.unit,
        qty: Number(row.qty),
        rate: Number(row.rate),
        gstPercent: Number(row.gstPercent) || 0,
      };
    }).filter(Boolean);
    if (!lines.length) return;
    onSave({
      id: uid(),
      supplierId: supplier.id,
      supplierName: supplier.name,
      invoiceNo: invoiceNo.trim(),
      date,
      freight: Number(freight) || 0,
      lines,
      by: name,
      createdAt: new Date().toISOString(),
    });
    onClose();
  };

  return (
    <div className="rounded-xl p-4 mb-3" style={{ background: "#F3F5F4", border: "1px solid #00000012" }}>
      <div className="flex justify-between items-center mb-3">
        <span className="text-sm font-semibold tracking-wide" style={{ color: accent }}>NEW PURCHASE</span>
        <button onClick={onClose} aria-label="Close form"><X size={16} className="text-zinc-400" /></button>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="col-span-2">
          <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)} className={inputCls}>
            <option value="">Select supplier…</option>
            {suppliers.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select>
        </div>
        <input placeholder="Invoice no." value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} className={inputCls} />
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} />
        <div className="col-span-2"><input placeholder="Freight (₹)" type="number" value={freight} onChange={(e) => setFreight(e.target.value)} className={inputCls} /></div>
      </div>
      <div className="mt-3 space-y-2">
        <div className="text-[10px] uppercase tracking-wide text-zinc-400">Lines</div>
        {rows.map((row) => (
          <div key={row.id} className="grid grid-cols-2 gap-1.5">
            <select value={row.itemId} onChange={(e) => setRows(rows.map((r) => r.id === row.id ? { ...r, itemId: e.target.value } : r))} className={inputCls + " col-span-2"}>
              <option value="">Select item…</option>
              {stockable.map((item) => <option key={item.id} value={item.id}>{item.name} ({item.unit})</option>)}
            </select>
            <input placeholder="Qty" type="number" value={row.qty} onChange={(e) => setRows(rows.map((r) => r.id === row.id ? { ...r, qty: e.target.value } : r))} className={inputCls} />
            <input placeholder="Rate ₹" type="number" value={row.rate} onChange={(e) => setRows(rows.map((r) => r.id === row.id ? { ...r, rate: e.target.value } : r))} className={inputCls} />
            <input placeholder="GST %" type="number" value={row.gstPercent} onChange={(e) => setRows(rows.map((r) => r.id === row.id ? { ...r, gstPercent: e.target.value } : r))} className={inputCls} />
            {rows.length > 1 && (
              <button onClick={() => setRows(rows.filter((r) => r.id !== row.id))} className="text-xs text-zinc-400 text-left">Remove line</button>
            )}
          </div>
        ))}
        <button onClick={() => setRows([...rows, { id: uid(), itemId: "", qty: "", rate: "", gstPercent: "18" }])} className="text-xs flex items-center gap-1" style={{ color: accent }}>
          <Plus size={12} /> Add line
        </button>
      </div>
      <div className="mt-3 text-xs text-zinc-600 space-y-0.5">
        <div className="flex justify-between"><span>Materials</span><span>₹{totals.net.toFixed(2)}</span></div>
        <div className="flex justify-between"><span>GST</span><span>₹{totals.gst.toFixed(2)}</span></div>
        <div className="flex justify-between"><span>Freight</span><span>₹{totals.freight.toFixed(2)}</span></div>
        <div className="flex justify-between font-semibold text-zinc-800"><span>Total</span><span>₹{totals.total.toFixed(2)}</span></div>
        <p className="text-[10px] text-zinc-400 pt-1">Lot price is the rate before GST. Freight stays on the invoice.</p>
      </div>
      <button onClick={submit} className="mt-3 w-full rounded-lg py-2 text-sm font-semibold" style={{ background: accent, color: "#ffffff" }}>
        Post purchase & add stock
      </button>
    </div>
  );
}

export function PurchasesScreen({ accent, name, suppliers, purchases, items, onSaveSupplier, onSavePurchase }) {
  const [section, setSection] = useState("register");
  const [showSupplier, setShowSupplier] = useState(false);
  const [editingSupplier, setEditingSupplier] = useState(null);
  const [showPurchase, setShowPurchase] = useState(false);
  const [itemId, setItemId] = useState("");
  const [supplierId, setSupplierId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const stockable = (items || []).filter((item) => !item.merged);

  const filtered = (purchases || []).filter((purchase) => {
    if (supplierId && purchase.supplierId !== supplierId) return false;
    if (from && purchase.date < from) return false;
    if (to && purchase.date > to) return false;
    if (itemId && !(purchase.lines || []).some((line) => line.itemId === itemId)) return false;
    return true;
  });

  const exportCsv = () => {
    const rows = [["Date", "Supplier", "Invoice", "Item", "Qty", "Unit", "Rate", "GST %", "Line amount", "Freight", "Invoice total"]];
    filtered.forEach((purchase) => {
      const totals = purchaseTotals(purchase);
      (purchase.lines || []).forEach((line) => {
        if (itemId && line.itemId !== itemId) return;
        const amount = round2((Number(line.qty) || 0) * (Number(line.rate) || 0));
        rows.push([
          purchase.date, purchase.supplierName, purchase.invoiceNo, line.itemName,
          line.qty, line.unit, line.rate, line.gstPercent, amount, purchase.freight || 0, totals.total,
        ]);
      });
    });
    downloadCsv(`purchases-${todayStr()}.csv`, rows);
  };

  return (
    <>
      <div className="flex gap-1.5 mb-3">
        {[{ key: "register", label: "Register" }, { key: "suppliers", label: "Suppliers" }].map((tab) => (
          <button
            key={tab.key}
            onClick={() => setSection(tab.key)}
            className="px-3 py-1.5 rounded-full text-xs font-medium"
            style={{
              background: section === tab.key ? accent : "transparent",
              color: section === tab.key ? "#ffffff" : "#6B7280",
              border: section === tab.key ? "none" : "1px solid #00000014",
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {section === "suppliers" ? (
        <>
          {(showSupplier || editingSupplier) && (
            <SupplierForm
              key={editingSupplier?.id || "new"}
              accent={accent}
              supplier={editingSupplier}
              rawMaterials={(items || []).filter((item) => item.category === "Raw material" && !item.merged)}
              onSave={onSaveSupplier}
              onClose={() => { setShowSupplier(false); setEditingSupplier(null); }}
            />
          )}
          {(suppliers || []).length === 0 && !showSupplier && (
            <p className="text-sm text-zinc-500 text-center py-10">No suppliers yet.</p>
          )}
          <div className="space-y-2">
            {(suppliers || []).map((supplier) => (
              <button key={supplier.id} onClick={() => { setEditingSupplier(supplier); setShowSupplier(false); }} className="w-full text-left rounded-xl p-3.5" style={{ background: "#ffffff", border: "1px solid #00000014" }}>
                <div className="text-sm font-medium text-zinc-900">{supplier.name}</div>
                <div className="text-xs text-zinc-500 mt-0.5">
                  {[supplier.gstin, supplier.contact, supplier.phone].filter(Boolean).join(" · ") || "No contact yet"}
                </div>
                {(supplier.materialNames || []).length > 0 && (
                  <div className="text-[11px] text-zinc-400 mt-1">{supplier.materialNames.join(", ")}</div>
                )}
              </button>
            ))}
          </div>
          <button onClick={() => { setEditingSupplier(null); setShowSupplier(true); }} className="fixed bottom-6 right-6 w-12 h-12 rounded-full flex items-center justify-center shadow-lg z-30" style={{ background: accent }} aria-label="Add supplier">
            <Plus size={22} color="#ffffff" strokeWidth={2.5} />
          </button>
        </>
      ) : (
        <>
          {showPurchase && (
            <PurchaseForm accent={accent} name={name} suppliers={suppliers || []} items={items} onSave={onSavePurchase} onClose={() => setShowPurchase(false)} />
          )}
          <div className="grid grid-cols-2 gap-2 mb-3">
            <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)} className={inputCls}>
              <option value="">All suppliers</option>
              {(suppliers || []).map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
            </select>
            <select value={itemId} onChange={(e) => setItemId(e.target.value)} className={inputCls}>
              <option value="">All items</option>
              {stockable.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={inputCls} />
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={inputCls} />
          </div>
          <div className="flex justify-end mb-2">
            <button onClick={exportCsv} className="flex items-center gap-1 text-[11px] text-zinc-500">
              <Download size={13} /> Export CSV
            </button>
          </div>
          {filtered.length === 0 && !showPurchase && (
            <p className="text-sm text-zinc-500 text-center py-10">No purchases in this view.</p>
          )}
          <div className="space-y-2">
            {filtered.map((purchase) => {
              const totals = purchaseTotals(purchase);
              const lines = itemId ? (purchase.lines || []).filter((line) => line.itemId === itemId) : (purchase.lines || []);
              return (
                <div key={purchase.id} className="rounded-xl p-3.5" style={{ background: "#ffffff", border: "1px solid #00000014" }}>
                  <div className="flex justify-between gap-2">
                    <div>
                      <div className="text-sm font-medium text-zinc-900">{purchase.supplierName}</div>
                      <div className="text-xs text-zinc-500">{purchase.invoiceNo} · {purchase.date}</div>
                    </div>
                    <div className="text-sm font-semibold" style={{ color: accent }}>₹{totals.total.toFixed(2)}</div>
                  </div>
                  <div className="mt-2 space-y-0.5">
                    {lines.map((line, index) => (
                      <div key={index} className="flex justify-between text-xs text-zinc-600">
                        <span>{line.itemName} · {fmtQty(line.qty)}{line.unit}</span>
                        <span>₹{line.rate} · GST {line.gstPercent || 0}%</span>
                      </div>
                    ))}
                  </div>
                  {Number(purchase.freight) > 0 && (
                    <div className="text-[11px] text-zinc-400 mt-1">Freight ₹{Number(purchase.freight).toFixed(2)}</div>
                  )}
                </div>
              );
            })}
          </div>
          <button onClick={() => setShowPurchase(true)} className="fixed bottom-6 right-6 w-12 h-12 rounded-full flex items-center justify-center shadow-lg z-30" style={{ background: accent }} aria-label="Log purchase">
            <Plus size={22} color="#ffffff" strokeWidth={2.5} />
          </button>
        </>
      )}
    </>
  );
}

export function MergeItemsTool({ accent, items, sharedItems, recordsByBrand, onApply }) {
  const [keepId, setKeepId] = useState("");
  const [duplicateIds, setDuplicateIds] = useState([]);
  const [query, setQuery] = useState("");
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState("");
  const candidates = [
    ...(items || []).filter((item) => !item.merged).map((item) => ({ ...item, home: "division" })),
    ...(sharedItems || []).filter((item) => !item.merged).map((item) => ({ ...item, home: "shared" })),
  ];
  const q = normName(query);
  const visible = candidates.filter((item) => !q || normName(item.name).includes(q) || normName(item.category).includes(q));
  const keep = candidates.find((item) => item.id === keepId);

  const selectionKey = `${keepId}:${[...duplicateIds].sort().join(",")}`;
  const previewKey = preview ? `${preview.keep.id}:${preview.duplicates.map((row) => row.id).sort().join(",")}` : "";

  const runPreview = () => {
    setError("");
    const result = previewItemMerge({ keepId, duplicateIds, items, sharedItems, recordsByBrand });
    if (!result.ok) {
      setPreview(null);
      setError(result.reason === "category" ? "Pick items in the same category." : "Choose one item to keep and at least one duplicate.");
      return;
    }
    setPreview(result);
  };

  const toggleDup = (id) => {
    if (id === keepId) return;
    setPreview(null);
    setDuplicateIds(duplicateIds.includes(id) ? duplicateIds.filter((row) => row !== id) : [...duplicateIds, id]);
  };

  return (
    <div className="rounded-xl p-4 mb-3" style={{ background: "#F3F5F4", border: "1px solid #00000012" }}>
      <div className="text-sm font-semibold tracking-wide mb-1" style={{ color: accent }}>MERGE ITEMS</div>
      <p className="text-[11px] text-zinc-500 mb-3">
        Stock, lots, history, batches, sales and recipes move onto the item you keep. The others stay in the data as merged and disappear from the lists.
      </p>
      <input placeholder="Search items" value={query} onChange={(e) => setQuery(e.target.value)} className={inputCls + " mb-2"} />
      <div className="max-h-64 overflow-y-auto rounded-lg" style={{ background: "#ffffff", border: "1px solid #00000012" }}>
        {visible.map((item) => (
          <div key={item.id} className="flex items-center gap-2 px-3 py-2 text-xs" style={{ borderTop: "1px solid #00000008" }}>
            <button
              onClick={() => { setKeepId(item.id); setDuplicateIds(duplicateIds.filter((id) => id !== item.id)); setPreview(null); }}
              className="px-2 py-1 rounded-full font-medium"
              style={{ background: keepId === item.id ? accent : "#00000008", color: keepId === item.id ? "#ffffff" : "#6B7280" }}
            >
              Keep
            </button>
            <label className="flex items-center gap-1.5 text-zinc-500">
              <input type="checkbox" disabled={keepId === item.id} checked={duplicateIds.includes(item.id)} onChange={() => toggleDup(item.id)} />
              Dup
            </label>
            <span className="text-zinc-800 flex-1 truncate">{item.name}</span>
            <span className="text-zinc-400 shrink-0">{fmtQty(item.qty)}{item.unit} · {item.home}</span>
          </div>
        ))}
      </div>
      <button onClick={runPreview} className="mt-3 w-full rounded-lg py-2 text-sm font-medium" style={{ background: "#ffffff", color: accent, border: `1px solid ${accent}` }}>
        Preview merge
      </button>
      {error && <p className="text-xs mt-2" style={{ color: "#D1453B" }}>{error}</p>}
      {preview && (
        <div className="mt-3 rounded-lg p-3 text-xs text-zinc-700" style={{ background: "#ffffff", border: "1px solid #00000014" }}>
          <div className="font-semibold text-zinc-900 mb-1">Keep {preview.keep.name}</div>
          <div>{fmtQty(preview.keep.qtyBefore)}{preview.keep.unit} → {fmtQty(preview.keep.qtyAfter)}{preview.keep.unit}</div>
          <div>{preview.keep.lotsBefore} lot{preview.keep.lotsBefore === 1 ? "" : "s"} → {preview.keep.lotsAfter}</div>
          <div className="mt-2 text-zinc-500">
            {preview.duplicates.map((row) => `${row.name} (${fmtQty(row.qty)}${row.unit})`).join(", ") || "No duplicates"}
          </div>
          <div className="mt-2">
            {preview.references.batches} batch{preview.references.batches === 1 ? "" : "es"} · {preview.references.sales} sale{preview.references.sales === 1 ? "" : "s"} · {preview.references.recipes} recipe{preview.references.recipes === 1 ? "" : "s"}
            {preview.references.purchases ? ` · ${preview.references.purchases} purchase${preview.references.purchases === 1 ? "" : "s"}` : ""}
          </div>
          {preview.referenceDetails.slice(0, 6).map((row) => (
            <div key={row.kind + row.id} className="text-zinc-400">{row.kind} · {row.label}</div>
          ))}
          <button
            disabled={previewKey !== selectionKey || !keep}
            onClick={() => onApply(keepId, duplicateIds)}
            className="mt-3 w-full rounded-lg py-2 text-sm font-semibold disabled:opacity-40"
            style={{ background: accent, color: "#ffffff" }}
          >
            Apply merge
          </button>
        </div>
      )}
    </div>
  );
}

function productKey(batch) {
  return batch.productId || normName(batch.productName) || "";
}

export function CostingDashboard({ accent, items, batches, purchases }) {
  const groups = useMemo(() => {
    const map = new Map();
    (batches || []).forEach((batch) => {
      const key = productKey(batch);
      if (!key) return;
      if (!map.has(key)) map.set(key, { key, name: batch.productName || key, batches: [] });
      const group = map.get(key);
      if (batch.productName) group.name = batch.productName;
      group.batches.push(batch);
    });
    return Array.from(map.values()).map((group) => ({
      ...group,
      batches: group.batches.slice().sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.createdAt || "").localeCompare(String(b.createdAt || ""))),
    })).sort((a, b) => a.name.localeCompare(b.name));
  }, [batches]);

  const [productKeySelected, setProductKeySelected] = useState(groups[0]?.key || "");
  useEffect(() => {
    if (!groups.some((group) => group.key === productKeySelected)) setProductKeySelected(groups[0]?.key || "");
  }, [groups, productKeySelected]);

  const group = groups.find((row) => row.key === productKeySelected) || null;
  const series = (group?.batches || [])
    .filter((batch) => batch.costing && batch.outputQty > 0)
    .map((batch) => ({
      date: batch.date,
      label: batch.batchNumber,
      costPerKg: round2(batch.costing.costPerKg || 0),
    }));
  const latest = group?.batches?.[group.batches.length - 1] || null;
  const materialCost = latest?.costing?.materialCost || 0;
  const raws = (items || []).filter((item) => item.category === "Raw material" && !item.merged);
  const stockRows = (items || [])
    .filter((item) => !item.merged)
    .map((item) => ({ item, value: (item.qty || 0) * avgCostOf(item) }))
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
  const shortDate = (d) => new Date(d).toLocaleDateString(undefined, { day: "numeric", month: "short" });

  return (
    <div className="space-y-3">
      <div className="rounded-xl p-4" style={{ background: "#ffffff", border: "1px solid #00000014" }}>
        <div className="text-[10px] uppercase tracking-wide text-zinc-400 mb-2">Cost per kg</div>
        <select value={productKeySelected} onChange={(e) => setProductKeySelected(e.target.value)} className={inputCls}>
          {groups.length === 0 && <option value="">No batches yet</option>}
          {groups.map((row) => <option key={row.key} value={row.key}>{row.name}</option>)}
        </select>
        {series.length > 0 ? (
          <div style={{ width: "100%", height: 180 }} className="mt-3">
            <ResponsiveContainer>
              <LineChart data={series} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#00000010" vertical={false} />
                <XAxis dataKey="date" tickFormatter={shortDate} tick={{ fontSize: 10, fill: "#9CA3AF" }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 10, fill: "#9CA3AF" }} axisLine={false} tickLine={false} width={36} />
                <Tooltip
                  labelFormatter={shortDate}
                  formatter={(value, _name, item) => [`₹${Number(value).toFixed(2)}`, `Batch ${item.payload.label}`]}
                  contentStyle={{ fontSize: 12, borderRadius: 8, border: "1px solid #00000014" }}
                />
                <Line type="monotone" dataKey="costPerKg" stroke={accent} strokeWidth={2} dot={{ r: 3 }} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <p className="text-xs text-zinc-400 text-center py-6">No costed batches for this product yet.</p>
        )}
      </div>

      <div className="rounded-xl p-4" style={{ background: "#ffffff", border: "1px solid #00000014" }}>
        <div className="text-[10px] uppercase tracking-wide text-zinc-400 mb-2">
          Latest batch{latest ? ` · ${latest.batchNumber} · ${latest.date}` : ""}
        </div>
        {latest ? (
          <div className="space-y-1">
            {(latest.materials || []).map((material, index) => {
              const cost = (Number(material.qty) || 0) * (material.unitCostUsed || 0);
              const share = materialCost > 0 ? (cost / materialCost) * 100 : 0;
              return (
                <div key={index} className="flex justify-between text-xs text-zinc-600 gap-2">
                  <span className="truncate">{material.itemName} · {fmtQty(material.qty)}{material.unit}</span>
                  <span className="shrink-0">₹{cost.toFixed(2)} · {share.toFixed(0)}%</span>
                </div>
              );
            })}
            <div className="flex justify-between text-xs font-semibold text-zinc-800 pt-1" style={{ borderTop: "1px solid #00000010" }}>
              <span>Material cost</span><span>₹{materialCost.toFixed(2)}</span>
            </div>
            <div className="flex justify-between text-xs" style={{ color: accent }}>
              <span>Cost / {latest.outputUnit || "kg"}</span>
              <span>₹{(latest.costing?.costPerKg || 0).toFixed(2)}</span>
            </div>
          </div>
        ) : (
          <p className="text-xs text-zinc-400">Log a batch to see its material split.</p>
        )}
      </div>

      <div className="rounded-xl p-4" style={{ background: "#ffffff", border: "1px solid #00000014" }}>
        <div className="text-[10px] uppercase tracking-wide text-zinc-400 mb-2">Latest purchase rate</div>
        {raws.length === 0 && <p className="text-xs text-zinc-400">No raw materials.</p>}
        <div className="space-y-1">
          {raws.map((item) => {
            const change = purchaseRateChange(item, purchases);
            if (!change) return (
              <div key={item.id} className="flex justify-between text-xs text-zinc-400">
                <span>{item.name}</span><span>No rate</span>
              </div>
            );
            const pct = change.changePct == null ? null : change.changePct * 100;
            return (
              <div key={item.id} className="flex justify-between text-xs gap-2 rounded-md px-1.5 py-1" style={change.jump ? { background: "#D1453B14", color: "#D1453B" } : { color: "#3F3F46" }}>
                <span className="truncate">{item.name}</span>
                <span className="shrink-0">
                  ₹{change.latest.toFixed(2)}/{item.unit}
                  {pct != null && (
                    <span> · {pct > 0 ? "+" : ""}{pct.toFixed(1)}%{change.jump ? " · jump" : ""}</span>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      <div className="rounded-xl p-4" style={{ background: "#ffffff", border: "1px solid #00000014" }}>
        <div className="text-[10px] uppercase tracking-wide text-zinc-400 mb-2">Stock value</div>
        <div className="space-y-1 max-h-80 overflow-y-auto">
          {stockRows.map(({ item, value }) => (
            <div key={item.id} className="flex justify-between text-xs text-zinc-600 gap-2">
              <span className="truncate">{item.name} · {fmtQty(item.qty)}{item.unit}</span>
              <span className="shrink-0" style={{ color: value < 0 ? "#D1453B" : "#27292E" }}>₹{value.toFixed(2)}</span>
            </div>
          ))}
        </div>
        <div className="flex justify-between text-xs font-semibold text-zinc-800 pt-2 mt-2" style={{ borderTop: "1px solid #00000010" }}>
          <span>Total</span>
          <span>₹{stockRows.reduce((sum, row) => sum + row.value, 0).toFixed(2)}</span>
        </div>
      </div>
    </div>
  );
}

export function BatchQcSummary({ batch, tests, recipes }) {
  const linked = testsForBatch(tests, batch);
  const recipe = (recipes || []).find((row) => batch.recipeId && row.id === batch.recipeId)
    || (recipes || []).find((row) => batch.productId && row.productId === batch.productId)
    || null;
  if (!batch.processNotes && linked.length === 0 && !batch.recipeId) return null;
  return (
    <div className="mt-3">
      {batch.recipeId && (
        <div className="text-[11px] text-zinc-500 mb-1">
          Recipe {recipe?.code || batch.recipeId}{batch.recipeVersion ? ` · v${batch.recipeVersion}` : ""}
        </div>
      )}
      {batch.processNotes && (
        <div className="text-xs text-zinc-600 whitespace-pre-wrap mb-2">{batch.processNotes}</div>
      )}
      {linked.length > 0 && (
        <div className="rounded-lg px-3 py-2" style={{ background: "#F7F8F7" }}>
          <div className="text-[10px] uppercase tracking-wide text-zinc-400 mb-1.5">QC</div>
          {linked.map((test) => {
            const flagged = flagQcAgainstRecipe(test, recipe);
            const anyOut = flagged.some((row) => row.recipeOutOfSpec === true);
            return (
              <div key={test.id} className="mb-2 last:mb-0">
                <div className="flex items-center gap-1.5 text-xs text-zinc-700">
                  {anyOut && <AlertTriangle size={12} style={{ color: "#D1453B" }} />}
                  <span>{test.testingNumber} · {test.date}</span>
                </div>
                {flagged.map((param, index) => (
                  <div key={index} className="flex justify-between text-[11px] mt-0.5" style={{ color: param.recipeOutOfSpec ? "#D1453B" : "#52525B" }}>
                    <span>{param.name}: {param.result}{param.unit || ""}</span>
                    <span>
                      {param.recipeOutOfSpec === true && "Out of spec"}
                      {param.recipeOutOfSpec === false && "In spec"}
                      {param.recipeSpecMin != null && ` · ${param.recipeSpecMin}–${param.recipeSpecMax ?? "–"}${param.recipeUnit || ""}`}
                    </span>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function recipeChoices(recipes, productId, productName) {
  return (recipes || []).filter((recipe) => {
    if (productId && recipe.productId) return recipe.productId === productId;
    if (productName) return normName(recipe.productName) === normName(productName);
    return false;
  });
}

export function recentBatchesForProduct(batches, productId, productName, limit = 20) {
  return (batches || [])
    .filter((batch) => {
      if (productId && batch.productId) return batch.productId === productId;
      if (!productName) return false;
      return normName(batch.productName) === normName(productName);
    })
    .slice()
    .sort((a, b) => new Date(b.createdAt || b.date) - new Date(a.createdAt || a.date))
    .slice(0, limit);
}
