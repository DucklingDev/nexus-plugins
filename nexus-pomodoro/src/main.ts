import { Notice, Platform, Plugin } from "obsidian";
import { PomodoroService } from "./core/pomodoro-service";
import { playCompletionChime } from "./core/sound";
import { type PomodoroSnapshot, formatCountdown, formatStopwatch } from "./models/pomodoro";
import { NexusPomodoroView, VIEW_TYPE_NEXUS_POMODORO } from "./ui/pomodoro-view";
import { NexusPomodoroSettingTab } from "./ui/settings-tab";

export default class NexusPomodoroPlugin extends Plugin {
  service!: PomodoroService;
  private sdkPollTimer: number | null = null;
  private tickTimer: number | null = null;
  private statusBarEl: HTMLElement | null = null;

  async onload(): Promise<void> {
    this.service = new PomodoroService({
      load: async () => (await this.loadData()) as PomodoroSnapshot | null,
      save: async (snapshot) => {
        await this.saveData(snapshot);
      }
    });

    await this.service.init();

    this.registerDomEvent(window, "nexus-sdk-ready" as keyof WindowEventMap, () => {
      if (this.service.tryAttachSdk()) {
        void this.service.syncFromSdk(true);
      }
    });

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

    this.registerDomEvent(document, "visibilitychange", () => {
      if (!document.hidden) {
        void this.service.syncFromSdk(true).then(() => this.service.checkCompletion());
      }
    });

    this.service.onPhaseComplete((ev) => {
      if (this.service.settings.soundEnabled) {
        playCompletionChime(ev.soundKind);
      }
      new Notice(ev.message, 6000);
    });

    if (!Platform.isMobile) {
      this.statusBarEl = this.addStatusBarItem();
      this.statusBarEl.addClass("np-statusbar-item");
      this.statusBarEl.addEventListener("click", () => {
        void this.activateView();
      });
    }

    this.service.subscribe(() => this.updateStatusBar());
    this.updateStatusBar();

    this.tickTimer = window.setInterval(() => {
      void this.service.checkCompletion();
      this.updateStatusBar();
    }, 1000);

    this.registerView(VIEW_TYPE_NEXUS_POMODORO, (leaf) => new NexusPomodoroView(leaf, this.service));

    this.addRibbonIcon("timer", "打开 Nexus Pomodoro 番茄时钟", () => {
      void this.activateView();
    });

    this.addCommand({
      id: "open-nexus-pomodoro",
      name: "打开番茄时钟",
      callback: () => void this.activateView()
    });

    this.addCommand({
      id: "toggle-nexus-pomodoro",
      name: "开始 / 暂停当前计时",
      callback: () => void this.service.toggleStartPause()
    });

    this.addCommand({
      id: "reset-nexus-pomodoro",
      name: "重置当前计时",
      callback: () => void this.service.reset()
    });

    this.addSettingTab(new NexusPomodoroSettingTab(this.app, this));
  }

  onunload(): void {
    if (this.sdkPollTimer !== null) {
      window.clearInterval(this.sdkPollTimer);
      this.sdkPollTimer = null;
    }
    if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    this.service?.destroy();
  }

  private updateStatusBar(): void {
    if (!this.statusBarEl) return;
    const t = this.service.timer;
    if (t.status === "idle") {
      this.statusBarEl.setText("");
      this.statusBarEl.style.display = "none";
      return;
    }
    this.statusBarEl.style.display = "inline-flex";
    const suffix = t.status === "paused" ? " (暂停)" : "";
    if (t.mode === "stopwatch") {
      this.statusBarEl.setText(`⏱ ${formatStopwatch(this.service.getElapsedMs())}${suffix}`);
    } else if (t.mode === "countdown") {
      this.statusBarEl.setText(`⏳ ${formatCountdown(this.service.getRemainingMs())}${suffix}`);
    } else {
      const icon = t.subPhase === "break" ? "☕" : "🍅";
      this.statusBarEl.setText(
        `${icon} ${formatCountdown(this.service.getRemainingMs())} (${t.currentSet}/${t.totalSets})${suffix}`
      );
    }
  }

  private async activateView(): Promise<void> {
    const { workspace } = this.app;
    const existing = workspace.getLeavesOfType(VIEW_TYPE_NEXUS_POMODORO)[0];
    const leaf = existing ?? workspace.getLeaf("tab");
    if (!existing) {
      await leaf.setViewState({ type: VIEW_TYPE_NEXUS_POMODORO, active: true });
    }
    await workspace.revealLeaf(leaf);
  }
}
