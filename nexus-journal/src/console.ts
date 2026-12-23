import {
  MARKET_META,
  SESSION_LABELS,
  type TradeRecord,
  type TradingAccount,
  formatCurrencySigned,
  roundNum
} from "./models/journal";

type Entry = { value: unknown; version: number };

declare const NexusConsole: {
  list(): Promise<Record<string, Entry>>;
  context(): Promise<{ vault: string; theme: string }>;
  onChange(fn: () => void): void;
};

const el = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const vaultEl = el("#vault");
const accSel = el<HTMLSelectElement>("#acc-filter");
const searchEl = el<HTMLInputElement>("#search");
const kpisEl = el("#kpis");
const tradesEl = el("#trades");

let entries: Record<string, Entry> = {};
let selectedAccountId = "";
let query = "";

function getAccounts(): TradingAccount[] {
  const out: TradingAccount[] = [];
  for (const [k, e] of Object.entries(entries)) {
    if (k.includes(".conflict-") || !k.startsWith("acc-")) continue;
    const v = e.value as TradingAccount | undefined;
    if (v && !v.deleted) out.push(v);
  }
  return out.sort((a, b) => a.createdAt - b.createdAt);
}

function getTrades(): TradeRecord[] {
  const out: TradeRecord[] = [];
  for (const [k, e] of Object.entries(entries)) {
    if (k.includes(".conflict-") || !k.startsWith("trd-")) continue;
    const v = e.value as TradeRecord | undefined;
    if (v && !v.deleted) out.push(v);
  }
  return out.sort((a, b) => b.entryTime.localeCompare(a.entryTime));
}

function render(): void {
  const accounts = getAccounts();
  const accMap = new Map(accounts.map((a) => [a.id, a]));

  const prevVal = accSel.value;
  accSel.replaceChildren();
  const allOpt = document.createElement("option");
  allOpt.value = "";
  allOpt.textContent = "全部交易账户";
  accSel.appendChild(allOpt);
  for (const a of accounts) {
    const opt = document.createElement("option");
    opt.value = a.id;
    opt.textContent = `${a.name} (${MARKET_META[a.market].label})`;
    accSel.appendChild(opt);
  }
  accSel.value = selectedAccountId || prevVal || "";

  const q = query.trim().toLowerCase();
  const trades = getTrades().filter((t) => {
    if (selectedAccountId && t.accountId !== selectedAccountId) return false;
    if (q) {
      const hay = `${t.symbol} ${t.setups.join(" ")} ${t.entryReason} ${t.lessons}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const closed = trades.filter((t) => t.status === "closed");
  let wins = 0;
  let grossP = 0;
  let grossL = 0;
  let rSum = 0;
  let rCnt = 0;
  for (const t of closed) {
    if (t.pnl > 0) {
      wins++;
      grossP += t.pnl;
    } else if (t.pnl < 0) {
      grossL += Math.abs(t.pnl);
    }
    if (t.rMultiple !== undefined) {
      rSum += t.rMultiple;
      rCnt++;
    }
  }
  const netPnl = roundNum(grossP - grossL, 2);
  const wr = closed.length > 0 ? roundNum((wins / closed.length) * 100, 1) : 0;
  const pf = grossL > 0 ? roundNum(grossP / grossL, 2) : grossP > 0 ? 99 : 0;
  const avgR = rCnt > 0 ? roundNum(rSum / rCnt, 2) : 0;

  kpisEl.replaceChildren();
  for (const [lbl, val, sub, cls] of [
    ["累计净盈亏", formatCurrencySigned(netPnl, "USD"), `共 ${closed.length} 笔已平仓`, netPnl >= 0 ? "is-win" : "is-loss"],
    ["胜率 Win Rate", `${wr}%`, `胜 ${wins} / 负 ${closed.length - wins}`, ""],
    ["盈亏比 PF", pf >= 99 ? "∞" : String(pf), `总盈 ${formatCurrencySigned(grossP, "USD")}`, ""],
    ["平均 R 倍数", `${avgR >= 0 ? "+" : ""}${avgR}R`, `${accounts.length} 个交易账户`, avgR >= 0 ? "is-win" : "is-loss"]
  ]) {
    const c = document.createElement("div");
    c.className = "kpi-card";
    c.innerHTML = `<div class="kpi-lbl">${lbl}</div><div class="kpi-val ${cls}">${val}</div><div class="kpi-sub">${sub}</div>`;
    kpisEl.appendChild(c);
  }

  tradesEl.replaceChildren();
  if (trades.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "暂无交易记录，请在 Obsidian 交易复盘插件中添加账户与交易";
    tradesEl.appendChild(empty);
    return;
  }

  for (const t of trades) {
    const acc = accMap.get(t.accountId);
    const cur = acc?.currency ?? "USD";
    const card = document.createElement("div");
    card.className = "trade-card";

    const head = document.createElement("div");
    head.className = "trade-head";
    head.innerHTML =
      `<div class="trade-left">` +
      `<span class="sym">${t.symbol}</span>` +
      `<span class="badge is-${t.direction}">${t.direction === "long" ? "做多" : "做空"}</span>` +
      `<span class="badge">${MARKET_META[t.market].label}</span>` +
      (acc ? `<span class="badge">${acc.name}</span>` : "") +
      t.setups.map((s) => `<span class="badge">🎯 ${s}</span>`).join("") +
      `</div>` +
      `<div class="pnl ${t.pnl >= 0 ? "is-win" : "is-loss"}">${t.status === "open" ? "持仓中" : formatCurrencySigned(t.pnl, cur)}${t.rMultiple !== undefined ? ` (${t.rMultiple >= 0 ? "+" : ""}${t.rMultiple}R)` : ""}</div>`;

    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = `进场 ${t.entryTime.replace("T", " ")} @ ${t.entryPrice}${t.exitPrice !== undefined ? ` → 出场 @ ${t.exitPrice}` : ""} · ${SESSION_LABELS[t.session]}`;

    card.append(head, meta);
    if (t.entryReason || t.lessons) {
      const notes = document.createElement("div");
      notes.className = "notes";
      notes.textContent = [t.entryReason, t.lessons].filter(Boolean).join(" | ");
      card.appendChild(notes);
    }
    tradesEl.appendChild(card);
  }
}

accSel.addEventListener("change", () => {
  selectedAccountId = accSel.value;
  render();
});
searchEl.addEventListener("input", () => {
  query = searchEl.value;
  render();
});

async function refresh(): Promise<void> {
  entries = await NexusConsole.list();
  render();
}

async function boot(): Promise<void> {
  try {
    const ctx = await NexusConsole.context();
    vaultEl.textContent = ctx.vault || "Default";
  } catch {
    vaultEl.textContent = "Vault";
  }
  await refresh();
  NexusConsole.onChange(() => void refresh());
}

void boot();
