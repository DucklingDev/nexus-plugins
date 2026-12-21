import { App, Modal, Notice } from "obsidian";
import type { TodoService } from "../core/todo-service";
import {
  INBOX_LIST_ID,
  LIST_COLORS,
  PRIORITY_LABELS,
  type TaskPriority,
  type TodoGoal,
  type TodoList,
  type TodoTask,
  parseTaskDateFromTitle,
  todayDateString
} from "../models/todo";
import {
  attachResilientTaskImage,
  openTodoImageLightbox,
  resolveVaultImageUrl,
  saveTaskImageToVault
} from "./image-utils";

export class TaskEditorModal extends Modal {
  private titleVal: string;
  private notesVal: string;
  private imagesVal: string[];
  private listIdVal: string;
  private goalIdVal: string;
  private dueDateVal: string;
  private priorityVal: TaskPriority;
  private imageGridEl!: HTMLDivElement;
  private uploading = false;

  constructor(
    app: App,
    private readonly service: TodoService,
    private readonly opts: {
      mode: "create" | "edit";
      task?: TodoTask;
      defaultListId?: string;
      defaultGoalId?: string | null;
      defaultDueDate?: string | null;
    }
  ) {
    super(app);
    this.titleVal = opts.task?.title ?? "";
    this.notesVal = opts.task?.notes ?? "";
    this.imagesVal = [...(opts.task?.images ?? [])];
    this.listIdVal = opts.task?.listId ?? opts.defaultListId ?? INBOX_LIST_ID;
    this.goalIdVal = opts.task?.goalId ?? opts.defaultGoalId ?? "";
    this.dueDateVal = opts.task?.dueDate ?? opts.defaultDueDate ?? "";
    this.priorityVal = opts.task?.priority ?? 0;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("nt-modal");

    contentEl.createEl("h3", {
      cls: "nt-modal-title",
      text: this.opts.mode === "edit" ? "编辑任务" : "新建任务"
    });

    const titleInput = contentEl.createEl("input", {
      type: "text",
      cls: "nt-input nt-title-input",
      placeholder: "准备做什么？",
      value: this.titleVal
    });
    titleInput.addEventListener("input", () => {
      this.titleVal = titleInput.value;
    });

    const notesInput = contentEl.createEl("textarea", {
      cls: "nt-textarea",
      placeholder: "备注（可选，支持直接 Ctrl/Cmd+V 粘贴图片）",
      attr: { rows: "3" }
    });
    notesInput.value = this.notesVal;
    notesInput.addEventListener("input", () => {
      this.notesVal = notesInput.value;
    });

    // Image attachments strip (paste / drag-drop / file picker)
    const fileInput = contentEl.createEl("input", {
      type: "file",
      attr: { accept: "image/*", multiple: "true", style: "display:none" }
    });

    const addImageFiles = async (files: File[]) => {
      const imageFiles = files.filter((f) => f.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(f.name));
      if (imageFiles.length === 0 || this.uploading) return;
      this.uploading = true;
      this.renderImages(fileInput);
      try {
        for (const file of imageFiles) {
          const savedPath = await saveTaskImageToVault(this.app, file);
          this.imagesVal.push(savedPath);
        }
      } catch (err) {
        new Notice(`图片保存失败：${String(err)}`);
      } finally {
        this.uploading = false;
        this.renderImages(fileInput);
      }
    };

    fileInput.addEventListener("change", () => {
      const list = fileInput.files ? Array.from(fileInput.files) : [];
      fileInput.value = "";
      void addImageFiles(list);
    });

    contentEl.addEventListener("paste", (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const pastedImages: File[] = [];
      for (const item of Array.from(items)) {
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) pastedImages.push(file);
        }
      }
      if (pastedImages.length > 0) {
        e.preventDefault();
        void addImageFiles(pastedImages);
      }
    });

    contentEl.addEventListener("dragover", (e: DragEvent) => {
      e.preventDefault();
    });
    contentEl.addEventListener("drop", (e: DragEvent) => {
      const dropped = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
      if (dropped.some((f) => f.type.startsWith("image/"))) {
        e.preventDefault();
        void addImageFiles(dropped);
      }
    });

    this.imageGridEl = contentEl.createDiv({ cls: "nt-img-grid" });
    this.renderImages(fileInput);

    const grid = contentEl.createDiv({ cls: "nt-form-grid" });

    // List selector
    const listField = grid.createDiv({ cls: "nt-field" });
    listField.createEl("label", { text: "清单" });
    const listSelect = listField.createEl("select", { cls: "dropdown nt-select" });
    listSelect.createEl("option", { value: INBOX_LIST_ID, text: "收集箱" });
    for (const l of this.service.getActiveLists()) {
      listSelect.createEl("option", { value: l.id, text: l.name });
    }
    listSelect.value = this.listIdVal;
    listSelect.addEventListener("change", () => {
      this.listIdVal = listSelect.value;
    });

    // Priority selector
    const prioField = grid.createDiv({ cls: "nt-field" });
    prioField.createEl("label", { text: "优先级" });
    const prioSelect = prioField.createEl("select", { cls: "dropdown nt-select" });
    ([0, 1, 2, 3] as TaskPriority[]).forEach((p) => {
      prioSelect.createEl("option", { value: String(p), text: PRIORITY_LABELS[p] });
    });
    prioSelect.value = String(this.priorityVal);
    prioSelect.addEventListener("change", () => {
      this.priorityVal = Number(prioSelect.value) as TaskPriority;
    });

    // Long-Term Goal selector
    const activeGoals = this.service.getActiveGoals(false);
    if (activeGoals.length > 0 || this.goalIdVal) {
      const goalField = contentEl.createDiv({ cls: "nt-field nt-goal-field" });
      goalField.createEl("label", { text: "关联长期目标（可选）" });
      const goalSelect = goalField.createEl("select", { cls: "dropdown nt-select" });
      goalSelect.createEl("option", { value: "", text: "不关联长期目标" });
      for (const g of activeGoals) {
        goalSelect.createEl("option", { value: g.id, text: g.title });
      }
      goalSelect.value = this.goalIdVal;
      goalSelect.addEventListener("change", () => {
        this.goalIdVal = goalSelect.value;
      });
    }

    // Due date field + quick chips
    const dateField = contentEl.createDiv({ cls: "nt-field nt-date-field" });
    dateField.createEl("label", { text: "截止日期" });
    const dateRow = dateField.createDiv({ cls: "nt-date-row" });
    const dateInput = dateRow.createEl("input", {
      type: "date",
      cls: "nt-input",
      value: this.dueDateVal
    });
    dateInput.addEventListener("input", () => {
      this.dueDateVal = dateInput.value;
    });

    const todayBtn = dateRow.createEl("button", { cls: "nt-chip-btn", text: "今天", attr: { type: "button" } });
    todayBtn.addEventListener("click", () => {
      this.dueDateVal = todayDateString();
      dateInput.value = this.dueDateVal;
    });

    const tomorrowBtn = dateRow.createEl("button", { cls: "nt-chip-btn", text: "明天", attr: { type: "button" } });
    tomorrowBtn.addEventListener("click", () => {
      const d = new Date();
      d.setDate(d.getDate() + 1);
      this.dueDateVal = todayDateString(d);
      dateInput.value = this.dueDateVal;
    });

    const clearBtn = dateRow.createEl("button", { cls: "nt-chip-btn", text: "清除", attr: { type: "button" } });
    clearBtn.addEventListener("click", () => {
      this.dueDateVal = "";
      dateInput.value = "";
    });

    // Actions
    const footer = contentEl.createDiv({ cls: "nt-modal-footer" });
    if (this.opts.mode === "edit" && this.opts.task) {
      const delBtn = footer.createEl("button", {
        cls: "nt-btn-danger",
        text: "删除",
        attr: { type: "button" }
      });
      delBtn.addEventListener("click", async () => {
        await this.service.deleteTask(this.opts.task!.id);
        new Notice("已删除任务");
        this.close();
      });
    }

    const right = footer.createDiv({ cls: "nt-modal-footer-right" });
    const cancelBtn = right.createEl("button", { text: "取消", attr: { type: "button" } });
    cancelBtn.addEventListener("click", () => this.close());

    const saveBtn = right.createEl("button", {
      cls: "mod-cta",
      text: this.opts.mode === "edit" ? "保存" : "添加",
      attr: { type: "button" }
    });

    const submit = async () => {
      if (!this.titleVal.trim()) {
        new Notice("请输入任务标题");
        titleInput.focus();
        return;
      }
      if (this.opts.mode === "edit" && this.opts.task) {
        await this.service.updateTask(this.opts.task.id, {
          title: this.titleVal,
          notes: this.notesVal,
          images: this.imagesVal,
          listId: this.listIdVal,
          goalId: this.goalIdVal || null,
          dueDate: this.dueDateVal || null,
          priority: this.priorityVal
        });
      } else {
        const parsed = !this.dueDateVal
          ? parseTaskDateFromTitle(this.titleVal)
          : { title: this.titleVal, dueDate: null };
        await this.service.createTask({
          title: parsed.title,
          notes: this.notesVal,
          images: this.imagesVal,
          listId: this.listIdVal,
          goalId: this.goalIdVal || null,
          dueDate: this.dueDateVal || parsed.dueDate || null,
          priority: this.priorityVal
        });
      }
      this.close();
    };

    saveBtn.addEventListener("click", () => void submit());
    titleInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void submit();
      }
    });

    window.setTimeout(() => titleInput.focus(), 20);
  }

  private renderImages(fileInput: HTMLInputElement): void {
    this.imageGridEl.empty();
    const urls = this.imagesVal.map((p) => resolveVaultImageUrl(this.app, p));

    this.imagesVal.forEach((p, idx) => {
      const tile = this.imageGridEl.createDiv({ cls: "nt-img-tile" });
      const img = tile.createEl("img", { cls: "nt-img-thumb" });
      img.alt = "";
      attachResilientTaskImage(this.app, img, p, (resolved) => {
        urls[idx] = resolved;
      });
      img.addEventListener("click", () => openTodoImageLightbox(urls, idx));

      const rm = tile.createEl("button", {
        cls: "nt-img-remove",
        attr: { type: "button", "aria-label": "移除图片" },
        text: "×"
      });
      rm.addEventListener("click", (e) => {
        e.stopPropagation();
        this.imagesVal = this.imagesVal.filter((item) => item !== p);
        this.renderImages(fileInput);
      });
    });

    const addTile = this.imageGridEl.createEl("button", {
      cls: "nt-img-add",
      attr: { type: "button", title: "添加图片（或直接粘贴）" },
      text: this.uploading ? "保存中…" : "+ 图片"
    });
    addTile.disabled = this.uploading;
    addTile.addEventListener("click", () => fileInput.click());
  }
}

export class ListEditorModal extends Modal {
  private nameVal: string;
  private colorVal: string;

  constructor(
    app: App,
    private readonly service: TodoService,
    private readonly existing?: TodoList
  ) {
    super(app);
    this.nameVal = existing?.name ?? "";
    this.colorVal = existing?.color ?? LIST_COLORS[0]!;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("nt-modal");

    contentEl.createEl("h3", {
      cls: "nt-modal-title",
      text: this.existing ? "编辑清单" : "新建清单"
    });

    const input = contentEl.createEl("input", {
      type: "text",
      cls: "nt-input",
      placeholder: "清单名称（如：工作、生活、学习）",
      value: this.nameVal
    });
    input.addEventListener("input", () => {
      this.nameVal = input.value;
    });

    const colorRow = contentEl.createDiv({ cls: "nt-color-row" });
    const swatches: HTMLButtonElement[] = [];
    for (const c of LIST_COLORS) {
      const btn = colorRow.createEl("button", {
        cls: `nt-color-swatch${this.colorVal === c ? " is-active" : ""}`,
        attr: { type: "button", "aria-label": c }
      });
      btn.style.backgroundColor = c;
      btn.addEventListener("click", () => {
        this.colorVal = c;
        swatches.forEach((s) => s.removeClass("is-active"));
        btn.addClass("is-active");
      });
      swatches.push(btn);
    }

    const footer = contentEl.createDiv({ cls: "nt-modal-footer" });
    const right = footer.createDiv({ cls: "nt-modal-footer-right" });
    right.createEl("button", { text: "取消", attr: { type: "button" } }).addEventListener("click", () => this.close());
    const saveBtn = right.createEl("button", {
      cls: "mod-cta",
      text: this.existing ? "保存" : "创建",
      attr: { type: "button" }
    });

    const submit = async () => {
      if (!this.nameVal.trim()) {
        new Notice("请输入清单名称");
        return;
      }
      if (this.existing) {
        await this.service.renameList(this.existing.id, this.nameVal, this.colorVal);
      } else {
        await this.service.createList(this.nameVal, this.colorVal);
      }
      this.close();
    };

    saveBtn.addEventListener("click", () => void submit());
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void submit();
      }
    });

    window.setTimeout(() => input.focus(), 20);
  }
}

export class GoalEditorModal extends Modal {
  private titleVal: string;
  private notesVal: string;
  private colorVal: string;
  private targetDateVal: string;
  private manualProgressVal: number;

  constructor(
    app: App,
    private readonly service: TodoService,
    private readonly existing?: TodoGoal
  ) {
    super(app);
    this.titleVal = existing?.title ?? "";
    this.notesVal = existing?.notes ?? "";
    this.colorVal = existing?.color ?? LIST_COLORS[0]!;
    this.targetDateVal = existing?.targetDate ?? "";
    this.manualProgressVal = existing?.manualProgress ?? 0;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("nt-modal");

    contentEl.createEl("h3", {
      cls: "nt-modal-title",
      text: this.existing ? "编辑长期目标" : "新建长期目标"
    });

    const titleInput = contentEl.createEl("input", {
      type: "text",
      cls: "nt-input nt-title-input",
      placeholder: "例如：完成 ICT 全部课程、今年读完 24 本书…",
      value: this.titleVal
    });
    titleInput.addEventListener("input", () => {
      this.titleVal = titleInput.value;
    });

    const notesInput = contentEl.createEl("textarea", {
      cls: "nt-textarea",
      placeholder: "目标说明或衡量标准（可选）",
      attr: { rows: "2" }
    });
    notesInput.value = this.notesVal;
    notesInput.addEventListener("input", () => {
      this.notesVal = notesInput.value;
    });

    // Target deadline
    const dateField = contentEl.createDiv({ cls: "nt-field nt-date-field" });
    dateField.createEl("label", { text: "目标截止日期（可选）" });
    const dateRow = dateField.createDiv({ cls: "nt-date-row" });
    const dateInput = dateRow.createEl("input", {
      type: "date",
      cls: "nt-input",
      value: this.targetDateVal
    });
    dateInput.addEventListener("input", () => {
      this.targetDateVal = dateInput.value;
    });
    const clearDateBtn = dateRow.createEl("button", { cls: "nt-chip-btn", text: "清除", attr: { type: "button" } });
    clearDateBtn.addEventListener("click", () => {
      this.targetDateVal = "";
      dateInput.value = "";
    });

    // Manual progress slider (used when no linked tasks exist)
    const linkedCount = this.existing ? this.service.getGoalTasks(this.existing.id).length : 0;
    if (linkedCount === 0) {
      const progField = contentEl.createDiv({ cls: "nt-field nt-goal-prog-field" });
      const progLabel = progField.createEl("label", { text: `当前进度：${this.manualProgressVal}%（关联任务后自动计算）` });
      const slider = progField.createEl("input", {
        type: "range",
        cls: "nt-range-slider",
        attr: { min: "0", max: "100", step: "5", value: String(this.manualProgressVal) }
      });
      slider.addEventListener("input", () => {
        this.manualProgressVal = Number(slider.value);
        progLabel.setText(`当前进度：${this.manualProgressVal}%（关联任务后自动计算）`);
      });
    }

    // Color swatches
    const colorRow = contentEl.createDiv({ cls: "nt-color-row" });
    const swatches: HTMLButtonElement[] = [];
    for (const c of LIST_COLORS) {
      const btn = colorRow.createEl("button", {
        cls: `nt-color-swatch${this.colorVal === c ? " is-active" : ""}`,
        attr: { type: "button", "aria-label": c }
      });
      btn.style.backgroundColor = c;
      btn.addEventListener("click", () => {
        this.colorVal = c;
        swatches.forEach((s) => s.removeClass("is-active"));
        btn.addClass("is-active");
      });
      swatches.push(btn);
    }

    const footer = contentEl.createDiv({ cls: "nt-modal-footer" });
    if (this.existing) {
      const delBtn = footer.createEl("button", {
        cls: "nt-btn-danger",
        text: "删除目标",
        attr: { type: "button" }
      });
      delBtn.addEventListener("click", async () => {
        await this.service.deleteGoal(this.existing!.id);
        new Notice("已删除长期目标（关联的日常任务已保留）");
        this.close();
      });
    }

    const right = footer.createDiv({ cls: "nt-modal-footer-right" });
    right.createEl("button", { text: "取消", attr: { type: "button" } }).addEventListener("click", () => this.close());
    const saveBtn = right.createEl("button", {
      cls: "mod-cta",
      text: this.existing ? "保存" : "创建目标",
      attr: { type: "button" }
    });

    const submit = async () => {
      if (!this.titleVal.trim()) {
        new Notice("请输入目标名称");
        titleInput.focus();
        return;
      }
      if (this.existing) {
        await this.service.updateGoal(this.existing.id, {
          title: this.titleVal,
          notes: this.notesVal,
          color: this.colorVal,
          targetDate: this.targetDateVal || null,
          manualProgress: this.manualProgressVal
        });
      } else {
        await this.service.createGoal({
          title: this.titleVal,
          notes: this.notesVal,
          color: this.colorVal,
          targetDate: this.targetDateVal || null,
          manualProgress: this.manualProgressVal
        });
      }
      this.close();
    };

    saveBtn.addEventListener("click", () => void submit());
    titleInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void submit();
      }
    });

    window.setTimeout(() => titleInput.focus(), 20);
  }
}
