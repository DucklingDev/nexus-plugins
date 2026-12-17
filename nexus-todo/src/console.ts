import {
  type ActiveNavId,
  INBOX_LIST_ID,
  LIST_COLORS,
  PRIORITY_LABELS,
  type SmartViewId,
  type TaskPriority,
  type TodoList,
  type TodoTask,
  createUuid,
  formatDueDateLabel,
  isTodoList,
  isTodoTask,
  listStorageKey,
  nextTimestamp,
  parseTaskDateFromTitle,
  taskStorageKey,
  todayDateString
} from "./models/todo";

type Entry = { value: unknown; version: number };

declare const NexusConsole: {
  list(): Promise<Record<string, Entry>>;
  context(): Promise<{ vault: string; theme: string }>;
  set(key: string, value: unknown, version: number): Promise<Entry>;
  previewFile?: (path: string) => Promise<unknown>;
  onChange(fn: () => void): void;
};

const SMART_VIEWS: Array<{ id: SmartViewId; label: string; color: string }> = [
  { id: "today", label: "今天", color: "#f59e0b" },
  { id: "inbox", label: "收集箱", color: "#3b82f6" },
  { id: "upcoming", label: "即将到来", color: "#ec4899" },
  { id: "all", label: "全部任务", color: "#6366f1" },
  { id: "completed", label: "已完成", color: "#10b981" }
];

const el = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const navEl = el("#nav");
const vaultEl = el("#vault");
const titleEl = el("#view-title");
const countEl = el("#view-count");
const searchEl = el<HTMLInputElement>("#search");
const tasksEl = el("#tasks");
const errorEl = el("#error");
const toastEl = el("#toast");
const quickForm = el<HTMLFormElement>("#quick-form");
const quickTitle = el<HTMLInputElement>("#quick-title");
const quickDate = el<HTMLInputElement>("#quick-date");
const quickPrio = el<HTMLSelectElement>("#quick-prio");
const newListForm = el<HTMLFormElement>("#new-list-form");
const newListName = el<HTMLInputElement>("#new-list-name");

let entries: Record<string, Entry> = {};
let activeNav: ActiveNavId = "today";
let searchQuery = "";
let toastTimer = 0;

function showToast(msg: string): void {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.hidden = true;
  }, 3000);
}

function getLists(): TodoList[] {
  const out: TodoList[] = [];
  for (const [k, e] of Object.entries(entries)) {
    if (k.startsWith("list-") && isTodoList(e.value) && e.value.deletedAt === null) {
      out.push(e.value);
    }
  }
  return out.sort((a, b) => a.createdAt - b.createdAt);
}

function getTasks(): TodoTask[] {
  const out: TodoTask[] = [];
  for (const [k, e] of Object.entries(entries)) {
    if (k.startsWith("task-") && isTodoTask(e.value) && e.value.deletedAt === null) {
      out.push(e.value);
    }
  }
  return out;
}

function render(): void {
  const today = todayDateString();
  const lists = getLists();
  const allTasks = getTasks();

  if (activeNav.startsWith("list:") && !lists.some((l) => l.id === activeNav.slice(5))) {
    activeNav = "today";
  }

  // Counts
  const counts: Record<string, number> = { today: 0, inbox: 0, upcoming: 0, all: 0, completed: 0 };
  for (const t of allTasks) {
    if (t.completed) {
      counts.completed++;
      continue;
    }
    counts.all++;
    if (t.listId === INBOX_LIST_ID) counts.inbox++;
    else counts[`list:${t.listId}`] = (counts[`list:${t.listId}`] ?? 0) + 1;
    if (t.dueDate) {
      if (t.dueDate <= today) counts.today++;
      else counts.upcoming++;
    }
  }

  // Nav
  navEl.replaceChildren();
  for (const sv of SMART_VIEWS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "nav-btn";
    btn.setAttribute("aria-pressed", String(activeNav === sv.id));
    const left = document.createElement("span");
    left.className = "nav-left";
    const dot = document.createElement("span");
    dot.className = "dot";
    dot.style.background = sv.color;
    const label = document.createElement("span");
    label.className = "nav-label";
    label.textContent = sv.label;
    left.append(dot, label);
    const c = document.createElement("span");
    c.className = "nav-count";
    c.textContent = counts[sv.id] ? String(counts[sv.id]) : "";
    btn.append(left, c);
    btn.onclick = () => {
      activeNav = sv.id;
      render();
    };
    navEl.append(btn);
  }

  if (lists.length > 0) {
    const sec = document.createElement("div");
    sec.className = "nav-section";
    sec.textContent = "我的清单";
    navEl.append(sec);
    for (const l of lists) {
      const id: ActiveNavId = `list:${l.id}`;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "nav-btn";
      btn.setAttribute("aria-pressed", String(activeNav === id));
      const left = document.createElement("span");
      left.className = "nav-left";
      const dot = document.createElement("span");
      dot.className = "dot";
      dot.style.background = l.color;
      const label = document.createElement("span");
      label.className = "nav-label";
      label.textContent = l.name;
      left.append(dot, label);
      const c = document.createElement("span");
      c.className = "nav-count";
      c.textContent = counts[id] ? String(counts[id]) : "";
      btn.append(left, c);
      btn.onclick = () => {
        activeNav = id;
        render();
      };
      navEl.append(btn);
    }
  }

  // Title
  const sv = SMART_VIEWS.find((v) => v.id === activeNav);
  titleEl.textContent = sv
    ? sv.label
    : lists.find((l) => `list:${l.id}` === activeNav)?.name ?? "待办事项";

  // Filter tasks
  const q = searchQuery.trim().toLowerCase();
  const visible = allTasks
    .filter((t) => {
      if (q && !t.title.toLowerCase().includes(q) && !t.notes.toLowerCase().includes(q)) return false;
      if (activeNav === "completed") return t.completed;
      if (t.completed) return false;
      if (activeNav === "today") return Boolean(t.dueDate && t.dueDate <= today);
      if (activeNav === "inbox") return t.listId === INBOX_LIST_ID;
      if (activeNav === "upcoming") return Boolean(t.dueDate && t.dueDate > today);
      if (activeNav.startsWith("list:")) return t.listId === activeNav.slice(5);
      return true;
    })
    .sort((a, b) => {
      if (activeNav === "completed") return (b.completedAt ?? b.updatedAt) - (a.completedAt ?? a.updatedAt);
      if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate) return a.dueDate.localeCompare(b.dueDate);
      if (a.dueDate && !b.dueDate) return -1;
      if (!a.dueDate && b.dueDate) return 1;
      if (a.priority !== b.priority) return b.priority - a.priority;
      return b.createdAt - a.createdAt;
    });

  countEl.textContent = String(visible.length);
  tasksEl.replaceChildren();

  if (visible.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = q ? "没有找到匹配的任务" : activeNav === "completed" ? "暂无已完成任务" : "太棒了，当前没有待办任务";
    tasksEl.append(empty);
    return;
  }

  const listMap = new Map(lists.map((l) => [l.id, l]));
  for (const t of visible) {
    const row = document.createElement("div");
    row.className = t.completed ? "task-row done" : "task-row";

    const check = document.createElement("button");
    check.type = "button";
    check.className = `check-btn p${t.priority}${t.completed ? " checked" : ""}`;
    check.textContent = t.completed ? "✓" : "";
    check.onclick = async () => {
      const key = taskStorageKey(t.id);
      const ver = entries[key]?.version ?? 0;
      const now = nextTimestamp(t.updatedAt);
      const next: TodoTask = {
        ...t,
        completed: !t.completed,
        completedAt: !t.completed ? now : null,
        updatedAt: now
      };
      try {
        entries[key] = await NexusConsole.set(key, next, ver);
        render();
      } catch (e) {
        errorEl.textContent = String(e);
      }
    };

    const body = document.createElement("div");
    body.className = "task-body";
    const tEl = document.createElement("div");
    tEl.className = "task-title";
    tEl.textContent = t.title;
    body.append(tEl);
    if (t.notes) {
      const nEl = document.createElement("div");
      nEl.className = "task-notes";
      nEl.textContent = t.notes;
      body.append(nEl);
    }

    const due = formatDueDateLabel(t.dueDate, today);
    const listObj = t.listId !== INBOX_LIST_ID ? listMap.get(t.listId) : null;
    const imgs = Array.isArray(t.images) ? t.images : [];
    if (due.label || listObj || t.priority > 0 || imgs.length > 0) {
      const meta = document.createElement("div");
      meta.className = "task-meta";
      if (due.label) {
        const s = document.createElement("span");
        s.className = `due-${due.status}`;
        s.textContent = due.label;
        meta.append(s);
      }
      if (listObj) {
        const s = document.createElement("span");
        s.textContent = `• ${listObj.name}`;
        meta.append(s);
      }
      if (t.priority > 0) {
        const s = document.createElement("span");
        s.textContent = `${PRIORITY_LABELS[t.priority]}优先级`;
        meta.append(s);
      }
      if (imgs.length > 0 && NexusConsole.previewFile) {
        imgs.forEach((imgPath, i) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.style.cssText = "height:22px;padding:0 8px;font-size:11.5px;border-radius:6px;";
          btn.textContent = imgs.length > 1 ? `图片 ${i + 1}` : "查看图片";
          btn.onclick = () => void NexusConsole.previewFile!(imgPath);
          meta.append(btn);
        });
      }
      body.append(meta);
    }

    const del = document.createElement("button");
    del.type = "button";
    del.className = "del-btn";
    del.textContent = "删除";
    del.onclick = async () => {
      const key = taskStorageKey(t.id);
      const ver = entries[key]?.version ?? 0;
      const now = nextTimestamp(t.updatedAt);
      const next: TodoTask = { ...t, deletedAt: now, updatedAt: now };
      try {
        entries[key] = await NexusConsole.set(key, next, ver);
        showToast("已删除任务");
        render();
      } catch (e) {
        errorEl.textContent = String(e);
      }
    };

    row.append(check, body, del);
    tasksEl.append(row);
  }
}

async function load(): Promise<void> {
  try {
    const ctx = await NexusConsole.context();
    document.documentElement.dataset.theme = ctx.theme;
    vaultEl.textContent = ctx.vault;
    if (!ctx.vault) {
      errorEl.textContent = "请先选择仓库";
      return;
    }
    entries = await NexusConsole.list();
    errorEl.textContent = "";
    render();
  } catch (e) {
    errorEl.textContent = String(e);
  }
}

searchEl.oninput = () => {
  searchQuery = searchEl.value;
  render();
};

quickForm.onsubmit = async (e) => {
  e.preventDefault();
  const rawTitle = quickTitle.value.trim();
  if (!rawTitle) return;
  const parsed = !quickDate.value ? parseTaskDateFromTitle(rawTitle) : { title: rawTitle, dueDate: null };
  const now = nextTimestamp();
  const id = createUuid();
  const listId = activeNav.startsWith("list:") ? activeNav.slice(5) : INBOX_LIST_ID;
  const dueDate =
    quickDate.value ||
    parsed.dueDate ||
    (activeNav === "today" ? todayDateString() : null);
  const priority = Number(quickPrio.value) as TaskPriority;
  const task: TodoTask = {
    id,
    listId,
    title: parsed.title,
    notes: "",
    completed: false,
    completedAt: null,
    dueDate,
    priority,
    createdAt: now,
    updatedAt: now,
    deletedAt: null
  };
  const key = taskStorageKey(id);
  try {
    entries[key] = await NexusConsole.set(key, task, 0);
    quickTitle.value = "";
    quickDate.value = "";
    quickPrio.value = "0";
    showToast("已添加任务");
    render();
  } catch (err) {
    errorEl.textContent = String(err);
  }
};

newListForm.onsubmit = async (e) => {
  e.preventDefault();
  const name = newListName.value.trim();
  if (!name) return;
  const now = nextTimestamp();
  const id = createUuid();
  const list: TodoList = {
    id,
    name,
    color: LIST_COLORS[getLists().length % LIST_COLORS.length]!,
    createdAt: now,
    updatedAt: now,
    deletedAt: null
  };
  const key = listStorageKey(id);
  try {
    entries[key] = await NexusConsole.set(key, list, 0);
    newListName.value = "";
    activeNav = `list:${id}`;
    showToast(`已创建清单「${name}」`);
    render();
  } catch (err) {
    errorEl.textContent = String(err);
  }
};

NexusConsole.onChange(() => void load());
void load();
