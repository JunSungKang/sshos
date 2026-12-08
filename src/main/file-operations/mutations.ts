import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import { z } from "zod";
import { errorCodeOf } from "../../shared/errors";
import {
  archiveFolderName,
  validName,
  verifyViewedFile,
} from "../../shared/files";
import {
  initialStatSchema,
  mutationResultSchema,
  mutationOperationSchema,
  mutationObservationSchema,
  type MutationObservation,
  type MutationPreview,
  type MutationReceipt,
  type MutationSpec,
  type InitialStat,
  type RecordActionPreview,
} from "../../shared/mutations";
import { mutationClaims } from "../../shared/file-policies/mutation-claims";
import type { ConnectionController } from "../connections/connections";
import type { EntryCapability, FileController } from "./files";
import { RemoteClipboard } from "./clipboard";
import type { EngineGateway } from "../engine-gateway";
import type { ReceiptRepository } from "../persistence/receipts";
import {
  receiptTerminal,
  receiptUnresolved,
  type FileReceipt,
} from "../../shared/receipts";

type Preview = {
  spec: MutationSpec;
  stat: InitialStat | null;
  serverId: string;
  generation: number;
  sessionToken: string;
  deadline: number;
  view: MutationPreview;
  viewerEntryToken?: string;
};
export class MutationController {
  private readonly previews = new Map<string, Preview>();
  private readonly running = new Set<string>();
  private readonly current = new Map<
    string,
    MutationReceipt & { recordError?: boolean }
  >();
  private readonly observations = new Map<string, Promise<void>>();
  private readonly recordActions = new Map<
    string,
    {
      id: string;
      action: "acknowledge" | "forget";
      updatedAt: string | null;
      deadline: number;
    }
  >();
  constructor(
    private readonly files: FileController,
    private readonly connections: ConnectionController,
    private readonly gateway: EngineGateway,
    private readonly storage: () => ReceiptRepository | null,
    private readonly stateHealthy: () => boolean,
    private readonly otherActive: (id: string) => boolean = () => false,
    private readonly closeOtherRecord: (
      row: FileReceipt,
    ) => Promise<void> = async () => {},
    private readonly extraSnapshots: () => (FileReceipt & {
      recordError?: boolean;
    })[] = () => [],
    private readonly otherState: (id: string) => {
      cancelable: boolean;
      registering: boolean;
      bytesPerSecond: number | null;
      cleanupPending: boolean;
    } = () => ({
      cancelable: false,
      registering: false,
      bytesPerSecond: null,
      cleanupPending: false,
    }),
  ) {
    this.clipboard = new RemoteClipboard(
      files,
      (spec, browser) => this.inspectSpec(spec, browser),
      (p) => this.commitPrepared(p),
    );
  }
  private readonly clipboard: RemoteClipboard<Preview>;
  private deletion?: {
    id: string;
    expires: number;
    items: { token: string; preview: Preview }[];
  };
  private deleteVersion = 0;
  private async deletePreview(payload: unknown) {
    const input = z
      .object({
        windowId: z.uuid(),
        entryTokens: z.array(z.uuid()).min(1).max(100),
      })
      .strict()
      .parse(payload);
    const version = ++this.deleteVersion;
    delete this.deletion;
    if (new Set(input.entryTokens).size !== input.entryTokens.length)
      throw new Error("INPUT_INVALID");
    const entries = input.entryTokens.map((token) =>
      this.files.resolveEntry(token),
    );
    const first = entries[0]!;
    const items: { token: string; preview: Preview }[] = [];
    for (const [index, e] of entries.entries()) {
      if (
        e.browser.windowId !== input.windowId ||
        e.browser.serverId !== first.browser.serverId ||
        e.browser.generation !== first.browser.generation ||
        e.path !== first.path
      )
        throw new Error("TOKEN_EXPIRED");
      const token = input.entryTokens[index]!;
      const spec: MutationSpec = {
        operation: "delete",
        parent: e.path,
        type: e.type,
        source: posix.join(e.path, e.rawName),
        destination: null,
      };
      const preview = await this.inspectSpec(spec, e.browser);
      if (!preview.stat?.identity) throw new Error("SOURCE_CHANGED");
      this.files.resolveEntry(token);
      if (version !== this.deleteVersion) throw new Error("REQUEST_CANCELLED");
      items.push({ token, preview });
    }
    const id = randomUUID();
    this.deletion = { id, items, expires: performance.now() + 60000 };
    return {
      id,
      count: items.length,
      directory: first.path,
      names: entries.map((e) => e.rawName),
    };
  }
  private async deleteApply(payload: unknown) {
    const id = z.uuid().parse(payload),
      batch = this.deletion;
    if (!batch || batch.id !== id || performance.now() > batch.expires)
      throw new Error("TOKEN_EXPIRED");
    delete this.deletion;
    let completed = 0;
    try {
      // Recheck the entire selection before issuing the first destructive call.
      for (const { token, preview } of batch.items) {
        const entry = this.files.resolveEntry(token);
        const observed = await this.inspectSpec(preview.spec, entry.browser);
        if (JSON.stringify(observed.stat) !== JSON.stringify(preview.stat))
          throw new Error("SOURCE_CHANGED");
      }
      for (const { preview } of batch.items) {
        await this.commitPrepared(preview);
        completed++;
      }
      return { completed, errorCode: null };
    } catch (e) {
      return { completed, errorCode: errorCodeOf(e) };
    }
  }
  private async commitPrepared(preview: Preview) {
    const id = await this.startPrepared(preview, true);
    const receipt = this.repository().get(id);
    if (receipt?.phase !== "completed")
      throw new Error(receipt?.errorCode ?? "RESULT_UNKNOWN");
  }
  isActive(id: string): boolean {
    return this.running.has(id) || this.observations.has(id);
  }
  get hasRunning(): boolean {
    return this.running.size > 0 || this.observations.size > 0;
  }
  async settled(): Promise<void> {
    while (this.running.size || this.observations.size) {
      await Promise.allSettled([...this.observations.values()]);
      if (this.running.size)
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  async reconcileStorage(repo: ReceiptRepository): Promise<void> {
    await this.settled();
    for (let pass = 0; pass < 101; pass++) {
      const pending = [...this.current.values()].filter(
        (row) => row.recordError,
      );
      if (!pending.length) return;
      for (const memory of pending) {
        const disk = repo.get(memory.taskId),
          identity = (row: MutationReceipt) => [
            row.taskId,
            row.serverId,
            row.generation,
            row.backendEpoch,
            row.operation,
            row.source,
            row.destination,
            row.parent,
            row.sourceInitialStat,
            row.endpointSnapshot,
            row.hostKeyFingerprint,
            row.createdAt,
          ];
        if (
          !disk ||
          disk.kind !== "file_mutation" ||
          JSON.stringify(identity(disk)) !== JSON.stringify(identity(memory))
        )
          throw new Error("STORAGE_FAILED");
        const row = this.mergeObservations({
          ...disk,
          destinationCreated:
            disk.destinationCreated || memory.destinationCreated,
          sourceRemovalConfirmed:
            disk.sourceRemovalConfirmed || memory.sourceRemovalConfirmed,
          ...(memory.lateObservations
            ? { lateObservations: memory.lateObservations }
            : {}),
          updatedAt: new Date().toISOString(),
        });
        await repo.save(row);
        if (this.current.get(memory.taskId) === memory)
          this.current.delete(memory.taskId);
      }
      await this.settled();
    }
    throw new Error("STORAGE_FAILED");
  }
  private mergeObservations(row: MutationReceipt): MutationReceipt {
    const current = this.current.get(row.taskId),
      disk = this.storage()?.get(row.taskId),
      prior =
        current?.lateObservations ??
        (disk?.kind === "file_mutation" ? disk.lateObservations : undefined) ??
        [];
    const observations = [...prior, ...(row.lateObservations ?? [])]
      .filter(
        (value, index, all) =>
          all.findIndex((other) => other.stage === value.stage) === index,
      )
      .slice(0, 2);
    return {
      ...row,
      ...(observations.length ? { lateObservations: observations } : {}),
      destinationCreated:
        row.destinationCreated ||
        observations.some(
          (value) => value.stage === "mkdir_ack" || value.stage === "link_ack",
        ),
      sourceRemovalConfirmed:
        row.sourceRemovalConfirmed ||
        observations.some(
          (value) =>
            value.stage === "delete_ack" || value.stage === "source_removed",
        ),
    };
  }
  observe(raw: MutationObservation): void {
    const parsed = mutationObservationSchema.safeParse(raw);
    if (!parsed.success || parsed.data.backendEpoch !== this.gateway.epoch)
      return;
    const value = parsed.data;
    const matches = (row: FileReceipt | undefined): row is MutationReceipt =>
      Boolean(
        row?.kind === "file_mutation" &&
          row.backendEpoch === value.backendEpoch &&
          row.serverId === value.serverId &&
          row.generation === value.generation &&
          row.operation === value.operation &&
          row.source === value.source &&
          row.destination === value.destination &&
          (value.operation === "mkdir"
            ? value.observation.stage === "mkdir_ack"
            : value.operation === "delete"
              ? value.observation.stage === "delete_ack"
              : ["link_ack", "source_removed"].includes(
                  value.observation.stage,
                )),
      );
    if (
      !matches(
        this.current.get(value.taskId) ?? this.storage()?.get(value.taskId),
      )
    )
      return;
    const prior = this.observations.get(value.taskId) ?? Promise.resolve();
    let operation: Promise<void>;
    operation = prior
      .then(async () => {
        if (this.gateway.epoch !== value.backendEpoch) return;
        const latest =
          this.current.get(value.taskId) ?? this.storage()?.get(value.taskId);
        if (
          !matches(latest) ||
          latest.lateObservations?.some(
            (row) => row.stage === value.observation.stage,
          )
        )
          return;
        const { recordError: _error, ...base } = latest as MutationReceipt & {
            recordError?: boolean;
          },
          row = this.mergeObservations({
            ...base,
            lateObservations: [
              ...(base.lateObservations ?? []),
              value.observation,
            ],
            updatedAt: new Date().toISOString(),
          });
        this.current.set(row.taskId, row);
        try {
          await this.repository().save(row);
          if (
            !this.running.has(row.taskId) &&
            this.current.get(row.taskId) === row
          )
            this.current.delete(row.taskId);
        } catch {
          this.current.set(row.taskId, { ...row, recordError: true });
        }
      })
      .finally(() => {
        if (this.observations.get(value.taskId) === operation)
          this.observations.delete(value.taskId);
      });
    this.observations.set(value.taskId, operation);
  }
  private repository(): ReceiptRepository {
    const repo = this.storage();
    if (!repo || repo.faulted || !this.stateHealthy())
      throw new Error("STORAGE_FAILED");
    return repo;
  }
  private validateSession(
    serverId: string,
    generation: number,
    sessionToken: string,
  ): void {
    const capability = this.connections.sessionCapability(sessionToken);
    if (
      capability.serverId !== serverId ||
      capability.generation !== generation
    )
      throw new Error("TOKEN_EXPIRED");
    const session = this.connections
      .views()
      .find(
        (row) => row.serverId === serverId && row.generation === generation,
      );
    if (!session || session.metadata === "unavailable")
      throw new Error("COMMAND_UNAVAILABLE");
    if (session.os !== "supported" && !session.osConfirmed)
      throw new Error(
        session.os === "unknown" ? "OS_UNKNOWN" : "OS_UNSUPPORTED",
      );
  }
  private async preview(payload: unknown): Promise<MutationPreview> {
    const input = z
      .object({
        operation: mutationOperationSchema.exclude(["copy", "move"]),
        targetToken: z.uuid(),
        name: z.string().max(1024).optional(),
      })
      .strict()
      .parse(payload);
    if (input.operation !== "delete" && (!input.name || !validName(input.name)))
      throw new Error("PATH_UNSUPPORTED");
    const entry =
      input.operation === "mkdir"
        ? null
        : this.files.resolveEntry(
            input.targetToken,
            input.operation === "extract" ? "extract" : undefined,
          );
    if (
      input.operation === "extract" &&
      (entry?.type !== "file" || archiveFolderName(entry.rawName) === null)
    )
      throw new Error("PATH_UNSUPPORTED");
    const target = entry ?? this.files.resolveDirectory(input.targetToken);
    const spec: MutationSpec = {
      operation: input.operation,
      parent: target.path,
      source: entry ? posix.join(entry.path, entry.rawName) : null,
      destination:
        input.operation === "delete"
          ? null
          : posix.join(target.path, input.name!),
      type: entry?.type ?? null,
    };
    for (const [id, value] of this.previews)
      if (value.deadline < performance.now()) this.previews.delete(id);
    if (this.previews.size >= 20) throw new Error("REQUEST_BUSY");
    const prepared = await this.inspectSpec(spec, target.browser);
    if (entry?.viewerFile) {
      this.files.resolveEntry(input.targetToken, "extract");
      verifyViewedFile(entry.viewerFile, prepared.stat);
      prepared.viewerEntryToken = input.targetToken;
    }
    if (this.previews.size >= 20) throw new Error("REQUEST_BUSY");
    this.previews.set(prepared.view.confirmationToken, prepared);
    return prepared.view;
  }
  private async inspectSpec(
    spec: MutationSpec,
    browser: EntryCapability["browser"],
  ): Promise<Preview> {
    const { serverId, generation, sessionToken } = browser;
    this.validateSession(serverId, generation, sessionToken);
    this.repository().checkNew(serverId, mutationClaims(spec));
    const stat = initialStatSchema.nullable().parse(
      await this.gateway.request({
        action: "mutation:inspect",
        serverId,
        generation,
        spec,
      }),
    );
    this.validateSession(serverId, generation, sessionToken);
    const identity = this.connections.sessionIdentity(serverId, generation);
    const token = randomUUID();
    const view: MutationPreview = {
      confirmationToken: token,
      operation: spec.operation,
      serverName: identity.endpointSnapshot.name,
      endpoint: identity.endpointSnapshot.endpoint,
      username: identity.endpointSnapshot.username,
      source: spec.source,
      destination: spec.destination,
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    };
    return {
      spec,
      stat,
      serverId,
      generation,
      sessionToken,
      deadline: performance.now() + 60000,
      view,
    };
  }
  private async start(token: string): Promise<string> {
    const preview = this.previews.get(token);
    this.previews.delete(token);
    if (!preview || preview.deadline < performance.now())
      throw new Error("TOKEN_EXPIRED");
    if (preview.viewerEntryToken) {
      const entry = this.files.resolveEntry(
        preview.viewerEntryToken,
        "extract",
      );
      const fresh = await this.inspectSpec(preview.spec, entry.browser);
      this.files.resolveEntry(preview.viewerEntryToken, "extract");
      if (!entry.viewerFile || preview.deadline <= performance.now())
        throw new Error("TOKEN_EXPIRED");
      verifyViewedFile(entry.viewerFile, fresh.stat);
    }
    return this.startPrepared(preview, false);
  }
  private async startPrepared(
    preview: Preview,
    wait: boolean,
  ): Promise<string> {
    if (this.running.size >= 100) throw new Error("TASK_LIMIT");
    this.validateSession(
      preview.serverId,
      preview.generation,
      preview.sessionToken,
    );
    const repo = this.repository();
    repo.checkNew(preview.serverId, mutationClaims(preview.spec));
    const identity = this.connections.sessionIdentity(
      preview.serverId,
      preview.generation,
    );
    const taskId = randomUUID();
    const now = new Date().toISOString();
    const receipt: MutationReceipt = {
      kind: "file_mutation",
      taskId,
      serverId: preview.serverId,
      generation: preview.generation,
      backendEpoch: this.gateway.epoch,
      endpointSnapshot: identity.endpointSnapshot,
      hostKeyFingerprint: identity.hostKeyFingerprint,
      ...preview.spec,
      sourceInitialStat: preview.stat,
      phase: "prepared",
      stage: "prepared",
      lastConfirmedPhase: "prepared",
      destinationCreated: false,
      sourceRemovalConfirmed: false,
      errorCode: null,
      recoveryUncertain: false,
      recoveredFromPhase: null,
      acknowledgedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    // type is preview-only; it is not an undeclared persisted field.
    const { type: _type, ...strictReceipt } = receipt as MutationReceipt & {
      type?: unknown;
    };
    this.running.add(taskId);
    try {
      await repo.save(strictReceipt);
    } catch (error) {
      this.running.delete(taskId);
      throw error;
    }
    this.current.set(taskId, strictReceipt);
    const execution = this.run(strictReceipt, preview);
    if (wait) await execution;
    return taskId;
  }
  private async run(initial: MutationReceipt, preview: Preview): Promise<void> {
    let receipt = initial;
    let dispatched = false;
    let acquired = false;
    const save = async (change: Partial<MutationReceipt>) => {
      receipt = this.mergeObservations({
        ...receipt,
        ...change,
        updatedAt: new Date().toISOString(),
      });
      this.current.set(receipt.taskId, receipt);
      await this.repository().save(receipt);
    };
    try {
      while (!acquired) {
        this.validateSession(
          preview.serverId,
          preview.generation,
          preview.sessionToken,
        );
        this.repository().checkNew(
          preview.serverId,
          mutationClaims(preview.spec),
        );
        acquired = z.boolean().parse(
          await this.gateway.request({
            action: "mutation:prepare",
            serverId: preview.serverId,
            generation: preview.generation,
            taskId: receipt.taskId,
            spec: preview.spec,
            expected: preview.stat,
          }),
        );
        if (!acquired) await new Promise((resolve) => setTimeout(resolve, 250));
      }
      await save({ phase: "dispatched", stage: "operation_intent" });
      dispatched = true;
      let result = mutationResultSchema.parse(
        await this.gateway.request({
          action: "mutation:step",
          serverId: preview.serverId,
          generation: preview.generation,
          taskId: receipt.taskId,
          stage: "first",
        }),
      );
      if (result.phase === "first_ack") {
        if (initial.operation !== "rename") throw new Error("INTERNAL_ERROR");
        await save({
          stage: "link_ack",
          lastConfirmedPhase: "link_ack",
          destinationCreated: true,
        });
        await save({ stage: "source_remove_intent" });
        result = mutationResultSchema.parse(
          await this.gateway.request({
            action: "mutation:step",
            serverId: preview.serverId,
            generation: preview.generation,
            taskId: receipt.taskId,
            stage: "remove_source",
          }),
        );
      }
      if (result.phase === "first_ack") throw new Error("INTERNAL_ERROR");
      await save({ ...result, phase: result.phase, stage: result.phase });
    } catch (error) {
      const code =
        error instanceof Error && /^[A-Z_]+$/u.test(error.message)
          ? error.message
          : "INTERNAL_ERROR";
      receipt = this.mergeObservations({
        ...receipt,
        phase: dispatched ? "result_unknown" : "failed",
        errorCode:
          code === "STORAGE_FAILED"
            ? code
            : dispatched
              ? "RESULT_UNKNOWN"
              : code,
        updatedAt: new Date().toISOString(),
      });
      this.current.set(receipt.taskId, {
        ...receipt,
        ...(code === "STORAGE_FAILED" ? { recordError: true } : {}),
      });
      try {
        await this.repository().save(receipt);
      } catch {
        this.current.set(receipt.taskId, { ...receipt, recordError: true });
      }
    } finally {
      if (acquired)
        await this.gateway
          .request({
            action: "mutation:finish",
            serverId: preview.serverId,
            generation: preview.generation,
            taskId: receipt.taskId,
            keepRestriction: ["result_unknown", "partial"].includes(
              receipt.phase,
            ),
          })
          .catch(() => {});
      this.running.delete(receipt.taskId);
      if (
        !this.observations.has(receipt.taskId) &&
        !this.current.get(receipt.taskId)?.recordError
      )
        this.current.delete(receipt.taskId);
    }
  }
  snapshots() {
    const values = new Map(
      this.storage()
        ?.snapshots()
        .map((row) => [row.taskId, row]),
    );
    for (const [id, row] of this.current) values.set(id, row);
    for (const row of this.extraSnapshots()) values.set(row.taskId, row);
    return [...values.values()].sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );
  }
  private display<T extends FileReceipt>(row: T): T {
    if (row.kind !== "file_transfer") return row;
    const name = (path: string) => path.split(/[\\/]/u).at(-1) ?? "";
    return {
      ...row,
      source:
        row.direction === "upload" ? `Local · ${name(row.source)}` : row.source,
      destination:
        row.direction === "download"
          ? `Local · ${name(row.destination)}`
          : row.destination,
      localParent: "Selected local folder",
      tempPath:
        row.direction === "download"
          ? `Local · ${name(row.tempPath)}`
          : row.tempPath,
    };
  }
  async handle(action: string, payload: unknown): Promise<unknown> {
    if (action === "file:deletePreview") return this.deletePreview(payload);
    if (action === "file:deleteApply") return this.deleteApply(payload);
    if (action === "file:clipboardSet") return this.clipboard.set(payload);
    if (action === "file:clipboardPreview")
      return this.clipboard.preview(payload);
    if (action === "file:clipboardApply") return this.clipboard.apply(payload);
    if (action === "file:previewMutation") return this.preview(payload);
    if (action === "file:startMutation")
      return this.start(z.uuid().parse(payload));
    if (action === "task:list") {
      const offset = z.int().min(0).max(10000).parse(payload);
      const values = [
        ...this.snapshots()
          .filter((row) => row.kind !== "server_relay")
          .filter((row) => !(row.kind === "file_transfer" && row.relayParentId))
          .map((row) => ({ row })),
        ...(this.storage()?.damagedIds() ?? []).map((damagedId) => ({
          damagedId,
        })),
      ];
      const rows = [];
      const damagedIds: string[] = [];
      let count = 0;
      let bytes = 0;
      for (const value of values.slice(offset, offset + 100)) {
        if ("damagedId" in value) {
          damagedIds.push(value.damagedId);
          count++;
          bytes += 40;
          continue;
        }
        const row = this.display(value.row);
        const summary = {
          taskId: row.taskId,
          kind: row.kind,
          operation:
            row.kind === "file_mutation"
              ? row.operation
              : row.kind === "file_transfer"
                ? row.direction
                : row.kind === "gui_exec"
                  ? "exec"
                  : "pty",
          serverName: row.endpointSnapshot.name,
          phase: row.phase,
          lastConfirmedPhase: row.lastConfirmedPhase,
          source: row.source,
          destination: row.destination,
          errorCode: row.errorCode,
          acknowledgedAt: row.acknowledgedAt,
          updatedAt: row.updatedAt,
          recordError: "recordError" in row && row.recordError === true,
          unresolved: receiptUnresolved(row),
          terminal: receiptTerminal(row),
          transferredBytes:
            row.kind === "file_transfer" ? row.transferredBytes : null,
          verifiedBytes:
            row.kind === "file_transfer" ? row.verifiedBytes : null,
          totalBytes: row.kind === "file_transfer" ? row.totalBytes : null,
          cleanupState: row.kind === "file_transfer" ? row.cleanupState : null,
          ...this.otherState(row.taskId),
        };
        const size = Buffer.byteLength(JSON.stringify(summary));
        if (bytes + size > 240 * 1024) break;
        rows.push(summary);
        bytes += size;
        count++;
      }
      return {
        rows,
        damagedIds,
        nextOffset: offset + count < values.length ? offset + count : null,
      };
    }
    if (action === "task:inspect") {
      const id = z.uuid().parse(payload);
      const row = this.snapshots().find((row) => row.taskId === id);
      if (
        !row ||
        row.kind === "server_relay" ||
        (row.kind === "file_transfer" && row.relayParentId)
      )
        throw new Error("INPUT_INVALID");
      return this.display(row);
    }
    if (action === "task:previewRecordAction") {
      const input = z
        .object({ id: z.uuid(), action: z.enum(["acknowledge", "forget"]) })
        .strict()
        .parse(payload);
      const row = this.snapshots().find((row) => row.taskId === input.id);
      if (
        this.isActive(input.id) ||
        this.otherActive(input.id) ||
        (!row && !this.storage()?.damagedIds().includes(input.id))
      )
        throw new Error("INPUT_INVALID");
      if (
        row?.kind === "server_relay" ||
        (row?.kind === "file_transfer" && row.relayParentId)
      )
        throw new Error("REQUEST_BUSY");
      if (input.action === "acknowledge" && (!row || !receiptUnresolved(row)))
        throw new Error("INPUT_INVALID");
      if (
        input.action === "forget" &&
        row &&
        (!receiptTerminal(row) || receiptUnresolved(row))
      )
        throw new Error("INPUT_INVALID");
      for (const [token, value] of this.recordActions)
        if (value.deadline < performance.now())
          this.recordActions.delete(token);
      if (this.recordActions.size >= 20) throw new Error("REQUEST_BUSY");
      const token = randomUUID();
      this.recordActions.set(token, {
        ...input,
        updatedAt: row?.updatedAt ?? null,
        deadline: performance.now() + 60000,
      });
      return {
        confirmationToken: token,
        taskId: input.id,
        action: input.action,
        source: row ? this.display(row).source : null,
        destination: row ? this.display(row).destination : null,
        phase: row?.phase ?? "damaged",
      } satisfies RecordActionPreview;
    }
    if (action === "task:applyRecordAction") {
      const token = z.uuid().parse(payload);
      const input = this.recordActions.get(token);
      this.recordActions.delete(token);
      if (!input || input.deadline < performance.now())
        throw new Error("TOKEN_EXPIRED");
      const row = this.snapshots().find((row) => row.taskId === input.id);
      if (
        (row?.updatedAt ?? null) !== input.updatedAt ||
        this.isActive(input.id) ||
        this.otherActive(input.id)
      )
        throw new Error("TOKEN_EXPIRED");
      const repo = this.repository();
      if (input.action === "forget") {
        if (row && (row.kind !== "file_mutation" || row.operation === "edit"))
          await this.closeOtherRecord(row);
        await repo.forget(input.id);
      } else {
        await repo.acknowledge(input.id);
        if (row?.kind === "file_mutation" && row.operation !== "edit")
          await this.gateway
            .request({
              action: "mutation:finish",
              serverId: row.serverId,
              generation: row.generation,
              taskId: input.id,
              keepRestriction: false,
            })
            .catch(() => {});
        else if (row) await this.closeOtherRecord(row);
      }
      this.current.delete(input.id);
      return;
    }
    throw new Error("INPUT_INVALID");
  }
}
