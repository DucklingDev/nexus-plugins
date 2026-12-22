import { Notice, setIcon } from "obsidian";
import {
  FINANCE_EMOJI_ICONS,
  FINANCE_LUCIDE_ICONS,
  compressImageFileToIconDataUrl,
  extractEmoji,
  isEmojiIcon,
  isImageIcon
} from "../models/icons";

export function renderFinanceIcon(el: HTMLElement, icon?: string, fallback = "tag"): void {
  el.empty();
  const val = icon || fallback;
  if (isImageIcon(val)) {
    const img = el.createEl("img", { cls: "nf-custom-icon-img", attr: { src: val, alt: "" } });
    img.draggable = false;
    return;
  }
  if (isEmojiIcon(val)) {
    el.createSpan({ cls: "nf-emoji-icon", text: extractEmoji(val) });
    return;
  }
  setIcon(el, val);
}

export function renderIconPicker(
  parent: HTMLElement,
  currentIcon: string,
  onSelect: (nextIcon: string) => void
): void {
  let mode: "lucide" | "emoji" | "upload" = isImageIcon(currentIcon)
    ? "upload"
    : isEmojiIcon(currentIcon)
      ? "emoji"
      : "lucide";

  const wrap = parent.createDiv({ cls: "nf-icon-picker" });

  const renderBody = () => {
    wrap.empty();

    const tabs = wrap.createDiv({ cls: "nf-icon-picker-tabs" });
    for (const [id, label] of [
      ["lucide", "内置图标"],
      ["emoji", "表情图标"],
      ["upload", "上传图标"]
    ] as const) {
      const btn = tabs.createEl("button", {
        cls: `nf-icon-tab ${mode === id ? "is-active" : ""}`,
        text: label
      });
      btn.type = "button";
      btn.addEventListener("click", () => {
        mode = id;
        renderBody();
      });
    }

    if (mode === "lucide") {
      const grid = wrap.createDiv({ cls: "nf-icon-grid" });
      for (const item of FINANCE_LUCIDE_ICONS) {
        const cell = grid.createEl("button", {
          cls: `nf-icon-cell ${currentIcon === item.lucide ? "is-selected" : ""}`,
          attr: { title: item.label }
        });
        cell.type = "button";
        setIcon(cell, item.lucide);
        cell.addEventListener("click", () => {
          currentIcon = item.lucide;
          onSelect(item.lucide);
          renderBody();
        });
      }
    } else if (mode === "emoji") {
      const grid = wrap.createDiv({ cls: "nf-icon-grid" });
      for (const item of FINANCE_EMOJI_ICONS) {
        const val = `emoji:${item.emoji}`;
        const cell = grid.createEl("button", {
          cls: `nf-icon-cell nf-emoji-cell ${currentIcon === val ? "is-selected" : ""}`,
          text: item.emoji,
          attr: { title: item.label }
        });
        cell.type = "button";
        cell.addEventListener("click", () => {
          currentIcon = val;
          onSelect(val);
          renderBody();
        });
      }
    } else {
      const uploadBox = wrap.createDiv({ cls: "nf-icon-upload-box" });
      const preview = uploadBox.createDiv({ cls: "nf-icon-upload-preview" });
      renderFinanceIcon(preview, currentIcon, "image");

      const right = uploadBox.createDiv({ cls: "nf-icon-upload-info" });
      right.createDiv({
        cls: "nf-icon-upload-tip",
        text: "支持 PNG / JPG / WebP / SVG，自动压缩为 96×96 并跨端同步"
      });

      const fileInput = right.createEl("input", {
        type: "file",
        attr: { accept: "image/png,image/jpeg,image/webp,image/svg+xml" }
      });
      fileInput.style.display = "none";

      const pickBtn = right.createEl("button", {
        cls: "nf-btn nf-btn-sm",
        text: isImageIcon(currentIcon) ? "更换自定义图标" : "选择图片上传"
      });
      pickBtn.type = "button";
      pickBtn.addEventListener("click", () => fileInput.click());

      fileInput.addEventListener("change", async () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        try {
          const dataUrl = await compressImageFileToIconDataUrl(file, 96);
          currentIcon = dataUrl;
          onSelect(dataUrl);
          new Notice("自定义图标已上传");
          renderBody();
        } catch {
          new Notice("图标处理失败，请换一张图片重试");
        }
      });
    }
  };

  renderBody();
}
