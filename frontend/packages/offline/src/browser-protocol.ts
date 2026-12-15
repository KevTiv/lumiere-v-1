import type { ProjectionScope } from "./contracts";
import {
  ProjectionResetError,
  ProjectionUnavailableError,
} from "./http-transport";

export type BrowserCommand =
  | {
      type: "init";
      scope: ProjectionScope;
      wasmUrl: string;
      filename?: string;
      port: MessagePort;
    }
  | { type: "get"; key: string }
  | { type: "list"; limit?: number }
  | { type: "checkpoint" | "lastSyncedAt" | "sync" | "clear" | "close" }
  | { type: "cancel"; target: number };
export type BrowserRequest = BrowserCommand & { id: number };
export class StorageBusyError extends Error {
  constructor() {
    super("Browser storage is in use by another tab or worker");
    this.name = "StorageBusyError";
  }
}
export interface WireError {
  message: string;
  status?: number;
  unavailable?: boolean;
  storageBusy?: boolean;
}
export type BrowserReply =
  | { id: number; ok: true; value: unknown }
  | { id: number; ok: false; error: WireError };
export type TransportRequest =
  | { id: number; type: "snapshot" | "pull"; cursor?: string }
  | { id: number; type: "cancel" };

export function wireError(error: unknown): WireError {
  return {
    message:
      error instanceof Error ? error.message : "Browser projection failed",
    ...(error instanceof StorageBusyError ? { storageBusy: true } : {}),
    ...(error instanceof ProjectionResetError ? { status: error.status } : {}),
    ...(error instanceof ProjectionUnavailableError
      ? { unavailable: true, status: error.status }
      : {}),
  };
}
export function fromWireError(error: WireError): Error {
  if (error.storageBusy) return new StorageBusyError();
  if (error.unavailable) return new ProjectionUnavailableError(error.status);
  return error.status === undefined
    ? new Error(error.message)
    : new ProjectionResetError(error.status);
}
