import {
  ACCOUNT_TYPE_META,
  DEFAULT_EXCHANGE_RATES,
  DEFAULT_EXPENSE_CATEGORIES,
  DEFAULT_INCOME_CATEGORIES,
  type FinanceAccount,
  type FinanceBudget,
  type FinanceCategory,
  type FinancePrefs,
  type FinanceSavingsGoal,
  type FinanceTransaction,
  type TransactionType,
  convertCurrency,
  createId,
  daysUntilDate,
  formatMoney,
  formatMonthLabel,
  monthKeyFromDate,
  remainingDaysInMonth,
  roundMoney,
  shiftMonthKey,
  todayDateKey
} from "./models/finance";
import { extractEmoji, isEmojiIcon, isImageIcon } from "./models/icons";

type Entry = { value: unknown; version: number };

declare const NexusConsole: {
  list(): Promise<Record<string, Entry>>;
  context(): Promise<{ vault: string; theme: string }>;
  set(key: string, value: unknown, version: number): Promise<Entry>;
  onChange(fn: () => void): void;
};

type WebTab = "ledger" | "accounts" | "budgets" | "savings";

const el = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const vaultEl = el("#vault");
const monthLabelEl = el("#month-label");
const kpisEl = el("#kpis");
const contentEl = el("#content");
const quickWrapEl = el("#quick-add-wrap");
const quickForm = el<HTMLFormElement>("#quick-form");
const qType = el<HTMLSelectElement>("#q-type");
const qAmount = el<HTMLInputElement>("#q-amount");
const qAccount = el<HTMLSelectElement>("#q-account");
const qCategory = el<HTMLSelectElement>("#q-category");
const qDate = el<HTMLInputElement>("#q-date");
const qNote = el<HTMLInputElement>("#q-note");
const toastEl = el("#toast");

let entries: Record<string, Entry> = {};
let activeTab: WebTab = "ledger";
let selectedMonth = todayDateKey().slice(0, 7);
let searchQuery = "";
let filterType: TransactionType | "all" = "all";
let filterAccountId = "";
let toastTimer = 0;

function showToast(msg: string): void {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.hidden = true;
  }, 2600);
}

function getPrefs(): FinancePrefs {
  const raw = entries["prefs"]?.value as Partial<FinancePrefs> | undefined;
  return {
    baseCurrency: raw?.baseCurrency || "CNY",
    exchangeRates: { ...DEFAULT_EXCHANGE_RATES, ...(raw?.exchangeRates ?? {}) },
    ratesUpdatedAt: raw?.ratesUpdatedAt,
    updatedAt: raw?.updatedAt ?? 0
  };
}

function toBase(amount: number, currency: string): number {
  const p = getPrefs();
  return convertCurrency(amount, currency, p.baseCurrency, p.exchangeRates);
}

function getAccounts(): FinanceAccount[] {
  const out: FinanceAccount[] = [];
  for (const [k, e] of Object.entries(entries)) {
    if (k.includes(".conflict-") || !k.startsWith("acc-")) continue;
    const v = e.value as FinanceAccount | undefined;
    if (v && !v.deleted && !v.archived) out.push(v);
  }
  return out.sort((a, b) => a.createdAt - b.createdAt);
}

function getCategories(type?: "expense" | "income"): FinanceCategory[] {
  const map = new Map<string, FinanceCategory>();
  for (const d of [...DEFAULT_EXPENSE_CATEGORIES, ...DEFAULT_INCOME_CATEGORIES]) {
    map.set(d.id, { ...d, updatedAt: 0 });
  }
  for (const [k, e] of Object.entries(entries)) {
    if (k.includes(".conflict-") || !k.startsWith("cat-")) continue;
    const v = e.value as FinanceCategory | undefined;
    if (v) map.set(v.id, v);
  }
  return Array.from(map.values()).filter((c) => !c.deleted && (!type || c.type === type));
}

function getTransactions(): FinanceTransaction[] {
  const out: FinanceTransaction[] = [];
  for (const [k, e] of Object.entries(entries)) {
    if (k.includes(".conflict-") || !k.startsWith("tx-")) continue;
    const v = e.value as FinanceTransaction | undefined;
    if (v && !v.deleted) out.push(v);
  }
  return out.sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
}

function getBudgets(): FinanceBudget[] {
  const out: FinanceBudget[] = [];
  for (const [k, e] of Object.entries(entries)) {
    if (k.includes(".conflict-") || !k.startsWith("bgt-")) continue;
    const v = e.value as FinanceBudget | undefined;
    if (v && !v.deleted) out.push(v);
  }
  return out.sort((a, b) => (a.categoryId === null ? -1 : b.categoryId === null ? 1 : a.id.localeCompare(b.id)));
}

function getSavingsGoals(): FinanceSavingsGoal[] {
  const out: FinanceSavingsGoal[] = [];
  for (const [k, e] of Object.entries(entries)) {
    if (k.includes(".conflict-") || !k.startsWith("sav-")) continue;
    const v = e.value as FinanceSavingsGoal | undefined;
    if (v && !v.deleted) out.push(v);
  }
  return out.sort((a, b) => Number(Boolean(a.completed)) - Number(Boolean(b.completed)) || a.createdAt - b.createdAt);
}

function calcAccountBalance(acc: FinanceAccount, txs: FinanceTransaction[]): number {
  let bal = acc.initialBalance;
  for (const tx of txs) {
    if (tx.type === "income" && tx.accountId === acc.id) bal += tx.amount;
    else if (tx.type === "expense" && tx.accountId === acc.id) bal -= tx.amount;
    else if (tx.type === "transfer") {
      if (tx.accountId === acc.id) bal -= tx.amount + (tx.fee ?? 0);
      if (tx.toAccountId === acc.id) bal += tx.toAmount ?? tx.amount;
    }
  }
  return roundMoney(bal);
}

function txInBase(tx: FinanceTransaction, baseCur: string): number {
  if (tx.rateToBase && tx.baseCurrencyAtTx === baseCur) {
    return roundMoney(tx.amount * tx.rateToBase);
  }
  return toBase(tx.amount, tx.currency);
}

function createIconBubble(icon: string | undefined, color: string, fallbackText: string): HTMLElement {
  const box = document.createElement("div");
  box.className = "icon-bubble";
  box.style.background = `${color}22`;
  box.style.color = color;
  if (isImageIcon(icon)) {
    const img = document.createElement("img");
    img.src = icon!;
    img.alt = "";
    box.appendChild(img);
  } else if (isEmojiIcon(icon)) {
    box.textContent = extractEmoji(icon!);
  } else {
    box.textContent = fallbackText.slice(0, 1) || "¥";
  }
  return box;
}

function syncQuickFormOptions(): void {
  const accounts = getAccounts();
  const prevAcc = qAccount.value;
  qAccount.replaceChildren();
  for (const a of accounts) {
    const opt = document.createElement("option");
    opt.value = a.id;
    opt.textContent = `${a.name} (${a.currency})`;
    qAccount.appendChild(opt);
  }
  if (prevAcc && accounts.some((a) => a.id === prevAcc)) {
    qAccount.value = prevAcc;
  }

  const t = qType.value === "income" ? "income" : "expense";
  const cats = getCategories(t);
  const prevCat = qCategory.value;
  qCategory.replaceChildren();
  for (const c of cats) {
    const opt = document.createElement("option");
    opt.value = c.id;
    opt.textContent = c.name;
    qCategory.appendChild(opt);
  }
  if (prevCat && cats.some((c) => c.id === prevCat)) {
    qCategory.value = prevCat;
  }
}

function render(): void {
  const prefs = getPrefs();
  const baseCur = prefs.baseCurrency;
  const accounts = getAccounts();
  const accMap = new Map(accounts.map((a) => [a.id, a]));
  const cats = getCategories();
  const catMap = new Map(cats.map((c) => [c.id, c]));
  const allTxs = getTransactions();
  const monthTxs = allTxs.filter((t) => monthKeyFromDate(t.date) === selectedMonth);

  monthLabelEl.textContent = formatMonthLabel(selectedMonth);
  syncQuickFormOptions();

  // Compute KPIs
  let monthExp = 0;
  let monthInc = 0;
  for (const tx of monthTxs) {
    if (tx.type === "expense") monthExp += txInBase(tx, baseCur);
    if (tx.type === "income") monthInc += txInBase(tx, baseCur);
  }
  monthExp = roundMoney(monthExp);
  monthInc = roundMoney(monthInc);
  const monthBal = roundMoney(monthInc - monthExp);
  const savRate = monthInc > 0 ? Math.max(0, Math.round((monthBal / monthInc) * 100)) : 0;

  let assets = 0;
  let liabilities = 0;
  for (const a of accounts) {
    if (!a.includeInNetWorth) continue;
    const b = toBase(calcAccountBalance(a, allTxs), a.currency);
    if (b >= 0) assets += b;
    else liabilities += Math.abs(b);
  }
  const netWorth = roundMoney(assets - liabilities);

  kpisEl.replaceChildren();
  const kpiItems = [
    { label: "本月支出", value: formatMoney(monthExp, baseCur), sub: `${monthTxs.length} 笔账单`, cls: "is-expense" },
    { label: "本月收入", value: formatMoney(monthInc, baseCur), sub: `储蓄率 ${savRate}%`, cls: "is-income" },
    {
      label: "本月结余",
      value: formatMoney(monthBal, baseCur, true),
      sub: monthBal >= 0 ? "收支盈余" : "本月超支",
      cls: monthBal >= 0 ? "is-income" : "is-expense"
    },
    {
      label: `净资产 (${baseCur})`,
      value: formatMoney(netWorth, baseCur),
      sub: `总资产 ${formatMoney(assets, baseCur)}`,
      cls: "is-accent"
    }
  ];
  for (const item of kpiItems) {
    const card = document.createElement("div");
    card.className = "kpi-card";
    card.innerHTML = `<div class="kpi-label">${item.label}</div><div class="kpi-value ${item.cls}">${item.value}</div><div class="kpi-sub">${item.sub}</div>`;
    kpisEl.appendChild(card);
  }

  quickWrapEl.hidden = activeTab !== "ledger" || accounts.length === 0;
  contentEl.replaceChildren();

  if (activeTab === "ledger") {
    renderLedger(monthTxs, accMap, catMap, baseCur, accounts);
  } else if (activeTab === "accounts") {
    renderAccounts(accounts, allTxs, baseCur);
  } else if (activeTab === "budgets") {
    renderBudgets(monthTxs, catMap, baseCur);
  } else {
    renderSavings(baseCur);
  }
}

function renderLedger(
  monthTxs: FinanceTransaction[],
  accMap: Map<string, FinanceAccount>,
  catMap: Map<string, FinanceCategory>,
  baseCur: string,
  accounts: FinanceAccount[]
): void {
  const filterBar = document.createElement("div");
  filterBar.className = "filter-bar";

  const searchInp = document.createElement("input");
  searchInp.type = "search";
  searchInp.placeholder = "搜索备注、分类、账户、标签…";
  searchInp.value = searchQuery;
  searchInp.addEventListener("input", () => {
    searchQuery = searchInp.value;
    render();
  });

  const typeSel = document.createElement("select");
  for (const [v, lbl] of [
    ["all", "全部类型"],
    ["expense", "支出"],
    ["income", "收入"],
    ["transfer", "转账"]
  ] as const) {
    const opt = document.createElement("option");
    opt.value = v;
    opt.textContent = lbl;
    if (v === filterType) opt.selected = true;
    typeSel.appendChild(opt);
  }
  typeSel.addEventListener("change", () => {
    filterType = typeSel.value as TransactionType | "all";
    render();
  });

  const accSel = document.createElement("select");
  const allAccOpt = document.createElement("option");
  allAccOpt.value = "";
  allAccOpt.textContent = "全部账户";
  accSel.appendChild(allAccOpt);
  for (const a of accounts) {
    const opt = document.createElement("option");
    opt.value = a.id;
    opt.textContent = `${a.name} (${a.currency})`;
    if (a.id === filterAccountId) opt.selected = true;
    accSel.appendChild(opt);
  }
  accSel.addEventListener("change", () => {
    filterAccountId = accSel.value;
    render();
  });

  filterBar.append(searchInp, typeSel, accSel);
  contentEl.appendChild(filterBar);

  const q = searchQuery.trim().toLowerCase();
  const filtered = monthTxs.filter((tx) => {
    if (filterType !== "all" && tx.type !== filterType) return false;
    if (filterAccountId && tx.accountId !== filterAccountId && tx.toAccountId !== filterAccountId) return false;
    if (q) {
      const cat = catMap.get(tx.categoryId ?? "")?.name.toLowerCase() ?? "";
      const acc = accMap.get(tx.accountId)?.name.toLowerCase() ?? "";
      if (!cat.includes(q) && !acc.includes(q) && !tx.note.toLowerCase().includes(q) && !tx.tags.join(" ").toLowerCase().includes(q)) {
        return false;
      }
    }
    return true;
  });

  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "本月暂无符合条件的账单记录";
    contentEl.appendChild(empty);
    return;
  }

  const groups = new Map<string, FinanceTransaction[]>();
  for (const tx of filtered) {
    const arr = groups.get(tx.date) ?? [];
    arr.push(tx);
    groups.set(tx.date, arr);
  }

  for (const [dateStr, items] of groups.entries()) {
    const group = document.createElement("div");
    group.className = "day-group";
    let dExp = 0;
    let dInc = 0;
    for (const tx of items) {
      if (tx.type === "expense") dExp += txInBase(tx, baseCur);
      if (tx.type === "income") dInc += txInBase(tx, baseCur);
    }

    const head = document.createElement("div");
    head.className = "day-head";
    const subParts: string[] = [];
    if (dExp > 0) subParts.push(`支 ${formatMoney(dExp, baseCur)}`);
    if (dInc > 0) subParts.push(`收 ${formatMoney(dInc, baseCur)}`);
    head.innerHTML = `<span>${dateStr}</span><span>${subParts.join(" · ")}</span>`;
    group.appendChild(head);

    for (const tx of items) {
      const row = document.createElement("div");
      row.className = "tx-row";
      const cat = catMap.get(tx.categoryId ?? "");
      const acc = accMap.get(tx.accountId);
      const toAcc = tx.toAccountId ? accMap.get(tx.toAccountId) : undefined;

      const bubble = createIconBubble(
        tx.type === "transfer" ? "emoji:🔁" : cat?.icon,
        tx.type === "transfer" ? "#0ea5e9" : cat?.color ?? "#6366f1",
        cat?.name ?? "账"
      );

      const info = document.createElement("div");
      info.className = "tx-info";
      const title = document.createElement("div");
      title.className = "tx-title";
      title.textContent =
        tx.type === "transfer"
          ? `${acc?.name ?? "账户"} → ${toAcc?.name ?? "账户"}`
          : cat?.name ?? "未分类";

      const meta = document.createElement("div");
      meta.className = "tx-meta";
      if (tx.note) {
        const s = document.createElement("span");
        s.textContent = tx.note;
        meta.appendChild(s);
      }
      if (acc && tx.type !== "transfer") {
        const s = document.createElement("span");
        s.textContent = `${acc.name} (${tx.currency})`;
        meta.appendChild(s);
      }
      for (const tg of tx.tags) {
        const s = document.createElement("span");
        s.textContent = `#${tg}`;
        meta.appendChild(s);
      }
      info.append(title, meta);

      const right = document.createElement("div");
      const amt = document.createElement("div");
      amt.className = `tx-amt is-${tx.type}`;
      amt.textContent =
        tx.type === "transfer"
          ? formatMoney(tx.amount, tx.currency)
          : formatMoney(tx.type === "expense" ? -tx.amount : tx.amount, tx.currency, true);
      right.appendChild(amt);
      if (tx.currency !== baseCur) {
        const sub = document.createElement("div");
        sub.className = "tx-sub";
        sub.textContent = `≈ ${formatMoney(txInBase(tx, baseCur), baseCur)}`;
        right.appendChild(sub);
      }

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "del-btn";
      delBtn.textContent = "删除";
      delBtn.addEventListener("click", async () => {
        const curEntry = entries[tx.id];
        const tomb: FinanceTransaction = { ...tx, deleted: true, updatedAt: Date.now() };
        const saved = await NexusConsole.set(tx.id, tomb, curEntry?.version ?? 0);
        entries[tx.id] = saved;
        showToast("已删除账单并同步");
        render();
      });

      row.append(bubble, info, right, delBtn);
      group.appendChild(row);
    }

    contentEl.appendChild(group);
  }
}

function renderAccounts(
  accounts: FinanceAccount[],
  allTxs: FinanceTransaction[],
  baseCur: string
): void {
  if (accounts.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "暂无账户，请在 Obsidian 记账插件中创建账户";
    contentEl.appendChild(empty);
    return;
  }

  const grid = document.createElement("div");
  grid.className = "grid-cards";
  for (const acc of accounts) {
    const bal = calcAccountBalance(acc, allTxs);
    const card = document.createElement("div");
    card.className = "acc-card";
    card.style.borderLeft = `4px solid ${acc.color}`;

    const head = document.createElement("div");
    head.className = "card-title-wrap";
    head.appendChild(createIconBubble(acc.icon, acc.color, acc.name));
    const titleBox = document.createElement("div");
    titleBox.innerHTML = `<div class="card-title">${acc.name}</div><div class="card-sub">${ACCOUNT_TYPE_META[acc.type].label} · ${acc.currency}</div>`;
    head.appendChild(titleBox);

    const num = document.createElement("div");
    num.className = `big-num ${bal < 0 ? "is-expense" : ""}`;
    num.textContent = formatMoney(bal, acc.currency);

    card.append(head, num);
    if (acc.currency !== baseCur) {
      const sub = document.createElement("div");
      sub.className = "card-sub";
      sub.textContent = `折合 ${formatMoney(toBase(bal, acc.currency), baseCur)}`;
      card.appendChild(sub);
    }
    grid.appendChild(card);
  }
  contentEl.appendChild(grid);
}

function renderBudgets(
  monthTxs: FinanceTransaction[],
  catMap: Map<string, FinanceCategory>,
  baseCur: string
): void {
  const budgets = getBudgets();
  if (budgets.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "尚未设置月度预算，可在 Obsidian 记账插件的「预算」标签页添加";
    contentEl.appendChild(empty);
    return;
  }

  let totalExp = 0;
  const catExp = new Map<string, number>();
  for (const tx of monthTxs) {
    if (tx.type !== "expense") continue;
    const v = txInBase(tx, baseCur);
    totalExp += v;
    const cid = tx.categoryId ?? "cat-exp-other";
    catExp.set(cid, (catExp.get(cid) ?? 0) + v);
  }
  const remDays = remainingDaysInMonth(selectedMonth);

  const grid = document.createElement("div");
  grid.className = "grid-cards";
  for (const b of budgets) {
    const limit = toBase(b.amount, b.currency);
    const spent = roundMoney(b.categoryId === null ? totalExp : catExp.get(b.categoryId) ?? 0);
    const rem = roundMoney(limit - spent);
    const pct = limit > 0 ? Math.round((spent / limit) * 1000) / 10 : 0;
    const status = pct >= 100 ? "over" : pct >= 75 ? "warn" : "safe";
    const cat = b.categoryId ? catMap.get(b.categoryId) : undefined;
    const label = b.categoryId === null ? "月度总预算" : cat?.name ?? "分类预算";

    const card = document.createElement("div");
    card.className = "budget-card";

    const head = document.createElement("div");
    head.className = "card-head";
    const tw = document.createElement("div");
    tw.className = "card-title-wrap";
    tw.appendChild(createIconBubble(cat?.icon ?? "emoji:🎯", cat?.color ?? "#4f46e5", label));
    const titleEl = document.createElement("div");
    titleEl.className = "card-title";
    titleEl.textContent = label;
    tw.appendChild(titleEl);

    const badge = document.createElement("span");
    badge.className = `badge is-${status}`;
    badge.textContent = status === "over" ? `已超支 ${pct}%` : `已用 ${pct}%`;
    head.append(tw, badge);

    const big = document.createElement("div");
    big.className = "big-num";
    big.textContent = rem >= 0 ? `剩余 ${formatMoney(rem, baseCur)}` : `超支 ${formatMoney(Math.abs(rem), baseCur)}`;

    const sub = document.createElement("div");
    sub.className = "card-sub";
    sub.textContent = `已花 ${formatMoney(spent, baseCur)} / 预算 ${formatMoney(limit, baseCur)}${rem > 0 && remDays > 0 ? ` · 日均可用 ${formatMoney(roundMoney(rem / remDays), baseCur)}` : ""}`;

    const track = document.createElement("div");
    track.className = "progress-track";
    const fill = document.createElement("div");
    fill.className = "progress-fill";
    fill.style.width = `${Math.min(100, pct)}%`;
    fill.style.background = status === "over" ? "#f43f5e" : status === "warn" ? "#f59e0b" : "#10b981";
    track.appendChild(fill);

    card.append(head, big, track, sub);
    grid.appendChild(card);
  }
  contentEl.appendChild(grid);
}

function renderSavings(baseCur: string): void {
  const goals = getSavingsGoals();
  if (goals.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "暂无攒钱计划，可在 Obsidian 记账插件的「攒钱」标签页创建";
    contentEl.appendChild(empty);
    return;
  }

  const grid = document.createElement("div");
  grid.className = "grid-cards";
  for (const g of goals) {
    const pct = Math.min(100, Math.round((g.currentAmount / g.targetAmount) * 1000) / 10);
    const rem = roundMoney(Math.max(0, g.targetAmount - g.currentAmount));

    const card = document.createElement("div");
    card.className = "saving-card";
    card.style.borderTop = `3px solid ${g.color}`;

    const head = document.createElement("div");
    head.className = "card-head";
    const tw = document.createElement("div");
    tw.className = "card-title-wrap";
    tw.appendChild(createIconBubble(g.icon, g.color, g.name));
    const titleEl = document.createElement("div");
    titleEl.className = "card-title";
    titleEl.textContent = g.name;
    tw.appendChild(titleEl);

    const badge = document.createElement("span");
    badge.className = "badge is-safe";
    badge.textContent = `${pct}%`;
    head.append(tw, badge);

    const big = document.createElement("div");
    big.className = "big-num";
    big.textContent = `${formatMoney(g.currentAmount, g.currency)} / ${formatMoney(g.targetAmount, g.currency)}`;

    const track = document.createElement("div");
    track.className = "progress-track";
    const fill = document.createElement("div");
    fill.className = "progress-fill";
    fill.style.width = `${pct}%`;
    fill.style.background = g.color;
    track.appendChild(fill);

    const sub = document.createElement("div");
    sub.className = "card-sub";
    if (rem > 0 && g.targetDate) {
      const days = daysUntilDate(g.targetDate);
      sub.textContent =
        days > 0
          ? `距离 ${g.targetDate} 还剩 ${days} 天 · 每日需存 ${formatMoney(roundMoney(rem / days), g.currency)}`
          : `目标日 ${g.targetDate} · 还差 ${formatMoney(rem, g.currency)}`;
    } else if (rem > 0) {
      sub.textContent = `还差 ${formatMoney(rem, g.currency)}${g.currency !== baseCur ? ` (≈ ${formatMoney(toBase(rem, g.currency), baseCur)})` : ""}`;
    } else {
      sub.textContent = "已达成目标！";
    }

    card.append(head, big, track, sub);
    grid.appendChild(card);
  }
  contentEl.appendChild(grid);
}

// Event bindings
el("#prev-month").addEventListener("click", () => {
  selectedMonth = shiftMonthKey(selectedMonth, -1);
  render();
});

el("#next-month").addEventListener("click", () => {
  selectedMonth = shiftMonthKey(selectedMonth, 1);
  render();
});

monthLabelEl.addEventListener("click", () => {
  selectedMonth = todayDateKey().slice(0, 7);
  render();
});

el("#tabs").addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("button.tab");
  if (!btn?.dataset.tab) return;
  activeTab = btn.dataset.tab as WebTab;
  document.querySelectorAll("button.tab").forEach((b) => b.classList.toggle("is-active", b === btn));
  render();
});

qType.addEventListener("change", () => syncQuickFormOptions());

quickForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const amt = Number(qAmount.value);
  if (!Number.isFinite(amt) || amt <= 0) {
    showToast("请输入有效金额");
    return;
  }
  const acc = getAccounts().find((a) => a.id === qAccount.value);
  if (!acc) {
    showToast("请先选择账户");
    return;
  }
  const prefs = getPrefs();
  const now = Date.now();
  const id = createId("tx");
  const rateToBase =
    acc.currency === prefs.baseCurrency
      ? 1
      : roundMoney(
          (prefs.exchangeRates[acc.currency] ?? 1) / (prefs.exchangeRates[prefs.baseCurrency] ?? 1)
        );
  const tx: FinanceTransaction = {
    id,
    type: qType.value === "income" ? "income" : "expense",
    amount: roundMoney(amt),
    currency: acc.currency,
    accountId: acc.id,
    categoryId: qCategory.value,
    date: qDate.value || todayDateKey(),
    note: qNote.value.trim(),
    tags: [],
    rateToBase,
    baseCurrencyAtTx: prefs.baseCurrency,
    createdAt: now,
    updatedAt: now
  };
  const saved = await NexusConsole.set(id, tx, 0);
  entries[id] = saved;
  qAmount.value = "";
  qNote.value = "";
  showToast("记账成功并已同步至所有设备");
  render();
});

el("#export-csv").addEventListener("click", () => {
  const accMap = new Map(getAccounts().map((a) => [a.id, a]));
  const catMap = new Map(getCategories().map((c) => [c.id, c]));
  const txs = getTransactions().filter((t) => monthKeyFromDate(t.date) === selectedMonth);
  const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
  const header = ["日期", "类型", "分类", "金额", "币种", "账户", "备注"].map(esc).join(",");
  const rows = txs.map((tx) =>
    [
      tx.date,
      tx.type === "expense" ? "支出" : tx.type === "income" ? "收入" : "转账",
      tx.type === "transfer" ? "账户转账" : catMap.get(tx.categoryId ?? "")?.name ?? "",
      String(tx.amount),
      tx.currency,
      accMap.get(tx.accountId)?.name ?? "",
      tx.note
    ]
      .map(esc)
      .join(",")
  );
  const blob = new Blob([`\uFEFF${header}\n${rows.join("\n")}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `nexus-finance-${selectedMonth}.csv`;
  a.click();
  URL.revokeObjectURL(url);
});

async function refresh(): Promise<void> {
  entries = await NexusConsole.list();
  render();
}

async function boot(): Promise<void> {
  qDate.value = todayDateKey();
  try {
    const ctx = await NexusConsole.context();
    vaultEl.textContent = ctx.vault || "Default";
  } catch {
    vaultEl.textContent = "Vault";
  }
  await refresh();
  NexusConsole.onChange(() => {
    void refresh();
  });
}

void boot();
