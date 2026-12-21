import { Notice, Platform, Plugin, TFile, setIcon } from "obsidian";
import { DashboardService } from "./core/dashboard-service";
import {
  DEFAULT_HOME_SETTINGS,
  type DashboardMomentItem,
  type HomeSettings,
  toLocalDateKey
} from "./models/dashboard";
import { NexusHomeView, VIEW_TYPE_NEXUS_HOME } from "./ui/home-view";
import { NexusHomeSettingTab } from "./ui/settings-tab";

export default class NexusHomePlugin extends Plugin {
  settings: HomeSettings = { ...DEFAULT_HOME_SETTINGS };
  service!: DashboardService;
  private sdkPollTimer: number | null = null;
  private navbarObserver: MutationObserver | null = null;
  private patchedSearchBtn: HTMLElement | null = null;
  private injectedHomeBtn: HTMLElement | null = null;
  private savedMobilePullAction: unknown = undefined;
  private hasModifiedPullAction = false;

  async onload(): Promise<void> {
    const saved = (await this.loadData()) as Partial<HomeSettings> | null;
    this.settings = { ...DEFAULT_HOME_SETTINGS, ...(saved ?? {}) };

    this.service = new DashboardService({
      readPluginJson: async (pluginId: string) => {
        const path = `${this.app.vault.configDir}/plugins/${pluginId}/data.json`;
        try {
          if (await this.app.vault.adapter.exists(path)) {
            return JSON.parse(await this.app.vault.adapter.read(path)) as Record<string, unknown>;
          }
        } catch {
          // ignore
        }
        return null;
      },
      loadRecentMoments: async (limit: number) => this.loadRecentMomentsFromVault(limit),
      loadVaultActivityDates: async () => this.loadVaultActivityDates()
    });

    this.service.tryAttachSdk();

    this.registerDomEvent(window, "nexus-sdk-ready" as keyof WindowEventMap, () => {
      this.service.tryAttachSdk();
      this.refreshOpenViews();
    });

    let attempts = 0;
    this.sdkPollTimer = window.setInterval(() => {
      attempts++;
      if (this.service.tryAttachSdk()) {
        this.refreshOpenViews();
        if (this.sdkPollTimer !== null) {
          window.clearInterval(this.sdkPollTimer);
          this.sdkPollTimer = null;
        }
      } else if (attempts >= 30 && this.sdkPollTimer !== null) {
        window.clearInterval(this.sdkPollTimer);
        this.sdkPollTimer = null;
      }
    }, 500);

    this.registerView(
      VIEW_TYPE_NEXUS_HOME,
      (leaf) =>
        new NexusHomeView(
          leaf,
          this.service,
          () => this.settings,
          (viewType) => this.openSiblingView(viewType)
        )
    );

    this.addRibbonIcon("layout-dashboard", "打开 Nexus Home 首页看板", () => {
      void this.activateView();
    });

    this.addCommand({
      id: "open-nexus-home",
      name: "打开首页总控看板",
      callback: () => void this.activateView()
    });

    this.addCommand({
      id: "noop-pull-action",
      name: "空操作（用于禁用手机端下拉快捷方式）",
      callback: () => {
        // intentionally no-op
      }
    });

    this.addSettingTab(new NexusHomeSettingTab(this.app, this));

    this.app.workspace.onLayoutReady(() => {
      if (this.settings.openOnStartup) {
        void this.activateView();
      }
      this.syncMobileNavbarHomeButton();
      this.syncMobilePullAction();
    });

    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => {
        this.syncMobileNavbarHomeButton();
      })
    );

    this.registerEvent(
      this.app.workspace.on("layout-change", () => {
        this.syncMobileNavbarHomeButton();
      })
    );
  }

  onunload(): void {
    this.restoreMobileNavbarSearchButton();
    this.restoreMobilePullAction();
    if (this.sdkPollTimer !== null) {
      window.clearInterval(this.sdkPollTimer);
      this.sdkPollTimer = null;
    }
    this.service?.destroy();
  }

  syncMobilePullAction(): void {
    if (!Platform.isMobile) return;
    const NOOP_CMD_ID = "nexus-home:noop-pull-action";

    if (this.settings.disableMobilePullAction) {
      document.body.classList.add("nh-disable-pull-action");
      try {
        const vaultAny = this.app.vault as unknown as {
          getConfig?: (key: string) => unknown;
          setConfig?: (key: string, value: unknown) => void;
        };
        if (typeof vaultAny.getConfig === "function" && typeof vaultAny.setConfig === "function") {
          // Clean up wrong key from v1.2.4 if present
          if (vaultAny.getConfig("mobileQuickAction") === "") {
            vaultAny.setConfig("mobileQuickAction", undefined);
          }

          const current = vaultAny.getConfig("mobilePullAction");
          if (current !== NOOP_CMD_ID) {
            if (!this.hasModifiedPullAction) {
              this.savedMobilePullAction = current;
              this.hasModifiedPullAction = true;
            }
            vaultAny.setConfig("mobilePullAction", NOOP_CMD_ID);
          }
        }
      } catch {
        // ignore if private config API unavailable
      }
    } else {
      this.restoreMobilePullAction();
    }
  }

  private restoreMobilePullAction(): void {
    document.body.classList.remove("nh-disable-pull-action");
    if (!this.hasModifiedPullAction) return;
    try {
      const vaultAny = this.app.vault as unknown as {
        setConfig?: (key: string, value: unknown) => void;
      };
      if (typeof vaultAny.setConfig === "function") {
        vaultAny.setConfig("mobilePullAction", this.savedMobilePullAction);
      }
    } catch {
      // ignore
    }
    this.hasModifiedPullAction = false;
  }

  syncMobileNavbarHomeButton(): void {
    const wantReplaceSearch = Platform.isMobile && this.settings.replaceMobileSearchButton;
    const wantHideNewTab = Platform.isMobile && this.settings.hideMobileNewTabButton;

    if (!wantReplaceSearch && !wantHideNewTab) {
      this.restoreMobileNavbarSearchButton();
      return;
    }

    const navbar = document.querySelector<HTMLElement>(".mobile-navbar");
    if (!navbar) {
      this.observeNavbarTarget(document.body);
      return;
    }

    // 1. Replace Search button with Home button
    if (wantReplaceSearch) {
      const searchBtn = this.findMobileSearchButton(navbar);
      if (searchBtn) {
        const alreadyPatched =
          this.injectedHomeBtn &&
          this.injectedHomeBtn.isConnected &&
          this.patchedSearchBtn === searchBtn &&
          searchBtn.classList.contains("nh-hidden-mobile-search");

        if (!alreadyPatched) {
          navbar.querySelectorAll(".nh-mobile-home-btn").forEach((el) => el.remove());
          searchBtn.classList.add("nh-hidden-mobile-search");

          const homeBtn = document.createElement("div");
          homeBtn.className = "mobile-navbar-action clickable-icon nh-mobile-home-btn";
          homeBtn.setAttribute("aria-label", "首页");
          setIcon(homeBtn, "home");
          homeBtn.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            void this.activateView();
          });

          searchBtn.insertAdjacentElement("beforebegin", homeBtn);
          this.patchedSearchBtn = searchBtn;
          this.injectedHomeBtn = homeBtn;
        }
      }
    } else {
      navbar.querySelectorAll(".nh-mobile-home-btn").forEach((el) => el.remove());
      navbar
        .querySelectorAll(".nh-hidden-mobile-search")
        .forEach((el) => el.classList.remove("nh-hidden-mobile-search"));
      this.patchedSearchBtn = null;
      this.injectedHomeBtn = null;
    }

    // 2. Hide New Tab (+) button
    if (wantHideNewTab) {
      const newTabBtn = this.findMobileNewTabButton(navbar);
      if (newTabBtn && !newTabBtn.classList.contains("nh-hidden-mobile-new-tab")) {
        newTabBtn.classList.add("nh-hidden-mobile-new-tab");
      }
    } else {
      navbar
        .querySelectorAll(".nh-hidden-mobile-new-tab")
        .forEach((el) => el.classList.remove("nh-hidden-mobile-new-tab"));
    }

    this.observeNavbarTarget(navbar);
  }

  private findMobileNewTabButton(navbar: HTMLElement): HTMLElement | null {
    const direct = navbar.querySelector<HTMLElement>(".mobile-navbar-action-new-tab");
    if (direct) return direct;

    const actions = navbar.querySelectorAll<HTMLElement>(
      ".mobile-navbar-action:not(.nh-mobile-home-btn)"
    );
    for (const el of Array.from(actions)) {
      const svg = el.querySelector("svg");
      const svgClass = svg?.getAttribute("class") ?? "";
      if (/\blucide-plus\b/i.test(svgClass)) {
        return el;
      }
      const label = `${el.getAttribute("aria-label") ?? ""} ${el.getAttribute("title") ?? ""}`;
      if (/new tab|new note|新建|新标签/i.test(label)) {
        return el;
      }
    }
    return null;
  }

  private findMobileSearchButton(navbar: HTMLElement): HTMLElement | null {
    const direct =
      navbar.querySelector<HTMLElement>(".mobile-navbar-action-quick-switcher") ??
      navbar.querySelector<HTMLElement>(".mobile-navbar-action-search");
    if (direct && !direct.classList.contains("nh-mobile-home-btn")) {
      return direct;
    }

    const actions = navbar.querySelectorAll<HTMLElement>(
      ".mobile-navbar-action:not(.nh-mobile-home-btn)"
    );
    for (const el of Array.from(actions)) {
      const svg = el.querySelector("svg");
      const svgClass = svg?.getAttribute("class") ?? "";
      if (/\blucide-search\b|\blucide-magnifying-glass\b/i.test(svgClass)) {
        return el;
      }
      const label = `${el.getAttribute("aria-label") ?? ""} ${el.getAttribute("title") ?? ""}`;
      if (/search|quick switcher|搜索|快速切换/i.test(label)) {
        return el;
      }
    }
    return null;
  }

  private observeNavbarTarget(target: HTMLElement): void {
    if (this.navbarObserver) {
      this.navbarObserver.disconnect();
    }
    this.navbarObserver = new MutationObserver(() => {
      this.syncMobileNavbarHomeButton();
    });
    this.navbarObserver.observe(target, { childList: true, subtree: true });
  }

  private restoreMobileNavbarSearchButton(): void {
    if (this.navbarObserver) {
      this.navbarObserver.disconnect();
      this.navbarObserver = null;
    }
    document.querySelectorAll(".nh-mobile-home-btn").forEach((el) => el.remove());
    document
      .querySelectorAll(".nh-hidden-mobile-search")
      .forEach((el) => el.classList.remove("nh-hidden-mobile-search"));
    document
      .querySelectorAll(".nh-hidden-mobile-new-tab")
      .forEach((el) => el.classList.remove("nh-hidden-mobile-new-tab"));
    this.patchedSearchBtn = null;
    this.injectedHomeBtn = null;
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    this.refreshOpenViews();
  }

  private refreshOpenViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_NEXUS_HOME)) {
      const v = leaf.view;
      if (v instanceof NexusHomeView) {
        void v.refresh();
      }
    }
  }

  private async activateView(): Promise<void> {
    const { workspace } = this.app;
    const existing = workspace.getLeavesOfType(VIEW_TYPE_NEXUS_HOME)[0];
    const leaf = existing ?? workspace.getLeaf("tab");
    if (!existing) {
      await leaf.setViewState({ type: VIEW_TYPE_NEXUS_HOME, active: true });
    }
    await workspace.revealLeaf(leaf);
  }

  private async openSiblingView(viewType: string): Promise<void> {
    const { workspace } = this.app;
    const existing = workspace.getLeavesOfType(viewType)[0];
    if (existing) {
      await workspace.revealLeaf(existing);
      return;
    }
    try {
      const leaf = workspace.getLeaf("tab");
      await leaf.setViewState({ type: viewType, active: true });
      await workspace.revealLeaf(leaf);
    } catch {
      new Notice("请确认对应的 Nexus 插件已开启");
    }
  }

  private async loadVaultActivityDates(): Promise<{ noteDates: string[]; momentDates: string[] }> {
    const momentPrefix = `${this.settings.inboxMomentsFolder.replace(/^\/+|\/+$/g, "")}/`;
    const noteDates: string[] = [];
    const momentDates: string[] = [];
    const cutoff = Date.now() - 375 * 86_400_000;

    for (const f of this.app.vault.getMarkdownFiles()) {
      if (f.path.startsWith(momentPrefix)) {
        // Parse date from filename YYYY-MM-DD-... if present, else mtime
        const m = f.name.match(/^(\d{4}-\d{2}-\d{2})/);
        if (m?.[1]) {
          momentDates.push(m[1]);
        } else if (f.stat.mtime >= cutoff) {
          momentDates.push(toLocalDateKey(f.stat.mtime));
        }
        continue;
      }
      if (f.path.startsWith(".obsidian/") || f.path.startsWith(".trash/")) continue;
      if (f.stat.mtime >= cutoff) {
        noteDates.push(toLocalDateKey(f.stat.mtime));
      }
    }
    return { noteDates, momentDates };
  }

  private async loadRecentMomentsFromVault(limit: number): Promise<DashboardMomentItem[]> {
    const prefix = `${this.settings.inboxMomentsFolder.replace(/^\/+|\/+$/g, "")}/`;
    const files = this.app.vault
      .getMarkdownFiles()
      .filter((f) => f.path.startsWith(prefix))
      .sort((a, b) => b.name.localeCompare(a.name) || b.stat.mtime - a.stat.mtime)
      .slice(0, limit * 2);

    const out: DashboardMomentItem[] = [];
    for (const file of files) {
      if (out.length >= limit) break;
      const item = await this.parseMomentFile(file);
      if (item) out.push(item);
    }
    return out.sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
  }

  private async parseMomentFile(file: TFile): Promise<DashboardMomentItem | null> {
    try {
      const raw = await this.app.vault.cachedRead(file);
      const fmMatch = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
      const fmText = fmMatch?.[1] ?? "";
      const body = (fmMatch?.[2] ?? raw).trim();

      const createdMatch = fmText.match(/^created_at:\s*"?([^"\n]+)"?/m);
      const createdAt = createdMatch ? Date.parse(createdMatch[1]!) || file.stat.mtime : file.stat.mtime;
      const locMatch = fmText.match(/^location_name:\s*"?([^"\n]+)"?/m);
      const locationName = locMatch?.[1]?.trim() ?? "";

      const mediaPaths: string[] = [];
      const mediaSection = fmText.match(/^media:\s*\n((?:\s*-\s*.+\n?)+)/m);
      if (mediaSection?.[1]) {
        for (const line of mediaSection[1].split("\n")) {
          const m = line.match(/^\s*-\s*"?([^"\n]+)"?/);
          if (m?.[1]?.trim()) mediaPaths.push(m[1].trim());
        }
      }

      return {
        path: file.path,
        text: body.replace(/\s+/g, " ").slice(0, 120),
        createdAt,
        locationName,
        firstImagePath: mediaPaths[0] ?? "",
        imageCount: mediaPaths.length
      };
    } catch {
      return null;
    }
  }
}
