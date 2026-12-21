import { type App, Modal, TFolder, setIcon } from "obsidian";
import type { PomodoroService } from "../core/pomodoro-service";
import type { FocusTarget, FocusTargetType, TodoGoalOption, TodoTaskOption } from "../models/pomodoro";

export class FocusTargetModal extends Modal {
  private activeTab: FocusTargetType = "goal";
  private searchQuery = "";
  private todoGoals: TodoGoalOption[] = [];
  private todoTasks: TodoTaskOption[] = [];
  private todoLoading = true;
  private folders: string[] = [];
  private listEl: HTMLDivElement | null = null;
  private searchWrapEl: HTMLDivElement | null = null;
  private searchInputEl: HTMLInputElement | null = null;
  private tabBtns = new Map<FocusTargetType, HTMLButtonElement>();

  constructor(
    app: App,
    private readonly service: PomodoroService,
    private readonly currentTarget: FocusTarget | null,
    private readonly onSelect: (target: FocusTarget | null) => void
  ) {
    super(app);
    if (currentTarget) {
      this.activeTab = currentTarget.type;
    }
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("np-modal");

    contentEl.createEl("h3", { cls: "np-modal-title", text: "选择专注目标" });

    // Tabs: 长期目标 / Todo 任务 / 笔记文件夹 / 自由目标
    const tabs = contentEl.createDiv({ cls: "np-modal-tabs is-four" });
    const defs: Array<{ id: FocusTargetType; label: string; icon: string }> = [
      { id: "goal", label: "长期目标", icon: "flag" },
      { id: "todo", label: "Todo", icon: "check-square" },
      { id: "folder", label: "文件夹", icon: "folder" },
      { id: "custom", label: "自由", icon: "target" }
    ];
    this.tabBtns.clear();
    for (const d of defs) {
      const btn = tabs.createEl("button", {
        cls: `np-modal-tab${this.activeTab === d.id ? " is-active" : ""}`,
        attr: { type: "button" }
      });
      const ic = btn.createSpan({ cls: "np-modal-tab-icon" });
      setIcon(ic, d.icon);
      btn.createSpan({ text: d.label });
      btn.addEventListener("click", () => {
        this.activeTab = d.id;
        this.searchQuery = "";
        if (this.searchInputEl) this.searchInputEl.value = "";
        this.syncTabs();
        this.renderBody();
      });
      this.tabBtns.set(d.id, btn);
    }

    // Search bar (shown for Todo & Folder tabs)
    this.searchWrapEl = contentEl.createDiv({ cls: "np-modal-search" });
    const searchIc = this.searchWrapEl.createSpan({ cls: "np-modal-search-icon" });
    setIcon(searchIc, "search");
    this.searchInputEl = this.searchWrapEl.createEl("input", {
      type: "text",
      cls: "np-modal-search-input",
      placeholder: "搜索任务或文件夹…"
    });
    this.searchInputEl.addEventListener("input", () => {
      this.searchQuery = this.searchInputEl?.value.trim().toLowerCase() ?? "";
      this.renderBody();
    });

    this.listEl = contentEl.createDiv({ cls: "np-modal-list" });

    // Collect only visible note folders (matching the left File Explorer sidebar:
    // exclude hidden system/plugin folders such as Attachments, Nexus, .obsidian, .trash,
    // and any folder hidden by CSS in the File Explorer).
    const hiddenRoots = new Set<string>(["Nexus", "Attachments"]);
    document.querySelectorAll<HTMLElement>(".nav-folder-title[data-path]").forEach((el) => {
      const p = el.getAttribute("data-path");
      if (!p) return;
      const folderRow = el.closest<HTMLElement>(".nav-folder");
      const elHidden = window.getComputedStyle(el).display === "none";
      const rowHidden = folderRow ? window.getComputedStyle(folderRow).display === "none" : false;
      if (elHidden || rowHidden) {
        hiddenRoots.add(p);
      }
    });

    const isHiddenFolder = (p: string): boolean => {
      if (p.startsWith(".") || p.startsWith(".obsidian") || p.startsWith(".trash")) return true;
      for (const h of hiddenRoots) {
        if (p === h || p.startsWith(`${h}/`)) return true;
      }
      return false;
    };

    this.folders = this.app.vault
      .getAllLoadedFiles()
      .filter((f): f is TFolder => f instanceof TFolder && Boolean(f.path) && f.path !== "/")
      .map((f) => f.path)
      .filter((p) => !isHiddenFolder(p))
      .sort((a, b) => a.localeCompare(b));

    this.syncTabs();
    this.renderBody();

    const localTodoFallback = async () => {
      const path = `${this.app.vault.configDir}/plugins/nexus-todo/data.json`;
      if (await this.app.vault.adapter.exists(path)) {
        return JSON.parse(await this.app.vault.adapter.read(path));
      }
      return null;
    };

    // Load active Long-Term Goals & Todo tasks from Nexus SDK (or fallback to nexus-todo/data.json)
    void Promise.all([
      this.service.listTodoGoals(localTodoFallback),
      this.service.listTodoTasks(localTodoFallback)
    ]).then(([goals, tasks]) => {
      this.todoGoals = goals;
      this.todoTasks = tasks;
      this.todoLoading = false;
      if (this.activeTab === "goal" || this.activeTab === "todo") {
        this.renderBody();
      }
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private syncTabs(): void {
    for (const [id, btn] of this.tabBtns.entries()) {
      btn.toggleClass("is-active", id === this.activeTab);
    }
    this.searchWrapEl?.toggleClass("is-hidden", this.activeTab === "custom");
  }

  private pick(target: FocusTarget | null): void {
    this.onSelect(target);
    this.close();
  }

  private renderBody(): void {
    const list = this.listEl;
    if (!list) return;
    list.empty();

    if (this.activeTab === "goal") {
      if (this.todoLoading) {
        list.createDiv({ cls: "np-modal-empty", text: "正在加载长期目标…" });
        return;
      }
      const filtered = this.todoGoals.filter(
        (g) => !this.searchQuery || g.title.toLowerCase().includes(this.searchQuery)
      );
      if (filtered.length === 0) {
        list.createDiv({
          cls: "np-modal-empty",
          text: this.searchQuery ? "没有找到匹配的长期目标" : "暂无长期目标，可在 Nexus Todo 的「长期目标」中创建"
        });
        return;
      }
      for (const g of filtered) {
        const isSelected = this.currentTarget?.type === "goal" && this.currentTarget.id === g.id;
        const row = list.createEl("button", {
          cls: `np-picker-item${isSelected ? " is-selected" : ""}`,
          attr: { type: "button" }
        });
        const dot = row.createSpan({ cls: "np-picker-dot" });
        dot.style.backgroundColor = g.color;

        const info = row.createDiv({ cls: "np-picker-info" });
        info.createDiv({ cls: "np-picker-name", text: g.title });
        const metaParts = [`当前进度 ${g.percent}%`];
        if (g.targetDate) metaParts.push(`目标日 ${g.targetDate}`);
        info.createDiv({ cls: "np-picker-sub", text: metaParts.join(" · ") });

        row.addEventListener("click", () => {
          this.pick({ type: "goal", id: g.id, name: g.title });
        });
      }
      return;
    }

    if (this.activeTab === "todo") {
      if (this.todoLoading) {
        list.createDiv({ cls: "np-modal-empty", text: "正在加载 Nexus Todo 任务…" });
        return;
      }
      const filtered = this.todoTasks.filter(
        (t) =>
          !this.searchQuery ||
          t.title.toLowerCase().includes(this.searchQuery) ||
          t.listName.toLowerCase().includes(this.searchQuery)
      );
      if (filtered.length === 0) {
        list.createDiv({
          cls: "np-modal-empty",
          text: this.searchQuery ? "没有找到匹配的待办任务" : "暂无未完成的 Todo 任务"
        });
        return;
      }
      for (const t of filtered) {
        const isSelected = this.currentTarget?.type === "todo" && this.currentTarget.id === t.id;
        const row = list.createEl("button", {
          cls: `np-picker-item${isSelected ? " is-selected" : ""}`,
          attr: { type: "button" }
        });
        const dot = row.createSpan({ cls: "np-picker-dot" });
        dot.style.backgroundColor = t.listColor;

        const info = row.createDiv({ cls: "np-picker-info" });
        info.createDiv({ cls: "np-picker-name", text: t.title });
        const metaParts = [t.listName];
        if (t.dueDate) metaParts.push(t.dueDate);
        info.createDiv({ cls: "np-picker-sub", text: metaParts.join(" · ") });

        row.addEventListener("click", () => {
          this.pick({ type: "todo", id: t.id, name: t.title });
        });
      }
      return;
    }

    if (this.activeTab === "folder") {
      const filtered = this.folders.filter((p) => !this.searchQuery || p.toLowerCase().includes(this.searchQuery));
      if (filtered.length === 0) {
        list.createDiv({
          cls: "np-modal-empty",
          text: this.searchQuery ? "没有找到匹配的文件夹" : "当前仓库暂无可用文件夹"
        });
        return;
      }
      for (const folderPath of filtered) {
        const isSelected = this.currentTarget?.type === "folder" && this.currentTarget.id === folderPath;
        const row = list.createEl("button", {
          cls: `np-picker-item${isSelected ? " is-selected" : ""}`,
          attr: { type: "button" }
        });
        const ic = row.createSpan({ cls: "np-picker-folder-ic" });
        setIcon(ic, "folder");

        const info = row.createDiv({ cls: "np-picker-info" });
        const leafName = folderPath.split("/").pop() || folderPath;
        info.createDiv({ cls: "np-picker-name", text: leafName });
        if (folderPath.includes("/")) {
          info.createDiv({ cls: "np-picker-sub", text: folderPath });
        }

        row.addEventListener("click", () => {
          this.pick({ type: "folder", id: folderPath, name: folderPath });
        });
      }
      return;
    }

    // Custom target tab
    const customWrap = list.createDiv({ cls: "np-custom-wrap" });
    const input = customWrap.createEl("input", {
      type: "text",
      cls: "np-custom-input",
      placeholder: "输入自定义专注主题，例如：写周报、背单词…",
      value: this.currentTarget?.type === "custom" ? this.currentTarget.name : ""
    });
    const actions = customWrap.createDiv({ cls: "np-custom-actions" });
    const clearBtn = actions.createEl("button", {
      cls: "np-custom-clear",
      attr: { type: "button" },
      text: "不指定目标"
    });
    clearBtn.addEventListener("click", () => this.pick(null));

    const saveBtn = actions.createEl("button", {
      cls: "mod-cta np-custom-save",
      attr: { type: "button" },
      text: "确定"
    });
    const submit = () => {
      const val = input.value.trim();
      this.pick(val ? { type: "custom", id: val, name: val } : null);
    };
    saveBtn.addEventListener("click", submit);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        submit();
      }
    });
    window.setTimeout(() => input.focus(), 40);
  }
}
