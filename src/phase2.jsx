import { useMemo, useState } from "react";
import { Download } from "lucide-react";
import {
  accountLedger,
  buildJournal,
  buildReportHTML,
  chartOfAccounts,
  dailySummary,
  financialStatements,
  financialYearRange,
  godownList,
  godownMovements,
  godownPosition,
  nearExpiry,
  paymentReminders,
  stockSummary,
  tableCsv,
  trialBalance,
} from "./phase2.js";
import { round2 } from "./stock.js";
import { openPrintable } from "./printdoc.js";

const inputCls = "w-full bg-white text-sm text-zinc-900 rounded-lg px-3 py-2 outline-none border border-zinc-200 focus:border-zinc-400";

function money(n) {
  return `₹${round2(Number(n) || 0).toFixed(2)}`;
}

function todayStr() {
  return new Date().toISOString().slice(0, 10);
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

function printReport(options) {
  openPrintable(buildReportHTML(options));
}

function fmtDay(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ""));
  if (!m) return String(value || "");
  return Number(m[3]) + " " + ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m[2]) - 1] + " " + m[1];
}

function Pills({ accent, value, onChange, tabs }) {
  return (
    <div className="flex gap-1.5 mb-3 flex-wrap">
      {tabs.map((tab) => (
        <button key={tab.key} onClick={() => onChange(tab.key)} className="px-3 py-2 rounded-full text-xs font-medium" style={{ background: value === tab.key ? accent : "transparent", color: value === tab.key ? "#fff" : "#6B7280", border: value === tab.key ? "none" : "1px solid #00000014" }}>{tab.label}</button>
      ))}
    </div>
  );
}

function Card({ children }) {
  return <div className="rounded-xl p-3.5 mb-2" style={{ background: "#fff", border: "1px solid #00000014" }}>{children}</div>;
}

export function BooksScreen({ accent, divisionLabel, books, sales, purchases, onSaveJournal, onSaveAccount }) {
  const [section, setSection] = useState("day");
  const [accountId, setAccountId] = useState("cash");
  const lines = useMemo(() => buildJournal({ ...books, sales, purchases }), [books, sales, purchases]);
  const accounts = chartOfAccounts(books.accounts);
  const trial = trialBalance(lines, books.accounts);
  const ledger = accountLedger(lines, accountId);
  const day = lines.filter((line) => line.date === todayStr());
  const cash = lines.filter((line) => line.accountId === "cash");
  const bank = lines.filter((line) => accounts.find((row) => row.id === line.accountId && row.group === "bank"));

  return (
    <>
      <Pills accent={accent} value={section} onChange={setSection} tabs={[{ key: "day", label: "Day book" }, { key: "cash", label: "Cash" }, { key: "bank", label: "Bank" }, { key: "ledger", label: "Ledger" }, { key: "trial", label: "Trial balance" }, { key: "entry", label: "New voucher" }]} />
      {section === "day" && <LineList title="Day book" subtitle={fmtDay(todayStr())} rows={day} accounts={accounts} divisionLabel={divisionLabel} />}
      {section === "cash" && <LineList title="Cash book" subtitle={"As on " + fmtDay(todayStr())} rows={cash} accounts={accounts} divisionLabel={divisionLabel} />}
      {section === "bank" && <LineList title="Bank book" subtitle={"As on " + fmtDay(todayStr())} rows={bank} accounts={accounts} divisionLabel={divisionLabel} />}
      {section === "ledger" && (
        <>
          <select value={accountId} onChange={(e) => setAccountId(e.target.value)} className={inputCls + " mb-2"}>
            {accounts.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select>
          <LineList title="Account ledger" subtitle={(accounts.find((row) => row.id === accountId) || {}).name || accountId} rows={ledger} accounts={accounts} divisionLabel={divisionLabel} />
        </>
      )}
      {section === "trial" && (
        <Card>
          <div className="text-sm font-semibold mb-2">Trial balance {trial.balanced ? "" : "· out of balance"}</div>
          {trial.rows.map((row) => (
            <div key={row.id} className="flex justify-between text-xs py-1"><span>{row.name}</span><span>{row.debit ? `Dr ${money(row.debit)}` : `Cr ${money(row.credit)}`}</span></div>
          ))}
          <div className="flex justify-between text-xs font-semibold pt-2">Dr {money(trial.debit)} · Cr {money(trial.credit)}</div>
          <ReportButtons title="Trial balance" subtitle={"As on " + fmtDay(todayStr())} divisionLabel={divisionLabel} totals headers={["Account", "Debit", "Credit"]} rows={trial.rows.map((row) => [row.name, row.debit || "", row.credit || ""])} />
        </Card>
      )}
      {section === "entry" && <VoucherEntry accent={accent} accounts={accounts} onSaveJournal={onSaveJournal} onSaveAccount={onSaveAccount} />}
    </>
  );
}

function LineList({ title, subtitle, rows, accounts = [], divisionLabel }) {
  const accountName = (id) => (accounts.find((row) => row.id === id) || {}).name || id;
  return (
    <Card>
      <div className="text-sm font-semibold mb-2">{title}</div>
      {rows.length === 0 && <p className="text-xs text-zinc-400">Nothing in this book yet.</p>}
      {rows.map((line, index) => (
        <div key={line.docId + line.accountId + index} className="flex justify-between gap-2 text-xs py-1.5" style={{ borderTop: "1px solid #00000008" }}>
          <div className="min-w-0"><div className="truncate">{line.particular}</div><div className="text-[10px] text-zinc-400">{line.date} · {line.accountId}</div></div>
          <div className="shrink-0">{line.debit ? `Dr ${money(line.debit)}` : `Cr ${money(line.credit)}`}</div>
        </div>
      ))}
      <ReportButtons title={title} subtitle={subtitle} divisionLabel={divisionLabel} totals headers={["Date", "Particular", "Account", "Debit", "Credit"]} rows={rows.map((line) => [fmtDay(line.date), line.particular, accountName(line.accountId), line.debit || "", line.credit || ""])} />
    </Card>
  );
}

function ReportButtons({ title, subtitle, divisionLabel, totals, strongRows, landscape, headers, rows }) {
  return (
    <div className="flex gap-3 mt-3">
      <button onClick={() => downloadCsv(`${title}.csv`, tableCsv(headers, rows))} className="flex items-center gap-1 text-[11px] text-zinc-500"><Download size={13} /> CSV</button>
      <button onClick={() => printReport({ title, subtitle, divisionLabel, totals, strongRows, landscape, headers, rows })} className="flex items-center gap-1 text-[11px] text-zinc-500"><Download size={13} /> PDF</button>
    </div>
  );
}

function VoucherEntry({ accent, accounts, onSaveJournal, onSaveAccount }) {
  const [type, setType] = useState("expense");
  const [date, setDate] = useState(todayStr());
  const [amount, setAmount] = useState("");
  const [accountId, setAccountId] = useState("rent");
  const [paidFrom, setPaidFrom] = useState("cash");
  const [toAccount, setToAccount] = useState("bank");
  const [narration, setNarration] = useState("");
  const [head, setHead] = useState("");
  const [group, setGroup] = useState("indirect");
  const heads = accounts.filter((row) => row.group === "direct" || row.group === "indirect" || row.group === "income" || row.group === "bank");
  const save = () => {
    if (!(Number(amount) > 0)) return;
    onSaveJournal({ type, date, amount: Number(amount), accountId, paidFrom, fromAccount: paidFrom, toAccount, narration });
  };
  return (
    <Card>
      <div className="grid grid-cols-2 gap-2">
        <select value={type} onChange={(e) => setType(e.target.value)} className={inputCls + " col-span-2"}>
          <option value="expense">Expense</option>
          <option value="contra">Contra</option>
          <option value="journal">Journal</option>
        </select>
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} />
        <input placeholder="Amount" type="number" value={amount} onChange={(e) => setAmount(e.target.value)} className={inputCls} />
        {(type === "expense" || type === "journal") && (
          <>
            <select value={accountId} onChange={(e) => setAccountId(e.target.value)} className={inputCls}>{heads.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select>
            <select value={paidFrom} onChange={(e) => setPaidFrom(e.target.value)} className={inputCls}><option value="cash">Cash</option><option value="bank">Bank</option></select>
          </>
        )}
        {type === "contra" && (
          <>
            <select value={paidFrom} onChange={(e) => setPaidFrom(e.target.value)} className={inputCls}><option value="cash">From cash</option><option value="bank">From bank</option></select>
            <select value={toAccount} onChange={(e) => setToAccount(e.target.value)} className={inputCls}><option value="bank">To bank</option><option value="cash">To cash</option></select>
          </>
        )}
        <input placeholder="Narration" value={narration} onChange={(e) => setNarration(e.target.value)} className={inputCls + " col-span-2"} />
      </div>
      <button onClick={save} className="mt-3 w-full rounded-lg py-2 text-sm font-semibold" style={{ background: accent, color: "#fff" }}>Post voucher</button>
      <div className="mt-4 text-[10px] uppercase text-zinc-400">Add an expense or income head</div>
      <div className="grid grid-cols-2 gap-2 mt-2">
        <input placeholder="Head name" value={head} onChange={(e) => setHead(e.target.value)} className={inputCls} />
        <select value={group} onChange={(e) => setGroup(e.target.value)} className={inputCls}>
          <option value="direct">Direct expense</option>
          <option value="indirect">Indirect expense</option>
          <option value="income">Other income</option>
          <option value="bank">Bank account</option>
        </select>
      </div>
      <button onClick={() => { if (!head.trim()) return; onSaveAccount({ id: head.trim().toLowerCase().replace(/\s+/g, "-"), name: head.trim(), group }); setHead(""); }} className="mt-2 text-xs" style={{ color: accent }}>Save head</button>
    </Card>
  );
}

export function ReportsScreen({ accent, divisionLabel, books, sales, purchases, items }) {
  const today = todayStr();
  const fy = financialYearRange(today);
  const [from, setFrom] = useState(fy.from);
  const [to, setTo] = useState(today);
  const lines = useMemo(() => buildJournal({ ...books, sales, purchases }), [books, sales, purchases]);
  const statements = financialStatements({ lines, accounts: books.accounts, items, from, to });
  const movements = useMemo(() => godownMovements({ items, ...books }), [items, books]);
  const summary = stockSummary({ items, movements, godowns: books.godowns });
  const plRows = [
    ["Sales", statements.sales],
    ["Purchases", statements.purchases],
    ["Direct expenses", statements.direct],
    ["Closing stock (on hand, lot cost)", statements.closingStock],
    ["Gross profit", statements.grossProfit],
    ["Indirect expenses", statements.indirect],
    ["Other income", statements.otherIncome],
    ["Net profit", statements.netProfit],
  ];
  const bsRows = [
    ["Cash", statements.cash],
    ["Bank", statements.bank],
    ["Sundry debtors", statements.debtors],
    ["Closing stock", statements.closingStock],
    ["Sundry creditors", statements.creditors],
    ["Capital and profit", statements.capital],
  ];
  return (
    <>
      <div className="grid grid-cols-2 gap-2 mb-3">
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={inputCls} />
        <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={inputCls} />
      </div>
      <Card>
        <div className="text-sm font-semibold">Profit and loss</div>
        <p className="text-[10px] text-zinc-400 mb-2">Closing stock is what is on hand now, valued at lot cost. {fy.label}</p>
        {plRows.map((row) => <div key={row[0]} className="flex justify-between text-xs py-1"><span>{row[0]}</span><span>{money(row[1])}</span></div>)}
        <ReportButtons title="Profit and loss" subtitle={fmtDay(from) + " to " + fmtDay(to)} divisionLabel={divisionLabel} strongRows={["Gross profit", "Net profit"]} headers={["Particulars", "Amount"]} rows={plRows} />
      </Card>
      <Card>
        <div className="text-sm font-semibold">Balance sheet {statements.balanced ? "" : "· check"}</div>
        {bsRows.map((row) => <div key={row[0]} className="flex justify-between text-xs py-1"><span>{row[0]}</span><span>{money(row[1])}</span></div>)}
        <ReportButtons title="Balance sheet" subtitle={"As on " + fmtDay(to)} divisionLabel={divisionLabel} headers={["Particulars", "Amount"]} rows={bsRows} />
      </Card>
      <Card>
        <div className="text-sm font-semibold mb-2">Stock summary</div>
        {summary.map((row) => (
          <div key={row.itemId + row.godownId} className="flex justify-between text-xs py-1 gap-2">
            <span className="truncate">{row.itemName} · {row.godownName}</span>
            <span className="shrink-0">In {row.inward} · Out {row.outward} · {row.closing}{row.unit} · {money(row.value)}</span>
          </div>
        ))}
        <ReportButtons title="Stock summary" subtitle={"As on " + fmtDay(todayStr())} divisionLabel={divisionLabel} totals={["Value"]} landscape headers={["Item", "Godown", "In", "Out", "Closing", "Unit", "Value"]} rows={summary.map((row) => [row.itemName, row.godownName, row.inward, row.outward, row.closing, row.unit, row.value])} />
      </Card>
    </>
  );
}

export function GodownScreen({ accent, books, items, onSaveGodown, onSaveTransfer }) {
  const godowns = godownList(books.godowns);
  const [name, setName] = useState("");
  const [from, setFrom] = useState(godowns[0]?.id || "main");
  const [to, setTo] = useState("");
  const [itemId, setItemId] = useState("");
  const [qty, setQty] = useState("");
  const [date, setDate] = useState(todayStr());
  const movements = godownMovements({ items, ...books });
  return (
    <>
      <p className="text-[11px] text-zinc-500 mb-3">Stock already on hand stays in Main store until a receipt, issue or transfer names a godown.</p>
      {godowns.map((godown) => <Card key={godown.id}><div className="text-sm font-medium">{godown.name}{godown.isDefault ? " · default" : ""}</div></Card>)}
      <div className="grid grid-cols-2 gap-2 mb-3">
        <input placeholder="New godown" value={name} onChange={(e) => setName(e.target.value)} className={inputCls} />
        <button onClick={() => { if (!name.trim()) return; onSaveGodown(name.trim()); setName(""); }} className="rounded-lg text-sm font-semibold" style={{ background: accent, color: "#fff" }}>Add</button>
      </div>
      <Card>
        <div className="text-sm font-semibold mb-2">Transfer</div>
        <div className="grid grid-cols-2 gap-2">
          <select value={from} onChange={(e) => setFrom(e.target.value)} className={inputCls}>{godowns.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select>
          <select value={to} onChange={(e) => setTo(e.target.value)} className={inputCls}><option value="">To…</option>{godowns.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select>
          <select value={itemId} onChange={(e) => setItemId(e.target.value)} className={inputCls + " col-span-2"}><option value="">Item…</option>{(items || []).filter((item) => !item.merged).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
          <input placeholder="Qty" type="number" value={qty} onChange={(e) => setQty(e.target.value)} className={inputCls} />
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} />
        </div>
        <button onClick={() => { if (!to || !itemId || !(Number(qty) > 0) || from === to) return; onSaveTransfer({ date, fromGodownId: from, toGodownId: to, lines: [{ itemId, itemName: (items.find((item) => item.id === itemId) || {}).name || "", qty: Number(qty) }] }); setQty(""); }} className="mt-3 w-full rounded-lg py-2 text-sm font-semibold" style={{ background: accent, color: "#fff" }}>Transfer</button>
      </Card>
      {(items || []).filter((item) => !item.merged).slice(0, 12).map((item) => (
        <div key={item.id} className="text-[11px] text-zinc-500 mb-1">{item.name}: {godownPosition(item, movements, books.godowns).map((row) => `${row.godownName} ${row.closing}`).join(" · ")}</div>
      ))}
    </>
  );
}

export function CorrectionsScreen({ accent, books, onCancel, onEditGrn, onEditVoucher }) {
  const [qty, setQty] = useState("");
  const groups = [
    ["po", "Purchase orders", books.purchaseOrders],
    ["grn", "Goods receipts", books.goodsReceipts],
    ["bill", "Bills", books.purchaseBills],
    ["so", "Sales orders", books.salesOrders],
    ["challan", "Challans", books.challans],
    ["invoice", "Invoices", books.invoices],
    ["voucher", "Receipts and payments", books.vouchers],
    ["note", "Notes", books.notes],
  ];
  return (
    <>
      <p className="text-[11px] text-zinc-500 mb-3">Cancelling keeps the original and reverses stock on the same lots. A receipt that has already been billed cannot be cancelled.</p>
      {groups.map(([kind, label, rows]) => (
        <div key={kind} className="mb-3">
          <div className="text-[10px] uppercase text-zinc-400 mb-1">{label}</div>
          {(rows || []).length === 0 && <p className="text-xs text-zinc-400">None.</p>}
          {(rows || []).map((doc) => (
            <Card key={doc.id}>
              <div className="flex justify-between gap-2 text-sm">
                <span className="truncate">{doc.number || doc.narration || doc.partyName || doc.customerName || doc.supplierName}</span>
                {doc.cancelled && <span className="text-[10px] text-zinc-400">Cancelled</span>}
              </div>
              <div className="text-[11px] text-zinc-400">{doc.date}</div>
              {!doc.cancelled && (
                <div className="mt-2 flex flex-wrap gap-2 items-center">
                  <button onClick={() => onCancel(kind, doc)} className="text-xs px-3 py-2 rounded-lg" style={{ border: "1px solid #00000014" }}>Cancel</button>
                  {kind === "voucher" && (
                    <span className="flex gap-1 items-center">
                      <input placeholder="Amount" type="number" value={qty} onChange={(e) => setQty(e.target.value)} className={inputCls} style={{ maxWidth: "8rem" }} />
                      <button onClick={() => { if (!(Number(qty) > 0)) return; onEditVoucher(doc, Number(qty)); setQty(""); }} className="text-xs px-3 py-2 rounded-lg" style={{ background: accent, color: "#fff" }}>Save amount</button>
                    </span>
                  )}
                  {kind === "grn" && (doc.lines || []).slice(0, 1).map((line) => (
                    <span key={line.id} className="flex gap-1 items-center">
                      <input placeholder={`Qty ${line.itemName || ""}`} type="number" value={qty} onChange={(e) => setQty(e.target.value)} className={inputCls} style={{ maxWidth: "8rem" }} />
                      <button onClick={() => { if (!(Number(qty) > 0)) return; onEditGrn(doc, (doc.lines || []).map((row) => row.id === line.id ? { ...row, qty: Number(qty) } : row)); setQty(""); }} className="text-xs px-3 py-2 rounded-lg" style={{ background: accent, color: "#fff" }}>Save qty</button>
                    </span>
                  ))}
                </div>
              )}
            </Card>
          ))}
        </div>
      ))}
    </>
  );
}

export function RemindersScreen({ accent, customers, sales, orders, invoices, vouchers, notes }) {
  const rows = paymentReminders({ customers, sales, orders, invoices, vouchers, notes, asOf: todayStr() });
  return (
    <>
      <p className="text-[11px] text-zinc-500 mb-3">Opens WhatsApp with the reminder filled in. Nothing is sent until you press send there.</p>
      {rows.length === 0 && <p className="text-sm text-zinc-400 text-center py-8">No overdue customers.</p>}
      {rows.map((row) => (
        <Card key={row.name}>
          <div className="text-sm font-medium">{row.name}</div>
          <div className="text-xs text-zinc-500 mt-1">{money(row.amount)} · {row.days} days · {row.billNumber} · {row.billDate}</div>
          <a href={row.link} target="_blank" rel="noreferrer" className="inline-block mt-2 text-xs font-semibold px-3 py-2 rounded-lg" style={{ background: accent, color: "#fff" }}>Send on WhatsApp</a>
        </Card>
      ))}
    </>
  );
}

export function DailySummaryScreen({ sales, vouchers, batches, items, customers, invoices, notes }) {
  const summary = dailySummary({ date: todayStr(), sales, vouchers, batches, items, customers, invoices, notes });
  return (
    <Card>
      <div className="text-sm font-semibold mb-2">Today</div>
      <div className="text-xs space-y-1 text-zinc-700 whitespace-pre-wrap">{summary.text}</div>
      <a href={summary.link} target="_blank" rel="noreferrer" className="inline-block mt-3 text-xs font-semibold px-3 py-2 rounded-lg" style={{ background: "#155830", color: "#fff" }}>Share on WhatsApp</a>
    </Card>
  );
}

export function ExpiryScreen({ items, batches }) {
  const rows = nearExpiry({ items, batches, asOf: todayStr(), withinDays: 30 });
  return (
    <>
      <p className="text-[11px] text-zinc-500 mb-3">Lots and batches with an expiry date in the next 30 days. Dates are optional, so undated stock is not listed.</p>
      {rows.length === 0 && <p className="text-sm text-zinc-400 text-center py-8">Nothing is near expiry.</p>}
      {rows.map((row, index) => (
        <Card key={row.kind + row.name + index}>
          <div className="text-sm">{row.name}</div>
          <div className="text-xs text-zinc-500">{row.expiry} · {row.days} days · {row.qty}{row.unit || ""}</div>
        </Card>
      ))}
    </>
  );
}

export function AuditScreen({ accent, entries, lock, onLock }) {
  const [until, setUntil] = useState(lock?.until || "");
  return (
    <>
      <Card>
        <div className="text-sm font-semibold mb-2">Period lock {lock?.until ? `· through ${lock.until}` : ""}</div>
        <div className="flex gap-2">
          <input type="date" value={until} onChange={(e) => setUntil(e.target.value)} className={inputCls} />
          <button onClick={() => onLock(until)} className="px-3 rounded-lg text-xs font-semibold shrink-0" style={{ background: accent, color: "#fff" }}>Lock</button>
        </div>
        <p className="text-[10px] text-zinc-400 mt-2">Entries on or before this date cannot be added, edited or cancelled.</p>
      </Card>
      {(entries || []).slice(0, 80).map((entry) => (
        <Card key={entry.id}>
          <div className="text-xs text-zinc-800">{entry.action} {entry.docType} {entry.docId}</div>
          <div className="text-[10px] text-zinc-400">{entry.by} · {entry.role} · {entry.at}</div>
        </Card>
      ))}
      {(entries || []).length === 0 && <p className="text-sm text-zinc-400 text-center py-6">No audit entries yet.</p>}
    </>
  );
}
