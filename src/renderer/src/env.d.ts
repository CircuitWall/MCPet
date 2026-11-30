import type { JarelaPetApi } from "../../shared/api";

declare global {
  interface Window {
    jarelaPet: JarelaPetApi;
  }
}

export {};
