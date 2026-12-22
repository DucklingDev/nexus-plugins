import { type App, Modal, Notice, TFile, setIcon } from "obsidian";
import type { AssetsService } from "../core/assets-service";
import {
  ASSET_CATEGORIES,
  ASSET_CURRENCIES,
  type AssetExtraCost,
  type AssetItem,
  type AssetStatus,
  type PricingMode,
  createAssetId,
  formatMoney,
  todayDateKey
} from "../models/asset";
import { processAssetPhoto } from "../models/photo";

export class AssetEditModal extends Modal {
  private name: string;
  private brand: string;
  private category: string;
  private currency: string;
  private priceStr: string;
  private purchaseDate: string;
  private pricingMode: PricingMode;
  private useCountStr: string;
  private expectedYearsStr: string;
  private warrantyEndDate: string;
  private status: AssetStatus;
  private retiredDate: string;
  private resalePriceStr: string;
  private extraCosts: AssetExtraCost[];
  private photoPath: string;
  private photoThumb: string;
  private linkedNotePath: string;
  private note: string;
  private tagsStr: string;
  private pasteHandler: ((e: ClipboardEvent) => void) | null = null;

  constructor(
    app: App,
    private readonly service: AssetsService,
    private readonly existing?: AssetItem
  ) {
    super(app);
    this.name = existing?.name ?? "";
    this.brand = existing?.brand ?? "";
    this.category = existing?.category ?? ASSET_CATEGORIES[0]!.name;
    this.currency = existing?.currency ?? service.getPrefs().baseCurrency;
    this.priceStr = existing ? String(existing.price) : "";
    this.purchaseDate = existing?.purchaseDate ?? todayDateKey();
    this.pricingMode = existing?.pricingMode ?? "per_day";
    this.useCountStr = existing ? String(existing.useCount) : "0";
    this.expectedYearsStr = existing?.expectedDays
      ? String(Math.round((existing.expectedDays / 365) * 10) / 10)
      : "";
    this.warrantyEndDate = existing?.warrantyEndDate ?? "";
    this.status = existing?.status ?? "active";
    this.retiredDate = existing?.retiredDate ?? todayDateKey();
    this.resalePriceStr = existing?.resalePrice !== undefined ? String(existing.resalePrice) : "";
    this.extraCosts = existing?.extraCosts ? existing.extraCosts.map((c) => ({ ...c })) : [];
    this.photoPath = existing?.photoPath ?? "";
    this.photoThumb = existing?.photoThumb ?? "";
    this.linkedNotePath = existing?.linkedNotePath ?? "";
    this.note = existing?.note ?? "";
    this.tagsStr = existing?.tags?.join(" ") ?? "";
  }

  onOpen(): void {
    this.modalEl.addClass("na-modal");
    this.pasteHandler = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            void this.handlePhotoFile(file);
            break;
          }
        }
      }
    };
    this.modalEl.addEventListener("paste", this.pasteHandler);
    this.render();
  }

  onClose(): void {
    if (this.pasteHandler) {
      this.modalEl.removeEventListener("paste", this.pasteHandler);
      this.pasteHandler = null;
    }
  }

  private async handlePhotoFile(file: File): Promise<void> {
    try {
      const { bytes, ext, thumbDataUrl } = await processAssetPhoto(file);
      const folder = "Nexus/Assets/Photos";
      if (!(await this.app.vault.adapter.exists("Nexus"))) {
        await this.app.vault.adapter.mkdir("Nexus");
      }
      if (!(await this.app.vault.adapter.exists("Nexus/Assets"))) {
        await this.app.vault.adapter.mkdir("Nexus/Assets");
      }
      if (!(await this.app.vault.adapter.exists(folder))) {
        await this.app.vault.adapter.mkdir(folder);
      }
      const path = `${folder}/asset-${Date.now().toString(36)}.${ext}`;
      await this.app.vault.adapter.writeBinary(path, bytes);
      this.photoPath = path;
      this.photoThumb = thumbDataUrl;
      new Notice(`物品照片已保存（${Math.max(1, Math.round(bytes.byteLength / 1024))} KB）`);
      this.render();
    } catch {
      new Notice("保存物品照片失败，请重试");
    }
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: this.existing ? "编辑长期物品" : "添加长期物品" });

    // Photo uploader card
    const photoSection = contentEl.createDiv({ cls: "na-photo-uploader" });
    const fileInp = photoSection.createEl("input", {
      type: "file",
      attr: { accept: "image/*" }
    });
    fileInp.style.display = "none";
    fileInp.addEventListener("change", () => {
      const f = fileInp.files?.[0];
      if (f) void this.handlePhotoFile(f);
    });

    const previewSrc =
      this.photoThumb ||
      (this.photoPath ? this.app.vault.adapter.getResourcePath(this.photoPath) : "");

    if (previewSrc) {
      const imgBox = photoSection.createDiv({ cls: "na-photo-preview-box" });
      imgBox.createEl("img", { cls: "na-photo-preview", attr: { src: previewSrc, alt: this.name } });
      const overlay = imgBox.createDiv({ cls: "na-photo-actions" });
      const chg = overlay.createEl("button", { cls: "na-btn na-btn-sm", text: "更换照片" });
      chg.type = "button";
      chg.addEventListener("click", () => fileInp.click());
      const rm = overlay.createEl("button", { cls: "na-btn na-btn-sm na-btn-danger", text: "移除" });
      rm.type = "button";
      rm.addEventListener("click", () => {
        this.photoPath = "";
        this.photoThumb = "";
        this.render();
      });
    } else {
      const drop = photoSection.createEl("button", { cls: "na-photo-dropzone" });
      drop.type = "button";
      const ic = drop.createSpan({ cls: "na-photo-drop-ic" });
      setIcon(ic, "camera");
      drop.createSpan({ text: "点击上传物品照片，或直接 Ctrl/Cmd+V 粘贴图片" });
      drop.addEventListener("click", () => fileInp.click());
    }

    // Name & Brand
    const row1 = contentEl.createDiv({ cls: "na-form-grid" });
    const nameField = row1.createDiv({ cls: "na-field" });
    nameField.createEl("label", { text: "物品名称 *" });
    const nameInp = nameField.createEl("input", {
      cls: "na-input",
      type: "text",
      attr: { placeholder: "例如：MacBook Pro M4、Sony WH-1000XM5" }
    });
    nameInp.value = this.name;
    nameInp.addEventListener("input", () => (this.name = nameInp.value));

    const brandField = row1.createDiv({ cls: "na-field" });
    brandField.createEl("label", { text: "品牌 / 型号（可选）" });
    const brandInp = brandField.createEl("input", {
      cls: "na-input",
      type: "text",
      attr: { placeholder: "例如：Apple、Sony、Arc'teryx" }
    });
    brandInp.value = this.brand;
    brandInp.addEventListener("input", () => (this.brand = brandInp.value));

    // Price, Currency, Category
    const row2 = contentEl.createDiv({ cls: "na-form-grid-3" });
    const priceField = row2.createDiv({ cls: "na-field" });
    priceField.createEl("label", { text: "购买总价 *" });
    const priceInp = priceField.createEl("input", {
      cls: "na-input",
      type: "number",
      attr: { step: "0.01", min: "0", placeholder: "0.00", inputmode: "decimal" }
    });
    priceInp.value = this.priceStr;
    priceInp.addEventListener("input", () => (this.priceStr = priceInp.value));

    const curField = row2.createDiv({ cls: "na-field" });
    curField.createEl("label", { text: "币种" });
    const curSel = curField.createEl("select", { cls: "na-select" });
    for (const c of ASSET_CURRENCIES) {
      const opt = curSel.createEl("option", { value: c.code, text: `${c.code} (${c.symbol})` });
      if (c.code === this.currency) opt.selected = true;
    }
    curSel.addEventListener("change", () => (this.currency = curSel.value));

    const catField = row2.createDiv({ cls: "na-field" });
    catField.createEl("label", { text: "分类" });
    const catSel = catField.createEl("select", { cls: "na-select" });
    for (const c of ASSET_CATEGORIES) {
      const opt = catSel.createEl("option", { value: c.name, text: c.name });
      if (c.name === this.category) opt.selected = true;
    }
    catSel.addEventListener("change", () => (this.category = catSel.value));

    // Purchase date & Pricing mode
    const row3 = contentEl.createDiv({ cls: "na-form-grid" });
    const dateField = row3.createDiv({ cls: "na-field" });
    dateField.createEl("label", { text: "购买日期" });
    const dateInp = dateField.createEl("input", { cls: "na-input", type: "date" });
    dateInp.value = this.purchaseDate;
    dateInp.addEventListener("change", () => (this.purchaseDate = dateInp.value || todayDateKey()));

    const modeField = row3.createDiv({ cls: "na-field" });
    modeField.createEl("label", { text: "均价计算方式" });
    const modeSel = modeField.createEl("select", { cls: "na-select" });
    for (const [k, label] of [
      ["per_day", "按天摊销（¥/天，适合日常高频物品）"],
      ["per_use", "按次计价（¥/次，适合相机/露营/服饰等）"]
    ] as const) {
      const opt = modeSel.createEl("option", { value: k, text: label });
      if (k === this.pricingMode) opt.selected = true;
    }
    modeSel.addEventListener("change", () => {
      this.pricingMode = modeSel.value as PricingMode;
      this.render();
    });

    // Optional: Use count (when per_use), Expected lifespan, Warranty
    const row4 = contentEl.createDiv({ cls: "na-form-grid-3" });
    if (this.pricingMode === "per_use") {
      const useField = row4.createDiv({ cls: "na-field" });
      useField.createEl("label", { text: "已使用次数" });
      const useInp = useField.createEl("input", {
        cls: "na-input",
        type: "number",
        attr: { min: "0", step: "1" }
      });
      useInp.value = this.useCountStr;
      useInp.addEventListener("input", () => (this.useCountStr = useInp.value));
    }

    const expField = row4.createDiv({ cls: "na-field" });
    expField.createEl("label", { text: "预期使用年限（可选）" });
    const expInp = expField.createEl("input", {
      cls: "na-input",
      type: "number",
      attr: { step: "0.5", min: "0.5", placeholder: "例如：3（年）" }
    });
    expInp.value = this.expectedYearsStr;
    expInp.addEventListener("input", () => (this.expectedYearsStr = expInp.value));

    const warField = row4.createDiv({ cls: "na-field" });
    warField.createEl("label", { text: "保修到期日（可选）" });
    const warInp = warField.createEl("input", { cls: "na-input", type: "date" });
    warInp.value = this.warrantyEndDate;
    warInp.addEventListener("change", () => (this.warrantyEndDate = warInp.value));

    // Status (Active vs Retired/Sold)
    const statusRow = contentEl.createDiv({ cls: "na-form-grid-3" });
    const stField = statusRow.createDiv({ cls: "na-field" });
    stField.createEl("label", { text: "物品状态" });
    const stSel = stField.createEl("select", { cls: "na-select" });
    for (const [k, label] of [
      ["active", "在役使用中"],
      ["retired", "已退役 / 已卖出"]
    ] as const) {
      const opt = stSel.createEl("option", { value: k, text: label });
      if (k === this.status) opt.selected = true;
    }
    stSel.addEventListener("change", () => {
      this.status = stSel.value as AssetStatus;
      this.render();
    });

    if (this.status === "retired") {
      const retDateField = statusRow.createDiv({ cls: "na-field" });
      retDateField.createEl("label", { text: "退役/卖出日期" });
      const rdInp = retDateField.createEl("input", { cls: "na-input", type: "date" });
      rdInp.value = this.retiredDate;
      rdInp.addEventListener("change", () => (this.retiredDate = rdInp.value || todayDateKey()));

      const resField = statusRow.createDiv({ cls: "na-field" });
      resField.createEl("label", { text: "二手回血价（可选）" });
      const resInp = resField.createEl("input", {
        cls: "na-input",
        type: "number",
        attr: { step: "0.01", min: "0", placeholder: "0.00" }
      });
      resInp.value = this.resalePriceStr;
      resInp.addEventListener("input", () => (this.resalePriceStr = resInp.value));
    }

    // Extra costs (AppleCare+, accessories, repairs)
    const extraWrap = contentEl.createDiv({ cls: "na-extra-section" });
    const extraHead = extraWrap.createDiv({ cls: "na-extra-head" });
    extraHead.createEl("label", { text: "附加维护 / 配件费用（计入总持有成本）" });
    const addExtraBtn = extraHead.createEl("button", { cls: "na-link-btn", text: "+ 添加附加费" });
    addExtraBtn.type = "button";
    addExtraBtn.addEventListener("click", () => {
      this.extraCosts.push({
        id: createAssetId("ext"),
        name: "",
        amount: 0,
        date: todayDateKey()
      });
      this.render();
    });

    if (this.extraCosts.length > 0) {
      const list = extraWrap.createDiv({ cls: "na-extra-list" });
      for (const ec of this.extraCosts) {
        const er = list.createDiv({ cls: "na-extra-row" });
        const en = er.createEl("input", {
          cls: "na-input",
          type: "text",
          attr: { placeholder: "例如：AppleCare+ / 换电池" }
        });
        en.value = ec.name;
        en.addEventListener("input", () => (ec.name = en.value));

        const ea = er.createEl("input", {
          cls: "na-input na-extra-amt",
          type: "number",
          attr: { step: "0.01", min: "0", placeholder: "金额" }
        });
        ea.value = ec.amount ? String(ec.amount) : "";
        ea.addEventListener("input", () => (ec.amount = Number(ea.value) || 0));

        const delEc = er.createEl("button", { cls: "na-icon-btn", attr: { "aria-label": "删除" } });
        delEc.type = "button";
        setIcon(delEc, "x");
        delEc.addEventListener("click", () => {
          this.extraCosts = this.extraCosts.filter((x) => x.id !== ec.id);
          this.render();
        });
      }
    }

    // Note & Linked Obsidian note
    const row5 = contentEl.createDiv({ cls: "na-form-grid" });
    const noteField = row5.createDiv({ cls: "na-field" });
    noteField.createEl("label", { text: "使用心得 / 备注" });
    const noteInp = noteField.createEl("input", {
      cls: "na-input",
      type: "text",
      attr: { placeholder: "例如：每天主力生产力，非常值！" }
    });
    noteInp.value = this.note;
    noteInp.addEventListener("input", () => (this.note = noteInp.value));

    const linkField = row5.createDiv({ cls: "na-field" });
    linkField.createEl("label", { text: "关联 Obsidian 笔记（可选）" });
    const listId = `na-notes-${Date.now()}`;
    const linkInp = linkField.createEl("input", {
      cls: "na-input",
      type: "text",
      attr: { list: listId, placeholder: "输入笔记名搜索..." }
    });
    linkInp.value = this.linkedNotePath;
    linkInp.addEventListener("input", () => (this.linkedNotePath = linkInp.value.trim()));
    const dl = linkField.createEl("datalist", { attr: { id: listId } });
    for (const f of this.app.vault.getMarkdownFiles().slice(0, 300)) {
      dl.createEl("option", { attr: { value: f.path } });
    }

    // Actions
    const actions = contentEl.createDiv({ cls: "na-modal-actions" });
    if (this.existing) {
      const delBtn = actions.createEl("button", { cls: "na-btn na-btn-danger", text: "删除物品" });
      delBtn.type = "button";
      delBtn.addEventListener("click", async () => {
        await this.service.deleteItem(this.existing!.id);
        new Notice("已删除物品");
        this.close();
      });
    }
    const right = actions.createDiv({ cls: "na-modal-actions-right" });
    const cancel = right.createEl("button", { cls: "na-btn", text: "取消" });
    cancel.type = "button";
    cancel.addEventListener("click", () => this.close());
    const save = right.createEl("button", { cls: "na-btn na-btn-primary", text: "保存" });
    save.type = "button";
    save.addEventListener("click", async () => {
      if (!this.name.trim()) {
        new Notice("请填写物品名称");
        return;
      }
      const price = Number(this.priceStr);
      if (!Number.isFinite(price) || price < 0) {
        new Notice("请输入有效的购买价格");
        return;
      }
      const expYears = Number(this.expectedYearsStr);
      const expectedDays = Number.isFinite(expYears) && expYears > 0 ? Math.round(expYears * 365) : undefined;
      const cleanedExtras = this.extraCosts.filter((c) => c.amount > 0);

      await this.service.saveItem({
        id: this.existing?.id,
        name: this.name.trim(),
        brand: this.brand.trim() || undefined,
        category: this.category,
        currency: this.currency,
        price,
        extraCosts: cleanedExtras,
        purchaseDate: this.purchaseDate,
        pricingMode: this.pricingMode,
        useCount: Math.max(0, Math.floor(Number(this.useCountStr) || 0)),
        expectedDays,
        warrantyEndDate: this.warrantyEndDate || undefined,
        status: this.status,
        retiredDate: this.status === "retired" ? this.retiredDate : undefined,
        resalePrice:
          this.status === "retired" && this.resalePriceStr.trim()
            ? Math.max(0, Number(this.resalePriceStr) || 0)
            : undefined,
        photoPath: this.photoPath || undefined,
        photoThumb: this.photoThumb || undefined,
        linkedNotePath: this.linkedNotePath || undefined,
        note: this.note,
        tags: this.tagsStr
          .split(/[\s,，]+/)
          .map((t) => t.replace(/^#/, "").trim())
          .filter(Boolean)
      });
      new Notice(this.existing ? "物品已更新" : "物品已添加到长期主义清单");
      this.close();
    });
  }
}

export class RetireAssetModal extends Modal {
  private resaleStr = "";
  private retiredDate = todayDateKey();

  constructor(
    app: App,
    private readonly service: AssetsService,
    private readonly item: AssetItem
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass("na-modal");
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: `退役 / 卖出 · ${this.item.name}` });

    const info = contentEl.createDiv({ cls: "na-retire-hint" });
    info.setText(
      `购入价 ${formatMoney(this.item.price, this.item.currency)}。退役后使用天数将锁定，填写二手卖出回血价会自动折算最终真实日均成本。`
    );

    const row = contentEl.createDiv({ cls: "na-form-grid" });
    const f1 = row.createDiv({ cls: "na-field" });
    f1.createEl("label", { text: `二手卖出回血价 (${this.item.currency}，没卖填 0)` });
    const inp = f1.createEl("input", {
      cls: "na-input",
      type: "number",
      attr: { step: "0.01", min: "0", placeholder: "0.00" }
    });
    inp.addEventListener("input", () => (this.resaleStr = inp.value));

    const f2 = row.createDiv({ cls: "na-field" });
    f2.createEl("label", { text: "退役日期" });
    const dInp = f2.createEl("input", { cls: "na-input", type: "date" });
    dInp.value = this.retiredDate;
    dInp.addEventListener("change", () => (this.retiredDate = dInp.value || todayDateKey()));

    const actions = contentEl.createDiv({ cls: "na-modal-actions" });
    const right = actions.createDiv({ cls: "na-modal-actions-right" });
    const cancel = right.createEl("button", { cls: "na-btn", text: "取消" });
    cancel.type = "button";
    cancel.addEventListener("click", () => this.close());
    const ok = right.createEl("button", { cls: "na-btn na-btn-primary", text: "确认退役" });
    ok.type = "button";
    ok.addEventListener("click", async () => {
      await this.service.retireItem(this.item.id, Number(this.resaleStr) || 0, this.retiredDate);
      new Notice(`「${this.item.name}」已光荣退役`);
      this.close();
    });
  }
}

export class PhotoLightboxModal extends Modal {
  constructor(
    app: App,
    private readonly title: string,
    private readonly src: string
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass("na-modal");
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: this.title });
    const wrap = contentEl.createDiv({ cls: "na-lightbox-wrap" });
    wrap.createEl("img", { cls: "na-lightbox-img", attr: { src: this.src, alt: this.title } });
  }
}

export function openLinkedNote(app: App, path: string): void {
  const f = app.vault.getAbstractFileByPath(path);
  if (f instanceof TFile) {
    void app.workspace.getLeaf("tab").openFile(f);
  } else {
    new Notice("未找到关联笔记");
  }
}
