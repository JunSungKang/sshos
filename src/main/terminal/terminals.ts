import { randomUUID } from "node:crypto";
import type { BrowserWindow } from "electron";
import { z } from "zod";
import {
  executionReceiptSchema,
  recoverExecution,
  executionTerminal,
  type ExecutionReceipt,
} from "../../shared/executions";
import {
  terminalRuntimeSchema,
  terminalFreezeSchema,
  terminalSizeSchema,
  type TerminalRuntime,
  type TerminalFreeze,
} from "../../shared/terminals";
import {
  hasTerminalFileControls,
  type TerminalDescriptor,
  type TerminalInputResult,
  type TerminalPastePreview,
  type TerminalClosePreview,
} from "../../shared/terminal-ui";
import type { WindowModel } from "../../shared/windows";
import { TerminalInputBoundary } from "../../shared/terminal-input-boundary";
import { ExecutionOutputReaders } from "../execution/execution-output";
import type { TerminalPasteGesture } from "./terminal-gestures";
import type { EngineGateway } from "../engine-gateway";
import type { ConnectionController } from "../connections/connections";
import type { DesktopController } from "../desktop/desktop";
import type { ReceiptRepository } from "../persistence/receipts";
type Resource = {
  name: string;
  id: string;
  windowId: string | null;
  windowToken: string;
  token: string;
  version: number;
  sessionToken: string;
  epoch: string;
  runtime: TerminalRuntime;
  workerKnown: boolean;
  disconnected: boolean;
  blocked: boolean;
  restoreFailed: boolean;
  inputFault: boolean;
  boundary: TerminalInputBoundary;
  sending: boolean;
  restore: TerminalFreeze | null;
  opening: Promise<void> | null;
  liveAck: boolean;
  sequence: number;
};
type Paste = {
  resource: Resource;
  fileBracketed: boolean | null;
  version: number;
  bytes: Buffer;
  deadline: number;
};
type Close = {
  resource: Resource;
  version: number;
  windowId: string;
  deadline: number;
};
const code = (error: unknown) =>
  error instanceof Error && /^[A-Z_]{1,64}$/u.test(error.message)
    ? error.message
    : "INTERNAL_ERROR";
export class TerminalController {
  private readonly resources = new Map<string, Resource>();
  private readonly pastes = new Map<string, Paste>();
  private readonly closes = new Map<string, Close>();
  private readonly starting = new Set<string>();
  private readonly resyncing = new Set<string>();
  readonly output: ExecutionOutputReaders;
  constructor(
    private readonly connections: ConnectionController,
    private readonly desktop: DesktopController,
    private readonly gateway: EngineGateway,
    private readonly storage: () => ReceiptRepository | null,
    private readonly healthy: () => boolean,
    private readonly window: () => BrowserWindow | null,
    private readonly gesture: TerminalPasteGesture,
    private readonly receiptSettled: () => Promise<void>,
  ) {
    desktop.registerResourceResolver("terminal", (token) => {
      const row = [...this.resources.values()].find(
        (row) => row.windowToken === token,
      );
      if (!row) throw new Error("TOKEN_EXPIRED");
      return {
        serverId: row.runtime.execution.receipt.serverId,
        generation: row.runtime.execution.receipt.generation,
        resourceId: row.id,
      };
    });
    this.output = new ExecutionOutputReaders(
      gateway,
      (id) => {
        this.desktop.requireWindow(id, "terminal");
        const resource = [...this.resources.values()].find(
          (row) => row.windowId === id,
        );
        if (
          !resource ||
          !resource.workerKnown ||
          resource.disconnected ||
          resource.blocked
        )
          throw new Error("TOKEN_EXPIRED");
      },
      (serverId, generation, id, cursor) => ({
        action: "pty:read",
        serverId,
        generation,
        terminalId: id,
        cursor,
      }),
    );
  }
  private repository(): ReceiptRepository {
    const repo = this.storage();
    if (!repo || repo.faulted || !this.healthy())
      throw new Error("STORAGE_FAILED");
    return repo;
  }
  private current(resource: Resource): void {
    if (
      resource.epoch !== this.gateway.epoch ||
      !resource.workerKnown ||
      resource.disconnected
    )
      throw new Error("TOKEN_EXPIRED");
    const cap = this.connections.sessionCapability(resource.sessionToken),
      row = resource.runtime.execution.receipt;
    if (cap.serverId !== row.serverId || cap.generation !== row.generation)
      throw new Error("TOKEN_EXPIRED");
  }
  private resource(token: string): Resource {
    const row = [...this.resources.values()].find((row) => row.token === token);
    if (!row) throw new Error("TOKEN_EXPIRED");
    return row;
  }
  private canInput(resource: Resource): boolean {
    const row = resource.runtime.execution.receipt;
    return (
      resource.liveAck &&
      resource.runtime.uiReady &&
      resource.runtime.execution.active &&
      row.channelAccepted &&
      !row.channelClosed &&
      !resource.inputFault &&
      !resource.runtime.inputUncertain &&
      !resource.blocked &&
      !resource.disconnected
    );
  }
  private invalidate(resource: Resource): void {
    resource.version++;
    resource.token = randomUUID();
    resource.liveAck = false;
    resource.restore = null;
    if (resource.windowId) this.output.close(resource.windowId);
    for (const [token, paste] of this.pastes)
      if (paste.resource === resource) {
        paste.bytes.fill(0);
        this.pastes.delete(token);
      }
  }
  isActive(id: string): boolean {
    const resource = this.resources.get(id);
    return (
      this.starting.has(id) ||
      Boolean(
        resource &&
          (resource.runtime.execution.active ||
            resource.runtime.execution.recordPending ||
            resource.runtime.execution.cleanupPending ||
            resource.boundary.pendingBytes),
      )
    );
  }
  async closeForShutdown(
    serverId?: string,
    generation?: number,
  ): Promise<void> {
    await Promise.allSettled(
      [...this.resources.values()]
        .filter(
          (resource) =>
            resource.workerKnown &&
            resource.epoch === this.gateway.epoch &&
            resource.runtime.execution.active &&
            (!serverId ||
              (resource.runtime.execution.receipt.serverId === serverId &&
                resource.runtime.execution.receipt.generation === generation)),
        )
        .map(async (resource) => {
          this.invalidate(resource);
          const row = resource.runtime.execution.receipt;
          await this.gateway.request({
            action: "pty:close",
            serverId: row.serverId,
            generation: row.generation,
            terminalId: row.taskId,
          });
        }),
    );
  }
  storageContinuity(): string[] {
    return [...this.resources.values()]
      .filter(
        (resource) =>
          resource.workerKnown && resource.epoch === this.gateway.epoch,
      )
      .map((resource) => resource.id);
  }
  get hasActive(): boolean {
    return [...this.resources.keys()].some((id) => this.isActive(id));
  }
  overlays(): (ExecutionReceipt & { recordError: boolean })[] {
    return [...this.resources.values()]
      .filter(
        (resource) =>
          resource.workerKnown || resource.runtime.execution.recordError,
      )
      .map((resource) => ({
        ...resource.runtime.execution.receipt,
        acknowledgedAt:
          this.storage()?.get(resource.id)?.acknowledgedAt ??
          resource.runtime.execution.receipt.acknowledgedAt,
        recordError: resource.runtime.execution.recordError,
      }));
  }
  observe(runtime: TerminalRuntime, gap: boolean, sequence: number): void {
    if (gap)
      for (const resource of this.resources.values())
        if (resource.workerKnown)
          void this.resync(
            resource.runtime.execution.receipt.serverId,
            resource.runtime.execution.receipt.generation,
          );
    const resource = this.resources.get(runtime.execution.receipt.taskId);
    if (!resource || !resource.workerKnown || sequence <= resource.sequence)
      return;
    const row = runtime.execution.receipt,
      prior = resource.runtime.execution.receipt;
    if (
      row.kind !== "pty" ||
      row.serverId !== prior.serverId ||
      row.generation !== prior.generation ||
      row.backendEpoch !== resource.epoch ||
      row.hostKeyFingerprint !== prior.hostKeyFingerprint ||
      JSON.stringify(row.endpointSnapshot) !==
        JSON.stringify(prior.endpointSnapshot)
    )
      return;
    resource.runtime = structuredClone(runtime);
    resource.sequence = sequence;
  }
  private async resync(serverId: string, generation: number): Promise<void> {
    const key = `${serverId}:${generation}`;
    if (this.resyncing.has(key)) return;
    this.resyncing.add(key);
    try {
      const epoch = this.gateway.epoch;
      for (let attempt = 0; attempt < 3; attempt++) {
        let offset: number | null = 0,
          version: number | null = null,
          stable = true,
          pages = 0;
        while (offset !== null && pages++ < 100) {
          const page = z
            .object({
              sequence: z.int().nonnegative(),
              rows: z.array(terminalRuntimeSchema).max(100),
              nextOffset: z.int().nonnegative().nullable(),
            })
            .strict()
            .parse(
              await this.gateway.request({
                action: "pty:snapshot",
                serverId,
                generation,
                offset,
              }),
            );
          if (this.gateway.epoch !== epoch) return;
          if (version !== null && version !== page.sequence) stable = false;
          version = page.sequence;
          for (const row of page.rows) this.observe(row, false, page.sequence);
          if (page.nextOffset !== null && page.nextOffset <= offset)
            throw new Error("INPUT_INVALID");
          offset = page.nextOffset;
        }
        if (stable) break;
      }
    } catch {
    } finally {
      this.resyncing.delete(key);
    }
  }
  private async open(sessionToken: string): Promise<WindowModel> {
    const cap = this.connections.sessionCapability(sessionToken),
      view = this.connections
        .views()
        .find(
          (row) =>
            row.serverId === cap.serverId && row.generation === cap.generation,
        );
    if (
      !view ||
      (view.os !== "supported" && !(view.os === "unknown" && view.osConfirmed))
    )
      throw new Error(view?.os === "unknown" ? "OS_UNKNOWN" : "OS_UNSUPPORTED");
    const repo = this.repository(),
      identity = this.connections.sessionIdentity(cap.serverId, cap.generation),
      id = randomUUID(),
      now = new Date().toISOString();
    repo.checkNew(cap.serverId, []);
    const row = executionReceiptSchema.parse({
      kind: "pty",
      taskId: id,
      executionId: null,
      terminalId: id,
      serverId: cap.serverId,
      generation: cap.generation,
      backendEpoch: this.gateway.epoch,
      endpointSnapshot: identity.endpointSnapshot,
      hostKeyFingerprint: identity.hostKeyFingerprint,
      source: null,
      cwd: null,
      destination: null,
      phase: "prepared",
      lastConfirmedPhase: "prepared",
      channelAccepted: false,
      channelClosed: false,
      exitObserved: false,
      exitCode: null,
      exitSignal: null,
      stopRequestedAt: null,
      errorCode: null,
      recoveryUncertain: false,
      recoveredFromPhase: null,
      acknowledgedAt: null,
      createdAt: now,
      updatedAt: now,
    });
    const resource: Resource = {
      name: `Terminal ${[...this.resources.values()].filter((value) => value.runtime.execution.receipt.serverId === cap.serverId && value.runtime.execution.receipt.generation === cap.generation).length + 1}`,
      id,
      windowId: null,
      windowToken: randomUUID(),
      token: randomUUID(),
      version: 1,
      sessionToken,
      epoch: this.gateway.epoch,
      runtime: {
        execution: {
          receipt: row,
          recordError: false,
          recordPending: true,
          active: false,
          cleanupPending: false,
        },
        uiReady: false,
        inputUncertain: false,
        inputInFlight: 0,
        nextInputSequence: 1,
      },
      workerKnown: false,
      disconnected: false,
      blocked: false,
      restoreFailed: false,
      inputFault: false,
      boundary: new TerminalInputBoundary(),
      sending: false,
      restore: null,
      opening: null,
      liveAck: false,
      sequence: 0,
    };
    this.resources.set(id, resource);
    this.starting.add(id);
    let model: WindowModel | null = null,
      saved = false,
      sent = false,
      responseReceived = false;
    try {
      model = this.desktop.handle("desktop:registerWindow", {
        kind: "terminal",
        resourceToken: resource.windowToken,
      }) as WindowModel;
      resource.windowId = model.windowId;
      await repo.save(row);
      saved = true;
      this.repository();
      const latest = this.connections.sessionCapability(sessionToken);
      if (
        latest.serverId !== cap.serverId ||
        latest.generation !== cap.generation
      )
        throw new Error("TOKEN_EXPIRED");
      resource.workerKnown = true;
      sent = true;
      const response = await this.gateway.request({
        action: "pty:start",
        serverId: row.serverId,
        generation: row.generation,
        receipt: row,
      });
      responseReceived = true;
      const runtime = terminalRuntimeSchema.parse(response);
      if (
        runtime.execution.receipt.taskId !== id ||
        runtime.execution.receipt.serverId !== row.serverId ||
        runtime.execution.receipt.generation !== row.generation ||
        runtime.execution.receipt.backendEpoch !== row.backendEpoch
      )
        throw new Error("INPUT_INVALID");
      if (!resource.sequence) resource.runtime = runtime;
      return model;
    } catch (error) {
      const errorCode = code(error),
        uncertain =
          sent &&
          (responseReceived ||
            ![
              "SESSION_LIMIT",
              "STORAGE_FAILED",
              "INPUT_INVALID",
              "SESSION_BUSY",
            ].includes(errorCode));
      if (uncertain) {
        resource.runtime.execution.recordError = true;
        await this.resync(row.serverId, row.generation);
      } else {
        resource.workerKnown = false;
        resource.runtime.execution = {
          ...resource.runtime.execution,
          receipt: {
            ...row,
            phase: "cancelled_not_sent",
            errorCode,
            updatedAt: new Date().toISOString(),
          },
          recordPending: false,
          active: false,
        };
        if (saved) {
          try {
            await repo.save(resource.runtime.execution.receipt);
          } catch {
            resource.runtime.execution.recordError = true;
          }
        }
        if (model) this.desktop.handle("desktop:closeWindow", model.windowId);
        resource.windowId = null;
        if (!saved) this.resources.delete(id);
      }
      throw error;
    } finally {
      this.starting.delete(id);
    }
  }
  private async restore(resource: Resource, clear: boolean): Promise<void> {
    if (resource.opening) return resource.opening;
    this.current(resource);
    if (resource.blocked && !clear) throw new Error("DISPLAY_LIMIT");
    const windowId = resource.windowId;
    if (!windowId) throw new Error("TOKEN_EXPIRED");
    this.invalidate(resource);
    resource.restoreFailed = false;
    const version = resource.version;
    const operation = (async () => {
      const row = resource.runtime.execution.receipt,
        restoreToken = randomUUID();
      const frozen = terminalFreezeSchema.parse(
        await this.gateway.request({
          action: "pty:freeze",
          serverId: row.serverId,
          generation: row.generation,
          terminalId: row.taskId,
          restoreToken,
          clear,
        }),
      );
      if (resource.version !== version || resource.windowId !== windowId)
        throw new Error("TOKEN_EXPIRED");
      if (frozen.restoreToken !== restoreToken)
        throw new Error("INPUT_INVALID");
      resource.restore = frozen;
      resource.blocked = false;
      resource.inputFault = false;
      this.output.open(
        windowId,
        row.taskId,
        row.serverId,
        row.generation,
        frozen.startOffset,
      );
    })();
    resource.opening = operation;
    try {
      await operation;
    } catch (error) {
      resource.restoreFailed = true;
      throw error;
    } finally {
      if (resource.opening === operation) resource.opening = null;
    }
  }
  async descriptor(windowId: string): Promise<TerminalDescriptor> {
    const window = this.desktop.requireWindow(windowId, "terminal"),
      resource = window.resourceId
        ? this.resources.get(window.resourceId)
        : null;
    if (
      !resource ||
      resource.runtime.execution.receipt.serverId !== window.serverId ||
      resource.runtime.execution.receipt.generation !== window.sessionGeneration
    )
      throw new Error("TOKEN_EXPIRED");
    resource.windowId = windowId;
    if (
      !this.output.descriptor(windowId) &&
      !resource.disconnected &&
      !resource.blocked &&
      !resource.restoreFailed &&
      resource.workerKnown
    )
      await this.restore(resource, false);
    const reader = this.output.descriptor(windowId);
    return {
      name: resource.name,
      terminalId: resource.id,
      terminalToken: resource.token,
      windowId,
      outputToken: reader?.token ?? resource.token,
      readGeneration: reader?.readGeneration ?? resource.version,
      nextOffset: reader?.cursor ?? 0,
      restore: resource.restore,
      status: resource.disconnected
        ? "disconnected"
        : resource.blocked
          ? "blocked"
          : !resource.workerKnown || resource.restoreFailed
            ? "unavailable"
            : resource.restore
              ? "restoring"
              : "ready",
      inputAllowed: this.canInput(resource),
      nextInputSequence: resource.boundary.nextSequence,
      runtime: structuredClone(resource.runtime),
    };
  }
  private async acknowledge(payload: unknown): Promise<void> {
    const input = z
        .object({
          terminalToken: z.uuid(),
          restoreToken: z.uuid(),
          offset: z.int().nonnegative(),
        })
        .strict()
        .parse(payload),
      resource = this.resource(input.terminalToken);
    this.current(resource);
    const frozen = resource.restore;
    if (
      !frozen ||
      frozen.restoreToken !== input.restoreToken ||
      frozen.endOffset !== input.offset ||
      resource.boundary.pendingBytes ||
      resource.sending
    )
      throw new Error("REQUEST_BUSY");
    if (
      !resource.windowId ||
      this.output.descriptor(resource.windowId)?.cursor !== frozen.endOffset
    )
      throw new Error("INPUT_INVALID");
    const version = resource.version,
      row = resource.runtime.execution.receipt;
    await this.gateway.request({
      action: "pty:restoreAck",
      serverId: row.serverId,
      generation: row.generation,
      terminalId: row.taskId,
      restoreToken: input.restoreToken,
      offset: input.offset,
    });
    if (resource.version !== version) throw new Error("TOKEN_EXPIRED");
    this.output.consume(resource.windowId!, frozen.endOffset);
    resource.boundary.synchronize(frozen.nextInputSequence);
    resource.liveAck = true;
    resource.restore = null;
    resource.inputFault = false;
  }
  private async dispatch(
    resource: Resource,
    sequence: number,
    bytes: Uint8Array,
    source: "key" | "paste",
    fileInput = false,
  ): Promise<TerminalInputResult> {
    this.current(resource);
    if (!this.canInput(resource)) throw new Error("RESTORE_REQUIRED");
    let release: () => void;
    try {
      release = resource.boundary.reserve(sequence, bytes, source);
    } catch (error) {
      if (code(error) === "INPUT_LIMIT")
        return { accepted: false, retryAfterMs: 20 };
      throw error;
    }
    const copy = Uint8Array.from(bytes),
      version = resource.version,
      row = resource.runtime.execution.receipt;
    try {
      await this.gateway.request({
        action: "pty:input",
        serverId: row.serverId,
        generation: row.generation,
        terminalId: row.taskId,
        sequence,
        bytes: copy,
        source,
      });
      if (version !== resource.version) throw new Error("TOKEN_EXPIRED");
      return { accepted: true, nextSequence: resource.boundary.nextSequence };
    } catch (error) {
      if (version === resource.version) {
        resource.inputFault = true;
        resource.restoreFailed = true;
        resource.liveAck = false;
        void this.gateway
          .request({
            action: "pty:pause",
            serverId: row.serverId,
            generation: row.generation,
            terminalId: row.taskId,
          })
          .catch(() => {});
      }
      if (fileInput) throw new Error("INPUT_RESULT_UNKNOWN");
      throw error;
    } finally {
      copy.fill(0);
      release();
    }
  }
  private async input(payload: unknown): Promise<TerminalInputResult> {
    const input = z
        .object({
          terminalToken: z.uuid(),
          sequence: z.int().positive(),
          bytes: z
            .instanceof(Uint8Array)
            .refine((value) => value.length > 0 && value.length <= 4096),
        })
        .strict()
        .parse(payload),
      resource = this.resource(input.terminalToken);
    if (resource.sending) return { accepted: false, retryAfterMs: 20 };
    resource.sending = true;
    try {
      return await this.dispatch(resource, input.sequence, input.bytes, "key");
    } finally {
      resource.sending = false;
    }
  }
  private prunePastes(): void {
    for (const [token, paste] of this.pastes)
      if (paste.deadline <= performance.now()) {
        paste.bytes.fill(0);
        this.pastes.delete(token);
      }
  }
  private previewPaste(payload: unknown): TerminalPastePreview {
    const input = z
        .object({
          terminalToken: z.uuid(),
          file: z.object({ bracketed: z.boolean() }).strict().optional(),
          text: z
            .string()
            .min(1)
            .max(65536)
            .refine(
              (value) =>
                new TextEncoder().encode(value).length <= 65536 &&
                !/[\ud800-\udfff]/u.test(value),
            ),
        })
        .strict()
        .parse(payload),
      resource = this.resource(input.terminalToken);
    if (input.file && hasTerminalFileControls(input.text))
      throw new Error("INPUT_INVALID");
    this.current(resource);
    if (!this.canInput(resource)) throw new Error("RESTORE_REQUIRED");
    this.prunePastes();
    if (this.pastes.size >= 20) throw new Error("REQUEST_BUSY");
    const bytes = Buffer.from(input.text),
      token = randomUUID();
    this.pastes.set(token, {
      resource,
      fileBracketed: input.file?.bracketed ?? null,
      version: resource.version,
      bytes,
      deadline: performance.now() + 60000,
    });
    const row = resource.runtime.execution.receipt;
    return {
      fileBracketed: input.file?.bracketed ?? null,
      terminalName: resource.name,
      confirmationToken: token,
      terminalId: row.taskId,
      serverName: row.endpointSnapshot.name,
      endpoint: `${row.endpointSnapshot.username}@${row.endpointSnapshot.endpoint}`,
      text: input.text,
      byteLength: bytes.length,
      requiresConfirmation:
        !!input.file || /[\r\n]/u.test(input.text) || bytes.length > 4096,
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    };
  }
  private async paste(payload: unknown): Promise<void> {
    const input = z
        .object({ confirmationToken: z.uuid(), bracketed: z.boolean() })
        .strict()
        .parse(payload),
      paste = this.pastes.get(input.confirmationToken);
    this.pastes.delete(input.confirmationToken);
    if (!paste || paste.deadline <= performance.now()) {
      paste?.bytes.fill(0);
      throw new Error("TOKEN_EXPIRED");
    }
    const resource = paste.resource;
    let bytes: Buffer | null = null,
      ownsSending = false,
      fileBytesDispatched = false;
    try {
      if (
        paste.fileBracketed !== null &&
        paste.fileBracketed !== input.bracketed
      )
        throw new Error("TOKEN_EXPIRED");
      if (resource.version !== paste.version) throw new Error("TOKEN_EXPIRED");
      this.current(resource);
      if (resource.sending || !this.canInput(resource))
        throw new Error("REQUEST_BUSY");
      bytes = input.bracketed
        ? Buffer.concat([
            Buffer.from("\x1b[200~"),
            paste.bytes,
            Buffer.from("\x1b[201~"),
          ])
        : Buffer.from(paste.bytes);
      resource.sending = true;
      ownsSending = true;
      for (let offset = 0; offset < bytes.length; ) {
        if (resource.version !== paste.version)
          throw new Error("TOKEN_EXPIRED");
        const chunk = bytes.subarray(
            offset,
            Math.min(bytes.length, offset + 4096),
          ),
          result = await this.dispatch(
            resource,
            resource.boundary.nextSequence,
            chunk,
            "paste",
            paste.fileBracketed !== null,
          );
        if (!result.accepted) {
          await new Promise((done) => setTimeout(done, result.retryAfterMs));
          continue;
        }
        offset += chunk.length;
        fileBytesDispatched = paste.fileBracketed !== null;
        await new Promise((done) =>
          setTimeout(done, Math.ceil((chunk.length * 1000) / (55 * 1024))),
        );
      }
    } catch (error) {
      if (fileBytesDispatched) throw new Error("INPUT_RESULT_UNKNOWN");
      throw error;
    } finally {
      paste.bytes.fill(0);
      bytes?.fill(0);
      if (ownsSending) resource.sending = false;
    }
  }
  needsCloseConfirmation(windowId: string): boolean {
    const window = this.desktop.requireWindow(windowId, "terminal"),
      resource = window.resourceId
        ? this.resources.get(window.resourceId)
        : null;
    return Boolean(
      resource &&
        (resource.runtime.execution.active || this.starting.has(resource.id)),
    );
  }
  private previewClose(id: string): TerminalClosePreview {
    const window = this.desktop.requireWindow(id, "terminal"),
      resource = window.resourceId
        ? this.resources.get(window.resourceId)
        : null;
    if (!resource) throw new Error("TOKEN_EXPIRED");
    for (const [token, close] of this.closes)
      if (close.deadline <= performance.now()) this.closes.delete(token);
    if (this.closes.size >= 20) throw new Error("REQUEST_BUSY");
    const token = randomUUID(),
      row = resource.runtime.execution.receipt;
    this.closes.set(token, {
      resource,
      version: resource.version,
      windowId: id,
      deadline: performance.now() + 60000,
    });
    return {
      terminalName: resource.name,
      confirmationToken: token,
      terminalId: resource.id,
      serverName: row.endpointSnapshot.name,
      endpoint: `${row.endpointSnapshot.username}@${row.endpointSnapshot.endpoint}`,
      active: resource.runtime.execution.active,
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    };
  }
  private async close(token: string): Promise<void> {
    const confirmation = this.closes.get(token);
    this.closes.delete(token);
    if (!confirmation || confirmation.deadline <= performance.now())
      throw new Error("TOKEN_EXPIRED");
    const resource = confirmation.resource;
    if (
      resource.version !== confirmation.version ||
      resource.windowId !== confirmation.windowId
    )
      throw new Error("TOKEN_EXPIRED");
    this.invalidate(resource);
    const row = resource.runtime.execution.receipt;
    if (resource.workerKnown && resource.runtime.execution.active)
      await this.gateway.request({
        action: "pty:close",
        serverId: row.serverId,
        generation: row.generation,
        terminalId: row.taskId,
      });
    this.desktop.handle("desktop:closeWindow", confirmation.windowId);
    this.detachWindow(confirmation.windowId);
  }
  detachWindow(id: string): void {
    const resource = [...this.resources.values()].find(
      (row) => row.windowId === id,
    );
    if (!resource) return;
    this.invalidate(resource);
    resource.windowId = null;
  }
  invalidateRenderer(): void {
    this.gesture.invalidate();
    this.closes.clear();
    for (const resource of this.resources.values()) {
      this.invalidate(resource);
      if (resource.workerKnown && !resource.disconnected) {
        const row = resource.runtime.execution.receipt;
        void this.gateway
          .request({
            action: "pty:pause",
            serverId: row.serverId,
            generation: row.generation,
            terminalId: row.taskId,
          })
          .catch(() => {});
      }
    }
    this.output.invalidate();
  }
  sessionChanged(
    serverId: string,
    generation: number,
    connected: boolean,
  ): void {
    for (const resource of this.resources.values())
      if (
        resource.runtime.execution.receipt.serverId === serverId &&
        (!connected ||
          resource.runtime.execution.receipt.generation !== generation)
      ) {
        resource.disconnected = true;
        this.invalidate(resource);
      }
  }
  blockDisplays(): void {
    for (const resource of this.resources.values()) {
      resource.blocked = true;
      this.invalidate(resource);
      if (resource.workerKnown) {
        const row = resource.runtime.execution.receipt;
        void this.gateway
          .request({
            action: "pty:pause",
            serverId: row.serverId,
            generation: row.generation,
            terminalId: row.taskId,
          })
          .catch(() => {});
      }
    }
  }
  async releaseRecord(row: ExecutionReceipt): Promise<void> {
    if (this.isActive(row.taskId)) throw new Error("REQUEST_BUSY");
    const resource = this.resources.get(row.taskId);
    if (resource?.workerKnown)
      await this.gateway
        .request({
          action: "pty:forget",
          serverId: row.serverId,
          generation: row.generation,
          terminalId: row.taskId,
        })
        .catch((error) => {
          if (code(error) !== "ENGINE_STOPPED") throw error;
        });
    if (resource) {
      resource.workerKnown = false;
      resource.disconnected = true;
      this.invalidate(resource);
    }
  }
  async engineStopped(): Promise<void> {
    await this.receiptSettled();
    for (const resource of this.resources.values()) {
      this.invalidate(resource);
      resource.disconnected = true;
      if (!resource.workerKnown) continue;
      resource.workerKnown = false;
      const disk = this.storage()?.get(resource.id),
        base =
          disk && "exitObserved" in disk && executionTerminal(disk.phase)
            ? disk
            : resource.runtime.execution.receipt;
      const row = recoverExecution(base, false);
      resource.runtime.execution = {
        receipt: row,
        active: false,
        cleanupPending: false,
        recordPending: false,
        recordError: false,
      };
      try {
        await this.repository().save(row);
      } catch {
        resource.runtime.execution.recordError = true;
      }
    }
  }
  async handle(action: string, payload: unknown): Promise<unknown> {
    if (action === "terminal:open") return this.open(z.uuid().parse(payload));
    if (action === "terminal:get")
      return this.descriptor(z.uuid().parse(payload));
    if (action === "terminal:input") return this.input(payload);
    if (action === "terminal:previewPaste") return this.previewPaste(payload);
    if (action === "terminal:paste") return this.paste(payload);
    if (action === "terminal:releasePaste") {
      const token = z.uuid().parse(payload),
        paste = this.pastes.get(token);
      paste?.bytes.fill(0);
      this.pastes.delete(token);
      return;
    }
    if (action === "terminal:next") {
      const input = z
          .object({
            token: z.uuid(),
            readGeneration: z.int().positive(),
            cursor: z.int().nonnegative(),
          })
          .strict()
          .parse(payload),
        resource = [...this.resources.values()].find(
          (row) =>
            row.windowId &&
            this.output.descriptor(row.windowId)?.token === input.token,
        );
      if (!resource) throw new Error("TOKEN_EXPIRED");
      const frame = await this.output.next(
        input.token,
        input.readGeneration,
        input.cursor,
      );
      return frame.status === "waiting"
        ? frame
        : { ...frame, inputAllowed: this.canInput(resource) };
    }
    if (action === "terminal:restoreAck") return this.acknowledge(payload);
    if (action === "terminal:restore") {
      const input = z
          .object({ terminalToken: z.uuid(), clear: z.boolean() })
          .strict()
          .parse(payload),
        resource = this.resource(input.terminalToken);
      await this.restore(resource, input.clear);
      return this.descriptor(resource.windowId!);
    }
    if (action === "terminal:pause") {
      const resource = this.resource(z.uuid().parse(payload));
      this.current(resource);
      resource.liveAck = false;
      resource.inputFault = true;
      resource.restoreFailed = true;
      if (resource.windowId) this.output.close(resource.windowId);
      const row = resource.runtime.execution.receipt;
      await this.gateway.request({
        action: "pty:pause",
        serverId: row.serverId,
        generation: row.generation,
        terminalId: row.taskId,
      });
      return;
    }
    if (action === "terminal:resize") {
      const input = z
          .object({ terminalToken: z.uuid(), size: terminalSizeSchema })
          .strict()
          .parse(payload),
        resource = this.resource(input.terminalToken);
      this.current(resource);
      if (!resource.liveAck) throw new Error("RESTORE_REQUIRED");
      const row = resource.runtime.execution.receipt;
      return this.gateway.request({
        action: "pty:resize",
        serverId: row.serverId,
        generation: row.generation,
        terminalId: row.taskId,
        size: input.size,
      });
    }
    if (action === "terminal:requestPaste") {
      const resource = this.resource(z.uuid().parse(payload));
      this.current(resource);
      if (!this.canInput(resource)) throw new Error("RESTORE_REQUIRED");
      const window = this.window();
      if (!window) throw new Error("IPC_DENIED");
      return this.gesture.readPaste(window);
    }
    if (action === "terminal:previewClose")
      return this.previewClose(z.uuid().parse(payload));
    if (action === "terminal:close") return this.close(z.uuid().parse(payload));
    throw new Error("INPUT_INVALID");
  }
}
