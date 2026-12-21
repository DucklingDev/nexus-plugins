import { ItemView, Menu, Notice, Platform, type WorkspaceLeaf, setIcon } from "obsidian";
import type { TodoService } from "../core/todo-service";
import {
  type ActiveNavId,
  INBOX_LIST_ID,
  PRIORITY_LABELS,
  type SmartViewId,
  type TaskPriority,
  type TodoGoal,
  type TodoList,
  type TodoTask,
  formatDueDateLabel,
  formatFocusMinutes,
  parseTaskDateFromTitle,
  todayDateString
} from "../models/todo";
import {
  attachResilientTaskImage,
  openTodoImageLightbox,
  resolveVaultImageUrl
} from "./image-utils";
import { GoalEditorModal, ListEditorModal, TaskEditorModal } from "./task-modal";

export const VIEW_TYPE_NEXUS_TODO = "nexus-todo-view";

const SMART_VIEWS: Array<{ id: SmartViewId; label: string; icon: string }> = [
  { id: "today", label: "今天", icon: "sun" },
  { id: "inbox", label: "收集箱", icon: "inbox" },
  { id: "upcoming", label: "即将到来", icon: "calendar" },
  { id: "goals", label: "长期目标", icon: "target" },
  { id: "all", label: "全部任务", icon: "layers" },
  { id: "completed", label: "已完成", icon: "check-circle-2" }
];

export class NexusTodoView extends ItemView {
  private activeNav: ActiveNavId = "today";
  private searchQuery = "";
  private showMobileSearch = false;
  private quickPriority: TaskPriority = 0;
  private quickDueDate = "";
  private collapsedGoals = new Set<string>();
  private unsubData: (() => void) | null = null;
  private unsubStatus: (() => void) | null = null;

  private navListEl!: HTMLDivElement;
  private mobilePillsEl!: HTMLDivElement;
  private mobileCustomPillsEl!: HTMLDivElement;
  private mobileSearchWrapEl!: HTMLDivElement;
  private syncBadgeEl!: HTMLSpanElement;
  private headerTitleEl!: HTMLElement;
  private headerCountEl!: HTMLSpanElement;
  private quickBarEl!: HTMLDivElement;
  private quickInputEl!: HTMLInputElement;
  private quickDueBtnEl!: HTMLButtonElement;
  private quickPrioBtnEl!: HTMLButtonElement;
  private taskListEl!: HTMLDivElement;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly service: TodoService
  ) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_NEXUS_TODO;
  }

  getDisplayText(): string {
    return "Nexus Todo";
  }

  getIcon(): string {
    return "check-square";
  }

  async onOpen(): Promise<void> {
    this.buildShell();
    this.renderAll();

    this.unsubData = this.service.subscribe(() => this.renderAll());
    this.unsubStatus = this.service.subscribeStatus(() => this.renderStatus());
  }

  async onClose(): Promise<void> {
    this.unsubData?.();
    this.unsubStatus?.();
    this.unsubData = null;
    this.unsubStatus = null;
    this.contentEl.empty();
  }

  openQuickAddModal(): void {
    if (this.activeNav === "goals") {
      new GoalEditorModal(this.app, this.service).open();
      return;
    }
    const defaultListId = this.activeNav.startsWith("list:") ? this.activeNav.slice(5) : INBOX_LIST_ID;
    const defaultDueDate = this.activeNav === "today" ? todayDateString() : null;
    new TaskEditorModal(this.app, this.service, {
      mode: "create",
      defaultListId,
      defaultDueDate
    }).open();
  }

  private buildShell(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass("nt-root");
    if (Platform.isMobile) {
      root.addClass("is-mobile");
    }

    const layout = root.createDiv({ cls: "nt-layout" });

    // --- Desktop Sidebar ---
    const sidebar = layout.createDiv({ cls: "nt-sidebar" });
    const brandRow = sidebar.createDiv({ cls: "nt-brand-row" });
    const brandLeft = brandRow.createDiv({ cls: "nt-brand-left" });
    const brandIcon = brandLeft.createDiv({ cls: "nt-brand-icon" });
    setIcon(brandIcon, "check-square");
    brandLeft.createSpan({ cls: "nt-brand-name", text: "Todo" });
    this.syncBadgeEl = brandRow.createSpan({ cls: "nt-sync-badge" });

    this.navListEl = sidebar.createDiv({ cls: "nt-nav-list" });

    const newListBtn = sidebar.createEl("button", {
      cls: "nt-new-list-btn",
      attr: { type: "button" }
    });
    const plusIcon = newListBtn.createSpan({ cls: "nt-btn-icon" });
    setIcon(plusIcon, "folder-plus");
    newListBtn.createSpan({ text: "新建清单" });
    newListBtn.addEventListener("click", () => {
      new ListEditorModal(this.app, this.service).open();
    });

    // --- Main Content ---
    const main = layout.createDiv({ cls: "nt-main" });

    // Header
    const header = main.createDiv({ cls: "nt-header" });
    const headerLeft = header.createDiv({ cls: "nt-header-left" });
    this.headerTitleEl = headerLeft.createEl("h2", { cls: "nt-header-title" });
    this.headerCountEl = headerLeft.createSpan({ cls: "nt-header-count" });

    const headerRight = header.createDiv({ cls: "nt-header-right" });
    const searchInput = headerRight.createEl("input", {
      type: "search",
      cls: "nt-search-input nt-desktop-only",
      placeholder: "搜索任务..."
    });
    searchInput.addEventListener("input", () => {
      this.searchQuery = searchInput.value;
      this.renderTasks();
    });

    const mobileSearchBtn = headerRight.createEl("button", {
      cls: "nt-icon-btn nt-mobile-only",
      attr: { type: "button", title: "搜索任务" }
    });
    setIcon(mobileSearchBtn, "search");
    mobileSearchBtn.addEventListener("click", () => {
      this.showMobileSearch = !this.showMobileSearch;
      this.mobileSearchWrapEl.toggleClass("is-hidden", !this.showMobileSearch);
      if (this.showMobileSearch) {
        this.mobileSearchWrapEl.querySelector("input")?.focus();
      } else if (this.searchQuery) {
        this.searchQuery = "";
        const inp = this.mobileSearchWrapEl.querySelector("input");
        if (inp) inp.value = "";
        this.renderTasks();
      }
    });

    const mobileNewList = headerRight.createEl("button", {
      cls: "nt-icon-btn nt-mobile-only",
      attr: { type: "button", title: "新建清单" }
    });
    setIcon(mobileNewList, "folder-plus");
    mobileNewList.addEventListener("click", () => {
      new ListEditorModal(this.app, this.service).open();
    });

    const addModalBtn = headerRight.createEl("button", {
      cls: "mod-cta nt-add-btn nt-desktop-only",
      attr: { type: "button" },
      text: "+ 新建"
    });
    addModalBtn.addEventListener("click", () => this.openQuickAddModal());

    // Mobile collapsible search bar
    this.mobileSearchWrapEl = main.createDiv({ cls: "nt-mobile-search is-hidden" });
    const mobileSearchInput = this.mobileSearchWrapEl.createEl("input", {
      type: "search",
      cls: "nt-search-input",
      placeholder: "搜索任务标题或备注..."
    });
    mobileSearchInput.addEventListener("input", () => {
      this.searchQuery = mobileSearchInput.value;
      this.renderTasks();
    });

    // Mobile horizontal scrollable pill tabs (Row 1: Smart views, Row 2: Custom lists)
    this.mobilePillsEl = main.createDiv({ cls: "nt-mobile-pills" });
    this.mobileCustomPillsEl = main.createDiv({ cls: "nt-mobile-pills nt-mobile-custom-pills is-hidden" });

    // Inline Quick-Add Bar
    const quickBar = main.createDiv({ cls: "nt-quick-bar" });
    this.quickBarEl = quickBar;
    const quickRow = quickBar.createDiv({ cls: "nt-quick-input-row" });
    const quickIcon = quickRow.createSpan({ cls: "nt-quick-icon" });
    setIcon(quickIcon, "plus");
    this.quickInputEl = quickRow.createEl("input", {
      type: "text",
      cls: "nt-quick-input",
      placeholder: "添加任务（支持输入 12-21 自动设日期）"
    });

    const quickTools = quickBar.createDiv({ cls: "nt-quick-tools" });
    this.quickDueBtnEl = quickTools.createEl("button", {
      cls: "nt-quick-chip",
      attr: { type: "button", title: "设置截止日期" }
    });
    this.quickDueBtnEl.addEventListener("click", () => {
      const today = todayDateString();
      const d = new Date();
      d.setDate(d.getDate() + 1);
      const tomorrow = todayDateString(d);
      if (!this.quickDueDate) this.quickDueDate = today;
      else if (this.quickDueDate === today) this.quickDueDate = tomorrow;
      else this.quickDueDate = "";
      this.renderQuickTools();
    });

    this.quickPrioBtnEl = quickTools.createEl("button", {
      cls: "nt-quick-chip",
      attr: { type: "button", title: "切换优先级" }
    });
    this.quickPrioBtnEl.addEventListener("click", () => {
      this.quickPriority = ((this.quickPriority + 1) % 4) as TaskPriority;
      this.renderQuickTools();
    });

    const submitQuickTask = async () => {
      const rawTitle = this.quickInputEl.value.trim();
      if (!rawTitle) return;
      const parsed = !this.quickDueDate ? parseTaskDateFromTitle(rawTitle) : { title: rawTitle, dueDate: null };
      const listId = this.activeNav.startsWith("list:") ? this.activeNav.slice(5) : INBOX_LIST_ID;
      const dueDate =
        this.quickDueDate ||
        parsed.dueDate ||
        (this.activeNav === "today" ? todayDateString() : null);
      await this.service.createTask({
        title: parsed.title,
        listId,
        dueDate,
        priority: this.quickPriority
      });
      this.quickInputEl.value = "";
      this.quickPriority = 0;
      this.quickDueDate = "";
      this.renderQuickTools();
    };

    const quickSubmitBtn = quickTools.createEl("button", {
      cls: "mod-cta nt-quick-submit",
      attr: { type: "button" },
      text: "添加"
    });
    quickSubmitBtn.addEventListener("click", () => void submitQuickTask());

    this.quickInputEl.addEventListener("input", () => {
      this.renderQuickTools();
    });

    this.quickInputEl.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      void submitQuickTask();
    });

    // Task List Container
    this.taskListEl = main.createDiv({ cls: "nt-task-list" });

    this.renderQuickTools();
  }

  private renderQuickTools(): void {
    if (!this.quickDueBtnEl || !this.quickPrioBtnEl) return;
    const detectedDate = !this.quickDueDate && this.quickInputEl
      ? parseTaskDateFromTitle(this.quickInputEl.value).dueDate
      : null;
    const effectiveDue = this.quickDueDate || detectedDate;
    if (effectiveDue) {
      const info = formatDueDateLabel(effectiveDue);
      this.quickDueBtnEl.setText(info.label);
      this.quickDueBtnEl.addClass("is-active");
    } else {
      this.quickDueBtnEl.setText("日期");
      this.quickDueBtnEl.removeClass("is-active");
    }

    this.quickPrioBtnEl.removeClass("is-p1", "is-p2", "is-p3", "is-active");
    if (this.quickPriority > 0) {
      this.quickPrioBtnEl.setText(`优先级: ${PRIORITY_LABELS[this.quickPriority]}`);
      this.quickPrioBtnEl.addClass("is-active", `is-p${this.quickPriority}`);
    } else {
      this.quickPrioBtnEl.setText("优先级");
    }
  }

  private renderStatus(): void {
    if (!this.syncBadgeEl) return;
    const status = this.service.getSyncStatus();
    this.syncBadgeEl.removeClass("is-synced", "is-connecting", "is-local");
    if (status === "synced") {
      this.syncBadgeEl.addClass("is-synced");
      this.syncBadgeEl.setText("● 已同步");
    } else if (status === "connecting") {
      this.syncBadgeEl.addClass("is-connecting");
      this.syncBadgeEl.setText("● 连接中");
    } else {
      this.syncBadgeEl.addClass("is-local");
      this.syncBadgeEl.setText("● 本地模式");
    }
  }

  private renderAll(): void {
    const lists = this.service.getActiveLists();
    if (this.activeNav.startsWith("list:")) {
      const id = this.activeNav.slice(5);
      if (!lists.some((l) => l.id === id)) {
        this.activeNav = "today";
      }
    }
    this.renderStatus();
    this.renderNav(lists);
    this.renderTasks();
  }

  private renderNav(lists: TodoList[]): void {
    const counts = this.service.getCounts();
    this.navListEl.empty();
    this.mobilePillsEl.empty();
    this.mobileCustomPillsEl.empty();
    this.mobileCustomPillsEl.toggleClass("is-hidden", lists.length === 0);

    for (const sv of SMART_VIEWS) {
      const count = counts[sv.id];
      const item = this.navListEl.createDiv({
        cls: `nt-nav-item${this.activeNav === sv.id ? " is-active" : ""}`
      });
      const left = item.createDiv({ cls: "nt-nav-left" });
      const iconEl = left.createSpan({ cls: `nt-nav-icon is-${sv.id}` });
      setIcon(iconEl, sv.icon);
      left.createSpan({ cls: "nt-nav-label", text: sv.label });
      if (count > 0) {
        item.createSpan({ cls: "nt-nav-count", text: String(count) });
      }
      item.addEventListener("click", () => {
        this.activeNav = sv.id;
        this.renderAll();
      });

      const pill = this.mobilePillsEl.createEl("button", {
        cls: `nt-mobile-pill${this.activeNav === sv.id ? " is-active" : ""}`,
        attr: { type: "button" }
      });
      pill.createSpan({ text: sv.label });
      if (count > 0) {
        pill.createSpan({ cls: "nt-mobile-pill-count", text: String(count) });
      }
      pill.addEventListener("click", () => {
        this.activeNav = sv.id;
        this.renderAll();
      });
    }

    if (lists.length > 0) {
      this.navListEl.createDiv({ cls: "nt-nav-section", text: "我的清单" });
      for (const l of lists) {
        const navId: ActiveNavId = `list:${l.id}`;
        const count = counts.byList[l.id] ?? 0;
        const item = this.navListEl.createDiv({
          cls: `nt-nav-item${this.activeNav === navId ? " is-active" : ""}`
        });
        const left = item.createDiv({ cls: "nt-nav-left" });
        const dot = left.createSpan({ cls: "nt-list-dot" });
        dot.style.backgroundColor = l.color;
        left.createSpan({ cls: "nt-nav-label", text: l.name });

        const right = item.createDiv({ cls: "nt-nav-right" });
        if (count > 0) {
          right.createSpan({ cls: "nt-nav-count", text: String(count) });
        }
        const more = right.createEl("button", {
          cls: "nt-nav-more",
          attr: { type: "button", "aria-label": "清单操作" },
          text: "⋯"
        });
        more.addEventListener("click", (e) => {
          e.stopPropagation();
          this.openListMenu(l, e);
        });

        item.addEventListener("click", () => {
          this.activeNav = navId;
          this.renderAll();
        });

        const pill = this.mobileCustomPillsEl.createEl("button", {
          cls: `nt-mobile-pill${this.activeNav === navId ? " is-active" : ""}`,
          attr: { type: "button" }
        });
        const pDot = pill.createSpan({ cls: "nt-list-dot" });
        pDot.style.backgroundColor = l.color;
        pill.createSpan({ text: l.name });
        if (count > 0) {
          pill.createSpan({ cls: "nt-mobile-pill-count", text: String(count) });
        }
        pill.addEventListener("click", () => {
          this.activeNav = navId;
          this.renderAll();
        });
      }
    }
  }

  private openListMenu(list: TodoList, evt: MouseEvent): void {
    const menu = new Menu();
    menu.addItem((item) =>
      item
        .setTitle("编辑清单")
        .setIcon("pencil")
        .onClick(() => new ListEditorModal(this.app, this.service, list).open())
    );
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle("删除清单")
        .setIcon("trash")
        .onClick(async () => {
          await this.service.deleteList(list.id);
          new Notice(`已删除清单「${list.name}」，其中的任务已移至收集箱`);
        })
    );
    menu.showAtMouseEvent(evt);
  }

  private getActiveTitle(): string {
    const sv = SMART_VIEWS.find((v) => v.id === this.activeNav);
    if (sv) return sv.label;
    if (this.activeNav.startsWith("list:")) {
      return this.service.getListById(this.activeNav.slice(5))?.name ?? "清单";
    }
    return "待办事项";
  }

  private renderTasks(): void {
    if (this.activeNav === "goals") {
      this.quickBarEl?.addClass("is-hidden");
      this.renderGoalsView();
      return;
    }
    this.quickBarEl?.removeClass("is-hidden");

    const tasks = this.service.queryTasks(this.activeNav, this.searchQuery);
    this.headerTitleEl.setText(this.getActiveTitle());
    this.headerCountEl.setText(String(tasks.length));
    this.taskListEl.empty();

    if (tasks.length === 0) {
      const empty = this.taskListEl.createDiv({ cls: "nt-empty" });
      empty.createDiv({
        cls: "nt-empty-title",
        text: this.searchQuery.trim()
          ? "没有找到匹配的任务"
          : this.activeNav === "completed"
            ? "还没有已完成的任务"
            : "太棒了，当前没有待办任务"
      });
      empty.createDiv({
        cls: "nt-empty-desc",
        text: this.activeNav === "completed"
          ? "勾选完成任务后会显示在这里"
          : "在上方输入框输入任务标题并按回车即可快速添加"
      });
      return;
    }

    const listMap = new Map(this.service.getActiveLists().map((l) => [l.id, l]));
    const goalMap = new Map(this.service.getActiveGoals(true).map((g) => [g.id, g]));
    for (const task of tasks) {
      this.renderTaskRow(task, listMap, goalMap);
    }
  }

  private renderGoalsView(): void {
    const q = this.searchQuery.trim().toLowerCase();
    const goals = this.service
      .getActiveGoals(false)
      .filter((g) => !q || g.title.toLowerCase().includes(q) || g.notes.toLowerCase().includes(q));

    this.headerTitleEl.setText("长期目标");
    this.headerCountEl.setText(String(goals.length));
    this.taskListEl.empty();

    const topAction = this.taskListEl.createDiv({ cls: "nt-goal-top-bar" });
    const createBtn = topAction.createEl("button", {
      cls: "mod-cta nt-goal-create-btn",
      attr: { type: "button" },
      text: "+ 新建长期目标"
    });
    createBtn.addEventListener("click", () => {
      new GoalEditorModal(this.app, this.service).open();
    });

    if (goals.length === 0) {
      const empty = this.taskListEl.createDiv({ cls: "nt-empty" });
      empty.createDiv({
        cls: "nt-empty-title",
        text: q ? "没有找到匹配的长期目标" : "还没有设定长期目标"
      });
      empty.createDiv({
        cls: "nt-empty-desc",
        text: "创建长期目标并拆解日常任务，勾选任务自动推进进度，还可直接联动番茄时钟统计专注时长"
      });
      return;
    }

    const grid = this.taskListEl.createDiv({ cls: "nt-goal-list" });
    for (const goal of goals) {
      this.renderGoalCard(grid, goal);
    }
  }

  private renderGoalCard(parent: HTMLElement, goal: TodoGoal): void {
    const progress = this.service.getGoalProgress(goal.id);
    const linkedTasks = this.service.getGoalTasks(goal.id);
    const focusMinutes = this.service.getGoalFocusMinutes(goal.id);
    const isCollapsed = this.collapsedGoals.has(goal.id);

    const card = parent.createDiv({ cls: `nt-goal-card${isCollapsed ? " is-collapsed" : ""}` });
    card.style.borderLeftColor = goal.color;

    const head = card.createDiv({ cls: "nt-goal-head" });
    const headLeft = head.createDiv({ cls: "nt-goal-head-left" });

    const collapseBtn = headLeft.createEl("button", {
      cls: "nt-goal-collapse-btn",
      attr: { type: "button", title: isCollapsed ? "展开子任务" : "折叠子任务" }
    });
    setIcon(collapseBtn, isCollapsed ? "chevron-right" : "chevron-down");
    const toggleCollapse = () => {
      if (this.collapsedGoals.has(goal.id)) this.collapsedGoals.delete(goal.id);
      else this.collapsedGoals.add(goal.id);
      this.renderGoalsView();
    };
    collapseBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleCollapse();
    });

    const dot = headLeft.createSpan({ cls: "nt-goal-dot" });
    dot.style.backgroundColor = goal.color;
    const titleEl = headLeft.createSpan({ cls: "nt-goal-title", text: goal.title });
    titleEl.addEventListener("click", toggleCollapse);

    const headRight = head.createDiv({ cls: "nt-goal-head-right" });
    const editBtn = headRight.createEl("button", {
      cls: "nt-goal-edit-btn",
      attr: { type: "button", title: "编辑长期目标" },
      text: "编辑"
    });
    editBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      new GoalEditorModal(this.app, this.service, goal).open();
    });

    if (goal.notes && !isCollapsed) {
      card.createDiv({ cls: "nt-goal-notes", text: goal.notes });
    }

    // Meta badges: deadline + Pomodoro focus time + task completion count
    const meta = card.createDiv({ cls: "nt-goal-meta" });
    if (goal.targetDate) {
      const due = formatDueDateLabel(goal.targetDate);
      meta.createSpan({ cls: `nt-meta-chip is-due-${due.status}`, text: `目标日：${due.label}` });
    }
    if (focusMinutes > 0) {
      meta.createSpan({
        cls: "nt-meta-chip is-focus",
        text: `🍅 已专注 ${formatFocusMinutes(focusMinutes)}`
      });
    }
    meta.createSpan({
      cls: "nt-meta-chip",
      text: progress.isAuto
        ? `已完成 ${progress.completedTasks}/${progress.totalTasks} 项拆解任务`
        : "手动进度（添加拆解任务后自动计算）"
    });

    // Progress bar
    const progRow = card.createDiv({ cls: "nt-goal-prog-row" });
    const track = progRow.createDiv({ cls: "nt-goal-prog-track" });
    const fill = track.createDiv({ cls: "nt-goal-prog-fill" });
    fill.style.width = `${progress.percent}%`;
    fill.style.backgroundColor = goal.color;
    progRow.createSpan({ cls: "nt-goal-prog-pct", text: `${progress.percent}%` });

    if (isCollapsed) return;

    // Linked subtasks list with drag-and-drop reordering
    if (linkedTasks.length > 0) {
      const subList = card.createDiv({ cls: "nt-goal-tasks" });
      let draggedTaskId: string | null = null;
      let activeDropRow: HTMLElement | null = null;
      let activeDropPos: "before" | "after" | null = null;

      const clearDrop = () => {
        if (activeDropRow) {
          activeDropRow.removeClass("is-drop-before", "is-drop-after");
        }
        activeDropRow = null;
        activeDropPos = null;
      };

      for (const task of linkedTasks) {
        const tRow = subList.createDiv({
          cls: `nt-goal-task-row${task.completed ? " is-completed" : ""}`,
          attr: { draggable: "true" }
        });

        const grip = tRow.createSpan({ cls: "nt-goal-drag-handle", attr: { title: "拖动排序" } });
        setIcon(grip, "grip-vertical");

        const chk = tRow.createEl("button", {
          cls: `nt-check-btn is-sm is-p${task.priority}${task.completed ? " is-checked" : ""}`,
          attr: { type: "button" }
        });
        if (task.completed) setIcon(chk, "check");
        chk.addEventListener("click", (e) => {
          e.stopPropagation();
          void this.service.toggleTask(task.id);
        });
        const tTitle = tRow.createSpan({ cls: "nt-goal-task-title", text: task.title });
        tTitle.addEventListener("click", () => {
          new TaskEditorModal(this.app, this.service, { mode: "edit", task }).open();
        });

        tRow.addEventListener("dragstart", (e: DragEvent) => {
          draggedTaskId = task.id;
          tRow.addClass("is-dragging");
          if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", task.id);
          }
        });

        tRow.addEventListener("dragover", (e: DragEvent) => {
          if (!draggedTaskId || draggedTaskId === task.id) return;
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
          const rect = tRow.getBoundingClientRect();
          const pos: "before" | "after" = e.clientY - rect.top < rect.height / 2 ? "before" : "after";
          if (activeDropRow !== tRow || activeDropPos !== pos) {
            clearDrop();
            activeDropRow = tRow;
            activeDropPos = pos;
            tRow.addClass(pos === "before" ? "is-drop-before" : "is-drop-after");
          }
        });

        tRow.addEventListener("drop", (e: DragEvent) => {
          if (!draggedTaskId || draggedTaskId === task.id || !activeDropPos) return;
          e.preventDefault();
          const ids = linkedTasks.map((t) => t.id).filter((id) => id !== draggedTaskId);
          const targetIdx = ids.indexOf(task.id);
          if (targetIdx >= 0) {
            const insertIdx = activeDropPos === "before" ? targetIdx : targetIdx + 1;
            ids.splice(insertIdx, 0, draggedTaskId);
            clearDrop();
            draggedTaskId = null;
            void this.service.reorderGoalTasks(goal.id, ids);
          }
        });

        tRow.addEventListener("dragend", () => {
          tRow.removeClass("is-dragging");
          clearDrop();
          draggedTaskId = null;
        });
      }
    }

    // Inline quick-add subtask linked directly to this goal
    const addRow = card.createDiv({ cls: "nt-goal-add-row" });
    const subInput = addRow.createEl("input", {
      type: "text",
      cls: "nt-goal-add-input",
      placeholder: "+ 添加拆解任务到该目标（回车创建）"
    });
    const addSubTask = async () => {
      const raw = subInput.value.trim();
      if (!raw) return;
      const parsed = parseTaskDateFromTitle(raw);
      await this.service.createTask({
        title: parsed.title,
        dueDate: parsed.dueDate,
        goalId: goal.id
      });
      subInput.value = "";
    };
    subInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void addSubTask();
      }
    });
  }

  private renderTaskRow(
    task: TodoTask,
    listMap: Map<string, TodoList>,
    goalMap: Map<string, TodoGoal>
  ): void {
    const row = this.taskListEl.createDiv({
      cls: `nt-task-row${task.completed ? " is-completed" : ""}`
    });

    // Circular checkbox with priority color ring
    const checkBtn = row.createEl("button", {
      cls: `nt-check-btn is-p${task.priority}${task.completed ? " is-checked" : ""}`,
      attr: { type: "button", "aria-label": task.completed ? "标为未完成" : "标为已完成" }
    });
    if (task.completed) {
      setIcon(checkBtn, "check");
    }
    checkBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      void this.service.toggleTask(task.id);
    });

    // Body
    const body = row.createDiv({ cls: "nt-task-body" });
    body.createDiv({ cls: "nt-task-title", text: task.title });
    if (task.notes) {
      body.createDiv({ cls: "nt-task-notes", text: task.notes });
    }

    if (task.images && task.images.length > 0) {
      const strip = body.createDiv({ cls: "nt-task-thumbs" });
      const urls = task.images.map((p) => resolveVaultImageUrl(this.app, p));
      task.images.slice(0, 4).forEach((vaultPath, idx) => {
        const thumb = strip.createEl("img", { cls: "nt-task-thumb" });
        thumb.loading = "lazy";
        thumb.alt = "";
        attachResilientTaskImage(this.app, thumb, vaultPath, (resolved) => {
          urls[idx] = resolved;
        });
        thumb.addEventListener("click", (e) => {
          e.stopPropagation();
          openTodoImageLightbox(urls, idx);
        });
      });
      if (urls.length > 4) {
        strip.createSpan({ cls: "nt-thumb-more", text: `+${urls.length - 4}` });
      }
    }

    // Meta chips (due date, list name, goal name, pomodoro focus time, priority)
    const dueInfo = formatDueDateLabel(task.dueDate);
    const listObj = task.listId !== INBOX_LIST_ID ? listMap.get(task.listId) : null;
    const goalObj = task.goalId ? goalMap.get(task.goalId) ?? null : null;
    const taskFocusMin = this.service.getTaskFocusMinutes(task.id);
    if (dueInfo.label || listObj || goalObj || taskFocusMin > 0 || task.priority > 0) {
      const meta = body.createDiv({ cls: "nt-task-meta" });
      if (dueInfo.label) {
        meta.createSpan({
          cls: `nt-meta-chip is-due-${dueInfo.status}`,
          text: dueInfo.label
        });
      }
      if (listObj && this.activeNav !== `list:${listObj.id}`) {
        const chip = meta.createSpan({ cls: "nt-meta-chip is-list" });
        const dot = chip.createSpan({ cls: "nt-mini-dot" });
        dot.style.backgroundColor = listObj.color;
        chip.appendText(listObj.name);
      }
      if (goalObj) {
        meta.createSpan({
          cls: "nt-meta-chip is-goal",
          text: `🎯 ${goalObj.title}`
        });
      }
      if (taskFocusMin > 0) {
        meta.createSpan({
          cls: "nt-meta-chip is-focus",
          text: `🍅 ${formatFocusMinutes(taskFocusMin)}`
        });
      }
      if (task.priority > 0) {
        meta.createSpan({
          cls: `nt-meta-chip is-prio-${task.priority}`,
          text: `${PRIORITY_LABELS[task.priority]}优先级`
        });
      }
    }

    body.addEventListener("click", () => {
      new TaskEditorModal(this.app, this.service, { mode: "edit", task }).open();
    });

    // Row actions menu
    const moreBtn = row.createEl("button", {
      cls: "nt-row-more",
      attr: { type: "button", "aria-label": "更多操作" },
      text: "⋯"
    });
    moreBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const menu = new Menu();
      menu.addItem((item) =>
        item
          .setTitle("编辑")
          .setIcon("pencil")
          .onClick(() => new TaskEditorModal(this.app, this.service, { mode: "edit", task }).open())
      );
      menu.addItem((item) =>
        item
          .setTitle(task.completed ? "标为未完成" : "标为已完成")
          .setIcon("check")
          .onClick(() => void this.service.toggleTask(task.id))
      );
      menu.addSeparator();
      menu.addItem((item) =>
        item
          .setTitle("删除")
          .setIcon("trash")
          .onClick(async () => {
            await this.service.deleteTask(task.id);
            new Notice("已删除任务");
          })
      );
      menu.showAtMouseEvent(e);
    });
  }
}
