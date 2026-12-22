import { type App, Modal, Notice, TFile, setIcon } from "obsidian";
import type { FinanceService } from "../core/finance-service";
import { compressReceiptImage } from "../models/icons";
import { renderFinanceIcon, renderIconPicker } from "./icon-picker";
import {
  ACCOUNT_TYPE_META,
  type AccountType,
  type CategoryType,
  DEFAULT_EXCHANGE_RATES,
  type FinanceAccount,
  type FinanceBudget,
  type FinanceCategory,
  type FinanceRecurringBill,
  type FinanceSavingsGoal,
  type FinanceTransaction,
  type RecurringFrequency,
  SUPPORTED_CURRENCIES,
  type TransactionType,
  convertCurrency,
  getCurrencySymbol,
  todayDateKey
} from "../models/finance";

const COLOR_SWATCHES = [
  "#6366f1",
  "#3b82f6",
  "#0ea5e9",
  "#10b981",
  "#22c55e",
  "#f59e0b",
  "#f97316",
  "#ef4444",
  "#ec4899",
  "#8b5cf6"
];

export class TransactionModal extends Modal {
  private type: TransactionType;
  private amountStr: string;
  private accountId: string;
  private toAccountId: string;
  private toAmountStr: string;
  private feeStr: string;
  private categoryId: string;
  private date: string;
  private note: string;
  private tagsStr: string;
  private receiptPath: string;
  private linkedNotePath: string;
  private fetchingRate = false;
  private liveRateHintEl: HTMLElement | null = null;
  private pasteHandler: ((e: ClipboardEvent) => void) | null = null;

  constructor(
    app: App,
    private readonly service: FinanceService,
    private readonly existing?: FinanceTransaction,
    initialType?: TransactionType
  ) {
    super(app);
    const accounts = service.getAccounts();
    this.type = existing?.type ?? initialType ?? "expense";
    this.amountStr = existing ? String(existing.amount) : "";
    this.accountId = existing?.accountId ?? accounts[0]?.id ?? "";
    this.toAccountId =
      existing?.toAccountId ?? accounts.find((a) => a.id !== this.accountId)?.id ?? accounts[0]?.id ?? "";
    this.toAmountStr = existing?.toAmount !== undefined ? String(existing.toAmount) : "";
    this.feeStr = existing?.fee !== undefined ? String(existing.fee) : "";
    const cats = service.getCategories(this.type === "income" ? "income" : "expense");
    this.categoryId = existing?.categoryId ?? cats[0]?.id ?? "";
    this.date = existing?.date ?? todayDateKey();
    this.note = existing?.note ?? "";
    this.tagsStr = existing?.tags?.join(" ") ?? "";
    this.receiptPath = existing?.receiptPath ?? "";
    this.linkedNotePath = existing?.linkedNotePath ?? "";
  }

  onOpen(): void {
    this.modalEl.addClass("nf-modal");
    this.pasteHandler = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            void this.handleReceiptFile(file);
            break;
          }
        }
      }
    };
    this.modalEl.addEventListener("paste", this.pasteHandler);
    this.render();
    this.maybeRefreshRateSilently();
  }

  onClose(): void {
    if (this.pasteHandler) {
      this.modalEl.removeEventListener("paste", this.pasteHandler);
      this.pasteHandler = null;
    }
  }

  private async handleReceiptFile(file: File): Promise<void> {
    try {
      const { bytes, ext } = await compressReceiptImage(file, 1280);
      const folder = "Nexus/Finance/Receipts";
      if (!(await this.app.vault.adapter.exists("Nexus"))) {
        await this.app.vault.adapter.mkdir("Nexus");
      }
      if (!(await this.app.vault.adapter.exists("Nexus/Finance"))) {
        await this.app.vault.adapter.mkdir("Nexus/Finance");
      }
      if (!(await this.app.vault.adapter.exists(folder))) {
        await this.app.vault.adapter.mkdir(folder);
      }
      const path = `${folder}/receipt-${Date.now().toString(36)}.${ext}`;
      await this.app.vault.adapter.writeBinary(path, bytes);
      this.receiptPath = path;
      new Notice(`小票已保存（${Math.max(1, Math.round(bytes.byteLength / 1024))} KB）`);
      this.render();
    } catch {
      new Notice("保存小票图片失败");
    }
  }

  private maybeRefreshRateSilently(): void {
    const accounts = this.service.getAccounts();
    const fromAcc = this.service.getAccountById(this.accountId) ?? accounts[0];
    const toAcc = this.toAccountId ? this.service.getAccountById(this.toAccountId) : undefined;
    const baseCur = this.service.getPrefs().baseCurrency;
    const needsRate =
      (fromAcc && fromAcc.currency !== baseCur) ||
      (this.type === "transfer" && fromAcc && toAcc && fromAcc.currency !== toAcc.currency);
    if (!needsRate || this.fetchingRate) return;

    this.fetchingRate = true;
    this.updateLiveRateHint();
    void this.service.refreshExchangeRates(false).then(({ updated }) => {
      this.fetchingRate = false;
      if (updated) {
        this.render();
      } else {
        this.updateLiveRateHint();
      }
    });
  }

  private updateLiveRateHint(): void {
    if (!this.liveRateHintEl) return;
    const accounts = this.service.getAccounts();
    const fromAcc = this.service.getAccountById(this.accountId) ?? accounts[0];
    const fromCur = fromAcc?.currency ?? this.service.getPrefs().baseCurrency;
    const baseCur = this.service.getPrefs().baseCurrency;
    const rate = this.service.getExchangeRate(fromCur, baseCur);
    const amt = Number(this.amountStr) || 0;
    const converted = amt > 0 ? convertCurrency(amt, fromCur, baseCur, this.service.getPrefs().exchangeRates) : 0;
    const sym = getCurrencySymbol(baseCur);
    const textEl = this.liveRateHintEl.querySelector(".nf-live-rate-text");
    if (textEl) {
      textEl.textContent = this.fetchingRate
        ? `正在获取 ${fromCur} 实时汇率...`
        : amt > 0
          ? `实时汇率 1 ${fromCur} ≈ ${rate} ${baseCur} · 折合 ${sym}${converted.toFixed(2)}`
          : `实时汇率 1 ${fromCur} ≈ ${rate} ${baseCur}`;
    }
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();

    const accounts = this.service.getAccounts();
    const header = contentEl.createDiv({ cls: "nf-modal-header" });
    header.createEl("h3", { text: this.existing ? "编辑账单" : "记一笔" });

    // Type switcher
    const seg = contentEl.createDiv({ cls: "nf-seg-tabs" });
    const types: Array<{ id: TransactionType; label: string }> = [
      { id: "expense", label: "支出" },
      { id: "income", label: "收入" },
      { id: "transfer", label: "转账" }
    ];
    for (const t of types) {
      const btn = seg.createEl("button", {
        cls: `nf-seg-tab ${this.type === t.id ? "is-active" : ""} is-${t.id}`,
        text: t.label
      });
      btn.type = "button";
      btn.addEventListener("click", () => {
        if (this.type === t.id) return;
        this.type = t.id;
        if (t.id !== "transfer") {
          const cats = this.service.getCategories(t.id);
          if (!cats.some((c) => c.id === this.categoryId)) {
            this.categoryId = cats[0]?.id ?? "";
          }
        }
        this.render();
      });
    }

    const fromAcc = this.service.getAccountById(this.accountId) ?? accounts[0];
    const fromCur = fromAcc?.currency ?? this.service.getPrefs().baseCurrency;

    // Big amount input
    const amtBox = contentEl.createDiv({ cls: `nf-amount-box is-${this.type}` });
    amtBox.createSpan({ cls: "nf-amount-sym", text: getCurrencySymbol(fromCur) });
    const amtInput = amtBox.createEl("input", {
      cls: "nf-amount-input",
      type: "number",
      attr: { step: "0.01", min: "0", placeholder: "0.00", inputmode: "decimal" }
    });
    amtInput.value = this.amountStr;
    amtInput.addEventListener("input", () => {
      this.amountStr = amtInput.value;
      this.updateLiveRateHint();
    });

    // Live exchange rate strip when recording in foreign currency
    const baseCur = this.service.getPrefs().baseCurrency;
    this.liveRateHintEl = null;
    if (fromCur !== baseCur) {
      const rateBar = contentEl.createDiv({ cls: "nf-live-rate-bar" });
      rateBar.createSpan({ cls: "nf-live-rate-text" });
      const refreshBtn = rateBar.createEl("button", { cls: "nf-link-btn", text: "刷新实时汇率" });
      refreshBtn.type = "button";
      refreshBtn.addEventListener("click", async () => {
        if (this.fetchingRate) return;
        this.fetchingRate = true;
        this.updateLiveRateHint();
        const res = await this.service.refreshExchangeRates(true);
        this.fetchingRate = false;
        if (res.updated) {
          new Notice("已更新实时汇率");
          this.render();
        } else {
          new Notice("获取实时汇率失败，继续使用当前汇率");
          this.updateLiveRateHint();
        }
      });
      this.liveRateHintEl = rateBar;
      this.updateLiveRateHint();
    }

    // Account row
    const accRow = contentEl.createDiv({ cls: "nf-form-grid" });
    const accField = accRow.createDiv({ cls: "nf-field" });
    accField.createEl("label", { text: this.type === "transfer" ? "转出账户" : "账户" });
    const accSel = accField.createEl("select", { cls: "nf-select" });
    for (const a of accounts) {
      const opt = accSel.createEl("option", {
        value: a.id,
        text: `${a.name} (${a.currency})`
      });
      if (a.id === this.accountId) opt.selected = true;
    }
    accSel.addEventListener("change", () => {
      this.accountId = accSel.value;
      this.render();
      this.maybeRefreshRateSilently();
    });

    if (this.type === "transfer") {
      const toField = accRow.createDiv({ cls: "nf-field" });
      toField.createEl("label", { text: "转入账户" });
      const toSel = toField.createEl("select", { cls: "nf-select" });
      for (const a of accounts) {
        const opt = toSel.createEl("option", {
          value: a.id,
          text: `${a.name} (${a.currency})`
        });
        if (a.id === this.toAccountId) opt.selected = true;
      }
      toSel.addEventListener("change", () => {
        this.toAccountId = toSel.value;
        this.render();
      });

      const toAcc = this.service.getAccountById(this.toAccountId);
      const isCrossCurrency = fromAcc && toAcc && fromAcc.currency !== toAcc.currency;
      const extraRow = contentEl.createDiv({ cls: "nf-form-grid" });
      if (isCrossCurrency && toAcc) {
        const toAmtField = extraRow.createDiv({ cls: "nf-field" });
        const est =
          Number(this.amountStr) > 0
            ? convertCurrency(
                Number(this.amountStr),
                fromAcc.currency,
                toAcc.currency,
                this.service.getPrefs().exchangeRates
              )
            : 0;
        toAmtField.createEl("label", {
          text: `实际到账 (${toAcc.currency}，留空按汇率≈${est})`
        });
        const toAmtInput = toAmtField.createEl("input", {
          cls: "nf-input",
          type: "number",
          attr: { step: "0.01", min: "0", placeholder: est ? String(est) : "按汇率换算" }
        });
        toAmtInput.value = this.toAmountStr;
        toAmtInput.addEventListener("input", () => {
          this.toAmountStr = toAmtInput.value;
        });
      }

      const feeField = extraRow.createDiv({ cls: "nf-field" });
      feeField.createEl("label", { text: `手续费 (${fromCur}，可选)` });
      const feeInput = feeField.createEl("input", {
        cls: "nf-input",
        type: "number",
        attr: { step: "0.01", min: "0", placeholder: "0.00" }
      });
      feeInput.value = this.feeStr;
      feeInput.addEventListener("input", () => {
        this.feeStr = feeInput.value;
      });
    } else {
      // Date in same row
      const dateField = accRow.createDiv({ cls: "nf-field" });
      dateField.createEl("label", { text: "日期" });
      const dateInput = dateField.createEl("input", { cls: "nf-input", type: "date" });
      dateInput.value = this.date;
      dateInput.addEventListener("change", () => {
        this.date = dateInput.value || todayDateKey();
      });
    }

    if (this.type === "transfer") {
      const dateField = contentEl.createDiv({ cls: "nf-field" });
      dateField.createEl("label", { text: "日期" });
      const dateInput = dateField.createEl("input", { cls: "nf-input", type: "date" });
      dateInput.value = this.date;
      dateInput.addEventListener("change", () => {
        this.date = dateInput.value || todayDateKey();
      });
    }

    // Category picker for expense/income
    if (this.type !== "transfer") {
      const catHeader = contentEl.createDiv({ cls: "nf-cat-header" });
      catHeader.createEl("label", { text: "选择分类" });
      const catActions = catHeader.createDiv({ cls: "nf-cat-header-actions" });
      const manageCatBtn = catActions.createEl("button", { cls: "nf-link-btn", text: "管理分类" });
      manageCatBtn.type = "button";
      manageCatBtn.addEventListener("click", () => {
        new CategoryManagerModal(
          this.app,
          this.service,
          this.type as CategoryType,
          () => this.render()
        ).open();
      });
      const addCatBtn = catActions.createEl("button", { cls: "nf-link-btn", text: "+ 新建" });
      addCatBtn.type = "button";
      addCatBtn.addEventListener("click", () => {
        new CategoryEditModal(this.app, this.service, this.type as CategoryType, undefined, (catId) => {
          this.categoryId = catId;
          this.render();
        }).open();
      });

      const catGrid = contentEl.createDiv({ cls: "nf-cat-grid" });
      for (const c of this.service.getCategories(this.type)) {
        const chip = catGrid.createEl("button", {
          cls: `nf-cat-chip ${this.categoryId === c.id ? "is-selected" : ""}`
        });
        chip.type = "button";
        chip.style.setProperty("--nf-cat-color", c.color);
        const iconWrap = chip.createSpan({ cls: "nf-cat-icon" });
        renderFinanceIcon(iconWrap, c.icon, "tag");
        chip.createSpan({ cls: "nf-cat-name", text: c.name });
        chip.addEventListener("click", () => {
          this.categoryId = c.id;
          this.render();
        });
      }
    }

    // Note & Tags
    const metaRow = contentEl.createDiv({ cls: "nf-form-grid" });
    const noteField = metaRow.createDiv({ cls: "nf-field" });
    noteField.createEl("label", { text: "备注" });
    const noteInput = noteField.createEl("input", {
      cls: "nf-input",
      type: "text",
      attr: { placeholder: "例如：午饭、打车、买书..." }
    });
    noteInput.value = this.note;
    noteInput.addEventListener("input", () => {
      this.note = noteInput.value;
    });

    const tagField = metaRow.createDiv({ cls: "nf-field" });
    tagField.createEl("label", { text: "标签（空格分隔）" });
    const tagInput = tagField.createEl("input", {
      cls: "nf-input",
      type: "text",
      attr: { placeholder: "例如：报销 旅游" }
    });
    tagInput.value = this.tagsStr;
    tagInput.addEventListener("input", () => {
      this.tagsStr = tagInput.value;
    });

    // Receipt / Invoice Photo & Linked Obsidian Note
    const attachRow = contentEl.createDiv({ cls: "nf-form-grid" });

    // Receipt uploader
    const receiptField = attachRow.createDiv({ cls: "nf-field" });
    receiptField.createEl("label", { text: "小票 / 发票附图（支持粘贴图片）" });
    const receiptBox = receiptField.createDiv({ cls: "nf-receipt-box" });
    const fileInp = receiptBox.createEl("input", {
      type: "file",
      attr: { accept: "image/*" }
    });
    fileInp.style.display = "none";
    fileInp.addEventListener("change", () => {
      const f = fileInp.files?.[0];
      if (f) void this.handleReceiptFile(f);
    });

    if (this.receiptPath) {
      const thumbWrap = receiptBox.createDiv({ cls: "nf-receipt-thumb-wrap" });
      const img = thumbWrap.createEl("img", {
        cls: "nf-receipt-thumb",
        attr: { src: this.app.vault.adapter.getResourcePath(this.receiptPath), alt: "小票" }
      });
      img.addEventListener("click", () => {
        new ReceiptPreviewModal(this.app, this.receiptPath).open();
      });
      const rBtns = thumbWrap.createDiv({ cls: "nf-receipt-btns" });
      const chgBtn = rBtns.createEl("button", { cls: "nf-btn nf-btn-sm", text: "更换" });
      chgBtn.type = "button";
      chgBtn.addEventListener("click", () => fileInp.click());
      const rmBtn = rBtns.createEl("button", { cls: "nf-btn nf-btn-sm nf-btn-danger", text: "移除" });
      rmBtn.type = "button";
      rmBtn.addEventListener("click", () => {
        this.receiptPath = "";
        this.render();
      });
    } else {
      const pickBtn = receiptBox.createEl("button", { cls: "nf-btn nf-btn-sm", text: "+ 上传小票 / Ctrl+V 粘贴" });
      pickBtn.type = "button";
      pickBtn.addEventListener("click", () => fileInp.click());
    }

    // Linked Obsidian Note picker
    const noteLinkField = attachRow.createDiv({ cls: "nf-field" });
    noteLinkField.createEl("label", { text: "关联 Obsidian 笔记（可选）" });
    const noteLinkWrap = noteLinkField.createDiv({ cls: "nf-note-link-wrap" });
    const listId = `nf-note-datalist-${Date.now()}`;
    const noteLinkInput = noteLinkWrap.createEl("input", {
      cls: "nf-input",
      type: "text",
      attr: { list: listId, placeholder: "输入笔记名搜索..." }
    });
    noteLinkInput.value = this.linkedNotePath;
    noteLinkInput.addEventListener("input", () => {
      this.linkedNotePath = noteLinkInput.value.trim();
    });
    const datalist = noteLinkWrap.createEl("datalist", { attr: { id: listId } });
    for (const f of this.app.vault.getMarkdownFiles().slice(0, 300)) {
      datalist.createEl("option", { attr: { value: f.path } });
    }
    if (this.linkedNotePath) {
      const openBtn = noteLinkWrap.createEl("button", {
        cls: "nf-icon-btn",
        attr: { title: "打开关联笔记", "aria-label": "打开关联笔记" }
      });
      openBtn.type = "button";
      setIcon(openBtn, "external-link");
      openBtn.addEventListener("click", () => {
        const target = this.app.vault.getAbstractFileByPath(this.linkedNotePath);
        if (target instanceof TFile) {
          void this.app.workspace.getLeaf("tab").openFile(target);
          this.close();
        } else {
          new Notice("未找到该笔记文件");
        }
      });
    }

    // Actions
    const actions = contentEl.createDiv({ cls: "nf-modal-actions" });
    if (this.existing) {
      const delBtn = actions.createEl("button", { cls: "nf-btn nf-btn-danger", text: "删除" });
      delBtn.type = "button";
      delBtn.addEventListener("click", async () => {
        await this.service.deleteTransaction(this.existing!.id);
        new Notice("已删除账单");
        this.close();
      });
    }
    const right = actions.createDiv({ cls: "nf-modal-actions-right" });
    const cancelBtn = right.createEl("button", { cls: "nf-btn", text: "取消" });
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", () => this.close());

    const saveBtn = right.createEl("button", { cls: "nf-btn nf-btn-primary", text: "保存" });
    saveBtn.type = "button";
    saveBtn.addEventListener("click", async () => {
      const amt = Number(this.amountStr);
      if (!Number.isFinite(amt) || amt <= 0) {
        new Notice("请输入大于 0 的金额");
        return;
      }
      if (!this.accountId) {
        new Notice("请先选择一个账户");
        return;
      }
      if (this.type === "transfer" && (!this.toAccountId || this.toAccountId === this.accountId)) {
        new Notice("转出与转入账户不能相同");
        return;
      }

      const toAmtNum = this.toAmountStr.trim() ? Number(this.toAmountStr) : undefined;
      const feeNum = this.feeStr.trim() ? Number(this.feeStr) : undefined;
      const tags = this.tagsStr
        .split(/[\s,，]+/)
        .map((t) => t.replace(/^#/, "").trim())
        .filter(Boolean);

      await this.service.saveTransaction({
        id: this.existing?.id,
        type: this.type,
        amount: amt,
        currency: fromCur,
        accountId: this.accountId,
        toAccountId: this.type === "transfer" ? this.toAccountId : undefined,
        toAmount: toAmtNum && toAmtNum > 0 ? toAmtNum : undefined,
        fee: feeNum && feeNum > 0 ? feeNum : undefined,
        categoryId: this.type === "transfer" ? undefined : this.categoryId,
        date: this.date,
        note: this.note,
        tags,
        receiptPath: this.receiptPath || undefined,
        linkedNotePath: this.linkedNotePath || undefined
      });
      new Notice(this.existing ? "已更新账单" : "记账成功");
      this.close();
    });

    window.setTimeout(() => amtInput.focus(), 30);
  }
}

export class CategoryEditModal extends Modal {
  private name: string;
  private icon: string;
  private color: string;

  constructor(
    app: App,
    private readonly service: FinanceService,
    private readonly type: CategoryType,
    private readonly existing?: FinanceCategory,
    private readonly onSaved?: (catId: string) => void
  ) {
    super(app);
    this.name = existing?.name ?? "";
    this.icon = existing?.icon ?? "tag";
    this.color = existing?.color ?? COLOR_SWATCHES[0]!;
  }

  onOpen(): void {
    this.modalEl.addClass("nf-modal");
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", {
      text: this.existing
        ? `编辑${this.type === "expense" ? "支出" : "收入"}分类`
        : `新建${this.type === "expense" ? "支出" : "收入"}分类`
    });

    const field = contentEl.createDiv({ cls: "nf-field" });
    field.createEl("label", { text: "分类名称" });
    const input = field.createEl("input", {
      cls: "nf-input",
      type: "text",
      attr: { placeholder: "例如：宠物、咖啡、数码..." }
    });
    input.value = this.name;
    input.addEventListener("input", () => {
      this.name = input.value;
    });

    const iconField = contentEl.createDiv({ cls: "nf-field" });
    iconField.createEl("label", { text: "选择图标 / 上传自定义图标" });
    renderIconPicker(iconField, this.icon, (next) => {
      this.icon = next;
    });

    const colorWrap = contentEl.createDiv({ cls: "nf-field" });
    colorWrap.createEl("label", { text: "主题色" });
    const swatches = colorWrap.createDiv({ cls: "nf-swatches" });
    for (const c of COLOR_SWATCHES) {
      const sw = swatches.createEl("button", {
        cls: `nf-swatch ${this.color === c ? "is-selected" : ""}`
      });
      sw.type = "button";
      sw.style.backgroundColor = c;
      sw.addEventListener("click", () => {
        this.color = c;
        swatches.querySelectorAll(".nf-swatch").forEach((el) => el.removeClass("is-selected"));
        sw.addClass("is-selected");
      });
    }

    const actions = contentEl.createDiv({ cls: "nf-modal-actions" });
    if (this.existing) {
      const del = actions.createEl("button", { cls: "nf-btn nf-btn-danger", text: "删除分类" });
      del.type = "button";
      del.addEventListener("click", async () => {
        if (this.service.getCategories(this.type).length <= 1) {
          new Notice("至少需要保留一个分类");
          return;
        }
        await this.service.deleteCategory(this.existing!.id);
        new Notice("已删除分类");
        this.onSaved?.("");
        this.close();
      });
    }
    const right = actions.createDiv({ cls: "nf-modal-actions-right" });
    const cancel = right.createEl("button", { cls: "nf-btn", text: "取消" });
    cancel.type = "button";
    cancel.addEventListener("click", () => this.close());
    const save = right.createEl("button", {
      cls: "nf-btn nf-btn-primary",
      text: this.existing ? "保存" : "创建"
    });
    save.type = "button";
    save.addEventListener("click", async () => {
      if (!this.name.trim()) {
        new Notice("请输入分类名称");
        return;
      }
      const saved = await this.service.saveCategory({
        id: this.existing?.id,
        name: this.name.trim(),
        type: this.type,
        icon: this.icon,
        color: this.color
      });
      new Notice(this.existing ? "分类已更新" : "分类已创建");
      this.onSaved?.(saved.id);
      this.close();
    });
    window.setTimeout(() => input.focus(), 30);
  }
}

export class CategoryManagerModal extends Modal {
  private activeType: CategoryType;

  constructor(
    app: App,
    private readonly service: FinanceService,
    initialType: CategoryType = "expense",
    private readonly onChanged?: () => void
  ) {
    super(app);
    this.activeType = initialType;
  }

  onOpen(): void {
    this.modalEl.addClass("nf-modal");
    this.render();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();

    const head = contentEl.createDiv({ cls: "nf-rates-modal-head" });
    head.createEl("h3", { text: "分类管理" });
    const addBtn = head.createEl("button", { cls: "nf-btn nf-btn-sm nf-btn-primary", text: "+ 新建分类" });
    addBtn.type = "button";
    addBtn.addEventListener("click", () => {
      new CategoryEditModal(this.app, this.service, this.activeType, undefined, () => {
        this.render();
        this.onChanged?.();
      }).open();
    });

    const seg = contentEl.createDiv({ cls: "nf-seg-tabs nf-seg-2" });
    for (const [id, label] of [
      ["expense", "支出分类"],
      ["income", "收入分类"]
    ] as const) {
      const btn = seg.createEl("button", {
        cls: `nf-seg-tab ${this.activeType === id ? "is-active" : ""} is-${id}`,
        text: label
      });
      btn.type = "button";
      btn.addEventListener("click", () => {
        this.activeType = id;
        this.render();
      });
    }

    const cats = this.service.getCategories(this.activeType);
    const list = contentEl.createDiv({ cls: "nf-cat-mgr-list" });
    for (const cat of cats) {
      const row = list.createDiv({ cls: "nf-cat-mgr-row" });
      const left = row.createDiv({ cls: "nf-cat-mgr-left" });
      const ic = left.createDiv({ cls: "nf-cat-icon" });
      ic.style.setProperty("--nf-cat-color", cat.color);
      renderFinanceIcon(ic, cat.icon, "tag");
      left.createSpan({ cls: "nf-cat-mgr-name", text: cat.name });

      const right = row.createDiv({ cls: "nf-cat-mgr-actions" });
      const editBtn = right.createEl("button", {
        cls: "nf-icon-btn",
        attr: { "aria-label": "编辑分类", title: "编辑名称/图标/颜色" }
      });
      editBtn.type = "button";
      setIcon(editBtn, "pencil");
      editBtn.addEventListener("click", () => {
        new CategoryEditModal(this.app, this.service, this.activeType, cat, () => {
          this.render();
          this.onChanged?.();
        }).open();
      });

      const delBtn = right.createEl("button", {
        cls: "nf-icon-btn nf-icon-danger",
        attr: { "aria-label": "删除分类", title: "删除分类" }
      });
      delBtn.type = "button";
      setIcon(delBtn, "trash-2");
      delBtn.addEventListener("click", async () => {
        if (cats.length <= 1) {
          new Notice("至少需要保留一个分类");
          return;
        }
        await this.service.deleteCategory(cat.id);
        new Notice(`已删除分类「${cat.name}」`);
        this.render();
        this.onChanged?.();
      });
    }

    const actions = contentEl.createDiv({ cls: "nf-modal-actions" });
    const right = actions.createDiv({ cls: "nf-modal-actions-right" });
    const doneBtn = right.createEl("button", { cls: "nf-btn", text: "完成" });
    doneBtn.type = "button";
    doneBtn.addEventListener("click", () => this.close());
  }
}

export class AccountModal extends Modal {
  private name: string;
  private type: AccountType;
  private currency: string;
  private initialBalance: string;
  private creditLimit: string;
  private icon: string;
  private color: string;
  private includeInNetWorth: boolean;

  constructor(
    app: App,
    private readonly service: FinanceService,
    private readonly existing?: FinanceAccount
  ) {
    super(app);
    this.name = existing?.name ?? "";
    this.type = existing?.type ?? "bank";
    this.currency = existing?.currency ?? service.getPrefs().baseCurrency;
    this.initialBalance = existing ? String(existing.initialBalance) : "0";
    this.creditLimit = existing?.creditLimit ? String(existing.creditLimit) : "";
    this.icon = existing?.icon ?? ACCOUNT_TYPE_META[this.type].icon;
    this.color = existing?.color ?? ACCOUNT_TYPE_META[this.type].defaultColor;
    this.includeInNetWorth = existing?.includeInNetWorth ?? true;
  }

  onOpen(): void {
    this.modalEl.addClass("nf-modal");
    this.render();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: this.existing ? "编辑账户" : "新建账户" });

    const nameField = contentEl.createDiv({ cls: "nf-field" });
    nameField.createEl("label", { text: "账户名称" });
    const nameInput = nameField.createEl("input", {
      cls: "nf-input",
      type: "text",
      attr: { placeholder: "例如：招商储蓄卡、美股账户、港币卡..." }
    });
    nameInput.value = this.name;
    nameInput.addEventListener("input", () => {
      this.name = nameInput.value;
    });

    const row = contentEl.createDiv({ cls: "nf-form-grid" });
    const typeField = row.createDiv({ cls: "nf-field" });
    typeField.createEl("label", { text: "账户类型" });
    const typeSel = typeField.createEl("select", { cls: "nf-select" });
    for (const [k, meta] of Object.entries(ACCOUNT_TYPE_META)) {
      const opt = typeSel.createEl("option", { value: k, text: meta.label });
      if (k === this.type) opt.selected = true;
    }
    typeSel.addEventListener("change", () => {
      this.type = typeSel.value as AccountType;
      this.icon = ACCOUNT_TYPE_META[this.type].icon;
      this.color = ACCOUNT_TYPE_META[this.type].defaultColor;
      this.render();
    });

    const curField = row.createDiv({ cls: "nf-field" });
    curField.createEl("label", { text: "账户币种" });
    const curSel = curField.createEl("select", { cls: "nf-select" });
    for (const c of SUPPORTED_CURRENCIES) {
      const opt = curSel.createEl("option", { value: c.code, text: `${c.code} · ${c.name} (${c.symbol})` });
      if (c.code === this.currency) opt.selected = true;
    }
    curSel.addEventListener("change", () => {
      this.currency = curSel.value;
    });

    const balRow = contentEl.createDiv({ cls: "nf-form-grid" });
    const balField = balRow.createDiv({ cls: "nf-field" });
    balField.createEl("label", {
      text: this.type === "credit" ? "期初余额（欠款请填负数）" : "期初余额"
    });
    const balInput = balField.createEl("input", {
      cls: "nf-input",
      type: "number",
      attr: { step: "0.01", placeholder: "0.00" }
    });
    balInput.value = this.initialBalance;
    balInput.addEventListener("input", () => {
      this.initialBalance = balInput.value;
    });

    if (this.type === "credit") {
      const limField = balRow.createDiv({ cls: "nf-field" });
      limField.createEl("label", { text: "信用额度（可选）" });
      const limInput = limField.createEl("input", {
        cls: "nf-input",
        type: "number",
        attr: { step: "100", min: "0", placeholder: "例如：50000" }
      });
      limInput.value = this.creditLimit;
      limInput.addEventListener("input", () => {
        this.creditLimit = limInput.value;
      });
    }

    // Icon picker
    const iconWrap = contentEl.createDiv({ cls: "nf-field" });
    iconWrap.createEl("label", { text: "账户图标（支持内置图标 / 表情 / 上传银行或品牌 Logo）" });
    renderIconPicker(iconWrap, this.icon, (next) => {
      this.icon = next;
    });

    // Color swatches
    const swWrap = contentEl.createDiv({ cls: "nf-field" });
    swWrap.createEl("label", { text: "主题色" });
    const swatches = swWrap.createDiv({ cls: "nf-swatches" });
    for (const c of COLOR_SWATCHES) {
      const sw = swatches.createEl("button", {
        cls: `nf-swatch ${this.color === c ? "is-selected" : ""}`
      });
      sw.type = "button";
      sw.style.backgroundColor = c;
      sw.addEventListener("click", () => {
        this.color = c;
        swatches.querySelectorAll(".nf-swatch").forEach((el) => el.removeClass("is-selected"));
        sw.addClass("is-selected");
      });
    }

    const checkRow = contentEl.createEl("label", { cls: "nf-check-row" });
    const cb = checkRow.createEl("input", { type: "checkbox" });
    cb.checked = this.includeInNetWorth;
    cb.addEventListener("change", () => {
      this.includeInNetWorth = cb.checked;
    });
    checkRow.createSpan({ text: "计入总资产 / 净资产统计" });

    const actions = contentEl.createDiv({ cls: "nf-modal-actions" });
    if (this.existing) {
      const del = actions.createEl("button", { cls: "nf-btn nf-btn-danger", text: "删除账户" });
      del.type = "button";
      del.addEventListener("click", async () => {
        await this.service.deleteAccount(this.existing!.id);
        new Notice("已删除账户");
        this.close();
      });
    }
    const right = actions.createDiv({ cls: "nf-modal-actions-right" });
    const cancel = right.createEl("button", { cls: "nf-btn", text: "取消" });
    cancel.type = "button";
    cancel.addEventListener("click", () => this.close());
    const save = right.createEl("button", { cls: "nf-btn nf-btn-primary", text: "保存" });
    save.type = "button";
    save.addEventListener("click", async () => {
      if (!this.name.trim()) {
        new Notice("请输入账户名称");
        return;
      }
      await this.service.saveAccount({
        id: this.existing?.id,
        name: this.name.trim(),
        type: this.type,
        currency: this.currency,
        initialBalance: Number(this.initialBalance) || 0,
        creditLimit: this.type === "credit" && Number(this.creditLimit) > 0 ? Number(this.creditLimit) : undefined,
        color: this.color,
        icon: this.icon || ACCOUNT_TYPE_META[this.type].icon,
        includeInNetWorth: this.includeInNetWorth
      });
      new Notice(this.existing ? "已更新账户" : "账户已创建");
      this.close();
    });
  }
}

export class BudgetModal extends Modal {
  private categoryId: string;
  private amountStr: string;
  private currency: string;

  constructor(
    app: App,
    private readonly service: FinanceService,
    private readonly existing?: FinanceBudget
  ) {
    super(app);
    this.categoryId = existing ? (existing.categoryId ?? "__TOTAL__") : "__TOTAL__";
    this.amountStr = existing ? String(existing.amount) : "";
    this.currency = existing?.currency ?? service.getPrefs().baseCurrency;
  }

  onOpen(): void {
    this.modalEl.addClass("nf-modal");
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: this.existing ? "编辑月度预算" : "设置月度预算" });

    const scopeField = contentEl.createDiv({ cls: "nf-field" });
    scopeField.createEl("label", { text: "预算范围" });
    const sel = scopeField.createEl("select", { cls: "nf-select" });
    const totalOpt = sel.createEl("option", { value: "__TOTAL__", text: "月度总预算（所有支出）" });
    if (this.categoryId === "__TOTAL__") totalOpt.selected = true;
    for (const c of this.service.getCategories("expense")) {
      const opt = sel.createEl("option", { value: c.id, text: `分类：${c.name}` });
      if (c.id === this.categoryId) opt.selected = true;
    }
    sel.addEventListener("change", () => {
      this.categoryId = sel.value;
    });

    const row = contentEl.createDiv({ cls: "nf-form-grid" });
    const amtField = row.createDiv({ cls: "nf-field" });
    amtField.createEl("label", { text: "每月预算金额" });
    const amtInput = amtField.createEl("input", {
      cls: "nf-input",
      type: "number",
      attr: { step: "100", min: "1", placeholder: "例如：5000" }
    });
    amtInput.value = this.amountStr;
    amtInput.addEventListener("input", () => {
      this.amountStr = amtInput.value;
    });

    const curField = row.createDiv({ cls: "nf-field" });
    curField.createEl("label", { text: "币种" });
    const curSel = curField.createEl("select", { cls: "nf-select" });
    for (const c of SUPPORTED_CURRENCIES) {
      const opt = curSel.createEl("option", { value: c.code, text: `${c.code} · ${c.name}` });
      if (c.code === this.currency) opt.selected = true;
    }
    curSel.addEventListener("change", () => {
      this.currency = curSel.value;
    });

    const actions = contentEl.createDiv({ cls: "nf-modal-actions" });
    if (this.existing) {
      const del = actions.createEl("button", { cls: "nf-btn nf-btn-danger", text: "删除预算" });
      del.type = "button";
      del.addEventListener("click", async () => {
        await this.service.deleteBudget(this.existing!.id);
        new Notice("已删除预算");
        this.close();
      });
    }
    const right = actions.createDiv({ cls: "nf-modal-actions-right" });
    const cancel = right.createEl("button", { cls: "nf-btn", text: "取消" });
    cancel.type = "button";
    cancel.addEventListener("click", () => this.close());
    const save = right.createEl("button", { cls: "nf-btn nf-btn-primary", text: "保存" });
    save.type = "button";
    save.addEventListener("click", async () => {
      const amt = Number(this.amountStr);
      if (!Number.isFinite(amt) || amt <= 0) {
        new Notice("请输入有效的预算金额");
        return;
      }
      await this.service.saveBudget({
        id: this.existing?.id,
        categoryId: this.categoryId === "__TOTAL__" ? null : this.categoryId,
        amount: amt,
        currency: this.currency
      });
      new Notice("预算已保存");
      this.close();
    });
    window.setTimeout(() => amtInput.focus(), 30);
  }
}

export class SavingsGoalModal extends Modal {
  private name: string;
  private targetAmount: string;
  private currentAmount: string;
  private currency: string;
  private targetDate: string;
  private linkedAccountId: string;
  private icon: string;
  private color: string;

  constructor(
    app: App,
    private readonly service: FinanceService,
    private readonly existing?: FinanceSavingsGoal
  ) {
    super(app);
    this.name = existing?.name ?? "";
    this.targetAmount = existing ? String(existing.targetAmount) : "";
    this.currentAmount = existing ? String(existing.currentAmount) : "0";
    this.currency = existing?.currency ?? service.getPrefs().baseCurrency;
    this.targetDate = existing?.targetDate ?? "";
    this.linkedAccountId = existing?.linkedAccountId ?? "";
    this.icon = existing?.icon ?? "piggy-bank";
    this.color = existing?.color ?? "#10b981";
  }

  onOpen(): void {
    this.modalEl.addClass("nf-modal");
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: this.existing ? "编辑攒钱计划" : "新建攒钱计划" });

    const nameField = contentEl.createDiv({ cls: "nf-field" });
    nameField.createEl("label", { text: "目标名称" });
    const nameInput = nameField.createEl("input", {
      cls: "nf-input",
      type: "text",
      attr: { placeholder: "例如：应急备用金、日本旅行、换新电脑..." }
    });
    nameInput.value = this.name;
    nameInput.addEventListener("input", () => {
      this.name = nameInput.value;
    });

    const row1 = contentEl.createDiv({ cls: "nf-form-grid" });
    const targetField = row1.createDiv({ cls: "nf-field" });
    targetField.createEl("label", { text: "目标金额" });
    const targetInput = targetField.createEl("input", {
      cls: "nf-input",
      type: "number",
      attr: { step: "100", min: "1", placeholder: "例如：20000" }
    });
    targetInput.value = this.targetAmount;
    targetInput.addEventListener("input", () => {
      this.targetAmount = targetInput.value;
    });

    const curField = row1.createDiv({ cls: "nf-field" });
    curField.createEl("label", { text: "目标币种" });
    const curSel = curField.createEl("select", { cls: "nf-select" });
    for (const c of SUPPORTED_CURRENCIES) {
      const opt = curSel.createEl("option", { value: c.code, text: `${c.code} · ${c.name}` });
      if (c.code === this.currency) opt.selected = true;
    }
    curSel.addEventListener("change", () => {
      this.currency = curSel.value;
    });

    const row2 = contentEl.createDiv({ cls: "nf-form-grid" });
    const savedField = row2.createDiv({ cls: "nf-field" });
    savedField.createEl("label", { text: "当前已存金额" });
    const savedInput = savedField.createEl("input", {
      cls: "nf-input",
      type: "number",
      attr: { step: "0.01", min: "0", placeholder: "0" }
    });
    savedInput.value = this.currentAmount;
    savedInput.addEventListener("input", () => {
      this.currentAmount = savedInput.value;
    });

    const dateField = row2.createDiv({ cls: "nf-field" });
    dateField.createEl("label", { text: "目标日期（可选，用于计算每日需存）" });
    const dateInput = dateField.createEl("input", { cls: "nf-input", type: "date" });
    dateInput.value = this.targetDate;
    dateInput.addEventListener("change", () => {
      this.targetDate = dateInput.value;
    });

    const accField = contentEl.createDiv({ cls: "nf-field" });
    accField.createEl("label", { text: "关联存钱账户（可选，存入时可自动转账）" });
    const accSel = accField.createEl("select", { cls: "nf-select" });
    accSel.createEl("option", { value: "", text: "不关联特定账户" });
    for (const a of this.service.getAccounts()) {
      const opt = accSel.createEl("option", { value: a.id, text: `${a.name} (${a.currency})` });
      if (a.id === this.linkedAccountId) opt.selected = true;
    }
    accSel.addEventListener("change", () => {
      this.linkedAccountId = accSel.value;
    });

    const iconWrap = contentEl.createDiv({ cls: "nf-field" });
    iconWrap.createEl("label", { text: "目标图标（内置 / 表情 / 上传）" });
    renderIconPicker(iconWrap, this.icon, (next) => {
      this.icon = next;
    });

    const swWrap = contentEl.createDiv({ cls: "nf-field" });
    swWrap.createEl("label", { text: "进度条颜色" });
    const swatches = swWrap.createDiv({ cls: "nf-swatches" });
    for (const c of COLOR_SWATCHES) {
      const sw = swatches.createEl("button", {
        cls: `nf-swatch ${this.color === c ? "is-selected" : ""}`
      });
      sw.type = "button";
      sw.style.backgroundColor = c;
      sw.addEventListener("click", () => {
        this.color = c;
        swatches.querySelectorAll(".nf-swatch").forEach((el) => el.removeClass("is-selected"));
        sw.addClass("is-selected");
      });
    }

    const actions = contentEl.createDiv({ cls: "nf-modal-actions" });
    if (this.existing) {
      const del = actions.createEl("button", { cls: "nf-btn nf-btn-danger", text: "删除计划" });
      del.type = "button";
      del.addEventListener("click", async () => {
        await this.service.deleteSavingsGoal(this.existing!.id);
        new Notice("已删除攒钱计划");
        this.close();
      });
    }
    const right = actions.createDiv({ cls: "nf-modal-actions-right" });
    const cancel = right.createEl("button", { cls: "nf-btn", text: "取消" });
    cancel.type = "button";
    cancel.addEventListener("click", () => this.close());
    const save = right.createEl("button", { cls: "nf-btn nf-btn-primary", text: "保存" });
    save.type = "button";
    save.addEventListener("click", async () => {
      if (!this.name.trim()) {
        new Notice("请输入目标名称");
        return;
      }
      const target = Number(this.targetAmount);
      if (!Number.isFinite(target) || target <= 0) {
        new Notice("请输入有效的目标金额");
        return;
      }
      await this.service.saveSavingsGoal({
        id: this.existing?.id,
        name: this.name.trim(),
        icon: this.icon || "piggy-bank",
        color: this.color,
        currency: this.currency,
        targetAmount: target,
        currentAmount: Math.max(0, Number(this.currentAmount) || 0),
        targetDate: this.targetDate || null,
        linkedAccountId: this.linkedAccountId || null
      });
      new Notice("攒钱计划已保存");
      this.close();
    });
    window.setTimeout(() => nameInput.focus(), 30);
  }
}

export class SavingsDepositModal extends Modal {
  private amountStr = "";
  private note = "";
  private date = todayDateKey();
  private fromAccountId = "";

  constructor(
    app: App,
    private readonly service: FinanceService,
    private readonly goal: FinanceSavingsGoal,
    private readonly isWithdraw = false
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass("nf-modal");
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", {
      text: `${this.isWithdraw ? "取出" : "存入"} · ${this.goal.name}`
    });

    const amtBox = contentEl.createDiv({
      cls: `nf-amount-box ${this.isWithdraw ? "is-expense" : "is-income"}`
    });
    amtBox.createSpan({ cls: "nf-amount-sym", text: getCurrencySymbol(this.goal.currency) });
    const amtInput = amtBox.createEl("input", {
      cls: "nf-amount-input",
      type: "number",
      attr: { step: "0.01", min: "0", placeholder: "0.00", inputmode: "decimal" }
    });
    amtInput.addEventListener("input", () => {
      this.amountStr = amtInput.value;
    });

    // Quick preset chips
    const presets = contentEl.createDiv({ cls: "nf-quick-chips" });
    for (const v of [100, 500, 1000, 2000, 5000]) {
      const chip = presets.createEl("button", {
        cls: "nf-quick-chip",
        text: `+${v}`
      });
      chip.type = "button";
      chip.addEventListener("click", () => {
        this.amountStr = String(v);
        amtInput.value = this.amountStr;
      });
    }

    if (this.goal.linkedAccountId) {
      const accField = contentEl.createDiv({ cls: "nf-field" });
      accField.createEl("label", {
        text: this.isWithdraw ? "转回哪个账户（可选）" : "从哪个账户转入（可选）"
      });
      const accSel = accField.createEl("select", { cls: "nf-select" });
      accSel.createEl("option", { value: "", text: "仅记录攒钱进度，不动账户余额" });
      for (const a of this.service.getAccounts()) {
        if (a.id === this.goal.linkedAccountId) continue;
        accSel.createEl("option", { value: a.id, text: `${a.name} (${a.currency})` });
      }
      accSel.addEventListener("change", () => {
        this.fromAccountId = accSel.value;
      });
    }

    const row = contentEl.createDiv({ cls: "nf-form-grid" });
    const dateField = row.createDiv({ cls: "nf-field" });
    dateField.createEl("label", { text: "日期" });
    const dateInput = dateField.createEl("input", { cls: "nf-input", type: "date" });
    dateInput.value = this.date;
    dateInput.addEventListener("change", () => {
      this.date = dateInput.value || todayDateKey();
    });

    const noteField = row.createDiv({ cls: "nf-field" });
    noteField.createEl("label", { text: "备注" });
    const noteInput = noteField.createEl("input", {
      cls: "nf-input",
      type: "text",
      attr: { placeholder: this.isWithdraw ? "取出原因" : "例如：本月工资定存" }
    });
    noteInput.addEventListener("input", () => {
      this.note = noteInput.value;
    });

    const actions = contentEl.createDiv({ cls: "nf-modal-actions" });
    const right = actions.createDiv({ cls: "nf-modal-actions-right" });
    const cancel = right.createEl("button", { cls: "nf-btn", text: "取消" });
    cancel.type = "button";
    cancel.addEventListener("click", () => this.close());
    const save = right.createEl("button", {
      cls: "nf-btn nf-btn-primary",
      text: this.isWithdraw ? "确认取出" : "确认存入"
    });
    save.type = "button";
    save.addEventListener("click", async () => {
      const amt = Number(this.amountStr);
      if (!Number.isFinite(amt) || amt <= 0) {
        new Notice("请输入大于 0 的金额");
        return;
      }
      await this.service.depositToSavingsGoal(this.goal.id, {
        amount: amt,
        date: this.date,
        note: this.note,
        fromAccountId: this.fromAccountId || undefined,
        isWithdraw: this.isWithdraw
      });
      new Notice(this.isWithdraw ? "已取出存款" : "存入成功，离目标更近一步！");
      this.close();
    });
    window.setTimeout(() => amtInput.focus(), 30);
  }
}

export class RecurringBillModal extends Modal {
  private name: string;
  private type: CategoryType;
  private amountStr: string;
  private accountId: string;
  private categoryId: string;
  private frequency: RecurringFrequency;
  private nextDueDate: string;
  private note: string;

  constructor(
    app: App,
    private readonly service: FinanceService,
    private readonly existing?: FinanceRecurringBill
  ) {
    super(app);
    const accounts = service.getAccounts();
    this.name = existing?.name ?? "";
    this.type = existing?.type ?? "expense";
    this.amountStr = existing ? String(existing.amount) : "";
    this.accountId = existing?.accountId ?? accounts[0]?.id ?? "";
    this.categoryId = existing?.categoryId ?? service.getCategories(this.type)[0]?.id ?? "";
    this.frequency = existing?.frequency ?? "monthly";
    this.nextDueDate = existing?.nextDueDate ?? todayDateKey();
    this.note = existing?.note ?? "";
  }

  onOpen(): void {
    this.modalEl.addClass("nf-modal");
    this.render();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: this.existing ? "编辑周期账单" : "新建周期固定账单" });

    const nameField = contentEl.createDiv({ cls: "nf-field" });
    nameField.createEl("label", { text: "账单名称" });
    const nameInput = nameField.createEl("input", {
      cls: "nf-input",
      type: "text",
      attr: { placeholder: "例如：房租、iCloud+、VPN、月薪..." }
    });
    nameInput.value = this.name;
    nameInput.addEventListener("input", () => {
      this.name = nameInput.value;
    });

    const row1 = contentEl.createDiv({ cls: "nf-form-grid" });
    const typeField = row1.createDiv({ cls: "nf-field" });
    typeField.createEl("label", { text: "类型" });
    const typeSel = typeField.createEl("select", { cls: "nf-select" });
    for (const [k, label] of [
      ["expense", "支出"],
      ["income", "收入"]
    ] as const) {
      const opt = typeSel.createEl("option", { value: k, text: label });
      if (k === this.type) opt.selected = true;
    }
    typeSel.addEventListener("change", () => {
      this.type = typeSel.value as CategoryType;
      this.categoryId = this.service.getCategories(this.type)[0]?.id ?? "";
      this.render();
    });

    const amtField = row1.createDiv({ cls: "nf-field" });
    amtField.createEl("label", { text: "金额" });
    const amtInput = amtField.createEl("input", {
      cls: "nf-input",
      type: "number",
      attr: { step: "0.01", min: "0", placeholder: "0.00" }
    });
    amtInput.value = this.amountStr;
    amtInput.addEventListener("input", () => {
      this.amountStr = amtInput.value;
    });

    const row2 = contentEl.createDiv({ cls: "nf-form-grid" });
    const accField = row2.createDiv({ cls: "nf-field" });
    accField.createEl("label", { text: "账户" });
    const accSel = accField.createEl("select", { cls: "nf-select" });
    for (const a of this.service.getAccounts()) {
      const opt = accSel.createEl("option", { value: a.id, text: `${a.name} (${a.currency})` });
      if (a.id === this.accountId) opt.selected = true;
    }
    accSel.addEventListener("change", () => {
      this.accountId = accSel.value;
    });

    const catField = row2.createDiv({ cls: "nf-field" });
    catField.createEl("label", { text: "分类" });
    const catSel = catField.createEl("select", { cls: "nf-select" });
    for (const c of this.service.getCategories(this.type)) {
      const opt = catSel.createEl("option", { value: c.id, text: c.name });
      if (c.id === this.categoryId) opt.selected = true;
    }
    catSel.addEventListener("change", () => {
      this.categoryId = catSel.value;
    });

    const row3 = contentEl.createDiv({ cls: "nf-form-grid" });
    const freqField = row3.createDiv({ cls: "nf-field" });
    freqField.createEl("label", { text: "周期" });
    const freqSel = freqField.createEl("select", { cls: "nf-select" });
    for (const [k, label] of [
      ["monthly", "每月"],
      ["weekly", "每周"],
      ["yearly", "每年"]
    ] as const) {
      const opt = freqSel.createEl("option", { value: k, text: label });
      if (k === this.frequency) opt.selected = true;
    }
    freqSel.addEventListener("change", () => {
      this.frequency = freqSel.value as RecurringFrequency;
    });

    const dateField = row3.createDiv({ cls: "nf-field" });
    dateField.createEl("label", { text: "下次到期日" });
    const dateInput = dateField.createEl("input", { cls: "nf-input", type: "date" });
    dateInput.value = this.nextDueDate;
    dateInput.addEventListener("change", () => {
      this.nextDueDate = dateInput.value || todayDateKey();
    });

    const actions = contentEl.createDiv({ cls: "nf-modal-actions" });
    if (this.existing) {
      const del = actions.createEl("button", { cls: "nf-btn nf-btn-danger", text: "删除" });
      del.type = "button";
      del.addEventListener("click", async () => {
        await this.service.deleteRecurringBill(this.existing!.id);
        new Notice("已删除周期账单");
        this.close();
      });
    }
    const right = actions.createDiv({ cls: "nf-modal-actions-right" });
    const cancel = right.createEl("button", { cls: "nf-btn", text: "取消" });
    cancel.type = "button";
    cancel.addEventListener("click", () => this.close());
    const save = right.createEl("button", { cls: "nf-btn nf-btn-primary", text: "保存" });
    save.type = "button";
    save.addEventListener("click", async () => {
      const amt = Number(this.amountStr);
      if (!this.name.trim() || !Number.isFinite(amt) || amt <= 0) {
        new Notice("请填写名称和有效金额");
        return;
      }
      const acc = this.service.getAccountById(this.accountId);
      await this.service.saveRecurringBill({
        id: this.existing?.id,
        name: this.name.trim(),
        type: this.type,
        amount: amt,
        currency: acc?.currency ?? this.service.getPrefs().baseCurrency,
        accountId: this.accountId,
        categoryId: this.categoryId,
        frequency: this.frequency,
        nextDueDate: this.nextDueDate,
        note: this.note,
        active: true
      });
      new Notice("周期账单已保存");
      this.close();
    });
  }
}

export class ExchangeRatesModal extends Modal {
  private baseCurrency: string;
  private rates: Record<string, number>;
  private fetching = false;

  constructor(app: App, private readonly service: FinanceService) {
    super(app);
    const prefs = service.getPrefs();
    this.baseCurrency = prefs.baseCurrency;
    this.rates = { ...DEFAULT_EXCHANGE_RATES, ...prefs.exchangeRates };
  }

  onOpen(): void {
    this.modalEl.addClass("nf-modal");
    const { contentEl } = this;
    contentEl.empty();

    const head = contentEl.createDiv({ cls: "nf-rates-modal-head" });
    head.createEl("h3", { text: "主币种与汇率设置" });
    const fetchBtn = head.createEl("button", {
      cls: "nf-btn nf-btn-sm nf-btn-primary",
      text: this.fetching ? "获取中..." : "获取实时汇率"
    });
    fetchBtn.type = "button";
    fetchBtn.disabled = this.fetching;
    fetchBtn.addEventListener("click", async () => {
      this.fetching = true;
      this.onOpen();
      const res = await this.service.refreshExchangeRates(true);
      this.fetching = false;
      if (res.updated) {
        this.rates = { ...res.rates };
        new Notice("已拉取最新实时汇率");
      } else {
        new Notice("获取实时汇率失败，请检查网络");
      }
      this.onOpen();
    });

    const baseField = contentEl.createDiv({ cls: "nf-field" });
    baseField.createEl("label", { text: "统计主币种（总资产、月度收支、预算将换算为此币种）" });
    const baseSel = baseField.createEl("select", { cls: "nf-select" });
    for (const c of SUPPORTED_CURRENCIES) {
      const opt = baseSel.createEl("option", { value: c.code, text: `${c.code} · ${c.name} (${c.symbol})` });
      if (c.code === this.baseCurrency) opt.selected = true;
    }
    baseSel.addEventListener("change", () => {
      this.baseCurrency = baseSel.value;
    });

    const updatedAt = this.service.getPrefs().ratesUpdatedAt;
    const updatedLabel = updatedAt
      ? `上次自动/手动更新：${new Date(updatedAt).toLocaleString("zh-CN", { hour12: false })}`
      : "记账时会自动拉取最新实时汇率";
    const ratesTitle = contentEl.createDiv({ cls: "nf-rates-subtitle" });
    ratesTitle.setText(`汇率换算（1 单位外币 ≈ 多少人民币 CNY） · ${updatedLabel}`);

    const grid = contentEl.createDiv({ cls: "nf-rates-grid" });
    for (const c of SUPPORTED_CURRENCIES) {
      if (c.code === "CNY") continue;
      const item = grid.createDiv({ cls: "nf-rate-row" });
      item.createSpan({ cls: "nf-rate-label", text: `1 ${c.code} (${c.name})` });
      const inp = item.createEl("input", {
        cls: "nf-input nf-rate-input",
        type: "number",
        attr: { step: "0.001", min: "0.0001" }
      });
      inp.value = String(this.rates[c.code] ?? c.defaultRateToCny);
      inp.addEventListener("input", () => {
        const v = Number(inp.value);
        if (Number.isFinite(v) && v > 0) this.rates[c.code] = v;
      });
    }

    const actions = contentEl.createDiv({ cls: "nf-modal-actions" });
    const resetBtn = actions.createEl("button", { cls: "nf-btn", text: "恢复默认汇率" });
    resetBtn.type = "button";
    resetBtn.addEventListener("click", () => {
      this.rates = { ...DEFAULT_EXCHANGE_RATES };
      this.onOpen();
    });

    const right = actions.createDiv({ cls: "nf-modal-actions-right" });
    const cancel = right.createEl("button", { cls: "nf-btn", text: "取消" });
    cancel.type = "button";
    cancel.addEventListener("click", () => this.close());
    const save = right.createEl("button", { cls: "nf-btn nf-btn-primary", text: "保存" });
    save.type = "button";
    save.addEventListener("click", async () => {
      await this.service.updatePrefs({
        baseCurrency: this.baseCurrency,
        exchangeRates: this.rates
      });
      new Notice("主币种与汇率已保存");
      this.close();
    });
  }
}

export class ReceiptPreviewModal extends Modal {
  constructor(app: App, private readonly receiptPath: string) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass("nf-modal");
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: "小票 / 发票预览" });
    const imgWrap = contentEl.createDiv({ cls: "nf-receipt-preview-wrap" });
    imgWrap.createEl("img", {
      cls: "nf-receipt-preview-img",
      attr: { src: this.app.vault.adapter.getResourcePath(this.receiptPath), alt: "小票" }
    });
    const pathEl = contentEl.createDiv({ cls: "nf-receipt-preview-path", text: this.receiptPath });
    pathEl.setAttribute("title", this.receiptPath);
  }
}
