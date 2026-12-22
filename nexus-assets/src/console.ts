import {
  type AssetItem,
  type AssetPrefs,
  type AssetStatus,
  DEFAULT_ASSET_RATES,
  computeAssetMetrics,
  convertCurrency,
  formatMoney,
  roundMoney
} from "./models/asset";

type Entry = { value: unknown; version: number };

declare const NexusConsole: {
  list(): Promise<Record<string, Entry>>;
  context(): Promise<{ vault: string; theme: string }>;
  set(key: string, value: unknown, version: number): Promise<Entry>;
  onChange(fn: () => void): void;
};

const el = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const vaultEl = el("#vault");
const kpisEl = el("#kpis");
const gridEl = el("#grid");
const searchEl = el<HTMLInputElement>("#search");
const toastEl = el("#toast");

let entries: Record<string, Entry> = {};
let statusFilter: AssetStatus | "all" = "active";
let searchQuery = "";
let toastTimer = 0;

function showToast(msg: string): void {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.hidden = true;
  }, 2400);
}

function getPrefs(): AssetPrefs {
  const raw = entries["prefs"]?.value as Partial<AssetPrefs> | undefined;
  return {
    baseCurrency: raw?.baseCurrency || "CNY",
    exchangeRates: { ...DEFAULT_ASSET_RATES, ...(raw?.exchangeRates ?? {}) },
    updatedAt: raw?.updatedAt ?? 0
  };
}

function getItems(): AssetItem[] {
  const out: AssetItem[] = [];
  for (const [k, e] of Object.entries(entries)) {
    if (k.includes(".conflict-") || !k.startsWith("item-")) continue;
    const v = e.value as AssetItem | undefined;
    if (v && !v.deleted) out.push(v);
  }
  return out.sort((a, b) => b.purchaseDate.localeCompare(a.purchaseDate) || b.createdAt - a.createdAt);
}

function render(): void {
  const prefs = getPrefs();
  const baseCur = prefs.baseCurrency;
  const toBase = (amt: number, cur: string) =>
    convertCurrency(amt, cur, baseCur, prefs.exchangeRates);

  const all = getItems();
  let activeCount = 0;
  let retiredCount = 0;
  let totalValue = 0;
  let dailyAmort = 0;
  let resaleTotal = 0;

  for (const item of all) {
    const m = computeAssetMetrics(item);
    if (item.status === "active") {
      activeCount++;
      totalValue += toBase(m.totalSpent, item.currency);
      dailyAmort += toBase(m.costPerDay, item.currency);
    } else {
      retiredCount++;
      resaleTotal += toBase(item.resalePrice ?? 0, item.currency);
    }
  }

  kpisEl.replaceChildren();
  const cards = [
    {
      lbl: "在役物品总值",
      val: formatMoney(roundMoney(totalValue), baseCur),
      sub: `在役 ${activeCount} 件 · 已退役 ${retiredCount} 件`,
      cls: "is-accent"
    },
    {
      lbl: "每日总摊销成本",
      val: `${formatMoney(roundMoney(dailyAmort), baseCur)} / 天`,
      sub: "所有在役物品日均折旧合计",
      cls: "is-amber"
    },
    {
      lbl: "在役物品数量",
      val: `${activeCount} 件`,
      sub: "长期主义 · 物尽其用",
      cls: "is-green"
    },
    {
      lbl: "退役二手回血",
      val: formatMoney(roundMoney(resaleTotal), baseCur),
      sub: retiredCount > 0 ? `来自 ${retiredCount} 件退役物品` : "暂无退役物品",
      cls: ""
    }
  ];
  for (const c of cards) {
    const div = document.createElement("div");
    div.className = "kpi-card";
    div.innerHTML = `<div class="kpi-lbl">${c.lbl}</div><div class="kpi-val ${c.cls}">${c.val}</div><div class="kpi-sub">${c.sub}</div>`;
    kpisEl.appendChild(div);
  }

  const q = searchQuery.trim().toLowerCase();
  const filtered = all.filter((item) => {
    if (statusFilter !== "all" && item.status !== statusFilter) return false;
    if (q) {
      const hay = `${item.name} ${item.brand ?? ""} ${item.category} ${item.note}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  gridEl.replaceChildren();
  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "暂无物品记录，可在 Obsidian 长期主义插件中添加好物与照片";
    gridEl.appendChild(empty);
    return;
  }

  for (const item of filtered) {
    const m = computeAssetMetrics(item);
    const card = document.createElement("div");
    card.className = "item-card";

    const media = document.createElement("div");
    media.className = "media";
    if (item.photoThumb) {
      const img = document.createElement("img");
      img.src = item.photoThumb;
      img.alt = item.name;
      media.appendChild(img);
    } else {
      const ph = document.createElement("div");
      ph.className = "media-placeholder";
      ph.textContent = "📦";
      media.appendChild(ph);
    }
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = item.status === "retired" ? `${item.category} · 已退役` : item.category;
    media.appendChild(badge);

    const body = document.createElement("div");
    body.className = "card-body";
    const title = document.createElement("div");
    title.className = "card-title";
    title.textContent = item.brand ? `${item.name} · ${item.brand}` : item.name;

    const costRow = document.createElement("div");
    costRow.className = "cost-row";
    costRow.innerHTML = `<div><span class="cost-val">${formatMoney(m.primaryCost, item.currency)}</span><span class="cost-unit"> ${m.primaryUnitLabel}</span></div><span class="dur-pill">${item.pricingMode === "per_use" ? `已用 ${item.useCount} 次` : `已用 ${m.daysUsed} 天`}</span>`;

    const sub = document.createElement("div");
    sub.className = "sub-row";
    sub.innerHTML = `<span>总投入 ${formatMoney(m.totalSpent, item.currency)}</span><span>${item.purchaseDate} 购入</span>`;

    body.append(title, costRow, sub);
    if (item.note) {
      const note = document.createElement("div");
      note.className = "kpi-sub";
      note.textContent = item.note;
      body.appendChild(note);
    }

    const foot = document.createElement("div");
    foot.className = "card-foot";
    if (item.pricingMode === "per_use" && item.status === "active") {
      const useBtn = document.createElement("button");
      useBtn.type = "button";
      useBtn.className = "btn primary";
      useBtn.textContent = "+1 使用";
      useBtn.addEventListener("click", async () => {
        const curEntry = entries[item.id];
        const next: AssetItem = {
          ...item,
          useCount: (item.useCount || 0) + 1,
          updatedAt: Date.now()
        };
        entries[item.id] = await NexusConsole.set(item.id, next, curEntry?.version ?? 0);
        showToast(`「${item.name}」使用次数 +1`);
        render();
      });
      foot.appendChild(useBtn);
    } else {
      const span = document.createElement("span");
      span.className = "kpi-sub";
      span.textContent = `持有 ${m.durationLabel}`;
      foot.appendChild(span);
    }

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn";
    delBtn.textContent = "删除";
    delBtn.addEventListener("click", async () => {
      const curEntry = entries[item.id];
      const tomb: AssetItem = { ...item, deleted: true, updatedAt: Date.now() };
      entries[item.id] = await NexusConsole.set(item.id, tomb, curEntry?.version ?? 0);
      showToast("已删除并同步");
      render();
    });
    foot.appendChild(delBtn);

    card.append(media, body, foot);
    gridEl.appendChild(card);
  }
}

el("#status-seg").addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("button.seg-btn");
  if (!btn?.dataset.status) return;
  statusFilter = btn.dataset.status as AssetStatus | "all";
  document.querySelectorAll("button.seg-btn").forEach((b) => b.classList.toggle("is-active", b === btn));
  render();
});

searchEl.addEventListener("input", () => {
  searchQuery = searchEl.value;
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
  NexusConsole.onChange(() => {
    void refresh();
  });
}

void boot();
