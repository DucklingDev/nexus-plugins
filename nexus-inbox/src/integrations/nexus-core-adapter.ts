interface NexusSDKRuntime {
  readonly auth?: { isAuthenticated(): boolean };
  readonly sync?: {
    syncNow(): Promise<void>;
    getConnectionState(): "disconnected" | "connecting" | "connected" | "error";
  };
  readonly fileCache?: {
    download(path: string): Promise<void>;
  };
  readonly events?: {
    on(event: string, listener: (payload: unknown) => void): () => void;
  };
}

export type InboxSyncStatus = "synced" | "connecting" | "local-only";

export class NexusCoreAdapter {
  private readonly inflightDownloads = new Map<string, Promise<boolean>>();

  private getSDK(): NexusSDKRuntime | null {
    if (typeof window === "undefined") return null;
    return (window as unknown as { __NEXUS_SDK__?: NexusSDKRuntime }).__NEXUS_SDK__ ?? null;
  }

  getSyncStatus(): InboxSyncStatus {
    const sdk = this.getSDK();
    if (!sdk || !sdk.auth || !sdk.sync) {
      return "local-only";
    }
    if (!sdk.auth.isAuthenticated()) {
      return "local-only";
    }
    return sdk.sync.getConnectionState() === "connected" ? "synced" : "connecting";
  }

  async triggerSync(): Promise<void> {
    const sdk = this.getSDK();
    if (sdk?.sync?.syncNow) {
      await sdk.sync.syncNow();
    }
  }

  async ensureMediaDownloaded(vaultPath: string): Promise<boolean> {
    const sdk = this.getSDK();
    if (!sdk?.fileCache?.download) return false;
    const existing = this.inflightDownloads.get(vaultPath);
    if (existing) return existing;

    const task = sdk.fileCache
      .download(vaultPath)
      .then(() => true)
      .catch(() => false)
      .finally(() => {
        this.inflightDownloads.delete(vaultPath);
      });
    this.inflightDownloads.set(vaultPath, task);
    return task;
  }

  onCacheChanged(listener: () => void): () => void {
    const sdk = this.getSDK();
    if (!sdk?.events?.on) return () => {};
    return sdk.events.on("cache:changed", () => listener());
  }
}
