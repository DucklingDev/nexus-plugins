import { type App, Modal, Notice, TFile } from "obsidian";
import type { JournalService } from "../core/journal-service";
import {
  ACCOUNT_KIND_LABELS,
  type AccountKind,
  DEFAULT_EMOTION_PRESETS,
  DEFAULT_SETUP_PRESETS,
  MARKET_META,
  type MarketType,
  QUICK_SYMBOLS,
  SESSION_LABELS,
  TIMEFRAMES,
  type Timeframe,
  type TradeDirection,
  type TradeRecord,
  type TradeStatus,
  type TradingAccount,
  type TradingSession,
  computeRMultiple,
  detectSessionFromLocalTime,
  estimatePnl,
  nowLocalDateTimeInput
} from "../models/journal";

const COLORS = ["#6366f1", "#3b82f6", "#10b981", "#f59e0b", "#f43f5e", "#8b5cf6", "#0ea5e9"];

export class TradingAccountModal extends Modal {
  private name: string;
  private market: MarketType;
  private kind: AccountKind;
  private currency: string;
  private initialBalance: string;
  private riskPerTradePct: string;
  private maxDailyLoss: string;
  private color: string;
  private note: string;

  constructor(
    app: App,
    private readonly service: JournalService,
    private readonly existing?: TradingAccount
  ) {
    super(app);
    this.name = existing?.name ?? "";
    this.market = existing?.market ?? "cme";
    this.kind = existing?.kind ?? "live";
    this.currency = existing?.currency ?? "USD";
    this.initialBalance = existing ? String(existing.initialBalance) : "50000";
    this.riskPerTradePct = existing?.riskPerTradePct ? String(existing.riskPerTradePct) : "1";
    this.maxDailyLoss = existing?.maxDailyLoss ? String(existing.maxDailyLoss) : "";
    this.color = existing?.color ?? COLORS[0]!;
    this.note = existing?.note ?? "";
  }

  onOpen(): void {
    this.modalEl.addClass("nj-modal");
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: this.existing ? "编辑交易账户" : "添加交易账户" });

    const fName = contentEl.createDiv({ cls: "nj-field" });
    fName.createEl("label", { text: "账户名称 *" });
    const nameInp = fName.createEl("input", {
      cls: "nj-input",
      type: "text",
      attr: { placeholder: "例如：Topstep 50K、IBKR 美股、Binance 合约..." }
    });
    nameInp.value = this.name;
    nameInp.addEventListener("input", () => (this.name = nameInp.value));

    const r1 = contentEl.createDiv({ cls: "nj-form-grid-3" });
    const fMkt = r1.createDiv({ cls: "nj-field" });
    fMkt.createEl("label", { text: "主交易市场" });
    const mktSel = fMkt.createEl("select", { cls: "nj-select" });
    for (const [k, meta] of Object.entries(MARKET_META)) {
      const opt = mktSel.createEl("option", { value: k, text: meta.label });
      if (k === this.market) opt.selected = true;
    }
    mktSel.addEventListener("change", () => (this.market = mktSel.value as MarketType));

    const fKind = r1.createDiv({ cls: "nj-field" });
    fKind.createEl("label", { text: "账户性质" });
    const kindSel = fKind.createEl("select", { cls: "nj-select" });
    for (const [k, lbl] of Object.entries(ACCOUNT_KIND_LABELS)) {
      const opt = kindSel.createEl("option", { value: k, text: lbl });
      if (k === this.kind) opt.selected = true;
    }
    kindSel.addEventListener("change", () => (this.kind = kindSel.value as AccountKind));

    const fCur = r1.createDiv({ cls: "nj-field" });
    fCur.createEl("label", { text: "结算币种" });
    const curSel = fCur.createEl("select", { cls: "nj-select" });
    for (const c of ["USD", "USDT", "CNY", "HKD"]) {
      const opt = curSel.createEl("option", { value: c, text: c });
      if (c === this.currency) opt.selected = true;
    }
    curSel.addEventListener("change", () => (this.currency = curSel.value));

    const r2 = contentEl.createDiv({ cls: "nj-form-grid-3" });
    const fBal = r2.createDiv({ cls: "nj-field" });
    fBal.createEl("label", { text: "初始资金" });
    const balInp = fBal.createEl("input", { cls: "nj-input", type: "number", attr: { step: "100" } });
    balInp.value = this.initialBalance;
    balInp.addEventListener("input", () => (this.initialBalance = balInp.value));

    const fRisk = r2.createDiv({ cls: "nj-field" });
    fRisk.createEl("label", { text: "单笔风险 (%)" });
    const riskInp = fRisk.createEl("input", { cls: "nj-input", type: "number", attr: { step: "0.25", min: "0" } });
    riskInp.value = this.riskPerTradePct;
    riskInp.addEventListener("input", () => (this.riskPerTradePct = riskInp.value));

    const fMdl = r2.createDiv({ cls: "nj-field" });
    fMdl.createEl("label", { text: "日最大亏损线（可选）" });
    const mdlInp = fMdl.createEl("input", { cls: "nj-input", type: "number", attr: { step: "50", min: "0", placeholder: "例如：1000" } });
    mdlInp.value = this.maxDailyLoss;
    mdlInp.addEventListener("input", () => (this.maxDailyLoss = mdlInp.value));

    const fNote = contentEl.createDiv({ cls: "nj-field" });
    fNote.createEl("label", { text: "账户备注 / 考核规则" });
    const noteInp = fNote.createEl("input", { cls: "nj-input", type: "text", attr: { placeholder: "例如：最大回撤 $2000，盈利目标 $3000" } });
    noteInp.value = this.note;
    noteInp.addEventListener("input", () => (this.note = noteInp.value));

    const actions = contentEl.createDiv({ cls: "nj-modal-actions" });
    if (this.existing) {
      const del = actions.createEl("button", { cls: "nj-btn nj-btn-danger", text: "删除账户" });
      del.type = "button";
      del.addEventListener("click", async () => {
        await this.service.deleteAccount(this.existing!.id);
        new Notice("已删除交易账户");
        this.close();
      });
    }
    const right = actions.createDiv({ cls: "nj-modal-actions-right" });
    const cancel = right.createEl("button", { cls: "nj-btn", text: "取消" });
    cancel.type = "button";
    cancel.addEventListener("click", () => this.close());
    const save = right.createEl("button", { cls: "nj-btn nj-btn-primary", text: "保存" });
    save.type = "button";
    save.addEventListener("click", async () => {
      if (!this.name.trim()) {
        new Notice("请填写账户名称");
        return;
      }
      await this.service.saveAccount({
        id: this.existing?.id,
        name: this.name.trim(),
        market: this.market,
        kind: this.kind,
        currency: this.currency,
        initialBalance: Number(this.initialBalance) || 0,
        riskPerTradePct: Number(this.riskPerTradePct) || undefined,
        maxDailyLoss: Number(this.maxDailyLoss) || undefined,
        color: this.color,
        note: this.note
      });
      new Notice(this.existing ? "交易账户已更新" : "交易账户已添加");
      this.close();
    });
  }
}

export class TradeEditModal extends Modal {
  private accountId: string;
  private market: MarketType;
  private symbol: string;
  private direction: TradeDirection;
  private status: TradeStatus;
  private entryTime: string;
  private entryPriceStr: string;
  private exitTime: string;
  private exitPriceStr: string;
  private quantityStr: string;
  private stopLossStr: string;
  private takeProfitStr: string;
  private commissionStr: string;
  private pnlStr: string;
  private session: TradingSession;
  private setups: Set<string>;
  private emotions: Set<string>;
  private rating: number;
  private defaultTimeframe: Timeframe;
  private entryReason: string;
  private exitReview: string;
  private lessons: string;
  private linkedNotePath: string;
  private pnlManuallyEdited = false;
  private sessionManuallyEdited = false;

  constructor(
    app: App,
    private readonly service: JournalService,
    private readonly existing?: TradeRecord,
    defaultAccountId?: string,
    private readonly onSaved?: (trade: TradeRecord) => void
  ) {
    super(app);
    const accounts = service.getAccounts();
    const acc =
      (existing?.accountId ? service.getAccountById(existing.accountId) : undefined) ??
      (defaultAccountId ? service.getAccountById(defaultAccountId) : undefined) ??
      accounts[0];

    this.accountId = acc?.id ?? "";
    this.market = existing?.market ?? acc?.market ?? "cme";
    this.symbol = existing?.symbol ?? QUICK_SYMBOLS[this.market][0] ?? "NQ";
    this.direction = existing?.direction ?? "long";
    this.status = existing?.status ?? "closed";
    this.entryTime = existing?.entryTime ?? nowLocalDateTimeInput();
    this.entryPriceStr = existing ? String(existing.entryPrice) : "";
    this.exitTime = existing?.exitTime ?? nowLocalDateTimeInput();
    this.exitPriceStr = existing?.exitPrice !== undefined ? String(existing.exitPrice) : "";
    this.quantityStr = existing ? String(existing.quantity) : "1";
    this.stopLossStr = existing?.stopLoss !== undefined ? String(existing.stopLoss) : "";
    this.takeProfitStr = existing?.takeProfit !== undefined ? String(existing.takeProfit) : "";
    this.commissionStr = existing ? String(existing.commission) : "0";
    this.pnlStr = existing ? String(existing.pnl) : "";
    this.pnlManuallyEdited = Boolean(existing);
    this.sessionManuallyEdited = Boolean(existing);
    this.session = existing?.session ?? detectSessionFromLocalTime(this.entryTime);
    this.setups = new Set(existing?.setups ?? []);
    this.emotions = new Set(existing?.emotions ?? []);
    this.rating = existing?.rating ?? 4;
    this.defaultTimeframe = existing?.defaultTimeframe ?? "15m";
    this.entryReason = existing?.entryReason ?? "";
    this.exitReview = existing?.exitReview ?? "";
    this.lessons = existing?.lessons ?? "";
    this.linkedNotePath = existing?.linkedNotePath ?? "";
  }

  onOpen(): void {
    this.modalEl.addClass("nj-modal");
    this.modalEl.addClass("nj-modal-wide");
    this.render();
  }

  private autoCalcPnl(pnlInp?: HTMLInputElement): void {
    if (this.pnlManuallyEdited || this.status !== "closed") return;
    const ep = Number(this.entryPriceStr);
    const xp = Number(this.exitPriceStr);
    const qty = Number(this.quantityStr) || 1;
    const comm = Number(this.commissionStr) || 0;
    if (Number.isFinite(ep) && Number.isFinite(xp) && ep > 0 && xp > 0) {
      const est = estimatePnl({
        market: this.market,
        symbol: this.symbol,
        direction: this.direction,
        entryPrice: ep,
        exitPrice: xp,
        quantity: qty,
        commission: comm
      });
      this.pnlStr = String(est);
      if (pnlInp) pnlInp.value = this.pnlStr;
    }
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: this.existing ? `编辑交易 · ${this.existing.symbol}` : "记录一笔交易" });

    const accounts = this.service.getAccounts();
    if (accounts.length === 0) {
      contentEl.createDiv({
        cls: "nj-warn-box",
        text: "请先添加一个交易账户（如 Topstep / IBKR / Binance），再记录交易。"
      });
      const addAcc = contentEl.createEl("button", { cls: "nj-btn nj-btn-primary", text: "+ 立即添加交易账户" });
      addAcc.type = "button";
      addAcc.addEventListener("click", () => {
        this.close();
        new TradingAccountModal(this.app, this.service).open();
      });
      return;
    }

    // Row 1: Account, Market, Direction
    const r1 = contentEl.createDiv({ cls: "nj-form-grid-3" });
    const fAcc = r1.createDiv({ cls: "nj-field" });
    fAcc.createEl("label", { text: "交易账户" });
    const accSel = fAcc.createEl("select", { cls: "nj-select" });
    for (const a of accounts) {
      const opt = accSel.createEl("option", { value: a.id, text: `${a.name} (${MARKET_META[a.market].label})` });
      if (a.id === this.accountId) opt.selected = true;
    }
    accSel.addEventListener("change", () => {
      this.accountId = accSel.value;
      const found = this.service.getAccountById(this.accountId);
      if (found) {
        this.market = found.market;
        if (!this.existing) this.symbol = QUICK_SYMBOLS[this.market][0] ?? this.symbol;
      }
      this.render();
    });

    const fMkt = r1.createDiv({ cls: "nj-field" });
    fMkt.createEl("label", { text: "市场（决定 K 线数据源）" });
    const mktSel = fMkt.createEl("select", { cls: "nj-select" });
    for (const [k, meta] of Object.entries(MARKET_META)) {
      const opt = mktSel.createEl("option", { value: k, text: meta.label });
      if (k === this.market) opt.selected = true;
    }
    mktSel.addEventListener("change", () => {
      this.market = mktSel.value as MarketType;
      this.render();
    });

    const fDir = r1.createDiv({ cls: "nj-field" });
    fDir.createEl("label", { text: "方向 / 状态" });
    const dirRow = fDir.createDiv({ cls: "nj-inline-2" });
    const dirSel = dirRow.createEl("select", { cls: "nj-select" });
    for (const [k, lbl] of [
      ["long", "做多 Long"],
      ["short", "做空 Short"]
    ] as const) {
      const opt = dirSel.createEl("option", { value: k, text: lbl });
      if (k === this.direction) opt.selected = true;
    }
    dirSel.addEventListener("change", () => {
      this.direction = dirSel.value as TradeDirection;
      this.autoCalcPnl(pnlInp);
    });

    const stSel = dirRow.createEl("select", { cls: "nj-select" });
    for (const [k, lbl] of [
      ["closed", "已平仓"],
      ["open", "持仓中"]
    ] as const) {
      const opt = stSel.createEl("option", { value: k, text: lbl });
      if (k === this.status) opt.selected = true;
    }
    stSel.addEventListener("change", () => {
      this.status = stSel.value as TradeStatus;
      this.render();
    });

    // Row 2: Symbol + Quick symbol chips
    const fSym = contentEl.createDiv({ cls: "nj-field" });
    fSym.createEl("label", { text: "交易品种代码 *（CME 如 NQ/ES/GC/CL，美股如 NVDA/TSLA，加密如 BTCUSDT）" });
    const symInp = fSym.createEl("input", { cls: "nj-input", type: "text", attr: { placeholder: "NQ / NVDA / BTCUSDT" } });
    symInp.value = this.symbol;
    symInp.addEventListener("input", () => (this.symbol = symInp.value.toUpperCase()));

    const qChips = fSym.createDiv({ cls: "nj-chip-row" });
    for (const sym of QUICK_SYMBOLS[this.market]) {
      const chip = qChips.createEl("button", {
        cls: `nj-tag-chip ${this.symbol === sym ? "is-selected" : ""}`,
        text: sym
      });
      chip.type = "button";
      chip.addEventListener("click", () => {
        this.symbol = sym;
        symInp.value = sym;
        qChips.querySelectorAll(".nj-tag-chip").forEach((el) => el.removeClass("is-selected"));
        chip.addClass("is-selected");
      });
    }

    // Row 3: Entry Time, Entry Price, Exit Time, Exit Price
    const r3 = contentEl.createDiv({ cls: "nj-form-grid" });
    const fEt = r3.createDiv({ cls: "nj-field" });
    fEt.createEl("label", { text: "进场时间（本地时间，用于定位 K 线）" });
    const etInp = fEt.createEl("input", { cls: "nj-input", type: "datetime-local" });
    etInp.value = this.entryTime;
    etInp.addEventListener("change", () => {
      this.entryTime = etInp.value;
      if (!this.sessionManuallyEdited) {
        this.session = detectSessionFromLocalTime(this.entryTime);
        if (sessSel) sessSel.value = this.session;
      }
    });

    const fEp = r3.createDiv({ cls: "nj-field" });
    fEp.createEl("label", { text: "进场价格 *" });
    const epInp = fEp.createEl("input", { cls: "nj-input", type: "number", attr: { step: "any", placeholder: "例如：21450.25" } });
    epInp.value = this.entryPriceStr;
    epInp.addEventListener("input", () => {
      this.entryPriceStr = epInp.value;
      this.autoCalcPnl(pnlInp);
    });

    if (this.status === "closed") {
      const fXt = r3.createDiv({ cls: "nj-field" });
      fXt.createEl("label", { text: "出场时间" });
      const xtInp = fXt.createEl("input", { cls: "nj-input", type: "datetime-local" });
      xtInp.value = this.exitTime;
      xtInp.addEventListener("change", () => (this.exitTime = xtInp.value));

      const fXp = r3.createDiv({ cls: "nj-field" });
      fXp.createEl("label", { text: "出场价格" });
      const xpInp = fXp.createEl("input", { cls: "nj-input", type: "number", attr: { step: "any", placeholder: "例如：21520.00" } });
      xpInp.value = this.exitPriceStr;
      xpInp.addEventListener("input", () => {
        this.exitPriceStr = xpInp.value;
        this.autoCalcPnl(pnlInp);
      });
    }

    // Row 4: Quantity, SL, TP, Commission, Net PnL
    const r4 = contentEl.createDiv({ cls: "nj-form-grid-3" });
    const fQty = r4.createDiv({ cls: "nj-field" });
    fQty.createEl("label", { text: "手数 / 股数 / 数量" });
    const qtyInp = fQty.createEl("input", { cls: "nj-input", type: "number", attr: { step: "any", min: "0.0001" } });
    qtyInp.value = this.quantityStr;
    qtyInp.addEventListener("input", () => {
      this.quantityStr = qtyInp.value;
      this.autoCalcPnl(pnlInp);
    });

    const fSl = r4.createDiv({ cls: "nj-field" });
    fSl.createEl("label", { text: "止损价 SL（用于算 R 倍数与画线）" });
    const slInp = fSl.createEl("input", { cls: "nj-input", type: "number", attr: { step: "any", placeholder: "可选" } });
    slInp.value = this.stopLossStr;
    slInp.addEventListener("input", () => (this.stopLossStr = slInp.value));

    const fTp = r4.createDiv({ cls: "nj-field" });
    fTp.createEl("label", { text: "止盈价 TP（画线参考）" });
    const tpInp = fTp.createEl("input", { cls: "nj-input", type: "number", attr: { step: "any", placeholder: "可选" } });
    tpInp.value = this.takeProfitStr;
    tpInp.addEventListener("input", () => (this.takeProfitStr = tpInp.value));

    const r5 = contentEl.createDiv({ cls: "nj-form-grid-3" });
    const fPnl = r5.createDiv({ cls: "nj-field" });
    fPnl.createEl("label", { text: "净盈亏 PnL" });
    const pnlRow = fPnl.createDiv({ cls: "nj-pnl-row" });
    const pnlInp = pnlRow.createEl("input", {
      cls: "nj-input",
      type: "number",
      attr: { step: "0.01", placeholder: "例如：650 或 -200" }
    });
    pnlInp.value = this.pnlStr;
    pnlInp.addEventListener("input", () => {
      this.pnlStr = pnlInp.value;
      this.pnlManuallyEdited = true;
    });

    const calcBtn = pnlRow.createEl("button", {
      cls: "nj-btn nj-btn-sm",
      text: "自动计算",
      attr: { title: "根据进场价、出场价、方向、数量与合约点值自动计算" }
    });
    calcBtn.type = "button";
    calcBtn.addEventListener("click", () => {
      const ep = Number(this.entryPriceStr);
      const xp = Number(this.exitPriceStr);
      const qty = Number(this.quantityStr) || 1;
      const comm = Number(this.commissionStr) || 0;
      if (!Number.isFinite(ep) || ep <= 0 || !Number.isFinite(xp) || xp <= 0) {
        new Notice("请先填写有效的进场价和出场价");
        return;
      }
      const est = estimatePnl({
        market: this.market,
        symbol: this.symbol,
        direction: this.direction,
        entryPrice: ep,
        exitPrice: xp,
        quantity: qty,
        commission: comm
      });
      this.pnlManuallyEdited = false;
      this.pnlStr = String(est);
      pnlInp.value = this.pnlStr;
      new Notice(`已自动计算净盈亏：${est >= 0 ? "+" : ""}${est}`);
    });

    const fSess = r5.createDiv({ cls: "nj-field" });
    fSess.createEl("label", { text: "交易时段（按进场时间自动识别）" });
    const sessSel = fSess.createEl("select", { cls: "nj-select" });
    for (const [k, lbl] of Object.entries(SESSION_LABELS)) {
      const opt = sessSel.createEl("option", { value: k, text: lbl });
      if (k === this.session) opt.selected = true;
    }
    sessSel.addEventListener("change", () => {
      this.session = sessSel.value as TradingSession;
      this.sessionManuallyEdited = true;
    });

    const fTf = r5.createDiv({ cls: "nj-field" });
    fTf.createEl("label", { text: "默认复盘 K 线周期" });
    const tfSel = fTf.createEl("select", { cls: "nj-select" });
    for (const tf of TIMEFRAMES) {
      const opt = tfSel.createEl("option", { value: tf, text: tf });
      if (tf === this.defaultTimeframe) opt.selected = true;
    }
    tfSel.addEventListener("change", () => (this.defaultTimeframe = tfSel.value as Timeframe));

    // Setup tags (ICT + Classic)
    const fSetups = contentEl.createDiv({ cls: "nj-field" });
    fSetups.createEl("label", { text: "策略模型 / Setup（可多选）" });
    const setupChips = fSetups.createDiv({ cls: "nj-chip-row" });
    for (const s of DEFAULT_SETUP_PRESETS) {
      const chip = setupChips.createEl("button", {
        cls: `nj-tag-chip ${this.setups.has(s) ? "is-selected" : ""}`,
        text: s
      });
      chip.type = "button";
      chip.addEventListener("click", () => {
        if (this.setups.has(s)) this.setups.delete(s);
        else this.setups.add(s);
        chip.toggleClass("is-selected", this.setups.has(s));
      });
    }

    // Emotion tags + Execution Rating
    const fEmo = contentEl.createDiv({ cls: "nj-field" });
    fEmo.createEl("label", { text: "心态与执行纪律" });
    const emoChips = fEmo.createDiv({ cls: "nj-chip-row" });
    for (const em of DEFAULT_EMOTION_PRESETS) {
      const chip = emoChips.createEl("button", {
        cls: `nj-tag-chip ${this.emotions.has(em) ? "is-selected" : ""}`,
        text: em
      });
      chip.type = "button";
      chip.addEventListener("click", () => {
        if (this.emotions.has(em)) this.emotions.delete(em);
        else this.emotions.add(em);
        chip.toggleClass("is-selected", this.emotions.has(em));
      });
    }

    // Review textareas
    const r6 = contentEl.createDiv({ cls: "nj-form-grid" });
    const fReason = r6.createDiv({ cls: "nj-field" });
    fReason.createEl("label", { text: "进场逻辑 / 市场结构" });
    const reasonTa = fReason.createEl("textarea", {
      cls: "nj-textarea",
      attr: { rows: "2", placeholder: "例如：扫掉伦敦低点流动性后出现 5m MSS + FVG 回踩入场..." }
    });
    reasonTa.value = this.entryReason;
    reasonTa.addEventListener("input", () => (this.entryReason = reasonTa.value));

    const fLesson = r6.createDiv({ cls: "nj-field" });
    fLesson.createEl("label", { text: "出场复盘 & 改进点" });
    const lessonTa = fLesson.createEl("textarea", {
      cls: "nj-textarea",
      attr: { rows: "2", placeholder: "例如：止盈略早，下次可留底仓博弈 HTF DOL..." }
    });
    lessonTa.value = this.lessons;
    lessonTa.addEventListener("input", () => (this.lessons = lessonTa.value));

    // Linked Obsidian note
    const fLink = contentEl.createDiv({ cls: "nj-field" });
    fLink.createEl("label", { text: "关联 Obsidian 复盘笔记（可选）" });
    const listId = `nj-notes-${Date.now()}`;
    const linkInp = fLink.createEl("input", {
      cls: "nj-input",
      type: "text",
      attr: { list: listId, placeholder: "输入笔记名搜索..." }
    });
    linkInp.value = this.linkedNotePath;
    linkInp.addEventListener("input", () => (this.linkedNotePath = linkInp.value.trim()));
    const dl = fLink.createEl("datalist", { attr: { id: listId } });
    for (const f of this.app.vault.getMarkdownFiles().slice(0, 300)) {
      dl.createEl("option", { attr: { value: f.path } });
    }

    const actions = contentEl.createDiv({ cls: "nj-modal-actions" });
    if (this.existing) {
      const del = actions.createEl("button", { cls: "nj-btn nj-btn-danger", text: "删除交易" });
      del.type = "button";
      del.addEventListener("click", async () => {
        await this.service.deleteTrade(this.existing!.id);
        new Notice("已删除交易记录");
        this.close();
      });
    }
    const right = actions.createDiv({ cls: "nj-modal-actions-right" });
    const cancel = right.createEl("button", { cls: "nj-btn", text: "取消" });
    cancel.type = "button";
    cancel.addEventListener("click", () => this.close());
    const save = right.createEl("button", { cls: "nj-btn nj-btn-primary", text: "保存并复盘" });
    save.type = "button";
    save.addEventListener("click", async () => {
      const ep = Number(this.entryPriceStr);
      if (!this.symbol.trim() || !Number.isFinite(ep) || ep <= 0) {
        new Notice("请填写有效的品种代码和进场价格");
        return;
      }
      const xp = this.status === "closed" && this.exitPriceStr.trim() ? Number(this.exitPriceStr) : undefined;
      const sl = this.stopLossStr.trim() ? Number(this.stopLossStr) : undefined;
      const tp = this.takeProfitStr.trim() ? Number(this.takeProfitStr) : undefined;
      const pnl = Number(this.pnlStr) || 0;
      const rMultiple = computeRMultiple({
        direction: this.direction,
        entryPrice: ep,
        exitPrice: xp,
        stopLoss: sl
      });

      const saved = await this.service.saveTrade({
        id: this.existing?.id,
        accountId: this.accountId,
        market: this.market,
        symbol: this.symbol.trim().toUpperCase(),
        direction: this.direction,
        status: this.status,
        entryTime: this.entryTime,
        entryPrice: ep,
        exitTime: this.status === "closed" ? this.exitTime : undefined,
        exitPrice: xp,
        quantity: Number(this.quantityStr) || 1,
        stopLoss: sl,
        takeProfit: tp,
        commission: Number(this.commissionStr) || 0,
        pnl,
        rMultiple,
        session: this.session,
        setups: Array.from(this.setups),
        emotions: Array.from(this.emotions),
        rating: this.rating,
        defaultTimeframe: this.defaultTimeframe,
        entryReason: this.entryReason,
        exitReview: this.exitReview,
        lessons: this.lessons,
        linkedNotePath: this.linkedNotePath || undefined
      });
      new Notice("交易已保存");
      this.onSaved?.(saved);
      this.close();
    });
  }
}

export function openLinkedJournalNote(app: App, path: string): void {
  const f = app.vault.getAbstractFileByPath(path);
  if (f instanceof TFile) {
    void app.workspace.getLeaf("tab").openFile(f);
  } else {
    new Notice("未找到关联笔记");
  }
}
