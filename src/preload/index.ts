import { contextBridge, ipcRenderer } from "electron";
import type { JarelaPetApi } from "../shared/api";
import type {
  PetBootstrap,
  PetCommandEnvelope,
  PetCommandResult,
  PetNotification,
  PetSettings,
} from "../shared/types";

const api: JarelaPetApi = {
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
  openJarela: () => ipcRenderer.invoke("pet:open-jarela") as Promise<boolean>,
  openUrl: (url) => ipcRenderer.invoke("pet:open-url", url) as Promise<boolean>,
  setHitRegions: (regions) => ipcRenderer.send("pet:set-hit-regions", regions),
  moveBy: (dx, dy) =>
    ipcRenderer.invoke("pet:move-by", { dx, dy }) as Promise<void>,
  quit: () => ipcRenderer.send("pet:quit"),
  showContextMenu: () => ipcRenderer.send("pet:context-menu"),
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
  chooseNotification: (notificationId, choiceId) =>
    ipcRenderer.invoke("pet:notification-choice", { notificationId, choiceId }) as Promise<{
      ok: boolean;
      error?: string;
    }>,
};

contextBridge.exposeInMainWorld("jarelaPet", api);
