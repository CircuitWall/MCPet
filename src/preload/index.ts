import { contextBridge, ipcRenderer } from "electron";
import type { McpetApi } from "../shared/api";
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
} from "../shared/types";

const api: McpetApi = {
  getSettings: () => ipcRenderer.invoke("pet:get-settings") as Promise<PetSettings>,
  getBootstrap: () => ipcRenderer.invoke("pet:get-bootstrap") as Promise<PetBootstrap>,
  saveSettings: (patch) =>
    ipcRenderer.invoke("pet:save-settings", patch) as Promise<PetSettings>,
  onSettingsChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, settings: PetSettings) => {
      callback(settings);
    };
    ipcRenderer.on("pet:settings-changed", listener);
    return () => ipcRenderer.removeListener("pet:settings-changed", listener);
  },
  openUrl: (url) => ipcRenderer.invoke("pet:open-url", url) as Promise<boolean>,
  setDragging: (active) => ipcRenderer.send("pet:drag-state", active),
  setHitRegions: (regions) => ipcRenderer.send("pet:set-hit-regions", regions),
  moveBy: (dx, dy) =>
    ipcRenderer.invoke("pet:move-by", { dx, dy }) as Promise<void>,
  focusWindow: () => ipcRenderer.send("pet:focus-window"),
  quit: () => ipcRenderer.send("pet:quit"),
  showContextMenu: () => ipcRenderer.send("pet:context-menu"),
  setTrayIcon: (dataUrl) => ipcRenderer.send("pet:tray-icon", dataUrl),
  onCommand: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, envelope: PetCommandEnvelope) => {
      callback(envelope);
    };
    ipcRenderer.on("pet:command", listener);
    return () => ipcRenderer.removeListener("pet:command", listener);
  },
  sendResult: (result: PetCommandResult) => ipcRenderer.send("pet:result", result),
  onNotification: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      notification: PetNotification | null,
    ) => {
      callback(notification);
    };
    ipcRenderer.on("pet:notification", listener);
    return () => ipcRenderer.removeListener("pet:notification", listener);
  },
  onGaze: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, index: number | null) => {
      callback(index);
    };
    ipcRenderer.on("pet:gaze", listener);
    return () => ipcRenderer.removeListener("pet:gaze", listener);
  },
  onPresence: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      event: PetPresenceEvent,
    ) => {
      callback(event);
    };
    ipcRenderer.on("pet:presence", listener);
    return () => ipcRenderer.removeListener("pet:presence", listener);
  },
  onHover: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, event: PetHoverEvent) => {
      callback(event);
    };
    ipcRenderer.on("pet:hover", listener);
    return () => ipcRenderer.removeListener("pet:hover", listener);
  },
  onActivity: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      event: PetActivityEvent,
    ) => {
      callback(event);
    };
    ipcRenderer.on("pet:activity", listener);
    return () => ipcRenderer.removeListener("pet:activity", listener);
  },
  onSleepMode: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      event: PetSleepModeEvent,
    ) => {
      callback(event);
    };
    ipcRenderer.on("pet:sleep-mode", listener);
    return () => ipcRenderer.removeListener("pet:sleep-mode", listener);
  },
  chatSend: (message) =>
    ipcRenderer.invoke("pet:chat-send", message) as Promise<{
      ok: boolean;
      error?: string;
    }>,
  setChatExpanded: (expanded) =>
    ipcRenderer.invoke("pet:chat-expanded", expanded) as Promise<void>,
  onChatEvent: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, event: PetChatEvent) => {
      callback(event);
    };
    ipcRenderer.on("pet:chat-event", listener);
    return () => ipcRenderer.removeListener("pet:chat-event", listener);
  },
  notifySleepWake: () => ipcRenderer.send("pet:sleep-wake"),
  notifySleepInteraction: () => ipcRenderer.send("pet:sleep-interaction"),
  chooseNotification: (notificationId, choiceId) =>
    ipcRenderer.invoke("pet:notification-choice", { notificationId, choiceId }) as Promise<{
      ok: boolean;
      error?: string;
    }>,
};

contextBridge.exposeInMainWorld("mcpet", api);
