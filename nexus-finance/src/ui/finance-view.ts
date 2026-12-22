import { ItemView, Notice, Platform, TFile, type WorkspaceLeaf, setIcon } from "obsidian";
import type { FinanceService } from "../core/finance-service";
import { renderFinanceIcon } from "./icon-picker";
import {
  ACCOUNT_TYPE_META,
  type FinanceTransaction,
  type NetWorthHistoryPoint,
  type TransactionType,
  daysUntilDate,
  formatMoney,
  formatMonthLabel,
  roundMoney,
  shiftMonthKey,
  todayDateKey
} from "../models/finance";
import {
  AccountModal,
  BudgetModal,
  CategoryManagerModal,
  ExchangeRatesModal,
  ReceiptPreviewModal,
  RecurringBillModal,
  SavingsDepositModal,
  SavingsGoalModal,
  TransactionModal
} from "./modals";

export const VIEW_TYPE_NEXUS_FINANCE = "nexus-finance-view";

type FinanceTab = "ledger" | "accounts" | "budgets" | "savings" | "analytics";

export class NexusFinanceView extends ItemView {
  private activeTab: FinanceTab = "ledger";
  private analyticsMode: "month" | "year" = "month";
  private selectedYear = new Date().getFullYear();
  private selectedMonth = todayDateKey().slice(0, 7);
  private filterType: TransactionType | "all" = "all";
  private filterAccountId = "";
  private searchQuery = "";
  private unsub: (() => void) | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly service: FinanceService
  ) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_NEXUS_FINANCE;
  }

  getDisplayText(): string {
    return "Nexus 记账";
  }

  getIcon(): string {
    return "wallet";
  }

  async onOpen(): Promise<void> {
    this.contentEl.addClass("nf-root");
    if (Platform.isMobile) {
      this.contentEl.addClass("is-mobile");
    }
    this.unsub = this.service.onChange(() => this.render());
    this.render();
  }

  async onClose(): Promise<void> {
    this.unsub?.();
    this.unsub = null;
  }

  openAddTransaction(type: TransactionType = "expense"): void {
    new TransactionModal(this.app, this.service, undefined, type).open();
  }

  render(): void {
    const root = this.contentEl;
    root.empty();

    const scroll = root.createDiv({ cls: "nf-scroll" });
    const container = scroll.createDiv({ cls: "nf-container" });

    this.renderHeader(container);
    this.renderTabs(container);

    const body = container.createDiv({ cls: "nf-body" });
    switch (this.activeTab) {
      case "ledger":
        this.renderLedgerTab(body);
        break;
      case "accounts":
        this.renderAccountsTab(body);
        break;
      case "budgets":
        this.renderBudgetsTab(body);
        break;
      case "savings":
        this.renderSavingsTab(body);
        break;
      case "analytics":
        this.renderAnalyticsTab(body);
        break;
    }
  }

  private renderHeader(parent: HTMLElement): void {
    const header = parent.createDiv({ cls: "nf-header" });
    const left = header.createDiv({ cls: "nf-header-left" });
    const titleRow = left.createDiv({ cls: "nf-title-row" });
    titleRow.createEl("h1", { cls: "nf-title", text: "Nexus 记账" });

    const status = this.service.getSyncStatus();
    const pill = titleRow.createSpan({
      cls: `nf-sync-pill is-${status}`,
      text: status === "synced" ? "已同步" : status === "connecting" ? "同步中" : "本地"
    });
    pill.setAttribute("title", "Nexus 跨端同步状态");

    const right = header.createDiv({ cls: "nf-header-right" });

    // Month switcher (relevant for ledger, budgets, analytics)
    const monthNav = right.createDiv({ cls: "nf-month-nav" });
    const prevBtn = monthNav.createEl("button", { cls: "nf-icon-btn", attr: { "aria-label": "上个月" } });
    prevBtn.type = "button";
    setIcon(prevBtn, "chevron-left");
    prevBtn.addEventListener("click", () => {
      this.selectedMonth = shiftMonthKey(this.selectedMonth, -1);
      this.render();
    });

    const monthBtn = monthNav.createEl("button", {
      cls: "nf-month-label",
      text: formatMonthLabel(this.selectedMonth)
    });
    monthBtn.type = "button";
    monthBtn.setAttribute("title", "点击回到本月");
    monthBtn.addEventListener("click", () => {
      this.selectedMonth = todayDateKey().slice(0, 7);
      this.render();
    });

    const nextBtn = monthNav.createEl("button", { cls: "nf-icon-btn", attr: { "aria-label": "下个月" } });
    nextBtn.type = "button";
    setIcon(nextBtn, "chevron-right");
    nextBtn.addEventListener("click", () => {
      this.selectedMonth = shiftMonthKey(this.selectedMonth, 1);
      this.render();
    });

    // Category manager shortcut
    const catBtn = right.createEl("button", {
      cls: "nf-icon-btn nf-ghost-btn",
      attr: { "aria-label": "分类管理", title: "分类管理（编辑/换图标/删除）" }
    });
    catBtn.type = "button";
    setIcon(catBtn, "tags");
    catBtn.addEventListener("click", () => {
      new CategoryManagerModal(this.app, this.service, "expense").open();
    });

    // Exchange rates shortcut
    const rateBtn = right.createEl("button", {
      cls: "nf-icon-btn nf-ghost-btn",
      attr: { "aria-label": "主币种与汇率设置", title: "主币种与汇率" }
    });
    rateBtn.type = "button";
    setIcon(rateBtn, "globe");
    rateBtn.addEventListener("click", () => {
      new ExchangeRatesModal(this.app, this.service).open();
    });

    // Export CSV shortcut
    const exportBtn = right.createEl("button", {
      cls: "nf-icon-btn nf-ghost-btn",
      attr: { "aria-label": "导出本月 CSV", title: "导出本月账单 CSV" }
    });
    exportBtn.type = "button";
    setIcon(exportBtn, "download");
    exportBtn.addEventListener("click", () => void this.exportCurrentMonthCsv());

    // Primary Add CTA
    const addBtn = right.createEl("button", { cls: "nf-btn nf-btn-primary nf-add-cta" });
    addBtn.type = "button";
    const addIcon = addBtn.createSpan({ cls: "nf-btn-icon" });
    setIcon(addIcon, "plus");
    addBtn.createSpan({ text: "记一笔" });
    addBtn.addEventListener("click", () => this.openAddTransaction("expense"));
  }

  private renderTabs(parent: HTMLElement): void {
    const bar = parent.createDiv({ cls: "nf-tabs" });
    const tabs: Array<{ id: FinanceTab; label: string; icon: string }> = [
      { id: "ledger", label: "明细", icon: "list" },
      { id: "accounts", label: "账户", icon: "credit-card" },
      { id: "budgets", label: "预算", icon: "pie-chart" },
      { id: "savings", label: "攒钱", icon: "piggy-bank" },
      { id: "analytics", label: "统计", icon: "bar-chart-3" }
    ];
    for (const t of tabs) {
      const btn = bar.createEl("button", {
        cls: `nf-tab ${this.activeTab === t.id ? "is-active" : ""}`
      });
      btn.type = "button";
      const ic = btn.createSpan({ cls: "nf-tab-icon" });
      setIcon(ic, t.icon);
      btn.createSpan({ text: t.label });
      btn.addEventListener("click", () => {
        if (this.activeTab === t.id) return;
        this.activeTab = t.id;
        this.render();
      });
    }
  }

  // --- Tab 1: Ledger ---

  private renderLedgerTab(parent: HTMLElement): void {
    const summary = this.service.getMonthSummary(this.selectedMonth);
    const cur = summary.baseCurrency;

    // Monthly Hero KPI Strip
    const hero = parent.createDiv({ cls: "nf-kpi-grid" });
    this.createKpiCard(hero, "本月支出", formatMoney(summary.expense, cur), `${summary.count} 笔账单`, "expense");
    this.createKpiCard(hero, "本月收入", formatMoney(summary.income, cur), `储蓄率 ${summary.savingsRate}%`, "income");
    this.createKpiCard(
      hero,
      "本月结余",
      formatMoney(summary.balance, cur, true),
      summary.balance >= 0 ? "收支盈余" : "本月超支",
      summary.balance >= 0 ? "positive" : "expense"
    );

    const totalBudget = this.service
      .getBudgetProgress(this.selectedMonth)
      .find((b) => b.budget.categoryId === null);
    if (totalBudget) {
      const bCard = hero.createDiv({ cls: "nf-kpi-card nf-kpi-clickable" });
      bCard.createDiv({ cls: "nf-kpi-label", text: "月度总预算剩余" });
      bCard.createDiv({
        cls: `nf-kpi-value is-${totalBudget.status === "over" ? "expense" : "accent"}`,
        text: formatMoney(totalBudget.remainingBase, cur)
      });
      const bar = bCard.createDiv({ cls: "nf-mini-progress" });
      const fill = bar.createDiv({ cls: `nf-mini-progress-fill is-${totalBudget.status}` });
      fill.style.width = `${Math.min(100, totalBudget.percent)}%`;
      bCard.createDiv({
        cls: "nf-kpi-sub",
        text:
          totalBudget.status === "over"
            ? `已超支 ${totalBudget.percent}%`
            : `日均可用 ${formatMoney(totalBudget.dailyAllowance, cur)}`
      });
      bCard.addEventListener("click", () => {
        this.activeTab = "budgets";
        this.render();
      });
    } else {
      const nw = this.service.getNetWorthSummary();
      const nwCard = this.createKpiCard(
        hero,
        "当前净资产",
        formatMoney(nw.netWorth, nw.baseCurrency),
        `总资产 ${formatMoney(nw.totalAssets, nw.baseCurrency)}`,
        "accent"
      );
      nwCard.addClass("nf-kpi-clickable");
      nwCard.addEventListener("click", () => {
        this.activeTab = "accounts";
        this.render();
      });
    }

    // Due recurring bills banner
    const today = todayDateKey();
    const dueBills = this.service.getRecurringBills().filter((b) => {
      if (!b.active) return false;
      const diff = daysUntilDate(b.nextDueDate);
      return diff <= 3;
    });
    if (dueBills.length > 0) {
      const banner = parent.createDiv({ cls: "nf-due-banner" });
      const bTitle = banner.createDiv({ cls: "nf-due-banner-title" });
      const bIc = bTitle.createSpan({ cls: "nf-due-ic" });
      setIcon(bIc, "bell-ring");
      bTitle.createSpan({ text: `有 ${dueBills.length} 笔周期账单即将到期 / 已到期` });
      const bList = banner.createDiv({ cls: "nf-due-list" });
      for (const bill of dueBills) {
        const chip = bList.createDiv({ cls: "nf-due-chip" });
        const overdue = bill.nextDueDate <= today;
        chip.createSpan({
          text: `${bill.name} · ${formatMoney(bill.amount, bill.currency)} (${overdue ? "已到期" : bill.nextDueDate})`
        });
        const recBtn = chip.createEl("button", { cls: "nf-chip-action", text: "一键入账" });
        recBtn.type = "button";
        recBtn.addEventListener("click", async () => {
          await this.service.recordRecurringBillNow(bill.id);
          new Notice(`已入账：${bill.name}`);
        });
      }
    }

    // Filter Bar
    const filterBar = parent.createDiv({ cls: "nf-filter-bar" });
    const searchWrap = filterBar.createDiv({ cls: "nf-search-wrap" });
    const sIc = searchWrap.createSpan({ cls: "nf-search-ic" });
    setIcon(sIc, "search");
    const searchInput = searchWrap.createEl("input", {
      cls: "nf-search-input",
      type: "text",
      attr: { placeholder: "搜索备注、分类、标签..." }
    });
    searchInput.value = this.searchQuery;
    searchInput.addEventListener("input", () => {
      this.searchQuery = searchInput.value;
      this.renderLedgerListOnly(listWrap);
    });

    const typeSel = filterBar.createEl("select", { cls: "nf-filter-select" });
    for (const [k, label] of [
      ["all", "全部类型"],
      ["expense", "仅支出"],
      ["income", "仅收入"],
      ["transfer", "仅转账"]
    ] as const) {
      const opt = typeSel.createEl("option", { value: k, text: label });
      if (k === this.filterType) opt.selected = true;
    }
    typeSel.addEventListener("change", () => {
      this.filterType = typeSel.value as TransactionType | "all";
      this.renderLedgerListOnly(listWrap);
    });

    const accSel = filterBar.createEl("select", { cls: "nf-filter-select" });
    accSel.createEl("option", { value: "", text: "全部账户" });
    for (const a of this.service.getAccounts()) {
      const opt = accSel.createEl("option", { value: a.id, text: `${a.name} (${a.currency})` });
      if (a.id === this.filterAccountId) opt.selected = true;
    }
    accSel.addEventListener("change", () => {
      this.filterAccountId = accSel.value;
      this.renderLedgerListOnly(listWrap);
    });

    const listWrap = parent.createDiv({ cls: "nf-ledger-wrap" });
    this.renderLedgerListOnly(listWrap);
  }

  private renderLedgerListOnly(wrap: HTMLElement): void {
    wrap.empty();
    const txs = this.service.getTransactions({
      monthKey: this.selectedMonth,
      type: this.filterType === "all" ? undefined : this.filterType,
      accountId: this.filterAccountId || undefined,
      query: this.searchQuery
    });

    if (txs.length === 0) {
      const empty = wrap.createDiv({ cls: "nf-empty-card" });
      empty.createDiv({ cls: "nf-empty-title", text: "本月还没有符合条件的账单" });
      empty.createDiv({ cls: "nf-empty-sub", text: "点击右上角「记一笔」快速记录支出、收入或跨币种转账" });
      return;
    }

    // Group by date
    const groups = new Map<string, FinanceTransaction[]>();
    for (const tx of txs) {
      const arr = groups.get(tx.date) ?? [];
      arr.push(tx);
      groups.set(tx.date, arr);
    }

    const baseCur = this.service.getPrefs().baseCurrency;
    const today = todayDateKey();

    for (const [dateStr, items] of groups.entries()) {
      const dayCard = wrap.createDiv({ cls: "nf-day-group" });
      let dayExp = 0;
      let dayInc = 0;
      for (const tx of items) {
        if (tx.type === "expense") dayExp += this.service.toBaseCurrency(tx.amount, tx.currency);
        if (tx.type === "income") dayInc += this.service.toBaseCurrency(tx.amount, tx.currency);
      }

      const dayHead = dayCard.createDiv({ cls: "nf-day-head" });
      dayHead.createSpan({ cls: "nf-day-date", text: this.formatDayHeader(dateStr, today) });
      const subParts: string[] = [];
      if (dayExp > 0) subParts.push(`支 ${formatMoney(dayExp, baseCur)}`);
      if (dayInc > 0) subParts.push(`收 ${formatMoney(dayInc, baseCur)}`);
      dayHead.createSpan({ cls: "nf-day-sub", text: subParts.join("  ") });

      const rows = dayCard.createDiv({ cls: "nf-tx-list" });
      for (const tx of items) {
        const row = rows.createDiv({ cls: "nf-tx-row" });
        row.addEventListener("click", () => {
          new TransactionModal(this.app, this.service, tx).open();
        });

        const cat = this.service.getCategoryById(tx.categoryId);
        const acc = this.service.getAccountById(tx.accountId);
        const toAcc = tx.toAccountId ? this.service.getAccountById(tx.toAccountId) : undefined;

        const iconBox = row.createDiv({ cls: "nf-tx-icon" });
        const iconColor = tx.type === "transfer" ? "#0ea5e9" : cat?.color ?? "#6366f1";
        iconBox.style.setProperty("--nf-cat-color", iconColor);
        renderFinanceIcon(iconBox, tx.type === "transfer" ? "arrow-left-right" : cat?.icon, "tag");

        const info = row.createDiv({ cls: "nf-tx-info" });
        const titleLine = info.createDiv({ cls: "nf-tx-title" });
        titleLine.setText(
          tx.type === "transfer"
            ? `${acc?.name ?? "账户"} → ${toAcc?.name ?? "账户"}`
            : cat?.name ?? "未分类"
        );

        const metaLine = info.createDiv({ cls: "nf-tx-meta" });
        if (tx.note) {
          metaLine.createSpan({ cls: "nf-tx-note", text: tx.note });
        }
        if (acc && tx.type !== "transfer") {
          metaLine.createSpan({ cls: "nf-tx-acc-badge", text: acc.name });
        }
        for (const tag of tx.tags) {
          metaLine.createSpan({ cls: "nf-tx-tag", text: `#${tag}` });
        }
        if (tx.receiptPath) {
          const rPill = metaLine.createEl("button", { cls: "nf-tx-attach-pill", text: "🧾 小票" });
          rPill.type = "button";
          rPill.addEventListener("click", (e) => {
            e.stopPropagation();
            new ReceiptPreviewModal(this.app, tx.receiptPath!).open();
          });
        }
        if (tx.linkedNotePath) {
          const noteName = tx.linkedNotePath.split("/").pop()?.replace(/\.md$/i, "") ?? tx.linkedNotePath;
          const nPill = metaLine.createEl("button", { cls: "nf-tx-attach-pill", text: `📄 ${noteName}` });
          nPill.type = "button";
          nPill.addEventListener("click", (e) => {
            e.stopPropagation();
            const file = this.app.vault.getAbstractFileByPath(tx.linkedNotePath!);
            if (file instanceof TFile) {
              void this.app.workspace.getLeaf("tab").openFile(file);
            } else {
              new Notice("未找到关联的笔记文件");
            }
          });
        }

        const amtCol = row.createDiv({ cls: "nf-tx-amt-col" });
        const signAmt = tx.type === "expense" ? -tx.amount : tx.amount;
        amtCol.createDiv({
          cls: `nf-tx-amt is-${tx.type}`,
          text:
            tx.type === "transfer"
              ? formatMoney(tx.amount, tx.currency)
              : formatMoney(signAmt, tx.currency, true)
        });

        if (tx.currency !== baseCur) {
          const converted = this.service.toBaseCurrency(tx.amount, tx.currency);
          amtCol.createDiv({
            cls: "nf-tx-amt-sub",
            text: `≈ ${formatMoney(converted, baseCur)}`
          });
        } else if (tx.type === "transfer" && tx.toCurrency && tx.toCurrency !== tx.currency && tx.toAmount) {
          amtCol.createDiv({
            cls: "nf-tx-amt-sub",
            text: `→ ${formatMoney(tx.toAmount, tx.toCurrency)}`
          });
        }
      }
    }
  }

  // --- Tab 2: Accounts ---

  private renderAccountsTab(parent: HTMLElement): void {
    const nw = this.service.getNetWorthSummary();
    const cur = nw.baseCurrency;

    const hero = parent.createDiv({ cls: "nf-networth-card" });
    const nwMain = hero.createDiv({ cls: "nf-networth-main" });
    nwMain.createDiv({ cls: "nf-networth-label", text: `净资产 (${cur})` });
    nwMain.createDiv({ cls: "nf-networth-val", text: formatMoney(nw.netWorth, cur) });

    const nwStats = hero.createDiv({ cls: "nf-networth-stats" });
    const s1 = nwStats.createDiv({ cls: "nf-nw-stat" });
    s1.createSpan({ cls: "nf-nw-stat-lbl", text: "总资产" });
    s1.createSpan({ cls: "nf-nw-stat-val is-income", text: formatMoney(nw.totalAssets, cur) });

    const s2 = nwStats.createDiv({ cls: "nf-nw-stat" });
    s2.createSpan({ cls: "nf-nw-stat-lbl", text: "总负债" });
    s2.createSpan({ cls: "nf-nw-stat-val is-expense", text: formatMoney(nw.totalLiabilities, cur) });

    const nwActions = hero.createDiv({ cls: "nf-networth-actions" });
    const transferBtn = nwActions.createEl("button", { cls: "nf-btn", text: "账户转账" });
    transferBtn.type = "button";
    transferBtn.addEventListener("click", () => this.openAddTransaction("transfer"));

    const rateBtn = nwActions.createEl("button", { cls: "nf-btn", text: "币种与汇率" });
    rateBtn.type = "button";
    rateBtn.addEventListener("click", () => new ExchangeRatesModal(this.app, this.service).open());

    const addAccBtn = nwActions.createEl("button", { cls: "nf-btn nf-btn-primary", text: "+ 新建账户" });
    addAccBtn.type = "button";
    addAccBtn.addEventListener("click", () => new AccountModal(this.app, this.service).open());

    const accounts = this.service.getAccounts();
    const grid = parent.createDiv({ cls: "nf-card-grid" });
    for (const acc of accounts) {
      const bal = this.service.getAccountBalance(acc.id);
      const card = grid.createDiv({ cls: "nf-account-card" });
      card.style.setProperty("--nf-acc-color", acc.color);
      card.addEventListener("click", () => new AccountModal(this.app, this.service, acc).open());

      const top = card.createDiv({ cls: "nf-acc-top" });
      const icWrap = top.createDiv({ cls: "nf-acc-icon" });
      renderFinanceIcon(icWrap, acc.icon || ACCOUNT_TYPE_META[acc.type].icon, "wallet");
      const titleBox = top.createDiv({ cls: "nf-acc-title-box" });
      titleBox.createDiv({ cls: "nf-acc-name", text: acc.name });
      titleBox.createDiv({
        cls: "nf-acc-type",
        text: `${ACCOUNT_TYPE_META[acc.type].label} · ${acc.currency}${acc.includeInNetWorth ? "" : " · 不计入净资产"}`
      });

      const balBox = card.createDiv({ cls: "nf-acc-bal-box" });
      balBox.createDiv({
        cls: `nf-acc-bal ${bal < 0 ? "is-expense" : ""}`,
        text: formatMoney(bal, acc.currency)
      });
      if (acc.currency !== cur) {
        balBox.createDiv({
          cls: "nf-acc-bal-sub",
          text: `折合 ${formatMoney(this.service.toBaseCurrency(bal, acc.currency), cur)}`
        });
      }

      if (acc.type === "credit" && acc.creditLimit && acc.creditLimit > 0) {
        const used = Math.max(0, -bal);
        const pct = Math.min(100, Math.round((used / acc.creditLimit) * 100));
        const bar = card.createDiv({ cls: "nf-progress-track" });
        const fill = bar.createDiv({ cls: `nf-progress-fill ${pct >= 80 ? "is-over" : "is-accent"}` });
        fill.style.width = `${pct}%`;
        card.createDiv({
          cls: "nf-acc-credit-sub",
          text: `已用 ${formatMoney(used, acc.currency)} / 额度 ${formatMoney(acc.creditLimit, acc.currency)}`
        });
      }
    }
  }

  // --- Tab 3: Budgets ---

  private renderBudgetsTab(parent: HTMLElement): void {
    const items = this.service.getBudgetProgress(this.selectedMonth);
    const cur = this.service.getPrefs().baseCurrency;

    const topBar = parent.createDiv({ cls: "nf-section-bar" });
    topBar.createDiv({
      cls: "nf-section-title",
      text: `${formatMonthLabel(this.selectedMonth)} 预算执行情况`
    });
    const addBtn = topBar.createEl("button", { cls: "nf-btn nf-btn-primary", text: "+ 设置预算" });
    addBtn.type = "button";
    addBtn.addEventListener("click", () => new BudgetModal(this.app, this.service).open());

    if (items.length === 0) {
      const empty = parent.createDiv({ cls: "nf-empty-card" });
      empty.createDiv({ cls: "nf-empty-title", text: "还没有设置月度预算" });
      empty.createDiv({
        cls: "nf-empty-sub",
        text: "支持设置「月度总预算」以及「餐饮 / 购物 / 娱乐」等分分类预算，并自动计算每日可用额度"
      });
      return;
    }

    const list = parent.createDiv({ cls: "nf-budget-grid" });
    for (const item of items) {
      const isTotal = item.budget.categoryId === null;
      const card = list.createDiv({
        cls: `nf-budget-card ${isTotal ? "is-total" : ""}`
      });
      card.addEventListener("click", () => new BudgetModal(this.app, this.service, item.budget).open());

      const head = card.createDiv({ cls: "nf-budget-head" });
      const left = head.createDiv({ cls: "nf-budget-left" });
      const ic = left.createSpan({ cls: "nf-budget-ic" });
      ic.style.setProperty("--nf-cat-color", item.color);
      renderFinanceIcon(ic, item.icon, "pie-chart");
      left.createSpan({ cls: "nf-budget-name", text: item.label });

      const badge = head.createSpan({
        cls: `nf-status-badge is-${item.status}`,
        text:
          item.status === "over"
            ? `已超支 ${item.percent}%`
            : item.status === "warn"
              ? `已用 ${item.percent}%`
              : `健康 ${item.percent}%`
      });
      badge.setAttribute("title", "点击编辑预算");

      const nums = card.createDiv({ cls: "nf-budget-nums" });
      nums.createDiv({
        cls: "nf-budget-rem",
        text:
          item.remainingBase >= 0
            ? `剩余 ${formatMoney(item.remainingBase, cur)}`
            : `超支 ${formatMoney(Math.abs(item.remainingBase), cur)}`
      });
      nums.createDiv({
        cls: "nf-budget-spent",
        text: `已花 ${formatMoney(item.spentBase, cur)} / 预算 ${formatMoney(item.limitBase, cur)}`
      });

      const track = card.createDiv({ cls: "nf-progress-track" });
      const fill = track.createDiv({ cls: `nf-progress-fill is-${item.status}` });
      fill.style.width = `${Math.min(100, item.percent)}%`;

      if (item.remainingBase > 0 && item.dailyAllowance > 0) {
        card.createDiv({
          cls: "nf-budget-daily",
          text: `本月剩余天数日均可用：${formatMoney(item.dailyAllowance, cur)} / 天`
        });
      }
    }
  }

  // --- Tab 4: Savings Goals ---

  private renderSavingsTab(parent: HTMLElement): void {
    const goals = this.service.getSavingsGoals();
    const cur = this.service.getPrefs().baseCurrency;

    let totalSavedBase = 0;
    let totalTargetBase = 0;
    for (const g of goals) {
      totalSavedBase += this.service.toBaseCurrency(g.currentAmount, g.currency);
      totalTargetBase += this.service.toBaseCurrency(g.targetAmount, g.currency);
    }
    const overallPct =
      totalTargetBase > 0 ? Math.min(100, Math.round((totalSavedBase / totalTargetBase) * 100)) : 0;

    const hero = parent.createDiv({ cls: "nf-savings-hero" });
    const heroLeft = hero.createDiv();
    heroLeft.createDiv({ cls: "nf-networth-label", text: `累计攒钱总额 (${cur})` });
    heroLeft.createDiv({ cls: "nf-networth-val", text: formatMoney(totalSavedBase, cur) });
    heroLeft.createDiv({
      cls: "nf-kpi-sub",
      text: `总目标 ${formatMoney(totalTargetBase, cur)} · 总体进度 ${overallPct}%`
    });

    const addBtn = hero.createEl("button", { cls: "nf-btn nf-btn-primary", text: "+ 新建攒钱计划" });
    addBtn.type = "button";
    addBtn.addEventListener("click", () => new SavingsGoalModal(this.app, this.service).open());

    if (goals.length === 0) {
      const empty = parent.createDiv({ cls: "nf-empty-card" });
      empty.createDiv({ cls: "nf-empty-title", text: "开启你的第一个攒钱小目标" });
      empty.createDiv({
        cls: "nf-empty-sub",
        text: "例如：应急备用金、旅行基金、换新设备。支持多币种、截止日每日需存计算、一键存入/取出。"
      });
      return;
    }

    const grid = parent.createDiv({ cls: "nf-savings-grid" });
    for (const g of goals) {
      const pct = Math.min(100, Math.round((g.currentAmount / g.targetAmount) * 1000) / 10);
      const rem = roundMoney(Math.max(0, g.targetAmount - g.currentAmount));

      const card = grid.createDiv({ cls: "nf-saving-card" });
      card.style.setProperty("--nf-sav-color", g.color);

      const head = card.createDiv({ cls: "nf-saving-head" });
      const titleWrap = head.createDiv({ cls: "nf-saving-title-wrap" });
      const ic = titleWrap.createSpan({ cls: "nf-saving-ic" });
      renderFinanceIcon(ic, g.icon, "piggy-bank");
      titleWrap.createSpan({ cls: "nf-saving-name", text: g.name });
      if (g.completed || pct >= 100) {
        titleWrap.createSpan({ cls: "nf-status-badge is-safe", text: "已达成" });
      }

      const editBtn = head.createEl("button", { cls: "nf-icon-btn", attr: { "aria-label": "编辑" } });
      editBtn.type = "button";
      setIcon(editBtn, "pencil");
      editBtn.addEventListener("click", () => new SavingsGoalModal(this.app, this.service, g).open());

      const amtLine = card.createDiv({ cls: "nf-saving-amts" });
      amtLine.createSpan({
        cls: "nf-saving-cur",
        text: formatMoney(g.currentAmount, g.currency)
      });
      amtLine.createSpan({
        cls: "nf-saving-target",
        text: ` / ${formatMoney(g.targetAmount, g.currency)} (${pct}%)`
      });

      const track = card.createDiv({ cls: "nf-progress-track" });
      const fill = track.createDiv({ cls: "nf-progress-fill is-custom" });
      fill.style.width = `${Math.min(100, pct)}%`;

      const meta = card.createDiv({ cls: "nf-saving-meta" });
      if (rem > 0 && g.targetDate) {
        const days = daysUntilDate(g.targetDate);
        if (days > 0) {
          const perDay = roundMoney(rem / days);
          meta.setText(
            `距离 ${g.targetDate} 还剩 ${days} 天 · 每日需存 ${formatMoney(perDay, g.currency)}`
          );
        } else {
          meta.setText(`目标日 ${g.targetDate} 已到 · 还差 ${formatMoney(rem, g.currency)}`);
        }
      } else if (rem > 0) {
        meta.setText(`还差 ${formatMoney(rem, g.currency)}`);
      } else {
        meta.setText("恭喜达成攒钱目标！");
      }

      const btns = card.createDiv({ cls: "nf-saving-actions" });
      const depBtn = btns.createEl("button", { cls: "nf-btn nf-btn-primary nf-btn-sm", text: "+ 存入" });
      depBtn.type = "button";
      depBtn.addEventListener("click", () => new SavingsDepositModal(this.app, this.service, g, false).open());

      const wdrBtn = btns.createEl("button", { cls: "nf-btn nf-btn-sm", text: "取出" });
      wdrBtn.type = "button";
      wdrBtn.addEventListener("click", () => new SavingsDepositModal(this.app, this.service, g, true).open());

      if (g.deposits.length > 0) {
        const log = card.createDiv({ cls: "nf-saving-log" });
        for (const d of g.deposits.slice(0, 3)) {
          const lr = log.createDiv({ cls: "nf-saving-log-row" });
          lr.createSpan({ text: `${d.date} · ${d.note}` });
          lr.createSpan({
            cls: d.amount >= 0 ? "is-income" : "is-expense",
            text: formatMoney(d.amount, g.currency, true)
          });
        }
      }
    }
  }

  // --- Tab 5: Analytics, Annual Report, Net Worth Curve & Recurring Bills ---

  private renderAnalyticsTab(parent: HTMLElement): void {
    // Mode switcher bar: Monthly vs Annual
    const modeBar = parent.createDiv({ cls: "nf-section-bar" });
    const modeSeg = modeBar.createDiv({ cls: "nf-analytics-mode-seg" });
    for (const [id, label] of [
      ["month", "月度统计"],
      ["year", "年度总结"]
    ] as const) {
      const btn = modeSeg.createEl("button", {
        cls: `nf-mode-btn ${this.analyticsMode === id ? "is-active" : ""}`,
        text: label
      });
      btn.type = "button";
      btn.addEventListener("click", () => {
        if (this.analyticsMode === id) return;
        this.analyticsMode = id;
        this.render();
      });
    }

    if (this.analyticsMode === "year") {
      const yearNav = modeBar.createDiv({ cls: "nf-month-nav" });
      const prevY = yearNav.createEl("button", { cls: "nf-icon-btn", attr: { "aria-label": "上一年" } });
      prevY.type = "button";
      setIcon(prevY, "chevron-left");
      prevY.addEventListener("click", () => {
        this.selectedYear -= 1;
        this.render();
      });
      yearNav.createSpan({ cls: "nf-month-label", text: `${this.selectedYear}年` });
      const nextY = yearNav.createEl("button", { cls: "nf-icon-btn", attr: { "aria-label": "下一年" } });
      nextY.type = "button";
      setIcon(nextY, "chevron-right");
      nextY.addEventListener("click", () => {
        this.selectedYear += 1;
        this.render();
      });

      this.renderAnnualReportSection(parent);
    } else {
      this.renderMonthlyAnalyticsSection(parent);
    }

    // Net Worth 12-Month Growth Curve (shown in both modes)
    const nwHistory = this.service.getNetWorthHistory(12, this.selectedMonth);
    const cur = this.service.getPrefs().baseCurrency;
    const nwCard = parent.createDiv({ cls: "nf-panel-card" });
    const nwHead = nwCard.createDiv({ cls: "nf-panel-head" });
    nwHead.createDiv({ cls: "nf-panel-title", text: `近 12 个月净资产走势 (${cur})` });
    const latestNw = nwHistory[nwHistory.length - 1]?.netWorth ?? 0;
    const firstNw = nwHistory[0]?.netWorth ?? 0;
    const deltaNw = roundMoney(latestNw - firstNw);
    nwHead.createSpan({
      cls: `nf-status-badge ${deltaNw >= 0 ? "is-safe" : "is-over"}`,
      text: `12个月变化 ${formatMoney(deltaNw, cur, true)}`
    });
    this.renderNetWorthLineSvg(nwCard, nwHistory, cur);

    // Recurring Fixed Bills Manager
    const recCard = parent.createDiv({ cls: "nf-panel-card" });
    const recHead = recCard.createDiv({ cls: "nf-panel-head" });
    recHead.createDiv({ cls: "nf-panel-title", text: "周期固定账单与订阅提醒" });
    const addRecBtn = recHead.createEl("button", { cls: "nf-btn nf-btn-sm nf-btn-primary", text: "+ 添加周期账单" });
    addRecBtn.type = "button";
    addRecBtn.addEventListener("click", () => new RecurringBillModal(this.app, this.service).open());

    const bills = this.service.getRecurringBills();
    if (bills.length === 0) {
      recCard.createDiv({
        cls: "nf-empty-sub",
        text: "可添加房租、月薪、会员订阅、VPN 等固定账单，到期自动提醒并支持一键入账。"
      });
    } else {
      const recList = recCard.createDiv({ cls: "nf-rec-list" });
      const freqMap = { monthly: "每月", weekly: "每周", yearly: "每年" };
      for (const bill of bills) {
        const row = recList.createDiv({ cls: "nf-rec-row" });
        const left = row.createDiv({ cls: "nf-rec-left" });
        left.createDiv({ cls: "nf-rec-name", text: bill.name });
        left.createDiv({
          cls: "nf-rec-meta",
          text: `${freqMap[bill.frequency]} · 下次到期 ${bill.nextDueDate} · ${this.service.getAccountById(bill.accountId)?.name ?? ""}`
        });

        const right = row.createDiv({ cls: "nf-rec-right" });
        right.createSpan({
          cls: `nf-tx-amt is-${bill.type}`,
          text: formatMoney(bill.type === "expense" ? -bill.amount : bill.amount, bill.currency, true)
        });
        const recNow = right.createEl("button", { cls: "nf-btn nf-btn-sm", text: "立即入账" });
        recNow.type = "button";
        recNow.addEventListener("click", async () => {
          await this.service.recordRecurringBillNow(bill.id);
          new Notice(`已入账：${bill.name}`);
        });
        const editBtn = right.createEl("button", { cls: "nf-icon-btn", attr: { "aria-label": "编辑" } });
        editBtn.type = "button";
        setIcon(editBtn, "pencil");
        editBtn.addEventListener("click", () => new RecurringBillModal(this.app, this.service, bill).open());
      }
    }
  }

  private renderMonthlyAnalyticsSection(parent: HTMLElement): void {
    const summary = this.service.getMonthSummary(this.selectedMonth);
    const trend = this.service.getMonthlyTrend(6, this.selectedMonth);
    const cur = summary.baseCurrency;

    const topGrid = parent.createDiv({ cls: "nf-analytics-grid" });

    // Card 1: Expense Breakdown Donut Chart
    const donutCard = topGrid.createDiv({ cls: "nf-panel-card" });
    donutCard.createDiv({
      cls: "nf-panel-title",
      text: `${formatMonthLabel(this.selectedMonth)} 支出分类占比`
    });
    if (summary.expenseByCategory.length === 0) {
      donutCard.createDiv({ cls: "nf-empty-sub", text: "本月暂无支出数据" });
    } else {
      const donutLayout = donutCard.createDiv({ cls: "nf-donut-layout" });
      this.renderDonutSvg(donutLayout, summary.expenseByCategory, formatMoney(summary.expense, cur));

      const legend = donutLayout.createDiv({ cls: "nf-donut-legend" });
      for (const item of summary.expenseByCategory.slice(0, 8)) {
        const row = legend.createDiv({ cls: "nf-legend-row" });
        const dot = row.createSpan({ cls: "nf-legend-dot" });
        dot.style.backgroundColor = item.color;
        row.createSpan({ cls: "nf-legend-name", text: `${item.name} (${item.count}笔)` });
        row.createSpan({ cls: "nf-legend-pct", text: `${item.percent}%` });
        row.createSpan({ cls: "nf-legend-val", text: formatMoney(item.amount, cur) });
      }
    }

    // Card 2: 6-Month Income vs Expense Trend
    const trendCard = topGrid.createDiv({ cls: "nf-panel-card" });
    const trendHead = trendCard.createDiv({ cls: "nf-panel-head" });
    trendHead.createDiv({ cls: "nf-panel-title", text: "近 6 个月收支趋势" });
    const trendLegend = trendHead.createDiv({ cls: "nf-trend-legend" });
    trendLegend.createSpan({ cls: "nf-tl-item is-income", text: "收入" });
    trendLegend.createSpan({ cls: "nf-tl-item is-expense", text: "支出" });

    const maxVal = Math.max(1, ...trend.map((p) => Math.max(p.expense, p.income)));
    const chart = trendCard.createDiv({ cls: "nf-trend-chart" });
    for (const p of trend) {
      const col = chart.createDiv({
        cls: `nf-trend-col ${p.monthKey === this.selectedMonth ? "is-current" : ""}`
      });
      const bars = col.createDiv({ cls: "nf-trend-bars" });
      const incBar = bars.createDiv({ cls: "nf-trend-bar is-income" });
      incBar.style.height = `${Math.max(4, Math.round((p.income / maxVal) * 100))}%`;
      incBar.setAttribute("title", `${p.label} 收入 ${formatMoney(p.income, cur)}`);

      const expBar = bars.createDiv({ cls: "nf-trend-bar is-expense" });
      expBar.style.height = `${Math.max(4, Math.round((p.expense / maxVal) * 100))}%`;
      expBar.setAttribute("title", `${p.label} 支出 ${formatMoney(p.expense, cur)}`);

      col.createDiv({ cls: "nf-trend-label", text: p.label });
      col.addEventListener("click", () => {
        this.selectedMonth = p.monthKey;
        this.render();
      });
    }
  }

  private renderAnnualReportSection(parent: HTMLElement): void {
    const annual = this.service.getYearSummary(this.selectedYear);
    const cur = annual.baseCurrency;

    const kpis = parent.createDiv({ cls: "nf-kpi-grid" });
    this.createKpiCard(kpis, `${annual.year}年总支出`, formatMoney(annual.totalExpense, cur), `共 ${annual.txCount} 笔账单`, "expense");
    this.createKpiCard(kpis, `${annual.year}年总收入`, formatMoney(annual.totalIncome, cur), "全年度累计", "income");
    this.createKpiCard(
      kpis,
      "年度净结余",
      formatMoney(annual.netBalance, cur, true),
      annual.netBalance >= 0 ? "年度盈余" : "年度超支",
      annual.netBalance >= 0 ? "positive" : "expense"
    );
    this.createKpiCard(kpis, "年度储蓄率", `${annual.savingsRate}%`, "（收入 - 支出）/ 收入", "accent");

    const grid = parent.createDiv({ cls: "nf-analytics-grid" });

    // 12-Month bar chart
    const barCard = grid.createDiv({ cls: "nf-panel-card" });
    const head = barCard.createDiv({ cls: "nf-panel-head" });
    head.createDiv({ cls: "nf-panel-title", text: `${annual.year}年 12 个月收支对比` });
    const leg = head.createDiv({ cls: "nf-trend-legend" });
    leg.createSpan({ cls: "nf-tl-item is-income", text: "收入" });
    leg.createSpan({ cls: "nf-tl-item is-expense", text: "支出" });

    const maxVal = Math.max(1, ...annual.months.map((m) => Math.max(m.expense, m.income)));
    const chart = barCard.createDiv({ cls: "nf-trend-chart nf-trend-12" });
    for (const p of annual.months) {
      const col = chart.createDiv({ cls: "nf-trend-col" });
      const bars = col.createDiv({ cls: "nf-trend-bars" });
      const incBar = bars.createDiv({ cls: "nf-trend-bar is-income" });
      incBar.style.height = `${Math.max(3, Math.round((p.income / maxVal) * 100))}%`;
      incBar.setAttribute("title", `${p.label} 收入 ${formatMoney(p.income, cur)}`);

      const expBar = bars.createDiv({ cls: "nf-trend-bar is-expense" });
      expBar.style.height = `${Math.max(3, Math.round((p.expense / maxVal) * 100))}%`;
      expBar.setAttribute("title", `${p.label} 支出 ${formatMoney(p.expense, cur)}`);

      col.createDiv({ cls: "nf-trend-label", text: p.label.replace("月", "") });
      col.addEventListener("click", () => {
        this.selectedMonth = p.monthKey;
        this.analyticsMode = "month";
        this.render();
      });
    }

    // Annual Top Expense Categories
    const topCard = grid.createDiv({ cls: "nf-panel-card" });
    topCard.createDiv({ cls: "nf-panel-title", text: `${annual.year}年支出分类 Top 排行` });
    if (annual.topExpenseCategories.length === 0) {
      topCard.createDiv({ cls: "nf-empty-sub", text: `${annual.year}年暂无支出记录` });
    } else {
      const list = topCard.createDiv({ cls: "nf-annual-cat-list" });
      for (const item of annual.topExpenseCategories.slice(0, 6)) {
        const row = list.createDiv({ cls: "nf-annual-cat-row" });
        const topLine = row.createDiv({ cls: "nf-legend-row" });
        const dot = topLine.createSpan({ cls: "nf-legend-dot" });
        dot.style.backgroundColor = item.color;
        topLine.createSpan({ cls: "nf-legend-name", text: `${item.name} (${item.count}笔)` });
        topLine.createSpan({ cls: "nf-legend-pct", text: `${item.percent}%` });
        topLine.createSpan({ cls: "nf-legend-val", text: formatMoney(item.amount, cur) });

        const track = row.createDiv({ cls: "nf-mini-progress" });
        const fill = track.createDiv({ cls: "nf-mini-progress-fill" });
        fill.style.width = `${Math.min(100, item.percent)}%`;
        fill.style.backgroundColor = item.color;
      }
    }
  }

  private renderNetWorthLineSvg(
    parent: HTMLElement,
    points: NetWorthHistoryPoint[],
    currency: string
  ): void {
    if (points.length === 0) return;
    const NS = "http://www.w3.org/2000/svg";
    const W = 640;
    const H = 160;
    const padX = 28;
    const padTop = 18;
    const padBottom = 26;
    const plotW = W - padX * 2;
    const plotH = H - padTop - padBottom;

    const vals = points.map((p) => p.netWorth);
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    const span = maxV - minV || 1;

    const coords = points.map((p, idx) => {
      const x = padX + (idx / Math.max(1, points.length - 1)) * plotW;
      const y = padTop + plotH - ((p.netWorth - minV) / span) * plotH;
      return { x, y, p };
    });

    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.classList.add("nf-line-svg");

    // Area fill
    const areaD =
      `M ${coords[0]!.x} ${padTop + plotH} ` +
      coords.map((c) => `L ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(" ") +
      ` L ${coords[coords.length - 1]!.x} ${padTop + plotH} Z`;
    const area = document.createElementNS(NS, "path");
    area.setAttribute("d", areaD);
    area.setAttribute("fill", "rgba(99, 102, 241, 0.14)");
    svg.appendChild(area);

    // Line path
    const lineD = coords
      .map((c, idx) => `${idx === 0 ? "M" : "L"} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
      .join(" ");
    const line = document.createElementNS(NS, "path");
    line.setAttribute("d", lineD);
    line.setAttribute("fill", "none");
    line.setAttribute("stroke", "#6366f1");
    line.setAttribute("stroke-width", "2.5");
    line.setAttribute("stroke-linecap", "round");
    line.setAttribute("stroke-linejoin", "round");
    svg.appendChild(line);

    // Points & month labels
    for (const c of coords) {
      const dot = document.createElementNS(NS, "circle");
      dot.setAttribute("cx", c.x.toFixed(1));
      dot.setAttribute("cy", c.y.toFixed(1));
      dot.setAttribute("r", "3.5");
      dot.setAttribute("fill", "#6366f1");
      const title = document.createElementNS(NS, "title");
      title.textContent = `${c.p.monthKey} 净资产 ${formatMoney(c.p.netWorth, currency)}`;
      dot.appendChild(title);
      svg.appendChild(dot);

      const lbl = document.createElementNS(NS, "text");
      lbl.setAttribute("x", c.x.toFixed(1));
      lbl.setAttribute("y", String(H - 6));
      lbl.setAttribute("text-anchor", "middle");
      lbl.setAttribute("font-size", "10");
      lbl.setAttribute("fill", "var(--text-muted)");
      lbl.textContent = c.p.label;
      svg.appendChild(lbl);
    }

    parent.appendChild(svg);
  }

  private renderDonutSvg(
    parent: HTMLElement,
    items: Array<{ color: string; percent: number; name: string }>,
    centerText: string
  ): void {
    const NS = "http://www.w3.org/2000/svg";
    const wrap = parent.createDiv({ cls: "nf-donut-wrap" });
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 120 120");
    svg.classList.add("nf-donut-svg");

    const r = 46;
    const circ = 2 * Math.PI * r;
    let offset = 0;

    for (const item of items) {
      const len = (item.percent / 100) * circ;
      if (len <= 0) continue;
      const circle = document.createElementNS(NS, "circle");
      circle.setAttribute("cx", "60");
      circle.setAttribute("cy", "60");
      circle.setAttribute("r", String(r));
      circle.setAttribute("fill", "none");
      circle.setAttribute("stroke", item.color);
      circle.setAttribute("stroke-width", "14");
      circle.setAttribute("stroke-dasharray", `${Math.max(1, len - 1)} ${circ}`);
      circle.setAttribute("stroke-dashoffset", String(-offset));
      circle.setAttribute("transform", "rotate(-90 60 60)");
      svg.appendChild(circle);
      offset += len;
    }

    wrap.appendChild(svg);
    const center = wrap.createDiv({ cls: "nf-donut-center" });
    center.createDiv({ cls: "nf-donut-center-lbl", text: "总支出" });
    center.createDiv({ cls: "nf-donut-center-val", text: centerText });
  }

  private createKpiCard(
    parent: HTMLElement,
    label: string,
    value: string,
    sub: string,
    tone: "expense" | "income" | "positive" | "accent"
  ): HTMLElement {
    const card = parent.createDiv({ cls: "nf-kpi-card" });
    card.createDiv({ cls: "nf-kpi-label", text: label });
    card.createDiv({ cls: `nf-kpi-value is-${tone}`, text: value });
    card.createDiv({ cls: "nf-kpi-sub", text: sub });
    return card;
  }

  private formatDayHeader(dateStr: string, today: string): string {
    if (dateStr === today) return `今天 · ${dateStr}`;
    const [y, m, d] = dateStr.split("-").map(Number);
    const dt = new Date(y || 2026, (m || 1) - 1, d || 1);
    const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
    return `${m}月${d}日 · ${weekdays[dt.getDay()] ?? ""}`;
  }

  private async exportCurrentMonthCsv(): Promise<void> {
    const csv = this.service.exportTransactionsToCsv(this.selectedMonth);
    const folder = "Nexus/Finance";
    const filePath = `${folder}/账单-${this.selectedMonth}.csv`;
    try {
      if (!(await this.app.vault.adapter.exists(folder))) {
        await this.app.vault.adapter.mkdir(folder);
      }
      await this.app.vault.adapter.write(filePath, csv);
      new Notice(`已导出至 ${filePath}`);
    } catch {
      new Notice("导出 CSV 失败，请检查 Vault 写入权限");
    }
  }
}
