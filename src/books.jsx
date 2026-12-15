import { useMemo, useState } from "react";
import { Download, Plus, X } from "lucide-react";
import {
  billAmount,
  buildPartyLedger,
  customerParties,
  invoiceAmount,
  ledgerCsvRows,
  noteAmount,
  openSourceLines,
  outstandingDashboard,
  returnedQty,
  supplierParties,
} from "./books.js";
import { round2 } from "./stock.js";
import { buildPartyStatementHTML, buildTradeDocHTML } from "./printdocs.js";
import { openPrintable } from "./printdoc.js";

const inputCls =
  "w-full bg-white text-sm text-zinc-900 rounded-lg px-3 py-2 outline-none border border-zinc-200 focus:border-zinc-400 placeholder:text-zinc-400";

function uid() {
  return Math.random().toString(36).slice(2, 10);
}

function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

function money(n) {
  return `₹${round2(Number(n) || 0).toFixed(2)}`;
}

function csvEscape(value) {
  const text = value == null ? "" : String(value);
  if (/[",\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function downloadCsv(filename, rows) {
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

function Sheet({ accent, title, onClose, children }) {
  return (
    <div className="rounded-xl p-4 mb-3" style={{ background: "#F3F5F4", border: "1px solid #00000012" }}>
      <div className="flex justify-between items-center mb-3">
        <span className="text-sm font-semibold tracking-wide" style={{ color: accent }}>{title}</span>
        <button onClick={onClose} aria-label="Close form"><X size={16} className="text-zinc-400" /></button>
      </div>
      {children}
    </div>
  );
}

function AddButton({ accent, label, onClick }) {
  return (
    <button
      onClick={onClick}
      className="fixed bottom-6 right-6 w-12 h-12 rounded-full flex items-center justify-center shadow-lg z-30"
      style={{ background: accent }}
      aria-label={label}
    >
      <Plus size={22} color="#ffffff" strokeWidth={2.5} />
    </button>
  );
}

function Empty({ text }) {
  return <p className="text-sm text-zinc-500 text-center py-10">{text}</p>;
}

function PdfButton({ accent, onClick, label = "Download PDF" }) {
  return (
    <button onClick={onClick} className="mt-2 flex items-center gap-1 text-xs font-medium" style={{ color: accent }}>
      <Download size={12} /> {label}
    </button>
  );
}

function printTrade(kind, doc, party, divisionLabel, refs) {
  openPrintable(buildTradeDocHTML({ kind, doc, party: party || { name: doc.customerName || doc.supplierName || "" }, divisionLabel, refs: refs || [] }));
}

function DocCard({ title, meta, amount, children }) {
  return (
    <div className="rounded-xl p-3.5" style={{ background: "#ffffff", border: "1px solid #00000014" }}>
      <div className="flex justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm font-medium text-zinc-900 truncate">{title}</div>
          <div className="text-xs text-zinc-500 mt-0.5">{meta}</div>
        </div>
        {amount != null && <div className="text-sm font-semibold shrink-0">{amount}</div>}
      </div>
      {children}
    </div>
  );
}

export function PurchaseOrdersPanel({ accent, suppliers, items, purchaseOrders, goodsReceipts, onSave }) {
  const [open, setOpen] = useState(false);
  const [supplierId, setSupplierId] = useState("");
  const [date, setDate] = useState(todayStr());
  const [rows, setRows] = useState([{ id: uid(), itemId: "", qty: "", rate: "" }]);
  const stockable = (items || []).filter((item) => !item.merged && (item.category === "Raw material" || item.category === "Packaging"));
  const supplier = (suppliers || []).find((row) => row.id === supplierId);

  const save = () => {
    if (!supplier) return;
    const lines = rows.map((row) => {
      const item = stockable.find((candidate) => candidate.id === row.itemId);
      if (!item || !(Number(row.qty) > 0) || !(Number(row.rate) > 0)) return null;
      return { id: uid(), itemId: item.id, itemName: item.name, unit: item.unit, qty: Number(row.qty), rate: Number(row.rate) };
    }).filter(Boolean);
    if (!lines.length) return;
    const ok = onSave({ date, supplierId: supplier.id, supplierName: supplier.name, lines });
    if (ok !== false) setOpen(false);
  };

  return (
    <>
      <p className="text-[11px] text-zinc-500 mb-3">A purchase order does not add stock. The goods receipt does, at this rate.</p>
      {open && (
        <Sheet accent={accent} title="PURCHASE ORDER" onClose={() => setOpen(false)}>
          <div className="grid grid-cols-2 gap-2">
            <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)} className={inputCls + " col-span-2"}>
              <option value="">Select supplier…</option>
              {(suppliers || []).map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
            </select>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls + " col-span-2"} />
          </div>
          <div className="mt-3 space-y-2">
            {rows.map((row) => (
              <div key={row.id} className="grid grid-cols-2 gap-1.5">
                <select value={row.itemId} onChange={(e) => setRows(rows.map((r) => r.id === row.id ? { ...r, itemId: e.target.value } : r))} className={inputCls + " col-span-2"}>
                  <option value="">Select item…</option>
                  {stockable.map((item) => <option key={item.id} value={item.id}>{item.name} ({item.unit})</option>)}
                </select>
                <input placeholder="Qty" type="number" value={row.qty} onChange={(e) => setRows(rows.map((r) => r.id === row.id ? { ...r, qty: e.target.value } : r))} className={inputCls} />
                <input placeholder="Rate ₹" type="number" value={row.rate} onChange={(e) => setRows(rows.map((r) => r.id === row.id ? { ...r, rate: e.target.value } : r))} className={inputCls} />
              </div>
            ))}
            <button onClick={() => setRows([...rows, { id: uid(), itemId: "", qty: "", rate: "" }])} className="text-xs" style={{ color: accent }}>+ Add line</button>
          </div>
          <button onClick={save} className="mt-3 w-full rounded-lg py-2 text-sm font-semibold" style={{ background: accent, color: "#ffffff" }}>Save purchase order</button>
        </Sheet>
      )}
      {(purchaseOrders || []).length === 0 && !open && <Empty text="No purchase orders yet." />}
      <div className="space-y-2">
        {(purchaseOrders || []).map((order) => {
          const openLines = openSourceLines([order], (goodsReceipts || []).filter((grn) => grn.poId === order.id), "poLineId");
          return (
            <DocCard key={order.id} title={order.number} meta={`${order.supplierName} · ${order.date}`} amount={money(order.lines.reduce((sum, line) => sum + line.qty * line.rate, 0))}>
              <div className="mt-2 space-y-0.5">
                {(order.lines || []).map((line) => {
                  const left = openLines.find((row) => row.line.id === line.id);
                  return (
                    <div key={line.id} className="flex justify-between text-xs text-zinc-600">
                      <span>{line.itemName} · {line.qty}{line.unit}</span>
                      <span>{money(line.rate)} · open {left ? left.remaining : 0}</span>
                    </div>
                  );
                })}
              </div>
              <PdfButton accent={accent} onClick={() => printTrade("po", order, partyOf(suppliers, order.supplierId))} />
            </DocCard>
          );
        })}
      </div>
      <AddButton accent={accent} label="New purchase order" onClick={() => setOpen(true)} />
    </>
  );
}

export function GoodsReceiptPanel({ accent, suppliers, purchaseOrders, goodsReceipts, onSave }) {
  const [open, setOpen] = useState(false);
  const [poId, setPoId] = useState("");
  const [date, setDate] = useState(todayStr());
  const [qtyByLine, setQtyByLine] = useState({});
  const po = (purchaseOrders || []).find((row) => row.id === poId);
  const openLines = po ? openSourceLines([po], (goodsReceipts || []).filter((grn) => grn.poId === po.id), "poLineId") : [];

  const save = () => {
    if (!po) return;
    const lines = openLines.map((row) => ({ lineId: row.line.id, qty: Number(qtyByLine[row.line.id]) || 0 })).filter((row) => row.qty > 0);
    if (!lines.length) return;
    const ok = onSave({ date, poId: po.id, lines });
    if (ok !== false) setOpen(false);
  };

  return (
    <>
      <p className="text-[11px] text-zinc-500 mb-3">A receipt can be partial. Stock comes in here, at the order rate, and is not added again on the bill.</p>
      {open && (
        <Sheet accent={accent} title="GOODS RECEIPT" onClose={() => setOpen(false)}>
          <div className="grid grid-cols-2 gap-2">
            <select value={poId} onChange={(e) => { setPoId(e.target.value); setQtyByLine({}); }} className={inputCls + " col-span-2"}>
              <option value="">Select purchase order…</option>
              {(purchaseOrders || []).map((row) => <option key={row.id} value={row.id}>{row.number} · {row.supplierName}</option>)}
            </select>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls + " col-span-2"} />
          </div>
          <div className="mt-3 space-y-2">
            {openLines.map((row) => (
              <div key={row.line.id} className="grid grid-cols-2 gap-1.5 items-center">
                <div className="text-xs text-zinc-700">{row.line.itemName} · open {row.remaining}{row.line.unit} · {money(row.line.rate)}</div>
                <input placeholder="Qty received" type="number" value={qtyByLine[row.line.id] || ""} onChange={(e) => setQtyByLine({ ...qtyByLine, [row.line.id]: e.target.value })} className={inputCls} />
              </div>
            ))}
            {po && openLines.length === 0 && <p className="text-xs text-zinc-400">This order is fully received.</p>}
          </div>
          <button onClick={save} className="mt-3 w-full rounded-lg py-2 text-sm font-semibold" style={{ background: accent, color: "#ffffff" }}>Post receipt & add stock</button>
        </Sheet>
      )}
      {(goodsReceipts || []).length === 0 && !open && <Empty text="No goods receipts yet." />}
      <div className="space-y-2">
        {(goodsReceipts || []).map((grn) => (
          <DocCard key={grn.id} title={grn.number} meta={`${grn.supplierName} · ${grn.poNumber || "PO"} · ${grn.date}`}>
            <div className="mt-2 space-y-0.5">
              {(grn.lines || []).map((line) => (
                <div key={line.id} className="flex justify-between text-xs text-zinc-600">
                  <span>{line.itemName} · {line.qty}{line.unit}</span>
                  <span>{money(line.rate)}</span>
                </div>
              ))}
            </div>
            <PdfButton accent={accent} onClick={() => printTrade("grn", grn, partyOf(suppliers, grn.supplierId))} />
          </DocCard>
        ))}
      </div>
      <AddButton accent={accent} label="New goods receipt" onClick={() => setOpen(true)} />
    </>
  );
}

export function PurchaseBillsPanel({ accent, supplierList, goodsReceipts, purchaseBills, onSave }) {
  const [open, setOpen] = useState(false);
  const [supplierId, setSupplierId] = useState("");
  const [date, setDate] = useState(todayStr());
  const [freight, setFreight] = useState("");
  const [qtyByLine, setQtyByLine] = useState({});
  const suppliers = [];
  const seen = new Set();
  for (const grn of goodsReceipts || []) {
    if (!grn.supplierId || seen.has(grn.supplierId)) continue;
    seen.add(grn.supplierId);
    suppliers.push({ id: grn.supplierId, name: grn.supplierName });
  }
  const mine = (goodsReceipts || []).filter((grn) => grn.supplierId === supplierId);
  const openLines = openSourceLines(mine, purchaseBills || [], "grnLineId");
  const supplier = suppliers.find((row) => row.id === supplierId);

  const save = () => {
    if (!supplier) return;
    const lines = openLines.map((row) => ({ lineId: row.line.id, qty: Number(qtyByLine[row.line.id]) || 0 })).filter((row) => row.qty > 0);
    if (!lines.length) return;
    const ok = onSave({ date, supplierId: supplier.id, supplierName: supplier.name, freight, lines });
    if (ok !== false) setOpen(false);
  };

  return (
    <>
      <p className="text-[11px] text-zinc-500 mb-3">The bill is the amount owed. It does not add stock.</p>
      {open && (
        <Sheet accent={accent} title="PURCHASE BILL" onClose={() => setOpen(false)}>
          <div className="grid grid-cols-2 gap-2">
            <select value={supplierId} onChange={(e) => { setSupplierId(e.target.value); setQtyByLine({}); }} className={inputCls + " col-span-2"}>
              <option value="">Select supplier…</option>
              {suppliers.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
            </select>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} />
            <input placeholder="Freight ₹" type="number" value={freight} onChange={(e) => setFreight(e.target.value)} className={inputCls} />
          </div>
          <div className="mt-3 space-y-2">
            {openLines.map((row) => (
              <div key={row.line.id} className="grid grid-cols-2 gap-1.5 items-center">
                <div className="text-xs text-zinc-700">{row.doc.number} · {row.line.itemName} · open {row.remaining}</div>
                <input placeholder="Qty to bill" type="number" value={qtyByLine[row.line.id] || ""} onChange={(e) => setQtyByLine({ ...qtyByLine, [row.line.id]: e.target.value })} className={inputCls} />
              </div>
            ))}
            {supplier && openLines.length === 0 && <p className="text-xs text-zinc-400">Nothing left to bill for this supplier.</p>}
          </div>
          <button onClick={save} className="mt-3 w-full rounded-lg py-2 text-sm font-semibold" style={{ background: accent, color: "#ffffff" }}>Save bill</button>
        </Sheet>
      )}
      {(purchaseBills || []).length === 0 && !open && <Empty text="No purchase bills yet." />}
      <div className="space-y-2">
        {(purchaseBills || []).map((bill) => (
          <DocCard key={bill.id} title={bill.number} meta={`${bill.supplierName} · ${bill.date}`} amount={money(billAmount(bill))}>
            <div className="mt-2 space-y-0.5">
              {(bill.lines || []).map((line) => (
                <div key={line.id} className="flex justify-between text-xs text-zinc-600">
                  <span>{line.itemName} · {line.qty}{line.unit}</span>
                  <span>{money(line.rate)}</span>
                </div>
              ))}
            </div>
            {Number(bill.freight) > 0 && <div className="text-[11px] text-zinc-400 mt-1">Freight {money(bill.freight)}</div>}
            <PdfButton accent={accent} onClick={() => printTrade("bill", bill, partyOf(supplierList, bill.supplierId), "", (bill.grnIds || []).map((id) => (partyOf(goodsReceipts, id) || {}).number).filter(Boolean))} />
          </DocCard>
        ))}
      </div>
      <AddButton accent={accent} label="New purchase bill" onClick={() => setOpen(true)} />
    </>
  );
}

function partyOf(list, id) {
  return (list || []).find((row) => row.id === id) || null;
}

export function SalesDesk({
  accent, brandLabel, customers, sales, orders, salesOrders, challans, invoices, items, onSaveOrder, onSaveChallan, onSaveInvoice, onPrint,
}) {
  const [section, setSection] = useState("orders");
  const parties = customerParties(customers, sales, orders);
  const stockable = (items || []).filter((item) => !item.merged);
  const tabs = [
    { key: "orders", label: "Orders" },
    { key: "challans", label: "Challans" },
    { key: "invoices", label: "Invoices" },
  ];

  return (
    <>
      <div className="flex gap-1.5 mb-3 overflow-x-auto">
        {tabs.map((tab) => (
          <button key={tab.key} onClick={() => setSection(tab.key)} className="px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap" style={{ background: section === tab.key ? accent : "transparent", color: section === tab.key ? "#ffffff" : "#6B7280", border: section === tab.key ? "none" : "1px solid #00000014" }}>{tab.label}</button>
        ))}
      </div>
      {section === "orders" && (
        <SalesOrders accent={accent} parties={parties} items={stockable} salesOrders={salesOrders} challans={challans} onSave={onSaveOrder} />
      )}
      {section === "challans" && (
        <Challans accent={accent} brandLabel={brandLabel} parties={parties} salesOrders={salesOrders} challans={challans} onSave={onSaveChallan} />
      )}
      {section === "invoices" && (
        <Invoices accent={accent} brandLabel={brandLabel} challans={challans} invoices={invoices} onSave={onSaveInvoice} onPrint={onPrint} />
      )}
    </>
  );
}

function SalesOrders({ accent, parties, items, salesOrders, challans, onSave }) {
  const [open, setOpen] = useState(false);
  const [customerId, setCustomerId] = useState("");
  const [date, setDate] = useState(todayStr());
  const [rows, setRows] = useState([{ id: uid(), itemId: "", qty: "", rate: "" }]);
  const party = partyOf(parties, customerId);

  const save = () => {
    if (!party) return;
    const lines = rows.map((row) => {
      const item = items.find((candidate) => candidate.id === row.itemId);
      if (!item || !(Number(row.qty) > 0) || !(Number(row.rate) > 0)) return null;
      return { id: uid(), itemId: item.id, itemName: item.name, unit: item.unit, qty: Number(row.qty), rate: Number(row.rate) };
    }).filter(Boolean);
    if (!lines.length) return;
    const ok = onSave({
      date,
      customerId: party.virtual ? null : party.id,
      customerName: party.name,
      lines,
    });
    if (ok !== false) setOpen(false);
  };

  return (
    <>
      <p className="text-[11px] text-zinc-500 mb-3">A sales order does not move stock. The delivery challan does. Direct sales on the Sales tab stay as they are.</p>
      {open && (
        <Sheet accent={accent} title="SALES ORDER" onClose={() => setOpen(false)}>
          <div className="grid grid-cols-2 gap-2">
            <select value={customerId} onChange={(e) => setCustomerId(e.target.value)} className={inputCls + " col-span-2"}>
              <option value="">Select customer…</option>
              {parties.map((row) => <option key={row.id} value={row.id}>{row.name}{row.virtual ? " · from sales" : ""}</option>)}
            </select>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls + " col-span-2"} />
          </div>
          <div className="mt-3 space-y-2">
            {rows.map((row) => (
              <div key={row.id} className="grid grid-cols-2 gap-1.5">
                <select value={row.itemId} onChange={(e) => setRows(rows.map((r) => r.id === row.id ? { ...r, itemId: e.target.value } : r))} className={inputCls + " col-span-2"}>
                  <option value="">Select item…</option>
                  {items.map((item) => <option key={item.id} value={item.id}>{item.name} ({item.unit})</option>)}
                </select>
                <input placeholder="Qty" type="number" value={row.qty} onChange={(e) => setRows(rows.map((r) => r.id === row.id ? { ...r, qty: e.target.value } : r))} className={inputCls} />
                <input placeholder="Rate ₹" type="number" value={row.rate} onChange={(e) => setRows(rows.map((r) => r.id === row.id ? { ...r, rate: e.target.value } : r))} className={inputCls} />
              </div>
            ))}
            <button onClick={() => setRows([...rows, { id: uid(), itemId: "", qty: "", rate: "" }])} className="text-xs" style={{ color: accent }}>+ Add line</button>
          </div>
          <button onClick={save} className="mt-3 w-full rounded-lg py-2 text-sm font-semibold" style={{ background: accent, color: "#ffffff" }}>Save sales order</button>
        </Sheet>
      )}
      {(salesOrders || []).length === 0 && !open && <Empty text="No sales orders yet." />}
      <div className="space-y-2">
        {(salesOrders || []).map((order) => {
          const left = openSourceLines([order], (challans || []).filter((row) => row.soId === order.id), "soLineId");
          return (
            <DocCard key={order.id} title={order.number} meta={`${order.customerName} · ${order.date}`} amount={money(order.lines.reduce((sum, line) => sum + line.qty * line.rate, 0))}>
              <div className="mt-2 space-y-0.5">
                {(order.lines || []).map((line) => {
                  const openLine = left.find((row) => row.line.id === line.id);
                  return (
                    <div key={line.id} className="flex justify-between text-xs text-zinc-600">
                      <span>{line.itemName} · {line.qty}{line.unit}</span>
                      <span>{money(line.rate)} · open {openLine ? openLine.remaining : 0}</span>
                    </div>
                  );
                })}
              </div>
            </DocCard>
          );
        })}
      </div>
      <AddButton accent={accent} label="New sales order" onClick={() => setOpen(true)} />
    </>
  );
}

function Challans({ accent, brandLabel, parties, salesOrders, challans, onSave }) {
  const [open, setOpen] = useState(false);
  const [soId, setSoId] = useState("");
  const [date, setDate] = useState(todayStr());
  const [qtyByLine, setQtyByLine] = useState({});
  const order = (salesOrders || []).find((row) => row.id === soId);
  const openLines = order ? openSourceLines([order], (challans || []).filter((row) => row.soId === order.id), "soLineId") : [];

  const save = () => {
    if (!order) return;
    const lines = openLines.map((row) => ({ lineId: row.line.id, qty: Number(qtyByLine[row.line.id]) || 0 })).filter((row) => row.qty > 0);
    if (!lines.length) return;
    const ok = onSave({ date, soId: order.id, lines });
    if (ok !== false) setOpen(false);
  };

  return (
    <>
      <p className="text-[11px] text-zinc-500 mb-3">A challan can be partial. This is the stock leaving. The invoice does not move stock again.</p>
      {open && (
        <Sheet accent={accent} title="DELIVERY CHALLAN" onClose={() => setOpen(false)}>
          <div className="grid grid-cols-2 gap-2">
            <select value={soId} onChange={(e) => { setSoId(e.target.value); setQtyByLine({}); }} className={inputCls + " col-span-2"}>
              <option value="">Select sales order…</option>
              {(salesOrders || []).map((row) => <option key={row.id} value={row.id}>{row.number} · {row.customerName}</option>)}
            </select>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls + " col-span-2"} />
          </div>
          <div className="mt-3 space-y-2">
            {openLines.map((row) => (
              <div key={row.line.id} className="grid grid-cols-2 gap-1.5 items-center">
                <div className="text-xs text-zinc-700">{row.line.itemName} · open {row.remaining}{row.line.unit}</div>
                <input placeholder="Qty" type="number" value={qtyByLine[row.line.id] || ""} onChange={(e) => setQtyByLine({ ...qtyByLine, [row.line.id]: e.target.value })} className={inputCls} />
              </div>
            ))}
            {order && openLines.length === 0 && <p className="text-xs text-zinc-400">This order is fully delivered.</p>}
          </div>
          <button onClick={save} className="mt-3 w-full rounded-lg py-2 text-sm font-semibold" style={{ background: accent, color: "#ffffff" }}>Post challan & reduce stock</button>
        </Sheet>
      )}
      {(challans || []).length === 0 && !open && <Empty text="No delivery challans yet." />}
      <div className="space-y-2">
        {(challans || []).map((challan) => (
          <DocCard key={challan.id} title={challan.number} meta={`${challan.customerName} · ${challan.soNumber || "SO"} · ${challan.date}`}>
            <div className="mt-2 space-y-0.5">
              {(challan.lines || []).map((line) => (
                <div key={line.id} className="flex justify-between text-xs text-zinc-600">
                  <span>{line.itemName} · {line.qty}{line.unit}</span>
                  <span>{money(line.rate)}</span>
                </div>
              ))}
            </div>
            <PdfButton accent={accent} onClick={() => printTrade("challan", challan, partyOf(parties, challan.customerId), brandLabel)} />
          </DocCard>
        ))}
      </div>
      <AddButton accent={accent} label="New delivery challan" onClick={() => setOpen(true)} />
    </>
  );
}

function Invoices({ accent, brandLabel, challans, invoices, onSave, onPrint }) {
  const [open, setOpen] = useState(false);
  const [customerId, setCustomerId] = useState("");
  const [date, setDate] = useState(todayStr());
  const [qtyByLine, setQtyByLine] = useState({});
  const choices = [];
  const seen = new Set();
  for (const challan of challans || []) {
    const id = challan.customerId || `name:${challan.customerName || ""}`;
    if (!challan.customerName || seen.has(id)) continue;
    seen.add(id);
    choices.push({ id, name: challan.customerName, customerId: challan.customerId || null });
  }
  const mine = (challans || []).filter((challan) => (challan.customerId || `name:${challan.customerName || ""}`) === customerId);
  const openLines = openSourceLines(mine, invoices || [], "challanLineId");

  const save = () => {
    const party = choices.find((row) => row.id === customerId);
    if (!party) return;
    const lines = openLines.map((row) => ({ lineId: row.line.id, qty: Number(qtyByLine[row.line.id]) || 0 })).filter((row) => row.qty > 0);
    if (!lines.length) return;
    const ok = onSave({
      date,
      customerId: party.customerId,
      customerName: party.name,
      lines,
    });
    if (ok !== false) setOpen(false);
  };

  return (
    <>
      <p className="text-[11px] text-zinc-500 mb-3">Invoice numbers start again each April. Download PDF gives an A4 invoice for URBNFETTCH, with no tax.</p>
      {open && (
        <Sheet accent={accent} title="SALES INVOICE" onClose={() => setOpen(false)}>
          <div className="grid grid-cols-2 gap-2">
            <select value={customerId} onChange={(e) => { setCustomerId(e.target.value); setQtyByLine({}); }} className={inputCls + " col-span-2"}>
              <option value="">Select customer…</option>
              {choices.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
            </select>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls + " col-span-2"} />
          </div>
          <div className="mt-3 space-y-2">
            {openLines.map((row) => (
              <div key={row.line.id} className="grid grid-cols-2 gap-1.5 items-center">
                <div className="text-xs text-zinc-700">{row.doc.number} · {row.line.itemName} · open {row.remaining}</div>
                <input placeholder="Qty to invoice" type="number" value={qtyByLine[row.line.id] || ""} onChange={(e) => setQtyByLine({ ...qtyByLine, [row.line.id]: e.target.value })} className={inputCls} />
              </div>
            ))}
            {customerId && openLines.length === 0 && <p className="text-xs text-zinc-400">Nothing left to invoice for this customer.</p>}
          </div>
          <button onClick={save} className="mt-3 w-full rounded-lg py-2 text-sm font-semibold" style={{ background: accent, color: "#ffffff" }}>Save invoice</button>
        </Sheet>
      )}
      {(invoices || []).length === 0 && !open && <Empty text="No sales invoices yet." />}
      <div className="space-y-2">
        {(invoices || []).map((invoice) => (
          <DocCard key={invoice.id} title={invoice.number} meta={`${invoice.customerName} · ${invoice.date}`} amount={money(invoiceAmount(invoice))}>
            <div className="mt-2 space-y-0.5">
              {(invoice.lines || []).map((line) => (
                <div key={line.id} className="flex justify-between text-xs text-zinc-600">
                  <span>{line.itemName} · {line.qty}{line.unit}</span>
                  <span>{money((Number(line.qty) || 0) * (Number(line.rate) || 0))}</span>
                </div>
              ))}
            </div>
            <PdfButton accent={accent} onClick={() => onPrint(invoice, brandLabel)} />
          </DocCard>
        ))}
      </div>
      <AddButton accent={accent} label="New sales invoice" onClick={() => setOpen(true)} />
    </>
  );
}

function PartyFields({ party, onChange }) {
  const set = (key) => (e) => onChange({ ...party, [key]: e.target.value });
  return (
    <div className="grid grid-cols-2 gap-2">
      <input placeholder="Name" value={party.name} onChange={set("name")} className={inputCls + " col-span-2"} />
      <input placeholder="Contact person" value={party.contact} onChange={set("contact")} className={inputCls} />
      <input placeholder="Phone" value={party.phone} onChange={set("phone")} className={inputCls} />
      <textarea placeholder="Address" value={party.address} onChange={set("address")} rows={2} className={inputCls + " col-span-2"} />
      <input placeholder="Credit limit ₹" type="number" value={party.creditLimit} onChange={set("creditLimit")} className={inputCls} />
      <input placeholder="Credit days" type="number" value={party.creditDays} onChange={set("creditDays")} className={inputCls} />
      <input placeholder="Opening balance ₹" type="number" value={party.openingBalance} onChange={set("openingBalance")} className={inputCls} />
      <select value={party.openingSide} onChange={set("openingSide")} className={inputCls}>
        <option value="Dr">Dr</option>
        <option value="Cr">Cr</option>
      </select>
      <textarea placeholder="Notes" value={party.notes} onChange={set("notes")} rows={2} className={inputCls + " col-span-2"} />
    </div>
  );
}

function blankParty(side) {
  return { name: "", contact: "", phone: "", address: "", creditLimit: "", creditDays: "", openingBalance: "", openingSide: side, notes: "" };
}

export function AccountsDesk({
  accent, customers, suppliers, sales, orders, purchases, books, canSeePurchaseMoney, onSaveCustomer, onSaveVoucher, onSaveNote,
}) {
  const [section, setSection] = useState("parties");
  const asOf = todayStr();
  const parties = customerParties(customers, sales, orders);
  const suppliersLive = canSeePurchaseMoney ? supplierParties(suppliers) : [];
  const tabs = [
    { key: "parties", label: "Parties" },
    { key: "ledger", label: "Ledger" },
    { key: "vouchers", label: "Vouchers" },
    { key: "notes", label: "Notes" },
    { key: "outstanding", label: "Outstanding" },
  ];
  const ledgerInput = {
    sales,
    orders,
    purchases: canSeePurchaseMoney ? purchases : [],
    invoices: books.invoices,
    bills: canSeePurchaseMoney ? books.purchaseBills : [],
    vouchers: (books.vouchers || []).filter((row) => canSeePurchaseMoney || row.partyKind !== "supplier"),
    notes: (books.notes || []).filter((row) => canSeePurchaseMoney || row.partyKind !== "supplier"),
    asOf,
  };

  return (
    <>
      <div className="flex gap-1.5 mb-3 overflow-x-auto">
        {tabs.map((tab) => (
          <button key={tab.key} onClick={() => setSection(tab.key)} className="px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap" style={{ background: section === tab.key ? accent : "transparent", color: section === tab.key ? "#ffffff" : "#6B7280", border: section === tab.key ? "none" : "1px solid #00000014" }}>{tab.label}</button>
        ))}
      </div>
      {section === "parties" && (
        <Parties accent={accent} parties={parties} suppliers={suppliersLive} canSeePurchaseMoney={canSeePurchaseMoney} onSaveCustomer={onSaveCustomer} />
      )}
      {section === "ledger" && (
        <LedgerView accent={accent} parties={parties} suppliers={suppliersLive} ledgerInput={ledgerInput} />
      )}
      {section === "vouchers" && (
        <VoucherForm accent={accent} parties={parties} suppliers={suppliersLive} books={books} ledgerInput={ledgerInput} canSeePurchaseMoney={canSeePurchaseMoney} onSave={onSaveVoucher} />
      )}
      {section === "notes" && (
        <NoteForm accent={accent} parties={parties} suppliers={suppliersLive} books={books} items={items} ledgerInput={ledgerInput} canSeePurchaseMoney={canSeePurchaseMoney} onSave={onSaveNote} />
      )}
      {section === "outstanding" && (
        <Outstanding accent={accent} customers={customers} suppliers={canSeePurchaseMoney ? suppliers : []} sales={sales} orders={orders} purchases={canSeePurchaseMoney ? purchases : []} books={books} canSeePurchaseMoney={canSeePurchaseMoney} asOf={asOf} />
      )}
    </>
  );
}

function Parties({ accent, parties, suppliers, canSeePurchaseMoney, onSaveCustomer }) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [draft, setDraft] = useState(blankParty("Dr"));
  const start = (party) => {
    setEditing(party && !party.virtual ? party : null);
    setDraft(party ? {
      name: party.name || "",
      contact: party.contact || "",
      phone: party.phone || "",
      address: party.address || "",
      creditLimit: party.creditLimit || "",
      creditDays: party.creditDays || "",
      openingBalance: party.openingBalance || "",
      openingSide: party.openingSide === "Cr" ? "Cr" : "Dr",
      notes: party.notes || "",
    } : blankParty("Dr"));
    setOpen(true);
  };
  const save = () => {
    if (!draft.name.trim()) return;
    onSaveCustomer({
      id: editing ? editing.id : uid(),
      name: draft.name.trim(),
      contact: draft.contact.trim(),
      phone: draft.phone.trim(),
      address: draft.address.trim(),
      creditLimit: Number(draft.creditLimit) || 0,
      creditDays: Number(draft.creditDays) || 0,
      openingBalance: Number(draft.openingBalance) || 0,
      openingSide: draft.openingSide === "Cr" ? "Cr" : "Dr",
      notes: draft.notes.trim(),
      createdAt: editing?.createdAt || new Date().toISOString(),
    });
    setOpen(false);
    setEditing(null);
  };

  return (
    <>
      {open && (
        <Sheet accent={accent} title={editing ? "EDIT CUSTOMER" : "NEW CUSTOMER"} onClose={() => { setOpen(false); setEditing(null); }}>
          <PartyFields party={draft} onChange={setDraft} />
          <button onClick={save} className="mt-3 w-full rounded-lg py-2 text-sm font-semibold" style={{ background: accent, color: "#ffffff" }}>Save customer</button>
        </Sheet>
      )}
      <div className="text-[10px] uppercase tracking-wide text-zinc-400 mb-1.5">Customers</div>
      {parties.length === 0 && !open && <Empty text="No customers yet. Names already used on sales show up here." />}
      <div className="space-y-2 mb-4">
        {parties.map((party) => (
          <button key={party.id} onClick={() => start(party)} className="w-full text-left rounded-xl p-3.5" style={{ background: "#ffffff", border: "1px solid #00000014" }}>
            <div className="text-sm font-medium text-zinc-900">{party.name}</div>
            <div className="text-xs text-zinc-500 mt-0.5">{[party.contact, party.phone, party.address].filter(Boolean).join(" · ") || (party.virtual ? "From sales or orders · tap to save" : "No contact yet")}</div>
            {(Number(party.creditLimit) > 0 || Number(party.openingBalance) > 0) && (
              <div className="text-[11px] text-zinc-400 mt-1">
                {Number(party.creditLimit) > 0 ? `Limit ${money(party.creditLimit)} · ${party.creditDays || 0} days` : ""}
                {Number(party.openingBalance) > 0 ? ` · Opening ${money(party.openingBalance)} ${party.openingSide || "Dr"}` : ""}
              </div>
            )}
          </button>
        ))}
      </div>
      {canSeePurchaseMoney && (
        <>
          <div className="text-[10px] uppercase tracking-wide text-zinc-400 mb-1.5">Suppliers</div>
          <p className="text-[11px] text-zinc-400 mb-2">Supplier names and materials stay on Purchases. Credit and opening balance are edited there too.</p>
          <div className="space-y-2">
            {suppliers.map((supplier) => (
              <div key={supplier.id} className="rounded-xl p-3.5" style={{ background: "#ffffff", border: "1px solid #00000014" }}>
                <div className="text-sm font-medium text-zinc-900">{supplier.name}</div>
                <div className="text-xs text-zinc-500 mt-0.5">{[supplier.contact, supplier.phone, supplier.address].filter(Boolean).join(" · ") || "No contact yet"}</div>
                {Number(supplier.openingBalance) > 0 && (
                  <div className="text-[11px] text-zinc-400 mt-1">Opening {money(supplier.openingBalance)} {supplier.openingSide}</div>
                )}
              </div>
            ))}
          </div>
        </>
      )}
      <AddButton accent={accent} label="New customer" onClick={() => start(null)} />
    </>
  );
}

function LedgerView({ accent, parties, suppliers, ledgerInput }) {
  const [key, setKey] = useState("");
  const options = [
    ...parties.map((party) => ({ key: `customer:${party.id}`, label: party.name, party, kind: "customer" })),
    ...suppliers.map((party) => ({ key: `supplier:${party.id}`, label: `${party.name} · supplier`, party, kind: "supplier" })),
  ];
  const selected = options.find((row) => row.key === key) || null;
  const ledger = useMemo(() => {
    if (!selected) return null;
    return buildPartyLedger({ party: selected.party, partyKind: selected.kind, ...ledgerInput });
  }, [selected, ledgerInput]);

  return (
    <>
      <select value={key} onChange={(e) => setKey(e.target.value)} className={inputCls + " mb-3"}>
        <option value="">Select a party…</option>
        {options.map((row) => <option key={row.key} value={row.key}>{row.label}</option>)}
      </select>
      {ledger && (
        <div className="rounded-xl p-3.5" style={{ background: "#ffffff", border: "1px solid #00000014" }}>
          <div className="flex justify-between items-start gap-2">
            <div>
              <div className="text-sm font-semibold text-zinc-900">{selected.party.name}</div>
              <div className="text-xs mt-0.5" style={{ color: accent }}>{money(ledger.closing.amount)} {ledger.closing.side}</div>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <button onClick={() => openPrintable(buildPartyStatementHTML({ party: selected.party, kind: selected.kind, ledger, asOf: ledgerInput.asOf }))} className="flex items-center gap-1 text-[11px] text-zinc-500">
                <Download size={13} /> PDF
              </button>
              <button onClick={() => downloadCsv(`ledger-${selected.party.name}.csv`, ledgerCsvRows({ ...selected.party, kind: selected.kind }, ledger))} className="flex items-center gap-1 text-[11px] text-zinc-500">
                <Download size={13} /> CSV
              </button>
            </div>
          </div>
          <div className="grid grid-cols-4 gap-1 mt-3">
            {["0-30", "31-60", "61-90", "90+"].map((bucket) => (
              <div key={bucket} className="rounded-lg px-1 py-2 text-center" style={{ background: "#F7F8F7" }}>
                <div className="text-[10px] text-zinc-400">{bucket}</div>
                <div className="text-[11px] font-semibold text-zinc-800">{money(ledger.ageing[bucket])}</div>
              </div>
            ))}
          </div>
          {ledger.onAccount > 0 && <p className="text-[11px] text-zinc-500 mt-2">On account {money(ledger.onAccount)} is not tied to a bill.</p>}
          <div className="mt-3">
            {ledger.entries.map((entry) => (
              <div key={entry.docId + entry.particular} className="flex justify-between gap-2 text-xs py-1.5" style={{ borderTop: "1px solid #00000008" }}>
                <div className="min-w-0">
                  <div className="text-zinc-800 truncate">{entry.particular}</div>
                  <div className="text-[10px] text-zinc-400">{entry.date || "Opening"}</div>
                </div>
                <div className="text-right shrink-0">
                  <div>{entry.debit > 0 ? `Dr ${money(entry.debit)}` : `Cr ${money(entry.credit)}`}</div>
                  <div className="text-[10px] text-zinc-400">{money(entry.balance)} {entry.balanceSide}</div>
                </div>
              </div>
            ))}
          </div>
          {ledger.bills.length > 0 && (
            <div className="mt-3">
              <div className="text-[10px] uppercase tracking-wide text-zinc-400 mb-1">Open bills</div>
              {ledger.bills.map((bill) => (
                <div key={bill.docId} className="flex justify-between text-xs text-zinc-600 py-1">
                  <span className="truncate">{bill.particular} · {bill.date}</span>
                  <span className="shrink-0">{money(bill.outstanding)} · {bill.bucket}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );
}

function VoucherForm({ accent, parties, suppliers, books, ledgerInput, canSeePurchaseMoney, onSave }) {
  const [open, setOpen] = useState(false);
  const [type, setType] = useState("receipt");
  const [date, setDate] = useState(todayStr());
  const [partyKey, setPartyKey] = useState("");
  const [amount, setAmount] = useState("");
  const [mode, setMode] = useState("cash");
  const [ref, setRef] = useState("");
  const [alloc, setAlloc] = useState({});
  const options = [
    ...(type === "receipt" || !canSeePurchaseMoney ? parties.map((party) => ({ key: `customer:${party.id}`, party, kind: "customer" })) : []),
    ...(type === "payment" && canSeePurchaseMoney ? suppliers.map((party) => ({ key: `supplier:${party.id}`, party, kind: "supplier" })) : []),
  ];
  const selected = options.find((row) => row.key === partyKey) || null;
  const ledger = selected ? buildPartyLedger({ party: selected.party, partyKind: selected.kind, ...ledgerInput, asOf: date }) : null;

  const save = () => {
    if (!selected || !(Number(amount) > 0)) return;
    const allocations = (ledger?.bills || []).map((bill) => ({ docId: bill.docId, amount: Number(alloc[bill.docId]) || 0 })).filter((row) => row.amount > 0);
    const ok = onSave({
      type: canSeePurchaseMoney ? type : "receipt",
      date,
      partyKind: selected.kind,
      partyId: selected.party.virtual ? null : selected.party.id,
      partyName: selected.party.name,
      party: selected.party,
      amount: Number(amount),
      mode,
      ref,
      allocations,
    });
    if (ok !== false) setOpen(false);
  };

  return (
    <>
      <p className="text-[11px] text-zinc-500 mb-3">Leave a bill blank to keep that money on account.</p>
      {open && (
        <Sheet accent={accent} title={type === "payment" ? "PAYMENT" : "RECEIPT"} onClose={() => setOpen(false)}>
          <div className="grid grid-cols-2 gap-2">
            {canSeePurchaseMoney && (
              <select value={type} onChange={(e) => { setType(e.target.value); setPartyKey(""); setAlloc({}); }} className={inputCls + " col-span-2"}>
                <option value="receipt">Receipt</option>
                <option value="payment">Payment</option>
              </select>
            )}
            <select value={partyKey} onChange={(e) => { setPartyKey(e.target.value); setAlloc({}); }} className={inputCls + " col-span-2"}>
              <option value="">Select party…</option>
              {options.map((row) => <option key={row.key} value={row.key}>{row.party.name}</option>)}
            </select>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} />
            <input placeholder="Amount ₹" type="number" value={amount} onChange={(e) => setAmount(e.target.value)} className={inputCls} />
            <select value={mode} onChange={(e) => setMode(e.target.value)} className={inputCls}>
              <option value="cash">Cash</option>
              <option value="bank">Bank</option>
              <option value="upi">UPI</option>
              <option value="cheque">Cheque</option>
            </select>
            <input placeholder="Reference" value={ref} onChange={(e) => setRef(e.target.value)} className={inputCls} />
          </div>
          {ledger && ledger.bills.length > 0 && (
            <div className="mt-3 space-y-1.5">
              <div className="text-[10px] uppercase tracking-wide text-zinc-400">Allocate to bills</div>
              {ledger.bills.map((bill) => (
                <div key={bill.docId} className="grid grid-cols-2 gap-1.5 items-center">
                  <div className="text-xs text-zinc-700 truncate">{bill.particular} · open {money(bill.outstanding)}</div>
                  <input placeholder="Amount" type="number" value={alloc[bill.docId] || ""} onChange={(e) => setAlloc({ ...alloc, [bill.docId]: e.target.value })} className={inputCls} />
                </div>
              ))}
            </div>
          )}
          <button onClick={save} className="mt-3 w-full rounded-lg py-2 text-sm font-semibold" style={{ background: accent, color: "#ffffff" }}>Save voucher</button>
        </Sheet>
      )}
      {((books && books.vouchers) || []).filter((row) => canSeePurchaseMoney || row.partyKind !== "supplier").length === 0 && !open && <Empty text="No receipts or payments yet." />}
      <div className="space-y-2">
        {((books && books.vouchers) || []).filter((row) => canSeePurchaseMoney || row.partyKind !== "supplier").map((voucher) => (
          <DocCard key={voucher.id} title={voucher.partyName} meta={`${voucher.type === "payment" ? "Payment" : "Receipt"} ${voucher.number} · ${voucher.mode}${voucher.ref ? ` · ${voucher.ref}` : ""} · ${voucher.date}`} amount={money(voucher.amount)}>
            {(voucher.allocations || []).length === 0 && <div className="text-[11px] text-zinc-400 mt-1">On account</div>}
          </DocCard>
        ))}
      </div>
      <AddButton accent={accent} label="New voucher" onClick={() => setOpen(true)} />
    </>
  );
}

function NoteForm({ accent, parties, suppliers, books, ledgerInput, canSeePurchaseMoney, onSave }) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState("credit");
  const [date, setDate] = useState(todayStr());
  const [partyKey, setPartyKey] = useState("");
  const [effect, setEffect] = useState("return");
  const [sourceId, setSourceId] = useState("");
  const [qty, setQty] = useState("");
  const [amount, setAmount] = useState("");
  const [againstId, setAgainstId] = useState("");
  const customerMode = !canSeePurchaseMoney || kind === "credit";
  const options = customerMode
    ? parties.map((party) => ({ key: `customer:${party.id}`, party, kind: "customer" }))
    : suppliers.map((party) => ({ key: `supplier:${party.id}`, party, kind: "supplier" }));
  const selected = options.find((row) => row.key === partyKey) || null;
  const ledger = selected ? buildPartyLedger({ party: selected.party, partyKind: selected.kind, ...ledgerInput, asOf: date }) : null;
  const sources = [];
  if (selected && effect === "return") {
    if (selected.kind === "customer") {
      for (const challan of books.challans || []) {
        const same = (challan.customerId && challan.customerId === selected.party.id) || challan.customerName === selected.party.name;
        if (!same) continue;
        for (const line of challan.lines || []) {
          const left = round2((Number(line.qty) || 0) - returnedQty(line.id, books.notes, "customer"));
          if (left > 0) sources.push({ id: line.id, line, label: `${challan.number} · ${line.itemName} · ${left}${line.unit || ""}` });
        }
      }
    } else {
      for (const grn of books.goodsReceipts || []) {
        if (grn.supplierId !== selected.party.id && grn.supplierName !== selected.party.name) continue;
        for (const line of grn.lines || []) {
          const left = round2((Number(line.qty) || 0) - returnedQty(line.id, books.notes, "supplier"));
          if (left > 0) sources.push({ id: line.id, line, label: `${grn.number} · ${line.itemName} · ${left}${line.unit || ""}` });
        }
      }
    }
  }
  const source = sources.find((row) => row.id === sourceId) || null;

  const save = () => {
    if (!selected) return;
    const ok = onSave({
      kind: customerMode ? "credit" : "debit",
      date,
      partyKind: selected.kind,
      partyId: selected.party.virtual ? null : selected.party.id,
      partyName: selected.party.name,
      effect,
      sourceLine: source ? source.line : null,
      qty: Number(qty) || 0,
      amount: Number(amount) || 0,
      againstId: againstId || null,
    });
    if (ok !== false) setOpen(false);
  };

  return (
    <>
      <p className="text-[11px] text-zinc-500 mb-3">A return puts stock back on the lots it left. A rate difference changes only the value.</p>
      {open && (
        <Sheet accent={accent} title={customerMode ? "CREDIT NOTE" : "DEBIT NOTE"} onClose={() => setOpen(false)}>
          <div className="grid grid-cols-2 gap-2">
            {canSeePurchaseMoney && (
              <select value={kind} onChange={(e) => { setKind(e.target.value); setPartyKey(""); setSourceId(""); }} className={inputCls + " col-span-2"}>
                <option value="credit">Credit note · customer</option>
                <option value="debit">Debit note · supplier</option>
              </select>
            )}
            <select value={partyKey} onChange={(e) => { setPartyKey(e.target.value); setSourceId(""); }} className={inputCls + " col-span-2"}>
              <option value="">Select party…</option>
              {options.map((row) => <option key={row.key} value={row.key}>{row.party.name}</option>)}
            </select>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} />
            <select value={effect} onChange={(e) => setEffect(e.target.value)} className={inputCls}>
              <option value="return">Goods return</option>
              <option value="rate">Rate difference</option>
            </select>
            {effect === "return" ? (
              <>
                <select value={sourceId} onChange={(e) => setSourceId(e.target.value)} className={inputCls + " col-span-2"}>
                  <option value="">Select the line…</option>
                  {sources.map((row) => <option key={row.id} value={row.id}>{row.label}</option>)}
                </select>
                <input placeholder="Qty" type="number" value={qty} onChange={(e) => setQty(e.target.value)} className={inputCls + " col-span-2"} />
              </>
            ) : (
              <input placeholder="Amount ₹" type="number" value={amount} onChange={(e) => setAmount(e.target.value)} className={inputCls + " col-span-2"} />
            )}
            <select value={againstId} onChange={(e) => setAgainstId(e.target.value)} className={inputCls + " col-span-2"}>
              <option value="">On account · no bill</option>
              {(ledger?.bills || []).map((bill) => <option key={bill.docId} value={bill.docId}>{bill.particular} · {money(bill.outstanding)}</option>)}
            </select>
          </div>
          <button onClick={save} className="mt-3 w-full rounded-lg py-2 text-sm font-semibold" style={{ background: accent, color: "#ffffff" }}>Save note</button>
        </Sheet>
      )}
      {((books && books.notes) || []).filter((row) => canSeePurchaseMoney || row.partyKind !== "supplier").length === 0 && !open && <Empty text="No credit or debit notes yet." />}
      <div className="space-y-2">
        {((books && books.notes) || []).filter((row) => canSeePurchaseMoney || row.partyKind !== "supplier").map((note) => (
          <DocCard key={note.id} title={`${note.kind === "debit" ? "Debit note" : "Credit note"} ${note.number || ""}`} meta={`${note.partyName} · ${note.date}`} amount={money(noteAmount(note))}>
            <div className="text-[11px] text-zinc-400 mt-1">{(note.lines || []).some((line) => line.effect === "return") ? "Stock adjusted" : "Value only"}</div>
          </DocCard>
        ))}
      </div>
      <AddButton accent={accent} label="New note" onClick={() => setOpen(true)} />
    </>
  );
}

function Outstanding({ accent, customers, suppliers, sales, orders, purchases, books, canSeePurchaseMoney, asOf }) {
  const board = useMemo(() => outstandingDashboard({
    customers,
    suppliers,
    sales,
    orders,
    purchases,
    invoices: books.invoices,
    bills: books.purchaseBills,
    vouchers: books.vouchers,
    notes: books.notes,
    asOf,
  }), [customers, suppliers, sales, orders, purchases, books, asOf]);
  const overdue = board.topOverdue.filter((row) => canSeePurchaseMoney || row.kind !== "supplier");

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-xl p-3.5" style={{ background: "#ffffff", border: "1px solid #00000014" }}>
          <div className="text-[10px] uppercase tracking-wide text-zinc-400">Receivables</div>
          <div className="text-lg font-semibold mt-1" style={{ color: accent }}>{money(board.receivables)}</div>
        </div>
        {canSeePurchaseMoney && (
          <div className="rounded-xl p-3.5" style={{ background: "#ffffff", border: "1px solid #00000014" }}>
            <div className="text-[10px] uppercase tracking-wide text-zinc-400">Payables</div>
            <div className="text-lg font-semibold mt-1" style={{ color: accent }}>{money(board.payables)}</div>
          </div>
        )}
      </div>
      <div className="rounded-xl p-3.5" style={{ background: "#ffffff", border: "1px solid #00000014" }}>
        <div className="text-[10px] uppercase tracking-wide text-zinc-400 mb-2">Top overdue</div>
        {overdue.length === 0 && <p className="text-xs text-zinc-400">Nothing past credit days.</p>}
        {overdue.map((row) => (
          <div key={row.kind + row.name} className="flex justify-between text-xs text-zinc-700 py-1">
            <span>{row.name}{row.kind === "supplier" ? " · supplier" : ""}</span>
            <span>{money(row.amount)}</span>
          </div>
        ))}
      </div>
      <div className="rounded-xl p-3.5" style={{ background: "#ffffff", border: "1px solid #00000014" }}>
        <div className="text-[10px] uppercase tracking-wide text-zinc-400 mb-2">Over credit limit</div>
        {board.overCreditLimit.length === 0 && <p className="text-xs text-zinc-400">No customer is over their limit.</p>}
        {board.overCreditLimit.map((row) => (
          <div key={row.name} className="flex justify-between text-xs py-1" style={{ color: "#D1453B" }}>
            <span>{row.name}</span>
            <span>{money(row.balance)} / {money(row.creditLimit)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
