import { type App, setIcon } from "obsidian";

/**
 * Pure fullscreen overlay lightbox mounted directly on document.body,
 * completely independent of Obsidian's Modal chrome (guaranteed zero stray close-X buttons).
 */
export class ImageLightboxModal {
  private index: number;
  private zoomed = false;
  private touchStartX = 0;

  private overlayEl: HTMLDivElement | null = null;
  private imgEl!: HTMLImageElement;
  private counterEl!: HTMLSpanElement;
  private thumbEls: HTMLButtonElement[] = [];
  private keyHandler: ((e: KeyboardEvent) => void) | null = null;

  constructor(
    _app: App,
    private readonly imageUrls: string[],
    startIndex = 0
  ) {
    this.index = Math.max(0, Math.min(startIndex, imageUrls.length - 1));
  }

  open(): void {
    if (this.overlayEl) return;

    const overlay = document.body.createDiv({ cls: "ni-pure-lightbox" });
    this.overlayEl = overlay;

    // Top subtle counter (only shown for multi-image moments)
    const topBar = overlay.createDiv({ cls: "ni-lightbox-top" });
    this.counterEl = topBar.createSpan({ cls: "ni-lightbox-counter" });

    // Center stage
    const stage = overlay.createDiv({ cls: "ni-lightbox-stage" });

    if (this.imageUrls.length > 1) {
      const prevBtn = stage.createEl("button", {
        cls: "ni-lightbox-nav is-prev",
        attr: { type: "button", "aria-label": "上一张" }
      });
      setIcon(prevBtn, "chevron-left");
      prevBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.step(-1);
      });
    }

    const imgWrap = stage.createDiv({ cls: "ni-lightbox-img-wrap" });
    this.imgEl = imgWrap.createEl("img", { cls: "ni-lightbox-img" });
    this.imgEl.addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggleZoom();
    });

    if (this.imageUrls.length > 1) {
      const nextBtn = stage.createEl("button", {
        cls: "ni-lightbox-nav is-next",
        attr: { type: "button", "aria-label": "下一张" }
      });
      setIcon(nextBtn, "chevron-right");
      nextBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.step(1);
      });
    }

    // Mobile horizontal swipe
    stage.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length === 1) {
          this.touchStartX = e.touches[0]!.clientX;
        }
      },
      { passive: true }
    );
    stage.addEventListener(
      "touchend",
      (e) => {
        if (this.zoomed || e.changedTouches.length !== 1) return;
        const deltaX = e.changedTouches[0]!.clientX - this.touchStartX;
        if (Math.abs(deltaX) > 48) {
          this.step(deltaX < 0 ? 1 : -1);
        }
      },
      { passive: true }
    );

    // Click anywhere outside the image to close
    overlay.addEventListener("click", () => this.close());

    // Bottom thumbnails for multi-image
    this.thumbEls = [];
    if (this.imageUrls.length > 1) {
      const strip = overlay.createDiv({ cls: "ni-lightbox-thumbs" });
      this.imageUrls.forEach((url, idx) => {
        const btn = strip.createEl("button", {
          cls: "ni-lightbox-thumb",
          attr: { type: "button", "aria-label": `第 ${idx + 1} 张` }
        });
        const thumbImg = btn.createEl("img");
        thumbImg.src = url;
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.index = idx;
          this.zoomed = false;
          this.renderCurrent();
        });
        this.thumbEls.push(btn);
      });
    }

    this.keyHandler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        this.close();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        this.step(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        this.step(1);
      }
    };
    window.addEventListener("keydown", this.keyHandler);

    this.renderCurrent();
  }

  close(): void {
    if (this.keyHandler) {
      window.removeEventListener("keydown", this.keyHandler);
      this.keyHandler = null;
    }
    if (this.overlayEl) {
      this.overlayEl.remove();
      this.overlayEl = null;
    }
  }

  private step(delta: number): void {
    if (this.imageUrls.length <= 1) return;
    this.index = (this.index + delta + this.imageUrls.length) % this.imageUrls.length;
    this.zoomed = false;
    this.renderCurrent();
  }

  private toggleZoom(): void {
    this.zoomed = !this.zoomed;
    this.imgEl.toggleClass("is-zoomed", this.zoomed);
  }

  private renderCurrent(): void {
    const src = this.imageUrls[this.index] ?? "";
    this.imgEl.src = src;
    this.imgEl.toggleClass("is-zoomed", this.zoomed);

    if (this.imageUrls.length > 1) {
      this.counterEl.setText(`${this.index + 1} / ${this.imageUrls.length}`);
      this.counterEl.removeClass("is-hidden");
    } else {
      this.counterEl.addClass("is-hidden");
    }

    this.thumbEls.forEach((el, idx) => {
      el.toggleClass("is-active", idx === this.index);
    });
  }
}
