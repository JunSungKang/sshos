import { WebPreviewController } from "./web-preview/controller";
import { LicensesController } from "./settings/licenses";
import { configureRuntimePaths } from "./runtime-paths";
import { DiagnosticLog } from "./settings/diagnostic-log";
import { DiagnosticsController } from "./settings/diagnostics";
import { errorCodeOf, userMessage } from "../shared/errors";
import { SettingsController } from "./settings/settings";
import { RendererMemoryGuard } from "./desktop/renderer-memory";
import { ResponseProbe } from "./connections/probes";
import { z } from "zod";
import {
  hasActiveWork,
  hasWorkAtRisk,
  relayQuitInventory,
  discardQuitStages,
  shutdownSummary,
  runShutdown,
  type ShutdownScope,
} from "./lifecycle/shutdown";
import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  dialog,
  powerMonitor,
  protocol,
  session,
  utilityProcess,
  safeStorage,
} from "electron";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import {
  CSP,
  isAppOrigin,
  RequestBudget,
  resolveAsset,
  validateTerminalEnvelope,
} from "./security";
import {
  runtimeSnapshotSchema,
  workerEventSchema,
  type RuntimeSnapshot,
} from "../shared/contracts";
import { StateRepository } from "./persistence/state-repository";
import {
  ProfileController,
  hasBlockingProfileWork,
} from "./connections/profiles";
import { ConnectionController } from "./connections/connections";
import { EngineGateway } from "./engine-gateway";
import { SecretVault } from "./persistence/secrets";
import { DesktopController } from "./desktop/desktop";
import { FileController } from "./file-operations/files";
import { ReceiptRepository } from "./persistence/receipts";
import { MainReceiptChannel } from "./receipt-channel";
import { NativeDialogGate } from "./native-dialogs";
import { MutationController } from "./file-operations/mutations";
import { ViewerController } from "./file-operations/viewers";
import { TextEditorController } from "./file-operations/text-editor";
import { TransferSelections } from "./transfers/transfer-selections";
import { TransferPreviews } from "./transfers/transfer-previews";
import { TerminalController } from "./terminal/terminals";
import { TerminalPasteGesture } from "./terminal/terminal-gestures";
import { ExecutionPreviews } from "./execution/execution-previews";
import { ExecutionController } from "./execution/executions";
import { MainStorageRecovery } from "./lifecycle/storage-recovery";
import { TransferController } from "./transfers/transfers";
import { RelayController } from "./transfers/relay";
import { RelayFolders } from "./transfers/relay-folders";
import { RelayStaging } from "../platform/local-files/relay-staging";

protocol.registerSchemesAsPrivileged([
  {
    scheme: "sshos-web",
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
  {
    scheme: "app",
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
]);
app.setName("sshOS");
app.commandLine.appendSwitch("lang", "en-US");
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-component-update");

async function main(): Promise<void> {
  await configureRuntimePaths(
    app,
    resolve(__dirname, "../.."),
    process.env["SSHOS_RUNTIME_ROOT"],
  );
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  await app.whenReady();
  Menu.setApplicationMenu(null);
  const ses = session.defaultSession;
  ses.setSpellCheckerEnabled(false);
  ses.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false),
  );
  ses.setPermissionCheckHandler(() => false);
  ses.on("will-download", (event) => event.preventDefault());
  ses.webRequest.onBeforeRequest((details, callback) =>
    callback({ cancel: !isAppOrigin(details.url) && !(details.resourceType === "image" && details.url.startsWith("blob:app://ui/")) }),
  );
  ses.protocol.handle("app", async (request) => {
    if (request.method !== "GET") return new Response(null, { status: 405 });
    try {
      if (app.isPackaged && new URL(request.url).pathname.startsWith("/tests/"))
        return new Response(null, { status: 404 });
      const asset = await resolveAsset(
        resolve(__dirname, "../renderer"),
        request.url,
      );
      const data = await readFile(asset.path);
      return new Response(new Uint8Array(data), {
        headers: {
          "Content-Type": asset.mime,
          "Content-Security-Policy": CSP,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store",
        },
      });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
  let win: BrowserWindow | null = null;
  let replacingRenderer = false,
    uiReady = false;
  let lifecycleClosing = false,
    quitFinal = false,
    quitPrompt = false;
  let powerTransition = false,
    powerSequence = 0;
  const dataRoot = resolve(app.getPath("userData"), "data");
  const diagnosticLog = await DiagnosticLog.create(
    resolve(app.getPath("logs"), "events"),
    app.getVersion(),
  ).catch(() => null);
  diagnosticLog?.record({ to: "starting" });
  let directorySyncUnavailable = false;
  const recordDirectorySyncUnavailable = () => {
    if (!directorySyncUnavailable) {
      directorySyncUnavailable = true;
      diagnosticLog?.record({ errorCode: "DIRECTORY_SYNC_UNAVAILABLE" });
    }
  };
  let repository: StateRepository | null = null;
  let profiles: ProfileController | null = null;
  let profileHasWork: (id: string) => boolean = () => true;
  const dialogGate = new NativeDialogGate();
  const pasteGesture = new TerminalPasteGesture();
  let connections: ConnectionController | null = null;
  let storageRecovering = false;
  let recoveryAccepting = false;
  let recoveryLocked = false;
  let repositoryOpening: Promise<void> | null = null;
  const openRepository = (): Promise<void> => {
    if (repositoryOpening) return repositoryOpening;
    repositoryOpening = (async () => {
      if (repository) await repository.retryStorage();
      else
        repository = await StateRepository.open(
          dataRoot,
          recordDirectorySyncUnavailable,
        );
      profiles?.invalidate();
      profiles = new ProfileController(
        repository,
        () => win,
        (id) => Boolean(connections?.isBusy(id)) || profileHasWork(id),
        dialogGate,
      );
    })().finally(() => {
      repositoryOpening = null;
    });
    return repositoryOpening;
  };
  try {
    await openRepository();
  } catch {
    /* Keep a locked, visible recovery UI instead of resetting data. */
  }
  let receipts: ReceiptRepository | null = null;
  try {
    receipts = await ReceiptRepository.open(
      dataRoot,
      undefined,
      recordDirectorySyncUnavailable,
    );
  } catch {
    /* Keep changes locked and reads available. */
  }
  let epoch = randomUUID();
  let engine: RuntimeSnapshot["engine"] = "starting";
  let worker = utilityProcess.fork(
    resolve(__dirname, "../worker/index.js"),
    [epoch],
    { stdio: "ignore", serviceName: "sshOS connection engine" },
  );
  let storageRecovery = new MainStorageRecovery(epoch, worker);
  let relay: RelayController | null = null;
  const staging = new RelayStaging(app.getPath("userData"));
  let receiptChannel = new MainReceiptChannel(
    epoch,
    () => receipts,
    () =>
      Boolean(
        repository &&
          !repository.store.faulted &&
          (recoveryAccepting || (!storageRecovering && !recoveryLocked)),
      ),
    (message) => worker.postMessage(message),
    (row) => {
      if (!relay) throw new Error("STORAGE_FAILED");
      return relay.dispatchCheck(row);
    },
  );
  let transfers: TransferController | null = null;
  let executions: ExecutionController | null = null;
  let terminals: TerminalController | null = null;
  let responseProbe: ResponseProbe | null = null;
  let webPreviews: WebPreviewController | null = null;
  const gateway = new EngineGateway(
    worker,
    epoch,
    (snapshot) => {
      diagnosticLog?.record({
        to: snapshot.status,
        ...(snapshot.errorCode
          ? { errorCode: errorCodeOf(snapshot.errorCode) }
          : {}),
      });
      connections?.observe(snapshot);
      webPreviews?.sessionChanged(
        snapshot.serverId,
        snapshot.generation,
        snapshot.status === "connected",
      );
      responseProbe?.refresh();
      executions?.sessionChanged(
        snapshot.serverId,
        snapshot.generation,
        snapshot.status === "connected",
      );
      terminals?.sessionChanged(
        snapshot.serverId,
        snapshot.generation,
        snapshot.status === "connected",
      );
    },
    receiptChannel,
    (snapshot, gap, sequence) => {
      diagnosticLog?.record({
        taskId: snapshot.taskId,
        to: snapshot.phase,
        ...(snapshot.errorCode
          ? { errorCode: errorCodeOf(snapshot.errorCode) }
          : {}),
      });
      transfers?.observe(snapshot, gap, sequence);
    },
    (snapshot, gap, sequence) => {
      diagnosticLog?.record({
        taskId: snapshot.receipt.taskId,
        to: snapshot.receipt.phase,
        ...(snapshot.receipt.errorCode
          ? { errorCode: errorCodeOf(snapshot.receipt.errorCode) }
          : {}),
      });
      executions?.observe(snapshot, gap, sequence);
    },
    (snapshot, gap, sequence) => {
      diagnosticLog?.record({
        taskId: snapshot.execution.receipt.taskId,
        to: snapshot.execution.receipt.phase,
        ...(snapshot.execution.receipt.errorCode
          ? { errorCode: errorCodeOf(snapshot.execution.receipt.errorCode) }
          : {}),
      });
      terminals?.observe(snapshot, gap, sequence);
    },
    (value) => mutations.observe(value),
  );
  connections = new ConnectionController(
    () => repository,
    gateway,
    new SecretVault(safeStorage),
    () =>
      Boolean(
        receipts &&
          !receipts.faulted &&
          !storageRecovering &&
          !recoveryLocked &&
          !lifecycleClosing &&
          !powerTransition,
      ),
  );
  const desktop = new DesktopController(connections);
  const files = new FileController(desktop, connections, gateway);
  webPreviews = new WebPreviewController(
    files,
    connections,
    desktop,
    gateway,
    () => win,
  );
  const viewers = new ViewerController(files, connections, desktop, gateway);
  const textEditor = new TextEditorController(
    viewers,
    connections,
    gateway,
    () => receipts,
    () =>
      Boolean(
        repository &&
          !repository.store.faulted &&
          receipts &&
          !receipts.faulted &&
          !storageRecovering &&
          !recoveryLocked &&
          !lifecycleClosing &&
          !powerTransition,
      ),
  );
  const selections = new TransferSelections(dialogGate, () => win);
  const transferPreviews = new TransferPreviews(
    files,
    connections,
    gateway,
    selections,
    () => {
      if (
        !repository ||
        repository.store.faulted ||
        !receipts ||
        receipts.faulted ||
        storageRecovering ||
        recoveryLocked ||
        lifecycleClosing ||
        powerTransition
      )
        throw new Error("STORAGE_FAILED");
    },
  );
  transfers = new TransferController(
    transferPreviews,
    selections,
    connections,
    gateway,
    () => receipts,
    () =>
      Boolean(
        repository &&
          !repository.store.faulted &&
          !storageRecovering &&
          !recoveryLocked &&
          !lifecycleClosing &&
          !powerTransition,
      ),
    () => receiptChannel.settled(),
    staging.disk,
  );
  const relayFolders = new RelayFolders(connections, gateway);
  relay = new RelayController({
    files,
    connections,
    gateway,
    staging,
    transfers,
    repository: () => receipts,
    healthy: () =>
      Boolean(
        repository &&
          !repository.store.faulted &&
          receipts &&
          !receipts.faulted,
      ),
  });
  if (receipts)
    await relay.restore().catch(() => {
      recoveryLocked = true;
    });
  const invalidateTransfers = () => {
    transfers?.invalidateRenderer();
    relay?.invalidateRenderer();
    relayFolders.invalidate();
  };
  const executionPreviews = new ExecutionPreviews(
    files,
    connections,
    gateway,
    () => {
      if (
        !repository ||
        repository.store.faulted ||
        !receipts ||
        receipts.faulted ||
        storageRecovering ||
        recoveryLocked ||
        lifecycleClosing ||
        powerTransition
      )
        throw new Error("STORAGE_FAILED");
    },
  );
  executions = new ExecutionController(
    executionPreviews,
    connections,
    desktop,
    gateway,
    () => receipts,
    () =>
      Boolean(
        repository &&
          !repository.store.faulted &&
          !storageRecovering &&
          !recoveryLocked &&
          !lifecycleClosing &&
          !powerTransition,
      ),
    () => receiptChannel.settled(),
  );
  terminals = new TerminalController(
    connections,
    desktop,
    gateway,
    () => receipts,
    () =>
      Boolean(
        repository &&
          !repository.store.faulted &&
          !storageRecovering &&
          !recoveryLocked &&
          !lifecycleClosing &&
          !powerTransition,
      ),
    () => win,
    pasteGesture,
    () => receiptChannel.settled(),
  );
  const mutations = new MutationController(
    files,
    connections,
    gateway,
    () => receipts,
    () =>
      Boolean(
        repository &&
          !repository.store.faulted &&
          !storageRecovering &&
          !recoveryLocked &&
          !lifecycleClosing &&
          !powerTransition,
      ),
    (id) =>
      textEditor.isActive(id) ||
      transfers!.isActive(id) ||
      executions!.isActive(id) ||
      terminals!.isActive(id),
    async (row) => {
      if (row.kind === "file_mutation" && row.operation === "edit")
        await textEditor.releaseRecord(row);
      else if (row.kind === "file_transfer") await transfers!.acknowledge(row);
      else if (row.kind === "gui_exec") await executions!.releaseRecord(row);
      else if (row.kind === "pty") await terminals!.releaseRecord(row);
    },
    () => [
      ...textEditor.overlays(),
      ...transfers!.overlays(),
      ...executions!.overlays(),
      ...terminals!.overlays(),
    ],
    (id) => transfers!.taskState(id),
  );
  responseProbe = new ResponseProbe(
    gateway,
    () => connections!.views(),
    () =>
      Boolean(
        uiReady &&
          win &&
          !win.isDestroyed() &&
          !win.isMinimized() &&
          win.isFocused() &&
          !lifecycleClosing &&
          !powerTransition,
      ),
    (id) =>
      transfers!
        .overlays()
        .some((row) => row.serverId === id && transfers!.isActive(row.taskId)),
  );
  let engineStopping: Promise<void> = Promise.resolve(),
    engineRestarting = false;
  const observeEngine = (
    observed: Electron.UtilityProcess,
    observedEpoch: string,
  ): Promise<void> =>
    new Promise((resolveReady, rejectReady) => {
      let ready = false;
      const timer = setTimeout(() => {
        if (!ready) {
          observed.kill();
          rejectReady(new Error("ENGINE_STOPPED"));
        }
      }, 10000);
      timer.unref();
      observed.on("message", (message: unknown) => {
        if (worker !== observed || epoch !== observedEpoch) return;
        const parsed = workerEventSchema.safeParse(message);
        if (parsed.success && parsed.data.backendEpoch === observedEpoch) {
          ready = true;
          clearTimeout(timer);
          engine = "ready";
          resolveReady();
        }
      });
      observed.on("exit", () => {
        clearTimeout(timer);
        if (!ready) rejectReady(new Error("ENGINE_STOPPED"));
        if (worker !== observed || epoch !== observedEpoch) return;
        engine = "stopped";
        diagnosticLog?.record({ to: "stopped", errorCode: "ENGINE_STOPPED" });
        const previous = connections!.views();
        connections!.engineStopped();
        responseProbe?.invalidate();
        for (const row of previous) {
          executions!.sessionChanged(row.serverId, row.generation, false);
          terminals!.sessionChanged(row.serverId, row.generation, false);
        }
        viewers.interruptReads();
        invalidateTransfers();
        executionPreviews.invalidate();
        profiles?.invalidate();
        engineStopping = Promise.allSettled([
          mutations.settled(),
          transfers!.engineStopped().then(() => relay!.engineStopped()),
          executions!.engineStopped(),
          terminals!.engineStopped(),
        ]).then(() => {});
      });
    });
  void observeEngine(worker, epoch).catch(() => {});
  const activeOperation = (id: string) =>
    Boolean(relay?.isActive(id)) ||
    textEditor.isActive(id) ||
    mutations.isActive(id) ||
    transfers!.isActive(id) ||
    executions!.isActive(id) ||
    terminals!.isActive(id);
  profileHasWork = (id) =>
    viewers.hasProfileDraft(id) ||
    Boolean(relay?.hasWork(id)) ||
    hasBlockingProfileWork(id, mutations.snapshots(), activeOperation);
  const shutdown = async (scope: ShutdownScope, budgetMs = 10000) => {
    const targets = connections!
      .views()
      .filter(
        (row) =>
          !scope ||
          (row.serverId === scope.serverId &&
            row.generation === scope.generation),
      );
    for (const row of targets)
      connections!.beginDisconnect(row.serverId, row.generation);
    return runShutdown(
      {
        interrupt: () =>
          Promise.allSettled([
            relay!.cancelForShutdown(scope?.serverId),
            transfers!.cancelForShutdown(scope?.serverId, scope?.generation),
            executions!.closeForShutdown(scope?.serverId, scope?.generation),
            terminals!.closeForShutdown(scope?.serverId, scope?.generation),
          ]).then(() => {}),
        finalizing: () =>
          relay!.hasFinalizing(scope?.serverId) ||
          transfers!.hasFinalizing(scope?.serverId, scope?.generation),
        disconnect: () =>
          Promise.allSettled(
            targets.map((row) =>
              connections!.disconnect(row.serverId, row.generation),
            ),
          ).then(() => {}),
        active: () => hasActiveWork(mutations.snapshots(), activeOperation, scope),
        settled: async () => {
          await relay!.settled();
          await receiptChannel.settled();
          await receipts?.settled();
          await repository?.store.settled();
        },
      },
      budgetMs,
    );
  };
  let powerWork: Promise<void> | null = null;
  const invalidatePower = () => {
    if (quitFinal || lifecycleClosing) return;
    powerSequence++;
    powerTransition = true;
    responseProbe?.invalidate();
    profiles?.invalidate();
    executionPreviews.invalidate();
    invalidateTransfers();
    viewers.interruptReads();
    const targets = connections!
      .views()
      .filter(
        (row) => !["idle", "disconnected", "failed"].includes(row.status),
      );
    for (const row of targets) {
      connections!.beginDisconnect(row.serverId, row.generation);
      executions!.sessionChanged(row.serverId, row.generation, false);
      terminals!.sessionChanged(row.serverId, row.generation, false);
    }
    if (powerWork) return;
    // Dispatch disconnect immediately: an OS suspend cannot wait for a final link.
    const draining = Promise.allSettled([
      relay!.cancelForShutdown(),
      transfers!.cancelForShutdown(),
      executions!.closeForShutdown(),
      terminals!.closeForShutdown(),
      ...targets.map((row) =>
        connections!.disconnect(row.serverId, row.generation),
      ),
    ]).then(() => {});
    let timer: ReturnType<typeof setTimeout>;
    powerWork = Promise.race([
      draining,
      new Promise<void>((done) => {
        timer = setTimeout(done, 10000);
      }),
    ]).finally(() => {
      clearTimeout(timer!);
      powerTransition = false;
      powerWork = null;
    });
  };
  powerMonitor.on("suspend", invalidatePower);
  powerMonitor.on("resume", invalidatePower);
  let disconnectingId: string | null = null;
  let drainingSession: ReturnType<typeof shutdown> | null = null;
  const confirmDisconnect = async (id: string) => {
    const current = connections!.views().find((row) => row.serverId === id);
    if (!current || ["idle", "disconnected"].includes(current.status)) return;
    if (disconnectingId || quitPrompt || lifecycleClosing)
      throw new Error("REQUEST_BUSY");
    disconnectingId = id;
    try {
      const owner = win;
      if (!owner || owner.isDestroyed()) throw new Error("IPC_DENIED");
      const scope = { serverId: id, generation: current.generation };
      const rows = mutations.snapshots();
      const editing = viewers.editingCountFor(scope);
      const atRisk = hasWorkAtRisk(rows, activeOperation, scope);
      if (atRisk || editing) {
        const answer = await dialog.showMessageBox(owner, {
          type: "question",
          title: "Disconnect from server",
          message: `Disconnect from ${current.serverName}?`,
          detail:
            `${current.username}@${current.host}:${current.port}\n` +
            (editing
              ? `Text documents being edited: ${editing}. You cannot save changes to this session after disconnecting.\n`
              : "") +
            (atRisk ? shutdownSummary(rows, activeOperation, scope) : ""),
          buttons: ["Stay connected", atRisk ? "Stop tasks and disconnect" : "Disconnect"],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        if (answer.response !== 1) return;
      }
      const latest = connections!.views().find((row) => row.serverId === id);
      if (!latest || latest.generation !== scope.generation)
        throw new Error("TOKEN_EXPIRED");
      drainingSession = shutdown(scope);
      const result = await drainingSession;
      if (result.timedOut) throw new Error("IO_TIMEOUT");
    } finally {
      drainingSession = null;
      disconnectingId = null;
    }
  };
  const requestQuit = async () => {
    if (quitFinal || quitPrompt || lifecycleClosing) return;
    // Do not stack a quit question over a disconnect question. Once approved,
    // honor a close click during shutdown and reassess the remaining work.
    if (disconnectingId && !drainingSession) return;
    quitPrompt = true;
    try {
      if (drainingSession) await drainingSession;
      const inventory = (rows = mutations.snapshots()) => {
        const allowed = new Set(
          relay!
            .list()
            .filter((row) => row.discardable)
            .map((row) => row.id),
        );
        return relayQuitInventory(rows, (id) => allowed.has(id));
      };
      const rows = mutations.snapshots();
      const shown = inventory(rows);
      const atRisk = hasWorkAtRisk(rows, activeOperation, null);
      const editing = viewers.editingCount;
      const ask = (options: Electron.MessageBoxOptions) =>
        win && !win.isDestroyed()
          ? dialog.showMessageBox(win, options)
          : dialog.showMessageBox(options);
      const options: Electron.MessageBoxOptions = {
        type: "question",
        title: "Quit sshOS",
        message: atRisk ? "Stop active tasks and quit sshOS?" : "Quit sshOS?",
        detail:
          (editing
            ? `Text documents being edited: ${editing}. Unsaved changes will be lost on exit.\n`
            : "") +
          (atRisk ? shutdownSummary(rows, activeOperation, null, shown.detail) : shown.detail) +
          (shown.count && atRisk
            ? "\nStopping active transfers may remove their temporary files."
            : ""),
        buttons: [
          "Keep running",
          shown.count
            ? "Keep local copies and quit"
            : atRisk ? "Stop tasks and quit" : "Quit",
          ...(shown.candidates.size
            ? [`Delete ${shown.candidates.size} local copies and quit`]
            : []),
        ],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      };
      // No await on the idle path: stop admitting work before yielding to IPC.
      const answer = atRisk || editing || shown.count ? await ask(options) : { response: 1 };
      if (
        answer.response !== 1 &&
        !(answer.response === 2 && shown.candidates.size)
      )
        return;
      lifecycleClosing = true;
      profiles?.invalidate();
      executionPreviews.invalidate();
      invalidateTransfers();
      const deadline = performance.now() + 9500;
      if (answer.response === 2) {
        const result = await discardQuitStages(
          shown.candidates,
          () => inventory().candidates,
          (id, authorized) => relay!.discardForQuit(id, authorized),
          9500,
        );
        if (result.error) {
          lifecycleClosing = false;
          await ask({
            type: "warning",
            title: "Clean up temporary copies",
            message: "sshOS stayed open because it could not verify that all local copies were deleted.",
            detail: `Verified deletions: ${result.completed}/${shown.candidates.size} · ${userMessage(result.error)}\nCheck Tasks for the current state.`,
            buttons: ["Return to app"],
            defaultId: 0,
            cancelId: 0,
            noLink: true,
          });
          return;
        }
      }
      const remaining = Math.max(1, Math.ceil(deadline - performance.now()));
      const hard = setTimeout(() => {
        quitFinal = true;
        worker.kill();
        app.exit(0);
      }, remaining);
      try {
        await shutdown(null, remaining);
      } finally {
        clearTimeout(hard);
        quitFinal = true;
        worker.kill();
        app.quit();
      }
    } catch {
      if (lifecycleClosing) {
        quitFinal = true;
        worker.kill();
        app.exit(0);
      }
    } finally {
      quitPrompt = false;
    }
  };
  const budget = new RequestBudget();
  const terminalInputBudget = new RequestBudget(undefined, 240, 720);
  const viewerDataBudget = new RequestBudget(undefined, 32, 128);
  const validateSender = (
    event: Electron.IpcMainInvokeEvent,
    requestBudget = budget,
  ) => {
    if (
      !win ||
      win.isDestroyed() ||
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame ||
      !isAppOrigin(event.senderFrame.url)
    )
      throw new Error("IPC_DENIED");
    if (!requestBudget.take()) throw new Error("INPUT_INVALID");
  };
  const licenses = new LicensesController(
    app.isPackaged
      ? resolve(process.resourcesPath, "licenses")
      : resolve(__dirname, "../../.local/build-resources/licenses"),
  );
  for (const action of ["settings:showLicenses", "settings:licensePage"])
    ipcMain.handle(action, async (event, payload: unknown) => {
      validateSender(event);
      try {
        if (action === "settings:showLicenses") {
          if (payload !== undefined) throw new Error("INPUT_INVALID");
          return await licenses.list();
        }
        return await licenses.page(payload);
      } catch (error) {
        throw new Error(
          error instanceof Error && /^[A-Z_]{1,64}$/u.test(error.message)
            ? error.message
            : "INPUT_INVALID",
        );
      }
    });
  const diagnostics = new DiagnosticsController(
    diagnosticLog,
    () => ({
      appVersion: app.getVersion(),
      electron: process.versions.electron,
      node: process.versions.node,
      chrome: process.versions.chrome,
      platform: process.platform as "darwin" | "win32" | "linux",
      architecture: process.arch as "arm64" | "x64",
      engine,
      connectedServers: connections!
        .views()
        .filter((row) => row.status === "connected").length,
      activeTasks: mutations
        .snapshots()
        .filter((row) => activeOperation(row.taskId)).length,
    }),
    () => win,
    dialogGate,
  );
  for (const action of [
    "settings:previewDiagnostics",
    "settings:exportRedactedDiagnostics",
    "settings:releaseDiagnostics",
  ])
    ipcMain.handle(action, async (event, payload: unknown) => {
      validateSender(event);
      try {
        if (action === "settings:previewDiagnostics") {
          if (payload !== undefined) throw new Error("INPUT_INVALID");
          return await diagnostics.preview();
        }
        const token = z.uuid().parse(payload);
        return action === "settings:releaseDiagnostics"
          ? diagnostics.release(token)
          : await diagnostics.export(token);
      } catch (error) {
        diagnosticLog?.record({ errorCode: errorCodeOf(error) });
        throw new Error(
          error instanceof Error && /^[A-Z_]{1,64}$/u.test(error.message)
            ? error.message
            : "INTERNAL_ERROR",
        );
      }
    });
  const settings = new SettingsController(
    () => repository,
    () =>
      Boolean(
        receipts &&
          !receipts.faulted &&
          !storageRecovering &&
          !recoveryLocked &&
          !lifecycleClosing &&
          !powerTransition,
      ),
    async (target) => {
      const owner = win;
      if (!owner || owner.isDestroyed()) throw new Error("IPC_DENIED");
      return dialogGate.run(owner.webContents.id, async () => {
        const answer = await dialog.showMessageBox(owner, {
          type: "warning",
          title:
            target.kind === "trust" ? "Remove saved fingerprint" : "Remove saved credentials",
          message:
            target.kind === "trust"
              ? "Close all connections and tasks for this endpoint and remove its fingerprint?"
              : "Stop this profile's tasks, disconnect, and remove its saved credentials?",
          detail:
            target.kind === "trust"
              ? `${target.endpoint}\n${target.fingerprint}\nYou will need to verify the fingerprint on the next connection.`
              : `${target.username}@${target.endpoint}\nOnly the encrypted local credentials will be removed. The server account will remain available.`,
          buttons: ["Keep", "Disconnect and remove"],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        if (owner !== win || owner.isDestroyed())
          throw new Error("REQUEST_CANCELLED");
        return answer.response === 1;
      });
    },
    async (ids) => {
      const targets = connections!
        .views()
        .filter(
          (row) =>
            ids.includes(row.serverId) &&
            !["idle", "disconnected", "failed"].includes(row.status),
        );
      for (const row of targets)
        connections!.beginDisconnect(row.serverId, row.generation);
      const results = await Promise.all(
        targets.map((row) =>
          shutdown({ serverId: row.serverId, generation: row.generation }),
        ),
      );
      if (results.some((row) => row.timedOut)) throw new Error("IO_TIMEOUT");
    },
    (id) =>
      connections!.isBusy(id) ||
      mutations
        .snapshots()
        .some((row) => row.serverId === id && activeOperation(row.taskId)),
  );
  for (const action of [
    "settings:get",
    "settings:update",
    "settings:setHidden",
    "settings:setTheme",
    "settings:setDesktopScale",
    "settings:setSidebarCollapsed",
    "settings:removeTrust",
    "settings:removeSecret",
  ])
    ipcMain.handle(action, async (event, payload: unknown) => {
      validateSender(event);
      try {
        if (
          payload !== undefined &&
          Buffer.byteLength(JSON.stringify(payload)) > 65536
        )
          throw new Error("INPUT_INVALID");
        const result = await settings.handle(action, payload);
        if (
          (action === "settings:setHidden" || action === "settings:setTheme" ||
            action === "settings:setDesktopScale" || action === "settings:setSidebarCollapsed") &&
          win &&
          !win.isDestroyed()
        )
          win.webContents.send("settings:changed", settings.get());
        return result;
      } catch (error) {
        throw new Error(
          error instanceof Error && /^[A-Z_]{1,64}$/u.test(error.message)
            ? error.message
            : "INPUT_INVALID",
        );
      }
    });
  for (const action of [
    "profile:list",
    "profile:create",
    "profile:update",
    "profile:delete",
    "profile:setHidden",
    "profile:pickKey",
  ]) {
    ipcMain.handle(action, async (event, payload: unknown) => {
      validateSender(event);
      try {
        if ((powerTransition || settings.writing) && action !== "profile:list")
          throw new Error("REQUEST_BUSY");
        if (
          !profiles ||
          (action !== "profile:list" &&
            (!receipts ||
              receipts.faulted ||
              storageRecovering ||
              recoveryLocked ||
              lifecycleClosing))
        )
          throw new Error("STORAGE_FAILED");
        if (
          payload !== undefined &&
          Buffer.byteLength(JSON.stringify(payload)) > 65536
        )
          throw new Error("INPUT_INVALID");
        return await profiles.handle(action, payload);
      } catch (error) {
        throw new Error(
          error instanceof Error && /^[A-Z_]+$/.test(error.message)
            ? error.message
            : "INPUT_INVALID",
        );
      }
    });
  }
  for (const action of [
    "session:list",
    "session:selectActive",
    "session:connect",
    "session:disconnect",
    "session:confirmOS",
    "trust:approve",
    "trust:reject",
  ]) {
    ipcMain.handle(action, async (event, payload: unknown) => {
      validateSender(event);
      try {
        if (
          !connections ||
          (!["session:list", "session:selectActive"].includes(action) &&
            engine !== "ready")
        )
          throw new Error("ENGINE_STOPPED");
        if (
          payload !== undefined &&
          Buffer.byteLength(JSON.stringify(payload)) > 65536
        )
          throw new Error("INPUT_INVALID");
        if (action === "session:selectActive") {
          responseProbe!.select(z.uuid().nullable().parse(payload));
          return;
        }
        if (
          (powerTransition || settings.writing || profiles?.writing) &&
          ["session:connect", "session:confirmOS", "trust:approve"].includes(
            action,
          )
        )
          throw new Error("REQUEST_BUSY");
        if (
          action === "session:connect" &&
          payload &&
          typeof payload === "object" &&
          "id" in payload &&
          typeof payload.id === "string" &&
          disconnectingId === payload.id
        )
          throw new Error("SESSION_BUSY");
        if (action === "session:disconnect") {
          await confirmDisconnect(z.uuid().parse(payload));
          return;
        }
        return await connections.handle(action, payload);
      } catch (error) {
        throw new Error(
          error instanceof Error && /^[A-Z_]+$/.test(error.message)
            ? error.message
            : "INPUT_INVALID",
        );
      }
    });
  }
  for (const action of [
    "desktop:getShellState",
    "desktop:updateShellState",
    "desktop:getWindowSnapshot",
    "desktop:registerWindow",
    "desktop:updateWindowLayout",
    "desktop:closeWindow",
  ]) {
    ipcMain.handle(action, async (event, payload: unknown) => {
      validateSender(event);
      try {
        if (
          payload !== undefined &&
          Buffer.byteLength(JSON.stringify(payload)) > 65536
        )
          throw new Error("INPUT_INVALID");
        if (
          action === "desktop:closeWindow" &&
          typeof payload === "string" &&
          textEditor.windowBusy(payload)
        )
          throw new Error("REQUEST_BUSY");
        if (
          action === "desktop:closeWindow" &&
          typeof payload === "string" &&
          viewers.isEditingWindow(payload)
        )
          throw new Error("TEXT_UNSAVED");
        if (
          action === "desktop:closeWindow" &&
          typeof payload === "string" &&
          desktop.findWindow(payload)?.kind === "execution" &&
          executions!.needsCloseConfirmation(payload)
        )
          throw new Error("CLOSE_CONFIRM_REQUIRED");
        if (
          action === "desktop:closeWindow" &&
          typeof payload === "string" &&
          desktop.findWindow(payload)?.kind === "terminal" &&
          terminals!.needsCloseConfirmation(payload)
        )
          throw new Error("CLOSE_CONFIRM_REQUIRED");
        const result = desktop.handle(action, payload);
        if (action === "desktop:closeWindow" && typeof payload === "string") {
          executions?.detachWindow(payload);
          terminals?.detachWindow(payload);
          webPreviews?.closeWindow(payload);
          await viewers.closeWindow(payload);
          await files.closeWindow(payload).catch(() => {});
        }
        return result;
      } catch (error) {
        throw new Error(
          error instanceof Error && /^[A-Z_]+$/.test(error.message)
            ? error.message
            : "INPUT_INVALID",
        );
      }
    });
  }
  const webPresentationBudget = new RequestBudget(undefined, 8, 30);
  for (const action of [
    "web:open",
    "web:get",
    "web:configure",
    "web:present",
    "web:reload",
  ])
    ipcMain.handle(action, async (event, payload: unknown) => {
      validateSender(
        event,
        action === "web:present" ? webPresentationBudget : budget,
      );
      try {
        return await webPreviews!.handle(action, payload);
      } catch (e) {
        throw new Error(errorCodeOf(e));
      }
    });
  for (const action of [
    "file:properties",
    "file:open",
    "file:openFolder",
    "file:atPath",
    "file:list",
    "file:enter",
    "file:page",
  ]) {
    ipcMain.handle(action, async (event, payload: unknown) => {
      validateSender(event);
      try {
        if (engine !== "ready") throw new Error("ENGINE_STOPPED");
        if (
          payload !== undefined &&
          Buffer.byteLength(JSON.stringify(payload)) > 65536
        )
          throw new Error("INPUT_INVALID");
        return await files.handle(action, payload);
      } catch (error) {
        throw new Error(
          error instanceof Error && /^[A-Z_]+$/.test(error.message)
            ? error.message
            : "INPUT_INVALID",
        );
      }
    });
  }
  for (const action of [
    "file:deletePreview",
    "file:deleteApply",
    "file:clipboardSet",
    "file:clipboardPreview",
    "file:clipboardApply",
    "file:previewMutation",
    "file:startMutation",
    "task:list",
    "task:inspect",
    "task:previewRecordAction",
    "task:applyRecordAction",
  ]) {
    ipcMain.handle(action, async (event, payload: unknown) => {
      validateSender(event);
      try {
        if (
          payload !== undefined &&
          Buffer.byteLength(JSON.stringify(payload)) > 65536
        )
          throw new Error("INPUT_INVALID");
        return await mutations.handle(action, payload);
      } catch (error) {
        throw new Error(
          error instanceof Error && /^[A-Z_]+$/.test(error.message)
            ? error.message
            : "INPUT_INVALID",
        );
      }
    });
  }
  for (const action of [
    "relay:folders",
    "relay:preview",
    "relay:retryPreview",
    "relay:start",
    "relay:releasePreview",
    "relay:list",
    "relay:cancel",
    "relay:inspect",
    "relay:discard",
    "relay:acknowledge",
    "transfer:pickUploadFiles",
    "transfer:pickDownloadDirectory",
    "transfer:previewUpload",
    "transfer:previewDownload",
    "transfer:getPreview",
    "transfer:updatePreview",
    "transfer:releasePreview",
    "transfer:start",
    "transfer:cancel",
    "transfer:shelf",
  ]) {
    ipcMain.handle(action, async (event, payload: unknown) => {
      validateSender(event);
      try {
        if (
          payload !== undefined &&
          Buffer.byteLength(JSON.stringify(payload)) > 65536
        )
          throw new Error("INPUT_INVALID");
        if (
          action.startsWith("relay:") &&
          action !== "relay:list" &&
          action !== "relay:releasePreview" &&
          (lifecycleClosing ||
            storageRecovering ||
            recoveryLocked ||
            powerTransition)
        )
          throw new Error("REQUEST_BUSY");
        if (action === "relay:folders") return await relayFolders.list(payload);
        if (action.startsWith("relay:"))
          return await relay!.handle(action, payload);
        return await transfers!.handle(action, payload);
      } catch (error) {
        throw new Error(
          error instanceof Error && /^[A-Z_]{1,64}$/u.test(error.message)
            ? error.message
            : "INPUT_INVALID",
        );
      }
    });
  }
  for (const action of [
    "execution:context",
    "execution:preview",
    "execution:releasePreview",
    "execution:start",
    "execution:get",
    "execution:reopen",
    "execution:next",
    "execution:previewAction",
    "execution:applyAction",
  ]) {
    ipcMain.handle(action, async (event, payload: unknown) => {
      validateSender(
        event,
        action === "execution:next" ? viewerDataBudget : budget,
      );
      try {
        if (
          payload !== undefined &&
          Buffer.byteLength(JSON.stringify(payload)) > 65536
        )
          throw new Error("INPUT_INVALID");
        return await executions!.handle(action, payload);
      } catch (error) {
        throw new Error(
          error instanceof Error && /^[A-Z_]{1,64}$/u.test(error.message)
            ? error.message
            : "INPUT_INVALID",
        );
      }
    });
  }
  for (const action of [
    "terminal:open",
    "terminal:pause",
    "terminal:get",
    "terminal:input",
    "terminal:next",
    "terminal:restore",
    "terminal:restoreAck",
    "terminal:resize",
    "terminal:previewPaste",
    "terminal:paste",
    "terminal:releasePaste",
    "terminal:requestPaste",
    "terminal:previewClose",
    "terminal:close",
  ]) {
    ipcMain.handle(action, async (event, payload: unknown) => {
      validateSender(
        event,
        action === "terminal:input"
          ? terminalInputBudget
          : action === "terminal:next"
            ? viewerDataBudget
            : budget,
      );
      try {
        validateTerminalEnvelope(action, payload);
        return await terminals!.handle(action, payload);
      } catch (error) {
        throw new Error(
          error instanceof Error && /^[A-Z_]{1,64}$/u.test(error.message)
            ? error.message
            : "INPUT_INVALID",
        );
      }
    });
  }
  for (const action of [
    "viewer:setEditing",
    "viewer:discardEditing",
    "viewer:saveText",
    "viewer:probe",
    "viewer:next",
    "viewer:releaseProbe",
    "viewer:open",
    "viewer:get",
    "viewer:reread",
    "viewer:nextLogPage",
    "viewer:readArchiveMember",
    "viewer:openEditableText",
    "viewer:actionEntry",
    "viewer:stopRead",
  ]) {
    ipcMain.handle(action, async (event, payload: unknown) => {
      validateSender(
        event,
        action === "viewer:next" ? viewerDataBudget : budget,
      );
      try {
        if (action === "viewer:saveText") return await textEditor.save(payload);
        if (
          payload !== undefined &&
          Buffer.byteLength(JSON.stringify(payload)) >
            (action === "viewer:next" ? 256 : 65536)
        )
          throw new Error("INPUT_INVALID");
        if (action === "viewer:discardEditing") {
          const id = z.uuid().parse(payload);
          if (textEditor.windowBusy(id)) throw new Error("REQUEST_BUSY");
          viewers.discardEditing(id);
          return;
        }
        if (
          action === "viewer:setEditing" &&
          payload &&
          typeof payload === "object" &&
          "token" in payload &&
          typeof payload.token === "string" &&
          textEditor.windowBusy(viewers.windowForToken(payload.token) ?? "")
        )
          throw new Error("REQUEST_BUSY");
        return await viewers.handle(action, payload);
      } catch (error) {
        throw new Error(
          error instanceof Error && /^[A-Z_]{1,64}$/u.test(error.message)
            ? error.message
            : "INPUT_INVALID",
        );
      }
    });
  }
  ipcMain.handle("settings:retryStorage", async (event, payload: unknown) => {
    validateSender(event);
    if (payload !== undefined) throw new Error("INPUT_INVALID");
    if (storageRecovering || lifecycleClosing || powerTransition)
      throw new Error("REQUEST_BUSY");
    const faulted =
      !repository ||
      repository.store.faulted ||
      !receipts ||
      receipts.faulted ||
      recoveryLocked;
    if (
      !faulted &&
      (textEditor.hasActive ||
        terminals!.hasActive ||
        executions!.hasActive ||
        mutations.hasRunning ||
        relay!.list().some((job) => relay!.isActive(job.id)) ||
        transfers!.isRegistering ||
        transfers!.overlays().some((row) => transfers!.isActive(row.taskId)))
    )
      throw new Error("REQUEST_BUSY");
    storageRecovering = true;
    let barrier: string | null = null;
    try {
      await transfers!.settled();
      await relay!.settled();
      await mutations.settled();
      await textEditor.settled();
      barrier = await storageRecovery.barrier(faulted);
      recoveryLocked = true;
      await receiptChannel.settled();
      await receipts?.settled();
      await repository?.store.settled();
      await openRepository();
      const liveExecutions = new Set([
        ...executions!.storageContinuity(),
        ...terminals!.storageContinuity(),
      ]);
      receipts = await ReceiptRepository.open(
        dataRoot,
        { epoch, executionIds: liveExecutions },
        recordDirectorySyncUnavailable,
      );
      if ([...liveExecutions].some((id) => !receipts!.get(id)))
        throw new Error("STORAGE_FAILED");
      await mutations.reconcileStorage(receipts);
      await textEditor.reconcileStorage(receipts);
      recoveryAccepting = true;
      await storageRecovery.reset(
        barrier,
        receipts
          .snapshots()
          .flatMap((row) =>
            (row.kind === "gui_exec" || row.kind === "pty") &&
            liveExecutions.has(row.taskId) &&
            row.recoveryUncertain
              ? [{ taskId: row.taskId, fromPhase: row.recoveredFromPhase }]
              : [],
          ),
      );
      await relay!.restore(true);
      recoveryLocked = false;
    } catch (error) {
      if (
        barrier ||
        faulted ||
        !(error instanceof Error) ||
        error.message !== "REQUEST_BUSY"
      )
        recoveryLocked = true;
      throw new Error(
        error instanceof Error && error.message === "REQUEST_BUSY"
          ? "REQUEST_BUSY"
          : "STORAGE_FAILED",
      );
    } finally {
      recoveryAccepting = false;
      storageRecovering = false;
    }
  });
  ipcMain.handle("lifecycle:restartEngine", async (event, payload: unknown) => {
    validateSender(event);
    if (payload !== undefined) throw new Error("INPUT_INVALID");
    if (
      engine !== "stopped" ||
      gateway.running ||
      engineRestarting ||
      storageRecovering ||
      lifecycleClosing ||
      powerTransition
    )
      throw new Error("REQUEST_BUSY");
    engineRestarting = true;
    try {
      await engineStopping;
      if (engine !== "stopped") throw new Error("REQUEST_BUSY");
      engine = "starting";
      epoch = randomUUID();
      worker = utilityProcess.fork(
        resolve(__dirname, "../worker/index.js"),
        [epoch],
        { stdio: "ignore", serviceName: "sshOS connection engine" },
      );
      storageRecovery = new MainStorageRecovery(epoch, worker);
      receiptChannel = new MainReceiptChannel(
        epoch,
        () => receipts,
        () =>
          Boolean(
            repository &&
              !repository.store.faulted &&
              (recoveryAccepting || (!storageRecovering && !recoveryLocked)),
          ),
        (message) => worker.postMessage(message),
        (row) => relay!.dispatchCheck(row),
      );
      gateway.restart(worker, epoch, receiptChannel);
      await observeEngine(worker, epoch);
    } catch {
      worker.kill();
      engine = "stopped";
      throw new Error("ENGINE_STOPPED");
    } finally {
      engineRestarting = false;
    }
  });
  ipcMain.handle("lifecycle:ackDisplayLimit", (event, payload: unknown) => {
    validateSender(event);
    const token = z.uuid().parse(payload),
      owner = win;
    if (
      !owner ||
      owner.isDestroyed() ||
      !memoryGuard.acknowledge(
        `${owner.webContents.id}:${owner.webContents.getOSProcessId()}`,
        token,
      )
    )
      throw new Error("TOKEN_EXPIRED");
  });
  ipcMain.handle("lifecycle:getSnapshot", (event, payload: unknown) => {
    validateSender(event);
    if (payload !== undefined) throw new Error("INPUT_INVALID");
    return runtimeSnapshotSchema.parse({
      backendEpoch: epoch,
      engine,
      connectedServers: connections
        .views()
        .filter((row) => row.status === "connected").length,
      storage: {
        status:
          !repository ||
          repository.store.faulted ||
          !receipts ||
          receipts.faulted ||
          storageRecovering ||
          recoveryLocked
            ? "unavailable"
            : repository.recovered
              ? "recovered"
              : "ready",
        path: dataRoot,
      },
      displayLimitToken: memoryGuard.displayToken,
      probe: responseProbe!.view(),
      powerSequence,
      closing: lifecycleClosing,
      appVersion: app.getVersion(),
      versions: {
        electron: process.versions.electron,
        node: process.versions.node,
        chrome: process.versions.chrome,
      },
    });
  });
  const createWindow = (): void => {
    uiReady = false;
    win = new BrowserWindow({
      icon: resolve(__dirname, "../renderer/sshos-icon.png"),
      width: 1400,
      height: 900,
      minWidth: 1120,
      minHeight: 760,
      show: false,
      backgroundColor: "#123C47",
      webPreferences: {
        preload: resolve(__dirname, "../preload/index.js"),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        spellcheck: false,
        devTools: !app.isPackaged,
      },
    });
    pasteGesture.bind(win);
    win.on("blur", () => webPreviews?.hideAll());
    win.on("focus", () => webPreviews?.restore());
    // macOS can deliver a hide/show pair after the window already regained focus.
    win.on("show", () => webPreviews?.restore());
    win.on("resize", () => webPreviews?.restore());
    win.on("restore", () => webPreviews?.restore());
    win.on("hide", () => webPreviews?.hideAll());
    win.on("minimize", () => webPreviews?.hideAll());
    win.webContents.on("render-process-gone", () => webPreviews?.destroy());
    win.on("focus", () => responseProbe?.invalidate());
    win.on("blur", () => responseProbe?.invalidate());
    win.on("minimize", () => responseProbe?.invalidate());
    win.on("restore", () => responseProbe?.invalidate());
    win.on("close", (event) => {
      if (!quitFinal) {
        event.preventDefault();
        void requestQuit();
      }
    });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event) => event.preventDefault());
    win.webContents.on("will-attach-webview", (event) =>
      event.preventDefault(),
    );
    let loaded = false;
    win.webContents.on(
      "did-start-navigation",
      (_event, _url, _inPlace, isMainFrame) => {
        if (loaded && isMainFrame) {
          uiReady = false;
          diagnostics.invalidate();
          responseProbe?.invalidate();
          profiles?.invalidate();
          executionPreviews.invalidate();
          viewers.interruptRenderer();
          invalidateTransfers();
          executions?.invalidateRenderer();
          terminals?.invalidateRenderer();
        }
      },
    );
    win.webContents.on("did-finish-load", () => {
      loaded = true;
      uiReady = true;
      responseProbe?.invalidate();
    });
    const owner = win;
    let recoveringRenderer = false;
    win.webContents.on("render-process-gone", (_event, details) => {
      if (owner !== win || replacingRenderer) return;
      uiReady = false;
      diagnostics.invalidate();
      responseProbe?.invalidate();
      profiles?.invalidate();
      executionPreviews.invalidate();
      viewers.interruptRenderer();
      invalidateTransfers();
      executions?.invalidateRenderer();
      terminals?.invalidateRenderer();
      if (
        details.reason === "clean-exit" ||
        recoveringRenderer ||
        owner.isDestroyed()
      )
        return;
      recoveringRenderer = true;
      void dialog
        .showMessageBox(owner, {
          type: "warning",
          title: "Restore sshOS window",
          message: "The window process stopped.",
          detail:
            "Connections and tasks may still be running. Reopening the window restores their current state without repeating any remote actions.",
          buttons: ["Reopen window", "Later"],
          defaultId: 0,
          cancelId: 1,
          noLink: true,
        })
        .then(async (result) => {
          if (result.response === 0 && !owner.isDestroyed()) {
            replacingRenderer = true;
            try {
              owner.destroy();
              createWindow();
            } finally {
              replacingRenderer = false;
            }
          }
        })
        .catch(() => {})
        .finally(() => {
          recoveringRenderer = false;
        });
    });
    win.on("ready-to-show", () => {
      if (!owner.isDestroyed()) owner.show();
    });
    win.on("closed", () => {
      if (win === owner) {
        win = null;
        uiReady = false;
      }
    });
    void win.loadURL("app://ui/");
  };
  const memoryGuard = new RendererMemoryGuard(
    () => {
      const owner = win;
      if (!owner || owner.isDestroyed() || !uiReady || lifecycleClosing)
        return null;
      const pid = owner.webContents.getOSProcessId();
      return {
        key: `${owner.webContents.id}:${pid}`,
        workingSetKiB:
          app.getAppMetrics().find((row) => row.pid === pid)?.memory
            .workingSetSize ?? null,
      };
    },
    () => terminals!.blockDisplays(),
    (key) => {
      const owner = win;
      if (
        !owner ||
        owner.isDestroyed() ||
        `${owner.webContents.id}:${owner.webContents.getOSProcessId()}` !==
          key ||
        lifecycleClosing
      )
        return;
      uiReady = false;
      diagnostics.invalidate();
      responseProbe?.invalidate();
      profiles?.invalidate();
      executionPreviews.invalidate();
      viewers.interruptRenderer();
      invalidateTransfers();
      executions?.invalidateRenderer();
      terminals?.invalidateRenderer();
      replacingRenderer = true;
      try {
        owner.webContents.forcefullyCrashRenderer();
        owner.destroy();
        createWindow();
      } finally {
        replacingRenderer = false;
      }
    },
  );
  app.on("second-instance", () => {
    if (win?.isMinimized()) win.restore();
    win?.focus();
  });
  app.on("activate", () => {
    if (!win) createWindow();
  });
  app.on("window-all-closed", () => {
    if (!replacingRenderer) app.quit();
  });
  app.on("before-quit", (event) => {
    if (quitFinal) {
      memoryGuard.dispose();
      responseProbe?.dispose();
      worker.kill();
      return;
    }
    event.preventDefault();
    void requestQuit();
  });
  createWindow();
}

void main().catch(() => {
  console.error("STARTUP_FAILED");
  app.exit(1);
});
