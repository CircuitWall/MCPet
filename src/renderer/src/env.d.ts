import type { McpetApi } from "../../shared/api";

declare global {
  interface Window {
    mcpet: McpetApi;
  }
}

export {};
