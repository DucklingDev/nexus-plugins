import { ItemView, Notice, Platform, type WorkspaceLeaf, setIcon } from "obsidian";
import type { AssetsService } from "../core/assets-service";
import {
  ASSET_CATEGORIES,
  type AssetSortKey,
  type AssetStatus,
  computeAssetMetrics,
  formatMoney,
  getCategoryMeta
} from "../models/asset";
import { AssetEditModal, PhotoLightboxModal, RetireAssetModal, openLinkedNote } from "./asset-modal";

export const VIEW_TYPE_NEXUS_ASSETS = "nexus-assets-view";

export class NexusAssetsView extends ItemView {
  private statusFilter: AssetStatus | "all" = "active";
  private categoryFilter = "";
  private sortKey: AssetSortKey = "cost_desc";
  private searchQuery = "";
  private unsub: (() => void) | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly service: AssetsService
  ) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_NEXUS_ASSETS;
  }

  getDisplayText(): string {
    return "Nexus 长期主义";
  }

  getIcon(): string {
    return "package";
  }

  async onOpen(): Promise<void> {
    this.contentEl.addClass("na-root");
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

  openAddModal(): void {
    new AssetEditModal(this.app, this.service).open();
  }

  render(): void {
    const root = this.contentEl;
    root.empty();

    const scroll = root.createDiv({ cls: "na-scroll" });
    const container = scroll.createDiv({ cls: "na-container" });

    // 1. Header
    const header = container.createDiv({ cls: "na-header" });
    const left = header.createDiv({ cls: "na-title-row" });
    left.createEl("h1", { cls: "na-title", text: "长期主义 · 物品资产" });
    const status = this.service.getSyncStatus();
    left.createSpan({
      cls: `na-sync-pill is-${status}`,
      text: status === "synced" ? "已同步" : status === "connecting" ? "同步中" : "本地"
    });

    const addBtn = header.createEl("button", { cls: "na-btn na-btn-primary" });
    addBtn.type = "button";
    const ic = addBtn.createSpan({ cls: "na-btn-ic" });
    setIcon(ic, "plus");
    addBtn.createSpan({ text: "添加物品" });
    addBtn.addEventListener("click", () => this.openAddModal());

    // 2. Portfolio Hero KPIs
    const summary = this.service.getPortfolioSummary();
    const cur = summary.baseCurrency;
    const kpiGrid = container.createDiv({ cls: "na-kpi-grid" });

    this.createKpi(
      kpiGrid,
      "在役物品总值",
      formatMoney(summary.totalActiveValue, cur),
      `在役 ${summary.activeCount} 件 · 已退役 ${summary.retiredCount} 件`,
      "accent"
    );
    this.createKpi(
      kpiGrid,
      "每日总摊销成本",
      `${formatMoney(summary.totalDailyAmortization, cur)} / 天`,
      "所有在役物品日均折旧合计",
      "amber"
    );
    this.createKpi(
      kpiGrid,
      "最超值好物",
      summary.bestValueItem ? summary.bestValueItem.item.name : "—",
      summary.bestValueItem
        ? `日均仅 ${formatMoney(summary.bestValueItem.costPerDayBase, cur)} / 天`
        : "持有满 7 天自动评选",
      "green"
    );
    this.createKpi(
      kpiGrid,
      "退役二手回血",
      formatMoney(summary.totalResaleRecovered, cur),
      summary.retiredCount > 0 ? `来自 ${summary.retiredCount} 件已退役物品` : "好物卖出也能回血",
      "neutral"
    );

    // 3. Status Tabs + Filter / Sort Bar
    const controls = container.createDiv({ cls: "na-controls" });
    const seg = controls.createDiv({ cls: "na-status-seg" });
    for (const [id, label] of [
      ["active", `在役 (${summary.activeCount})`],
      ["retired", `已退役 (${summary.retiredCount})`],
      ["all", `全部 (${summary.activeCount + summary.retiredCount})`]
    ] as const) {
      const btn = seg.createEl("button", {
        cls: `na-seg-btn ${this.statusFilter === id ? "is-active" : ""}`,
        text: label
      });
      btn.type = "button";
      btn.addEventListener("click", () => {
        this.statusFilter = id;
        this.render();
      });
    }

    const filterRight = controls.createDiv({ cls: "na-filter-right" });
    const searchInp = filterRight.createEl("input", {
      cls: "na-search-input",
      type: "search",
      attr: { placeholder: "搜索物品名、品牌、备注..." }
    });
    searchInp.value = this.searchQuery;
    searchInp.addEventListener("input", () => {
      this.searchQuery = searchInp.value;
      this.renderGridOnly(gridHost);
    });

    const catSel = filterRight.createEl("select", { cls: "na-filter-select" });
    catSel.createEl("option", { value: "", text: "全部分类" });
    for (const c of ASSET_CATEGORIES) {
      const opt = catSel.createEl("option", { value: c.name, text: c.name });
      if (c.name === this.categoryFilter) opt.selected = true;
    }
    catSel.addEventListener("change", () => {
      this.categoryFilter = catSel.value;
      this.renderGridOnly(gridHost);
    });

    const sortSel = filterRight.createEl("select", { cls: "na-filter-select" });
    for (const [k, label] of [
      ["cost_desc", "均价从高到低"],
      ["cost_asc", "均价从低到高（最省）"],
      ["price_desc", "总价从高到低"],
      ["days_desc", "持有时间最长"],
      ["recent", "最近购买"]
    ] as const) {
      const opt = sortSel.createEl("option", { value: k, text: label });
      if (k === this.sortKey) opt.selected = true;
    }
    sortSel.addEventListener("change", () => {
      this.sortKey = sortSel.value as AssetSortKey;
      this.renderGridOnly(gridHost);
    });

    const gridHost = container.createDiv({ cls: "na-grid-host" });
    this.renderGridOnly(gridHost);
  }

  private renderGridOnly(host: HTMLElement): void {
    host.empty();
    const items = this.service.getItems({
      status: this.statusFilter,
      category: this.categoryFilter || undefined,
      query: this.searchQuery,
      sort: this.sortKey
    });

    if (items.length === 0) {
      const empty = host.createDiv({ cls: "na-empty-card" });
      empty.createDiv({ cls: "na-empty-title", text: "还没有记录长期使用的物品" });
      empty.createDiv({
        cls: "na-empty-sub",
        text: "添加你买的好物（配上一张照片），自动计算日均/次均成本，越用越值！"
      });
      return;
    }

    const grid = host.createDiv({ cls: "na-cards-grid" });
    for (const item of items) {
      const m = computeAssetMetrics(item);
      const catMeta = getCategoryMeta(item.category);
      const card = grid.createDiv({
        cls: `na-item-card ${item.status === "retired" ? "is-retired" : ""}`
      });

      // Photo Banner
      const media = card.createDiv({ cls: "na-card-media" });
      const photoSrc = item.photoPath
        ? this.app.vault.adapter.getResourcePath(item.photoPath)
        : item.photoThumb || "";

      if (photoSrc) {
        const img = media.createEl("img", {
          cls: "na-card-photo",
          attr: { src: photoSrc, alt: item.name }
        });
        img.addEventListener("error", () => {
          if (item.photoThumb && img.src !== item.photoThumb) {
            img.src = item.photoThumb;
          }
        });
        img.addEventListener("click", (e) => {
          e.stopPropagation();
          new PhotoLightboxModal(this.app, item.name, img.src).open();
        });
      } else {
        const placeholder = media.createDiv({ cls: "na-card-photo-placeholder" });
        placeholder.style.setProperty("--na-cat-color", catMeta.color);
        const phIc = placeholder.createSpan({ cls: "na-ph-ic" });
        setIcon(phIc, catMeta.icon);
      }

      // Top-left category pill & Top-right status/warranty pill
      const catBadge = media.createSpan({ cls: "na-media-badge is-left", text: item.category });
      catBadge.style.setProperty("--na-cat-color", catMeta.color);

      if (item.status === "retired") {
        media.createSpan({ cls: "na-media-badge is-right is-retired", text: "已退役" });
      } else if (m.warrantyDaysLeft !== null && m.warrantyDaysLeft >= 0 && m.warrantyDaysLeft <= 30) {
        media.createSpan({
          cls: "na-media-badge is-right is-warn",
          text: `保修剩 ${m.warrantyDaysLeft} 天`
        });
      }

      // Card Body
      const body = card.createDiv({ cls: "na-card-body" });
      body.addEventListener("click", () => new AssetEditModal(this.app, this.service, item).open());

      const titleRow = body.createDiv({ cls: "na-card-title-row" });
      titleRow.createDiv({ cls: "na-card-name", text: item.name });
      if (item.brand) {
        titleRow.createSpan({ cls: "na-card-brand", text: item.brand });
      }

      // Primary Hero Metric: Cost per day / Cost per use
      const heroRow = body.createDiv({ cls: "na-cost-hero" });
      const costMain = heroRow.createDiv({ cls: "na-cost-main" });
      costMain.createSpan({
        cls: "na-cost-val",
        text: formatMoney(m.primaryCost, item.currency)
      });
      costMain.createSpan({ cls: "na-cost-unit", text: ` ${m.primaryUnitLabel}` });

      const durBadge = heroRow.createSpan({
        cls: "na-dur-pill",
        text:
          item.pricingMode === "per_use"
            ? `已用 ${item.useCount} 次 · ${m.durationLabel}`
            : `已使用 ${m.daysUsed} 天`
      });
      durBadge.setAttribute("title", `购入日期：${item.purchaseDate}`);

      // Secondary Price Row
      const subRow = body.createDiv({ cls: "na-card-sub-row" });
      const totalStr =
        m.extraTotal > 0
          ? `总投入 ${formatMoney(m.totalSpent, item.currency)} (含附加 ${formatMoney(m.extraTotal, item.currency)})`
          : `购入价 ${formatMoney(item.price, item.currency)}`;
      subRow.createSpan({ text: totalStr });
      if (item.status === "retired" && item.resalePrice && item.resalePrice > 0) {
        subRow.createSpan({
          cls: "na-resale-tag",
          text: `回血 ${formatMoney(item.resalePrice, item.currency)}`
        });
      } else {
        subRow.createSpan({ text: `${item.purchaseDate} 购入` });
      }

      // Optional Longevity Progress Bar
      if (m.longevityPercent !== null) {
        const progWrap = body.createDiv({ cls: "na-longevity-wrap" });
        const pTop = progWrap.createDiv({ cls: "na-longevity-top" });
        pTop.createSpan({
          text:
            m.longevityPercent >= 100
              ? `已超额服役 (${m.longevityPercent}%)`
              : `回本进度 ${m.longevityPercent}%`
        });
        pTop.createSpan({ text: m.durationLabel });
        const track = progWrap.createDiv({ cls: "na-progress-track" });
        const fill = track.createDiv({
          cls: `na-progress-fill ${m.longevityPercent >= 100 ? "is-done" : ""}`
        });
        fill.style.width = `${Math.min(100, m.longevityPercent)}%`;
      }

      if (item.note) {
        body.createDiv({ cls: "na-card-note", text: item.note });
      }

      // Footer Quick Actions
      const footer = card.createDiv({ cls: "na-card-footer" });
      if (item.pricingMode === "per_use" && item.status === "active") {
        const useBtn = footer.createEl("button", { cls: "na-btn na-btn-sm na-btn-primary", text: "+1 使用" });
        useBtn.type = "button";
        useBtn.addEventListener("click", async (e) => {
          e.stopPropagation();
          await this.service.incrementUseCount(item.id, 1);
          new Notice(`「${item.name}」使用次数 +1`);
        });
      }

      if (item.linkedNotePath) {
        const noteBtn = footer.createEl("button", { cls: "na-btn na-btn-sm", text: "📄 笔记" });
        noteBtn.type = "button";
        noteBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          openLinkedNote(this.app, item.linkedNotePath!);
        });
      }

      const rightFoot = footer.createDiv({ cls: "na-footer-right" });
      if (item.status === "active") {
        const retireBtn = rightFoot.createEl("button", { cls: "na-btn na-btn-sm", text: "退役/卖出" });
        retireBtn.type = "button";
        retireBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          new RetireAssetModal(this.app, this.service, item).open();
        });
      }
      const editBtn = rightFoot.createEl("button", { cls: "na-btn na-btn-sm", text: "编辑" });
      editBtn.type = "button";
      editBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        new AssetEditModal(this.app, this.service, item).open();
      });
    }
  }

  private createKpi(
    parent: HTMLElement,
    label: string,
    value: string,
    sub: string,
    tone: "accent" | "amber" | "green" | "neutral"
  ): void {
    const card = parent.createDiv({ cls: "na-kpi-card" });
    card.createDiv({ cls: "na-kpi-label", text: label });
    card.createDiv({ cls: `na-kpi-value is-${tone}`, text: value });
    card.createDiv({ cls: "na-kpi-sub", text: sub });
  }
}
