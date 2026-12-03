import type {
  PetActivityEvent,
  PetBootstrap,
  PetChatEvent,
  PetCommandEnvelope,
  PetCommandResult,
  PetHoverEvent,
  PetNotification,
  PetPresenceEvent,
  PetSettings,
  PetSleepModeEvent,
} from "./types";

export interface McpetApi {
  getSettings(): Promise<PetSettings>;
  getBootstrap(): Promise<PetBootstrap>;
  saveSettings(patch: Partial<PetSettings>): Promise<PetSettings>;
  onSettingsChanged(callback: (settings: PetSettings) => void): () => void;
  openUrl(url: string): Promise<boolean>;
  /** Keeps the pet window solid while a pointer is held on the pet. */
  setDragging(active: boolean): void;
  setHitRegions(regions: {
    pet: { x: number; y: number; width: number; height: number };
    bubble: { x: number; y: number; width: number; height: number } | null;
    chat: { x: number; y: number; width: number; height: number } | null;
  }): void;
  moveBy(dx: number, dy: number): Promise<void>;
  focusWindow(): void;
  quit(): void;
  showContextMenu(): void;
  setTrayIcon(dataUrl: string): void;
  onCommand(callback: (envelope: PetCommandEnvelope) => void): () => void;
  sendResult(result: PetCommandResult): void;
  onNotification(
    callback: (notification: PetNotification | null) => void,
  ): () => void;
  onGaze(callback: (index: number | null) => void): () => void;
  onPresence(callback: (event: PetPresenceEvent) => void): () => void;
  onHover(callback: (event: PetHoverEvent) => void): () => void;
  onActivity(callback: (event: PetActivityEvent) => void): () => void;
  onSleepMode(callback: (event: PetSleepModeEvent) => void): () => void;
  chatSend(message: string): Promise<{ ok: boolean; error?: string }>;
  /** Grow the pet window while the chat panel is open, then restore it. */
  setChatExpanded(expanded: boolean): Promise<void>;
  onChatEvent(callback: (event: PetChatEvent) => void): () => void;
  notifySleepWake(): void;
  notifySleepInteraction(): void;
  chooseNotification(
    notificationId: string,
    choiceId: string,
  ): Promise<{ ok: boolean; error?: string }>;
}
