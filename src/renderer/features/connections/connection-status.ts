import type { SessionView } from "../../../shared/session-contracts";

const labels: Record<SessionView["status"], string> = {
  idle: "Disconnected",
  connecting: "Connecting",
  authenticating: "Authenticating",
  connected: "Connected",
  awaiting_host_trust: "Awaiting fingerprint confirmation",
  disconnecting: "Disconnecting",
  disconnected: "Connection lost",
  failed: "Connection failed",
};

export const connectionStatusLabel = (status?: SessionView["status"]) =>
  labels[status ?? "idle"];

export const hasLiveConnection = (status?: SessionView["status"]) =>
  Boolean(status && !["idle", "failed", "disconnected"].includes(status));
