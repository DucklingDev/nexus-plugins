import { Plugin } from "obsidian";
import { TodoService } from "./core/todo-service";
import type { TodoSnapshot } from "./models/todo";
import { TaskEditorModal } from "./ui/task-modal";
import { NexusTodoView, VIEW_TYPE_NEXUS_TODO } from "./ui/todo-view";

export default class NexusTodoPlugin extends Plugin {
  service!: TodoService;
  private sdkPollTimer: number | null = null;
  private fallbackSyncTimer: number | null = null;

  async onload(): Promise<void> {
    this.service = new TodoService({
      load: async () => (await this.loadData()) as TodoSnapshot | null,
      save: async (snapshot) => {
        await this.saveData(snapshot);
      }
    });

    await this.service.init();

    // Poll briefly for Nexus SDK if nexus-todo loaded alphabetically before nexus-sync
    let attempts = 0;
    this.sdkPollTimer = window.setInterval(() => {
      attempts++;
      if (this.service.tryAttachSdk()) {
        void this.service.syncFromSdk(true);
        if (this.sdkPollTimer !== null) {
          window.clearInterval(this.sdkPollTimer);
          this.sdkPollTimer = null;
        }
      } else if (attempts >= 30 && this.sdkPollTimer !== null) {
        window.clearInterval(this.sdkPollTimer);
        this.sdkPollTimer = null;
      }
    }, 500);

    // Silent 60s fallback reconcile for mobile resume / missed WS events
    this.fallbackSyncTimer = window.setInterval(() => {
      if (!document.hidden) {
        void this.service.syncFromSdk(true);
      }
    }, 60_000);

    this.registerDomEvent(document, "visibilitychange", () => {
      if (!document.hidden) {
        void this.service.syncFromSdk(true);
      }
    });

    this.registerView(VIEW_TYPE_NEXUS_TODO, (leaf) => new NexusTodoView(leaf, this.service));

    this.addRibbonIcon("check-square", "打开 Nexus Todo", () => {
      void this.activateView();
    });

    this.addCommand({
      id: "open-nexus-todo",
      name: "打开 Nexus Todo",
      callback: () => void this.activateView()
    });

    this.addCommand({
      id: "quick-add-todo",
      name: "快速添加待办任务",
      callback: () => {
        new TaskEditorModal(this.app, this.service, { mode: "create" }).open();
      }
    });
  }

  onunload(): void {
    if (this.sdkPollTimer !== null) {
      window.clearInterval(this.sdkPollTimer);
      this.sdkPollTimer = null;
    }
    if (this.fallbackSyncTimer !== null) {
      window.clearInterval(this.fallbackSyncTimer);
      this.fallbackSyncTimer = null;
    }
    this.service?.destroy();
  }

  private async activateView(): Promise<void> {
    const { workspace } = this.app;
    const existing = workspace.getLeavesOfType(VIEW_TYPE_NEXUS_TODO)[0];
    const leaf = existing ?? workspace.getLeaf("tab");
    if (!existing) {
      await leaf.setViewState({ type: VIEW_TYPE_NEXUS_TODO, active: true });
    }
    await workspace.revealLeaf(leaf);
  }
}
