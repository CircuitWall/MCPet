import type {
  PetActivityEvent,
  PetBootstrap,
  PetCommandEnvelope,
  PetCommandResult,
  PetHoverEvent,
  PetNotification,
  PetPresenceEvent,
  PetSettings,
  PetSleepModeEvent,
} from "./types";

export interface JarelaPetApi {
  getSettings(): Promise<PetSettings>;
  getBootstrap(): Promise<PetBootstrap>;
  saveSettings(patch: Partial<PetSettings>): Promise<PetSettings>;
  onSettingsChanged(callback: (settings: PetSettings) => void): () => void;
  openJarela(): Promise<boolean>;
  openUrl(url: string): Promise<boolean>;
  setHitRegions(regions: {
    pet: { x: number; y: number; width: number; height: number };
    bubble: { x: number; y: number; width: number; height: number } | null;
  }): void;
  moveBy(dx: number, dy: number): Promise<void>;
  quit(): void;
  showContextMenu(): void;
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
  notifySleepWake(): void;
  notifySleepInteraction(): void;
  chooseNotification(
    notificationId: string,
    choiceId: string,
  ): Promise<{ ok: boolean; error?: string }>;
}
