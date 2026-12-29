import type { DiagnosticPreview } from "./diagnostics";
import type { LicenseEntry, LicensePage } from "./licenses";
import type { SettingsView } from "./settings";
import type { ThemeId } from "./themes";
import { probeViewSchema } from "./probes";
import { z } from "zod";
import type {
  TerminalDescriptor,
  TerminalInputResult,
  TerminalPastePreview,
  TerminalClosePreview,
  TerminalFrame,
} from "./terminal-ui";
import type {
  ExecutionContext,
  ExecutionPreview,
  ExecutionDescriptor,
  ExecutionFrame,
  ExecutionActionPreview,
} from "./execution-ui";
import type { TransferPreviewPage } from "./transfer-preview";
import type {
  UploadChoice,
  DownloadDirectoryChoice,
} from "./transfer-selections";
import type { RelayPreview, RelayView } from "./relay";
import type { TransferShelf } from "./transfer-ui";
import type { ProfileDraft, ProfileView } from "./models";
import type {
  SessionCredentials,
  SessionView,
  HostChallenge,
} from "./session-contracts";
import type { WindowKind, WindowModel } from "./windows";
import type { DirectoryPage } from "./files";
import type {
  MutationPreview,
  MutationOperation,
  TaskPage,
  RecordActionPreview,
} from "./mutations";
import type { FileReceipt } from "./receipts";
import type { ViewerFrame, ViewerDescriptor } from "./viewers/reader";

export const runtimeSnapshotSchema = z
  .object({
    backendEpoch: z.uuid(),
    engine: z.enum(["starting", "ready", "stopped"]),
    probe: probeViewSchema.default(() => ({
      serverId: null,
      generation: null,
      status: "idle" as const,
      sample: null,
    })),
    closing: z.boolean().default(false),
    powerSequence: z.int().nonnegative().default(0),
    displayLimitToken: z.uuid().nullable().default(null),
    connectedServers: z.int().min(0).max(3),
    storage: z
      .object({
        status: z.enum(["ready", "recovered", "unavailable"]),
        path: z.string().max(4096),
      })
      .strict(),
    appVersion: z.string().max(32),
    versions: z
      .object({ electron: z.string(), node: z.string(), chrome: z.string() })
      .strict(),
  })
  .strict();
export type RuntimeSnapshot = z.infer<typeof runtimeSnapshotSchema>;

export const workerEventSchema = z
  .object({
    type: z.literal("ready"),
    backendEpoch: z.uuid(),
    sshLibrary: z.literal("ssh2"),
  })
  .strict();

export interface DesktopBridge {
  web: {
    open(token: string): Promise<WindowModel>;
    get(id: string): Promise<import("./web-preview").WebPreviewDescriptor>;
    configure(value: {
      id: string;
      root: string;
      javascript: boolean;
    }): Promise<import("./web-preview").WebPreviewDescriptor>;
    present(
      value: import("zod").infer<
        typeof import("./web-preview").webPresentationSchema
      >,
    ): Promise<void>;
    reload(id: string): Promise<import("./web-preview").WebPreviewDescriptor>;
  };

  settings: {
    onChanged(listener: (value: SettingsView) => void): () => void;
    setHidden(value: boolean): Promise<void>;
    setDesktopScale(value: number): Promise<void>;
    setSidebarCollapsed(value: boolean): Promise<void>;
    setTheme(value: ThemeId): Promise<void>;
    showLicenses(): Promise<LicenseEntry[]>;
    licensePage(id: string, offset: number): Promise<LicensePage>;
    previewDiagnostics(): Promise<DiagnosticPreview>;
    exportRedactedDiagnostics(token: string): Promise<{ saved: boolean }>;
    releaseDiagnostics(token: string): Promise<void>;
    retryStorage(): Promise<void>;
    get(): Promise<SettingsView>;
    update(value: { language: "en"; saveSecrets: boolean }): Promise<void>;
    removeTrust(endpoint: string): Promise<void>;
    removeSecret(profileId: string): Promise<void>;
  };
  terminal: {
    pause(terminalToken: string): Promise<void>;
    open(sessionToken: string): Promise<WindowModel>;
    get(windowId: string): Promise<TerminalDescriptor>;
    input(
      terminalToken: string,
      sequence: number,
      bytes: Uint8Array,
    ): Promise<TerminalInputResult>;
    next(
      token: string,
      readGeneration: number,
      cursor: number,
    ): Promise<TerminalFrame>;
    restore(terminalToken: string, clear: boolean): Promise<TerminalDescriptor>;
    restoreAck(
      terminalToken: string,
      restoreToken: string,
      offset: number,
    ): Promise<void>;
    resize(terminalToken: string, cols: number, rows: number): Promise<void>;
    previewPaste(
      terminalToken: string,
      text: string,
      file?: { bracketed: boolean },
    ): Promise<TerminalPastePreview>;
    paste(confirmationToken: string, bracketed: boolean): Promise<void>;
    releasePaste(confirmationToken: string): Promise<void>;
    requestPaste(terminalToken: string): Promise<string>;
    previewClose(windowId: string): Promise<TerminalClosePreview>;
    close(confirmationToken: string): Promise<void>;
  };
  execution: {
    context(entryToken: string): Promise<ExecutionContext>;
    preview(input: {
      entryToken: string;
      cwdToken?: string;
      mode: "direct" | "sh" | "bash";
      argv: string[];
      posixCompatible: boolean;
    }): Promise<ExecutionPreview>;
    releasePreview(token: string): Promise<void>;
    start(token: string): Promise<WindowModel>;
    get(windowId: string): Promise<ExecutionDescriptor>;
    reopen(executionId: string): Promise<WindowModel>;
    next(
      token: string,
      readGeneration: number,
      cursor: number,
    ): Promise<ExecutionFrame>;
    previewAction(
      id: string,
      action: ExecutionActionPreview["action"],
    ): Promise<ExecutionActionPreview>;
    applyAction(token: string, choice?: "hide" | "stop"): Promise<void>;
  };
  relay: {
    folders(
      sessionToken: string,
      path: string,
      offset?: number,
    ): Promise<{
      path: string;
      directories: string[];
      nextOffset: number | null;
      partial: boolean;
    }>;
    preview(input: {
      entryToken: string;
      destinationSessionToken: string;
      directory: string;
      name?: string;
    }): Promise<RelayPreview>;
    retryPreview(input: {
      parentId: string;
      destinationSessionToken: string;
      directory: string;
      name?: string;
    }): Promise<RelayPreview>;
    releasePreview(token: string): Promise<void>;
    start(token: string): Promise<string>;
    list(): Promise<RelayView[]>;
    inspect(
      id: string,
    ): Promise<{ present: boolean | null; size: number | null }>;
    cancel(id: string): Promise<void>;
    discard(id: string): Promise<void>;
    acknowledge(id: string): Promise<void>;
  };
  transfer: {
    pickUploadFiles(): Promise<UploadChoice[] | null>;
    pickDownloadDirectory(): Promise<DownloadDirectoryChoice | null>;
    previewUpload(input: {
      fileTokens: string[];
      directoryToken: string;
    }): Promise<{ previewId: string }>;
    previewDownload(input: {
      entryTokens: string[];
      directoryToken: string;
    }): Promise<{ previewId: string }>;
    getPreview(id: string, offset: number): Promise<TransferPreviewPage>;
    updatePreview(
      id: string,
      index: number,
      change: { name?: string; selected?: boolean },
    ): Promise<void>;
    releasePreview(id: string): Promise<void>;
    start(confirmationToken: string): Promise<string[]>;
    cancel(taskId: string): Promise<unknown>;
    shelf(): Promise<TransferShelf>;
  };
  viewer: {
    setEditing(
      token: string,
      readGeneration: number,
      active: boolean,
    ): Promise<void>;
    discardEditing(windowId: string): Promise<void>;
    saveText(
      token: string,
      readGeneration: number,
      text: string,
    ): Promise<void>;
    probe(entryToken: string): Promise<{
      probeToken: string;
      viewerId: string;
      readGeneration: number;
    }>;
    next(
      token: string,
      readGeneration: number,
      sequence: number,
    ): Promise<ViewerFrame>;
    releaseProbe(token: string): Promise<void>;
    open(entryToken: string, kind: import("./viewers/preview-policy").ViewerKind): Promise<WindowModel>;
    readArchiveMember(
      viewerToken: string,
      readGeneration: number,
    ): Promise<ViewerDescriptor>;
    nextLogPage(viewerToken: string, readGeneration: number): Promise<ViewerDescriptor>;
    actionEntry(viewerToken: string): Promise<string>;
    openEditableText(viewerToken: string): Promise<WindowModel>;
    get(windowId: string): Promise<ViewerDescriptor>;
    reread(viewerToken: string): Promise<ViewerDescriptor>;
    stopRead(token: string, readGeneration: number): Promise<void>;
  };
  file: {
    properties(token: string): Promise<import("./files").FileProperties>;
    openStart(id: string): Promise<DirectoryPage>;
    openFolder(token: string): Promise<WindowModel>;
    atPath(windowId: string, path: string): Promise<DirectoryPage>;
    open(windowId: string): Promise<DirectoryPage>;
    list(directoryToken: string): Promise<DirectoryPage>;
    enter(entryToken: string): Promise<DirectoryPage>;
    page(pageToken: string, offset: number): Promise<DirectoryPage>;
    previewMutation(input: {
      operation: MutationOperation;
      targetToken: string;
      name?: string;
    }): Promise<MutationPreview>;
    startMutation(confirmationToken: string): Promise<string>;
    deletePreview(windowId: string, entryTokens: string[]): Promise<{id:string;count:number;directory:string;names:string[]}>;
    deleteApply(id:string):Promise<{completed:number;errorCode:string|null}>;
    clipboardSet(windowId: string, entryTokens: string[], mode: "copy" | "cut"): Promise<{ count: number; mode: "copy" | "cut" }>;
    clipboardPreview(directoryToken: string): Promise<{ id: string; count: number; mode: "copy" | "cut"; names: string[]; directory: string }>;
    clipboardApply(id: string): Promise<{ completed: number; errorCode: string | null }>;
  };
  task: {
    list(offset: number): Promise<TaskPage>;
    inspect(id: string): Promise<FileReceipt & { recordError?: boolean }>;
    previewRecordAction(
      id: string,
      action: "acknowledge" | "forget",
    ): Promise<RecordActionPreview>;
    applyRecordAction(confirmationToken: string): Promise<void>;
  };
  lifecycle: {
    getSnapshot(): Promise<RuntimeSnapshot>;
    restartEngine(): Promise<void>;
    ackDisplayLimit(token: string): Promise<void>;
  };
  profile: {
    list(): Promise<ProfileView[]>;
    setHidden(id: string, hidden: boolean): Promise<void>;
    create(input: ProfileDraft): Promise<ProfileView>;
    update(id: string, input: ProfileDraft): Promise<ProfileView>;
    delete(id: string): Promise<void>;
    pickKey(): Promise<{ token: string; filename: string } | null>;
  };
  session: {
    selectActiveServer(id: string | null): Promise<void>;
    list(): Promise<{ profiles: ProfileView[]; sessions: SessionView[]; challenges: HostChallenge[] }>;
    connect(id: string, credentials: SessionCredentials): Promise<void>;
    disconnect(id: string): Promise<void>;
    confirmOS(id: string, generation: number): Promise<void>;
  };
  trust: {
    approve(challengeId: string): Promise<void>;
    reject(challengeId: string): Promise<void>;
  };
  desktop: {
    getShellState(): Promise<{
      mode: "desktop" | "console";
      selectedServerId: string | null;
    }>;
    updateShellState(value: {
      mode: "desktop" | "console";
      selectedServerId: string | null;
    }): Promise<void>;
    getWindowSnapshot(): Promise<WindowModel[]>;
    registerWindow(
      kind: WindowKind,
      resourceToken?: string,
    ): Promise<WindowModel>;
    updateWindowLayout(
      window: Pick<
        WindowModel,
        | "windowId"
        | "bounds"
        | "restoreBounds"
        | "mode"
        | "restoreMode"
        | "focused"
        | "lastFocusedSequence"
      >,
    ): Promise<void>;
    closeWindow(id: string): Promise<void>;
  };
}
