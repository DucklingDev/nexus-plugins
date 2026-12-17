/**
 * Minimal runtime type matching the real Nexus SDK mounted on `window.__NEXUS_SDK__`
 * by Nexus Sync (`packages/sdk/src/index.ts` & `apps/obsidian-plugin/src/sdk/runtime.ts`).
 */
export interface NexusSDKRuntime {
  readonly version: string;
  readonly storage: {
    get<T = unknown>(namespace: string, key: string): Promise<T | null>;
    set<T = unknown>(namespace: string, key: string, value: T): Promise<void>;
    delete(namespace: string, key: string): Promise<void>;
    list<T = unknown>(namespace: string): Promise<Array<{ key: string; value: T }>>;
    keys(namespace: string): Promise<string[]>;
  };
  readonly events: {
    on<T = unknown>(event: string, handler: (payload: T) => void | Promise<void>): () => void;
  };
  readonly auth: {
    isAuthenticated(): boolean;
    getDeviceId(): string;
  };
  readonly sync: {
    syncNow(): Promise<void>;
    getConnectionState(): "disconnected" | "connecting" | "connected" | "error";
  };
}

export const BOOKMARKS_NAMESPACE = "bookmarks";

export interface NexusSyncAdapter {
  isAvailable(): boolean;
  isConnected(): boolean;
  putRecord(key: string, value: unknown): Promise<void>;
  listRecords(): Promise<Array<{ key: string; value: unknown }>>;
  triggerRemoteSync?(): Promise<void>;
  subscribeStorageChanges(handler: () => void): () => void;
}

/**
 * Default adapter reading `window.__NEXUS_SDK__` dynamically so Nexus Bookmarks
 * continues working smoothly even if Nexus Sync loads after it or is not installed.
 */
export class WindowNexusAdapter implements NexusSyncAdapter {
  private getSDK(): NexusSDKRuntime | null {
    if (typeof window === "undefined") return null;
    const sdk = (window as unknown as { __NEXUS_SDK__?: NexusSDKRuntime }).__NEXUS_SDK__;
    return sdk ?? null;
  }

  isAvailable(): boolean {
    const sdk = this.getSDK();
    return Boolean(sdk && sdk.storage && sdk.auth);
  }

  isConnected(): boolean {
    const sdk = this.getSDK();
    if (!sdk) return false;
    return sdk.auth.isAuthenticated() && sdk.sync.getConnectionState() === "connected";
  }

  async putRecord(key: string, value: unknown): Promise<void> {
    const sdk = this.getSDK();
    if (!sdk) {
      throw new Error("Nexus SDK unavailable");
    }
    await sdk.storage.set(BOOKMARKS_NAMESPACE, key, value);
  }

  async listRecords(): Promise<Array<{ key: string; value: unknown }>> {
    const sdk = this.getSDK();
    if (!sdk) return [];
    return sdk.storage.list(BOOKMARKS_NAMESPACE);
  }

  async triggerRemoteSync(): Promise<void> {
    const sdk = this.getSDK();
    if (!sdk || !this.isConnected()) return;
    await sdk.sync.syncNow();
  }

  subscribeStorageChanges(handler: () => void): () => void {
    const sdk = this.getSDK();
    if (!sdk?.events?.on) return () => {};
    return sdk.events.on<{ namespace?: string }>("storage:changed", (evt) => {
      if (!evt?.namespace || evt.namespace === BOOKMARKS_NAMESPACE) {
        handler();
      }
    });
  }
}
