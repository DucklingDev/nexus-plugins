import { App, Modal, Notice } from "obsidian";
import type { ReaderService } from "../core/reader-service";
import type { AnnotationColor } from "../models/reader";

const COLORS: Array<{ id: AnnotationColor; hex: string; label: string }> = [
  { id: "amber", hex: "#f59e0b", label: "琥珀黄" },
  { id: "green", hex: "#10b981", label: "翠绿" },
  { id: "blue", hex: "#3b82f6", label: "晴空蓝" },
  { id: "pink", hex: "#ec4899", label: "玫瑰粉" }
];

export class AnnotationModal extends Modal {
  private quoteVal: string;
  private commentVal = "";
  private colorVal: AnnotationColor = "amber";

  constructor(
    app: App,
    private readonly service: ReaderService,
    private readonly opts: {
      bookPath: string;
      locatorLabel: string;
      locationIndex: number;
      initialQuote?: string;
      onSaved?: () => void;
    }
  ) {
    super(app);
    this.quoteVal = (opts.initialQuote ?? "").trim();
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("nr-modal");

    contentEl.createEl("h3", {
      cls: "nr-modal-title",
      text: `添加书签 / 批注 · ${this.opts.locatorLabel}`
    });

    contentEl.createEl("label", { cls: "nr-label", text: "摘录原文（可选）" });
    const quoteEl = contentEl.createEl("textarea", {
      cls: "nr-textarea",
      placeholder: "粘贴或输入书中的精彩句子…",
      attr: { rows: "3" }
    });
    quoteEl.value = this.quoteVal;
    quoteEl.addEventListener("input", () => {
      this.quoteVal = quoteEl.value;
    });

    contentEl.createEl("label", { cls: "nr-label", text: "你的批注 / 想法" });
    const commentEl = contentEl.createEl("textarea", {
      cls: "nr-textarea",
      placeholder: "写下这一页的思考或总结…",
      attr: { rows: "3" }
    });
    commentEl.addEventListener("input", () => {
      this.commentVal = commentEl.value;
    });

    const colorRow = contentEl.createDiv({ cls: "nr-color-row" });
    const swatches: HTMLButtonElement[] = [];
    for (const c of COLORS) {
      const btn = colorRow.createEl("button", {
        cls: `nr-swatch${this.colorVal === c.id ? " is-active" : ""}`,
        attr: { type: "button", title: c.label }
      });
      btn.style.backgroundColor = c.hex;
      btn.addEventListener("click", () => {
        this.colorVal = c.id;
        swatches.forEach((s) => s.removeClass("is-active"));
        btn.addClass("is-active");
      });
      swatches.push(btn);
    }

    const footer = contentEl.createDiv({ cls: "nr-modal-footer" });
    footer.createEl("button", { text: "取消", attr: { type: "button" } }).addEventListener("click", () => this.close());
    const saveBtn = footer.createEl("button", {
      cls: "mod-cta",
      text: "保存",
      attr: { type: "button" }
    });
    saveBtn.addEventListener("click", async () => {
      await this.service.addAnnotation({
        bookPath: this.opts.bookPath,
        locatorLabel: this.opts.locatorLabel,
        locationIndex: this.opts.locationIndex,
        quote: this.quoteVal,
        comment: this.commentVal || (this.quoteVal ? "" : "书签标记"),
        color: this.colorVal
      });
      new Notice("已保存书签与批注");
      this.opts.onSaved?.();
      this.close();
    });

    window.setTimeout(() => (this.quoteVal ? commentEl.focus() : quoteEl.focus()), 20);
  }
}
