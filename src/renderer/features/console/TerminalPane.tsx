import { createPortal } from "react-dom";
import { ErrorPanel } from "../../ErrorPanel";
import { errorCodeOf } from "../../../shared/errors";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import {
  hasTerminalFileControls,
  type TerminalDescriptor,
  type TerminalPastePreview,
} from "../../../shared/terminal-ui";
import { terminalSize } from "../../../shared/terminals";
import { TerminalInputQueue } from "./terminal-input-queue";
import { secureTerminal } from "../../terminal-security";
import {
  registerTerminalClipboard,
  requestNativePaste,
} from "../../terminal-clipboard";
import { TerminalPasteDialog } from "./TerminalPasteDialog";
import { scheduleViewerFrame } from "../viewers/viewer-stream-scheduler";
import { registerTerminalDisplayGuard } from "../../terminal-display-guard";
import { usePreferences } from "../settings/preferences";
import { getTheme, terminalTheme } from "../../../shared/themes";
import { nativeDropFile, readLocalTextFile } from "../../local-text-input";
type Instance = { terminal: Terminal; fit: FitAddon; dispose(): void };
type FileTarget = {
  terminal: TerminalDescriptor;
  epoch: number;
  flow: number;
  bracketed: boolean;
};
export function TerminalPane({
  windowId,
  visible,
  onName,
}: {
  windowId: string;
  visible: boolean;
  onName(name: string, serverName: string): void;
}) {
  const preferences = usePreferences(),
    theme = getTheme(preferences?.theme ?? "chocolate"),
    themeRef = useRef(theme);
  themeRef.current = theme;
  const memoryBlocked = useRef(false);
  const filePicker = useRef<HTMLInputElement>(null),
    pickerTarget = useRef<FileTarget | null>(null),
    fileTarget = useRef<FileTarget | null>(null),
    fileEpoch = useRef(0),
    sendingFile = useRef(false);
  const host = useRef<HTMLDivElement>(null),
    viewport = useRef<HTMLDivElement>(null),
    instance = useRef<Instance | null>(null),
    data = useRef<TerminalDescriptor | null>(null),
    queue = useRef<TerminalInputQueue | null>(null),
    alive = useRef(true),
    phase = useRef<"starting" | "restoring" | "live" | "failed">("starting"),
    flow = useRef(0),
    restoreKey = useRef(""),
    cursor = useRef(0),
    pulling = useRef(false),
    pasteBusy = useRef(false),
    pasteHold = useRef(false),
    writing = useRef(false),
    pasteValue = useRef<TerminalPastePreview | null>(null),
    overflow = useRef(false),
    writes = useRef(new Set<() => void>()),
    resizeTimer = useRef<ReturnType<typeof setTimeout> | null>(null),
    pendingTimer = useRef<ReturnType<typeof setTimeout> | null>(null),
    pendingValue = useRef(0),
    metadata = useRef<() => Promise<void>>(async () => {}),
    show = useRef(visible);
  show.current = visible;
  const [descriptor, setDescriptor] = useState<TerminalDescriptor | null>(null),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [pending, setPending] = useState(0),
    [paste, setPaste] = useState<TerminalPastePreview | null>(null),
    [fileOver, setFileOver] = useState(false),
    [menu, setMenu] = useState(false);
  const syncInput = () => {
    const ready =
      phase.current === "live" && data.current?.inputAllowed === true;
    queue.current?.setEnabled(ready && !pasteHold.current);
    if (instance.current) {
      instance.current.terminal.options.disableStdin =
        !ready || overflow.current;
      if (instance.current.terminal.textarea)
        instance.current.terminal.textarea.disabled =
          !show.current || !ready || pasteBusy.current || overflow.current;
    }
  };
  const disposeTerminal = () => {
    for (const cancel of [...writes.current]) cancel();
    writes.current.clear();
    instance.current?.dispose();
    instance.current = null;
  };
  const invalidateFile = () => {
    fileEpoch.current++;
    pickerTarget.current = null;
    setFileOver(false);
    if (!fileTarget.current || sendingFile.current) return;
    fileTarget.current = null;
    if (pasteValue.current) {
      void window.sshOS.terminal
        .releasePaste(pasteValue.current.confirmationToken)
        .catch(() => {});
      pasteValue.current = null;
    }
    pasteBusy.current = false;
    pasteHold.current = false;
    setPaste(null);
    syncInput();
  };
  const captureFileTarget = (): FileTarget | null => {
    const terminal = data.current;
    if (
      !show.current ||
      !terminal?.inputAllowed ||
      !instance.current ||
      phase.current !== "live" ||
      pasteBusy.current
    )
      return null;
    return {
      terminal,
      epoch: fileEpoch.current,
      flow: flow.current,
      bracketed: instance.current.terminal.modes.bracketedPasteMode,
    };
  };
  const fileTargetIsCurrent = (target: FileTarget) =>
    alive.current &&
    show.current &&
    phase.current === "live" &&
    target.epoch === fileEpoch.current &&
    target.flow === flow.current &&
    data.current?.inputAllowed === true &&
    data.current.terminalToken === target.terminal.terminalToken &&
    data.current.readGeneration === target.terminal.readGeneration &&
    instance.current?.terminal.modes.bracketedPasteMode === target.bracketed;
  const paused = () => {
    phase.current = "failed";
    syncInput();
  };
  const blockDisplay = () => {
    invalidateFile();
    memoryBlocked.current = true;
    flow.current++;
    paused();
    disposeTerminal();
    const lost =
      queue.current?.reset(data.current?.nextInputSequence ?? 1) ?? 0;
    if (lost) setNotice(`Queued input (${lost} bytes) was not resent.`);
    pasteBusy.current = false;
    pasteHold.current = false;
    pasteValue.current = null;
    setPaste(null);
    setMenu(false);
    setError("DISPLAY_LIMIT");
  };
  useEffect(() => registerTerminalDisplayGuard(blockDisplay), [windowId]);
  const applySize = () => {
    const current = instance.current,
      value = data.current;
    if (
      !current ||
      !show.current ||
      !viewport.current?.clientWidth ||
      !viewport.current.clientHeight
    )
      return;
    const dimensions = current.fit.proposeDimensions();
    if (!dimensions) return;
    const size = terminalSize(dimensions.cols, dimensions.rows);
    if (
      current.terminal.cols !== size.cols ||
      current.terminal.rows !== size.rows
    )
      current.terminal.resize(size.cols, size.rows);
    if (resizeTimer.current) clearTimeout(resizeTimer.current);
    resizeTimer.current = setTimeout(() => {
      resizeTimer.current = null;
      const latest = data.current;
      if (
        show.current &&
        instance.current === current &&
        latest?.terminalToken === value?.terminalToken &&
        latest?.status === "ready" &&
        latest.runtime.execution.active
      )
        void window.sshOS.terminal
          .resize(latest.terminalToken, size.cols, size.rows)
          .catch(() => {});
    }, 100);
  };
  const finishPaste = async () => {
    if (pasteHold.current) {
      try {
        const latest = await window.sshOS.terminal.get(windowId);
        if (alive.current) {
          data.current = latest;
          setDescriptor(latest);
          queue.current?.synchronize(latest.nextInputSequence);
        }
      } catch (failure) {
        paused();
        if (alive.current) setError(errorCodeOf(failure));
      }
    }
    pasteBusy.current = false;
    fileTarget.current = null;
    sendingFile.current = false;
    pasteHold.current = false;
    pasteValue.current = null;
    if (alive.current) setPaste(null);
    syncInput();
    if (show.current) instance.current?.terminal.focus();
  };
  const sendPaste = async (preview: TerminalPastePreview) => {
    if (preview.fileBracketed !== null) {
      if (sendingFile.current) return;
      if (
        !fileTarget.current ||
        !fileTargetIsCurrent(fileTarget.current) ||
        preview !== pasteValue.current
      ) {
        invalidateFile();
        setNotice(
          "File input canceled because the target terminal or paste mode changed.",
        );
        return;
      }
      sendingFile.current = true;
    }
    try {
      await window.sshOS.terminal.paste(
        preview.confirmationToken,
        instance.current?.terminal.modes.bracketedPasteMode ?? false,
      );
      await finishPaste();
    } catch (failure) {
      setError(errorCodeOf(failure));
      if (
        preview.fileBracketed !== null &&
        errorCodeOf(failure) === "INPUT_RESULT_UNKNOWN"
      )
        setNotice(
          "Some file content may have reached the remote program. Check the terminal before retrying.",
        );
      await finishPaste();
      throw failure;
    }
  };
  const preparePaste = async (
    value: TerminalDescriptor,
    text: string,
    owned = false,
    file?: FileTarget,
  ) => {
    if (!text) {
      if (owned) await finishPaste();
      return;
    }
    if (!owned) {
      if (pasteBusy.current || !value.inputAllowed) return;
      pasteBusy.current = true;
      syncInput();
    }
    try {
      await queue.current?.settled();
      if (file && !fileTargetIsCurrent(file))
        throw new Error("REQUEST_CANCELLED");
      if (
        !alive.current ||
        data.current?.terminalToken !== value.terminalToken ||
        !data.current.inputAllowed
      )
        throw new Error("REQUEST_CANCELLED");
      pasteHold.current = true;
      syncInput();
      const preview = await window.sshOS.terminal.previewPaste(
        value.terminalToken,
        text,
        file ? { bracketed: file.bracketed } : undefined,
      );
      if (
        !alive.current ||
        data.current?.terminalToken !== value.terminalToken ||
        (file && !fileTargetIsCurrent(file))
      ) {
        await window.sshOS.terminal.releasePaste(preview.confirmationToken);
        throw new Error("REQUEST_CANCELLED");
      }
      pasteValue.current = preview;
      if (preview.requiresConfirmation) setPaste(preview);
      else await sendPaste(preview);
    } catch (failure) {
      if (alive.current && (!file || fileTarget.current === file)) {
        setError(errorCodeOf(failure));
        await finishPaste();
      }
    }
  };
  const previewFile = async (file: File, target: FileTarget | null) => {
    if (!target || !fileTargetIsCurrent(target) || pasteBusy.current) {
      setNotice("Select the target terminal again.");
      return;
    }
    fileTarget.current = target;
    pasteBusy.current = true;
    syncInput();
    try {
      const text = await readLocalTextFile(file, 65536);
      if (fileTarget.current !== target) return;
      if (!fileTargetIsCurrent(target))
        throw new Error("File input canceled because the terminal state changed.");
      if (hasTerminalFileControls(text))
        throw new Error("Files containing terminal control characters cannot be inserted.");
      await preparePaste(target.terminal, text, true, target);
    } catch (error) {
      if (alive.current && fileTarget.current === target) {
        setNotice(
          error instanceof Error
            ? error.message
            : "Could not read the text file.",
        );
        await finishPaste();
      }
    }
  };
  const nativePaste = async () => {
    if (!show.current) return;
    const value = data.current;
    if (!value?.inputAllowed || pasteBusy.current) return;
    pasteBusy.current = true;
    syncInput();
    try {
      await requestNativePaste(
        () => window.sshOS.terminal.requestPaste(value.terminalToken),
        (text) => preparePaste(value, text, true),
      );
    } catch (failure) {
      if (alive.current) {
        setError(errorCodeOf(failure));
        await finishPaste();
      }
    }
  };
  const copy = () => {
    const current = instance.current?.terminal;
    if (!current?.hasSelection()) return;
    current.focus();
    if (!document.execCommand("copy")) setError("CLIPBOARD_FAILED");
  };
  const write = async (current: Instance, bytes: Uint8Array, version: number) =>
    new Promise<void>((resolve, reject) => {
      let finished = false;
      const done = (error?: Error) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          writes.current.delete(cancel);
          if (error) reject(error);
          else resolve();
        },
        cancel = () => done(new Error("REQUEST_CANCELLED")),
        timer = setTimeout(() => done(new Error("RENDER_TIMEOUT")), 5000);
      writes.current.add(cancel);
      writing.current = true;
      current.terminal.write(bytes, () => {
        writing.current = false;
        if (
          !alive.current ||
          instance.current !== current ||
          flow.current !== version
        )
          done(new Error("REQUEST_CANCELLED"));
        else done();
      });
    });
  const create = () => {
    disposeTerminal();
    const terminal = new Terminal({
        cols: 80,
        rows: 24,
        scrollback: 2000,
        disableStdin: true,
        allowProposedApi: false,
        fontSize: 14,
        lineHeight: 1.3,
        fontFamily: "ui-monospace, monospace",
        theme: terminalTheme(themeRef.current),
        linkHandler: { activate: () => {} },
      }),
      fit = new FitAddon();
    terminal.loadAddon(fit);
    const security = secureTerminal(terminal, () => {
      if (alive.current)
        setNotice("Repeat limit exceeded. Requests above REP500 were ignored.");
    });
    const bindings = [
      terminal.onData((text) => {
        if (
          phase.current === "live" &&
          data.current?.inputAllowed &&
          (!pasteBusy.current || writing.current) &&
          !overflow.current
        )
          queue.current?.enqueue(new TextEncoder().encode(text));
      }),
      terminal.onBinary((text) => {
        if (
          show.current &&
          phase.current === "live" &&
          data.current?.inputAllowed &&
          (!pasteBusy.current || writing.current) &&
          !overflow.current
        )
          queue.current?.enqueue(
            Uint8Array.from(text, (char) => char.charCodeAt(0) & 255),
          );
      }),
    ];
    terminal.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown") return true;
      if (!show.current) {
        event.preventDefault();
        return false;
      }
      if (pasteBusy.current) {
        event.preventDefault();
        return false;
      }
      const mac = navigator.platform.toLowerCase().includes("mac"),
        modified = mac ? event.metaKey : event.ctrlKey && event.shiftKey;
      if (modified && event.key.toLowerCase() === "c") {
        event.preventDefault();
        copy();
        return false;
      }
      if (modified && event.key.toLowerCase() === "v") {
        event.preventDefault();
        void nativePaste();
        return false;
      }
      return true;
    });
    terminal.open(viewport.current!);
    terminal.textarea?.setAttribute("aria-label", "Remote terminal input");
    const stopClipboard = registerTerminalClipboard(host.current!, (text) => {
      if (!show.current) return;
      const value = data.current;
      if (value) return preparePaste(value, text);
    });
    const context = (event: MouseEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      setMenu(true);
    };
    host.current!.addEventListener("contextmenu", context, true);
    const value: Instance = {
      terminal,
      fit,
      dispose: () => {
        for (const binding of bindings) binding.dispose();
        security.dispose();
        stopClipboard();
        host.current?.removeEventListener("contextmenu", context, true);
        terminal.dispose();
      },
    };
    instance.current = value;
    applySize();
    return value;
  };
  const restore = async (value: TerminalDescriptor) => {
    const frozen = value.restore;
    if (!frozen || memoryBlocked.current) return;
    invalidateFile();
    const version = ++flow.current;
    phase.current = "restoring";
    syncInput();
    const discarded = queue.current?.reset(frozen.nextInputSequence) ?? 0;
    if (discarded)
      setNotice(`Queued input from before recovery (${discarded} bytes) was not resent.`);
    if (frozen.omitted)
      setNotice(
        "Earlier output was truncated. The restored screen may be incomplete. Start a new display to clear the history.",
      );
    const current = create();
    let position = frozen.startOffset;
    try {
      while (position < frozen.endOffset) {
        if (!alive.current || flow.current !== version)
          throw new Error("REQUEST_CANCELLED");
        const frame = await scheduleViewerFrame(() =>
          window.sshOS.terminal.next(
            value.outputToken,
            value.readGeneration,
            position,
          ),
        );
        if (frame.status === "waiting") {
          await new Promise((done) => setTimeout(done, 32));
          continue;
        }
        if (frame.batch.gap || frame.batch.omitted)
          setNotice("Earlier output omitted. The restored screen may be incomplete.");
        if (frame.batch.nextOffset <= position)
          throw new Error("RESTORE_FAILED");
        for (const part of frame.batch.frames)
          await write(current, part.bytes, version);
        position = frame.batch.nextOffset;
      }
      if (!alive.current || flow.current !== version)
        throw new Error("REQUEST_CANCELLED");
      await window.sshOS.terminal.restoreAck(
        value.terminalToken,
        frozen.restoreToken,
        position,
      );
      if (!alive.current || flow.current !== version) return;
      cursor.current = position;
      phase.current = "live";
      await metadata.current();
      syncInput();
      applySize();
      if (show.current) current.terminal.focus();
    } catch (failure) {
      if (!alive.current || flow.current !== version) return;
      paused();
      setError(errorCodeOf(failure));
      void window.sshOS.terminal.pause(value.terminalToken).catch(() => {});
    }
  };
  const accept = (value: TerminalDescriptor) => {
    if (
      memoryBlocked.current &&
      value.status !== "blocked" &&
      value.status !== "disconnected"
    )
      return;
    const previous = data.current;
    data.current = value;
    setDescriptor(value);
    onName(value.name, value.runtime.execution.receipt.endpointSnapshot.name);
    if (value.status === "blocked") {
      blockDisplay();
      return;
    }
    if (value.status === "disconnected" || value.status === "unavailable") {
      invalidateFile();
      phase.current = "failed";
      syncInput();
      if (value.status === "disconnected") {
        setError("");
        const lost = queue.current?.reset(value.nextInputSequence) ?? 0;
        if (lost)
          setNotice(
            `Queued input from before disconnection (${lost} bytes) was not sent.`,
          );
      }
      return;
    }
    if (value.restore && restoreKey.current !== value.restore.restoreToken) {
      restoreKey.current = value.restore.restoreToken;
      setError("");
      void restore(value);
      return;
    }
    if (previous?.terminalToken !== value.terminalToken && !value.restore)
      phase.current = "failed";
    syncInput();
  };
  useEffect(() => {
    alive.current = true;
    queue.current = new TerminalInputQueue(
      async (sequence, bytes) => {
        const value = data.current;
        if (!value) throw new Error("TOKEN_EXPIRED");
        return window.sshOS.terminal.input(
          value.terminalToken,
          sequence,
          bytes,
        );
      },
      (count) => {
        pendingValue.current = count;
        if (count === 0) {
          overflow.current = false;
          if (pendingTimer.current) clearTimeout(pendingTimer.current);
          pendingTimer.current = null;
          if (alive.current) setPending(0);
          syncInput();
        } else
          pendingTimer.current ??= setTimeout(() => {
            pendingTimer.current = null;
            if (alive.current) setPending(pendingValue.current);
          }, 100);
      },
      (message) => {
        if (!alive.current) return;
        setError(
          message.includes("Limit")
            ? "INPUT_LIMIT"
            : "INPUT_RESULT_UNKNOWN",
        );
        setNotice(message);
        if (message.includes("Limit")) overflow.current = true;
        else {
          paused();
          const value = data.current;
          if (value)
            void window.sshOS.terminal
              .pause(value.terminalToken)
              .catch(() => {});
        }
        syncInput();
      },
    );
    let polling = false;
    metadata.current = async () => {
      if (polling || !alive.current) return;
      polling = true;
      try {
        const value = await window.sshOS.terminal.get(windowId);
        if (alive.current) accept(value);
      } catch (failure) {
        if (alive.current) {
          paused();
          setError(errorCodeOf(failure));
        }
      } finally {
        polling = false;
      }
    };
    void metadata.current();
    const timer = setInterval(() => {
        void metadata.current();
      }, 1000),
      observer = new ResizeObserver(applySize);
    if (viewport.current) observer.observe(viewport.current);
    return () => {
      alive.current = false;
      flow.current++;
      clearInterval(timer);
      observer.disconnect();
      if (resizeTimer.current) clearTimeout(resizeTimer.current);
      if (pendingTimer.current) clearTimeout(pendingTimer.current);
      queue.current?.dispose();
      disposeTerminal();
      if (pasteValue.current)
        void window.sshOS.terminal
          .releasePaste(pasteValue.current.confirmationToken)
          .catch(() => {});
    };
  }, [windowId]);
  useLayoutEffect(() => {
    if (!visible) invalidateFile();
    syncInput();
    applySize();
    if (visible) instance.current?.terminal.focus();
  }, [visible]);
  useEffect(() => {
    if (instance.current)
      instance.current.terminal.options.theme = terminalTheme(theme);
  }, [theme]);
  useEffect(() => {
    let stopped = false;
    const pull = async () => {
      if (
        stopped ||
        pulling.current ||
        phase.current !== "live" ||
        !data.current ||
        !instance.current
      )
        return;
      const value = data.current,
        current = instance.current,
        version = flow.current;
      pulling.current = true;
      try {
        const frame = await scheduleViewerFrame(() => {
          if (stopped || phase.current !== "live" || version !== flow.current)
            throw new Error("REQUEST_CANCELLED");
          return window.sshOS.terminal.next(
            value.outputToken,
            value.readGeneration,
            cursor.current,
          );
        });
        if (stopped || version !== flow.current || instance.current !== current)
          return;
        if (frame.status === "waiting") return;
        if (
          data.current?.terminalToken === value.terminalToken &&
          data.current.inputAllowed !== frame.inputAllowed
        ) {
          data.current = {
            ...data.current,
            inputAllowed: frame.inputAllowed,
            ...(frame.inputAllowed
              ? {
                  status: "ready" as const,
                  restore: null,
                  runtime: {
                    ...data.current.runtime,
                    execution: {
                      ...data.current.runtime.execution,
                      receipt: {
                        ...data.current.runtime.execution.receipt,
                        channelAccepted: true,
                      },
                    },
                  },
                }
              : {}),
          };
          setDescriptor(data.current);
          syncInput();
          if (frame.inputAllowed) applySize();
        }
        if (frame.batch.gap || frame.batch.omitted)
          setNotice("Earlier output omitted because the display history reached its limit.");
        for (const part of frame.batch.frames)
          await write(current, part.bytes, version);
        cursor.current = frame.batch.nextOffset;
      } catch (failure) {
        if (
          !stopped &&
          alive.current &&
          version === flow.current &&
          !(
            failure instanceof Error &&
            failure.message.includes("REQUEST_CANCELLED")
          )
        ) {
          paused();
          setError(errorCodeOf(failure));
          void window.sshOS.terminal.pause(value.terminalToken).catch(() => {});
        }
      } finally {
        pulling.current = false;
      }
    };
    const timer = setInterval(() => {
      void pull();
    }, 32);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [windowId]);
  const reconnect = async (clear: boolean) => {
    const value = data.current;
    if (!value || (memoryBlocked.current && !clear)) return;
    const wasBlocked = memoryBlocked.current;
    phase.current = "restoring";
    syncInput();
    try {
      const next = await window.sshOS.terminal.restore(
        value.terminalToken,
        clear,
      );
      memoryBlocked.current = false;
      accept(next);
    } catch (failure) {
      memoryBlocked.current = wasBlocked;
      paused();
      setError(errorCodeOf(failure));
    }
  };
  const row = descriptor?.runtime.execution.receipt,
    ready =
      phase.current === "live" &&
      descriptor?.inputAllowed &&
      !pasteBusy.current;
  return (
    <section className="terminal-pane" aria-label="PTY terminal">
      <div className="terminal-toolbar">
        <strong>
          {descriptor?.status === "disconnected"
            ? "Connection lost"
            : descriptor?.status === "restoring"
              ? "Restoring display · Input locked"
              : row?.channelClosed
                ? "Channel closed"
                : ready
                  ? "Input enabled"
                  : "Input locked"}
        </strong>
        <button disabled={!instance.current} onClick={copy}>
          Copy
        </button>
        <button
          disabled={!ready}
          onClick={() => {
            void nativePaste();
          }}
        >
          Paste
        </button>
        <button
          disabled={!ready}
          onClick={() => {
            pickerTarget.current = captureFileTarget();
            if (pickerTarget.current) filePicker.current?.click();
          }}
        >
          Insert text file…
        </button>
        <input
          type="file"
          hidden
          ref={filePicker}
          onChange={(event) => {
            const target = pickerTarget.current;
            pickerTarget.current = null;
            const files = event.currentTarget.files;
            const file = files?.length === 1 ? files[0] : undefined;
            event.currentTarget.value = "";
            if (event.nativeEvent.isTrusted && file)
              void previewFile(file, target);
          }}
        />
        <button
          disabled={
            !descriptor ||
            descriptor.status === "disconnected" ||
            descriptor.status === "blocked" ||
            memoryBlocked.current ||
            pasteBusy.current
          }
          onClick={() => {
            void reconnect(false);
          }}
        >
          Reconnect display
        </button>
        <button
          disabled={
            !descriptor ||
            descriptor.status === "disconnected" ||
            pasteBusy.current
          }
          onClick={() => {
            void reconnect(true);
          }}
        >
          Start new display
        </button>
      </div>
      {row && (
        <div className="terminal-location">
          {row.endpointSnapshot.name} · {row.endpointSnapshot.username}@
          {row.endpointSnapshot.endpoint}
        </div>
      )}
      {row?.exitObserved && (
        <p className="terminal-notice">
          {row.exitCode !== null
            ? `Exit code ${row.exitCode}`
            : `Exit signal ${row.exitSignal}`}{" "}
          · {row.channelClosed ? "Channel closure confirmed" : "Channel closure unconfirmed"}
        </p>
      )}
      {(error || row?.errorCode) && (
        <ErrorPanel
          error={error || row?.errorCode}
          phase={row?.lastConfirmedPhase ?? null}
          target={row?.endpointSnapshot.endpoint ?? null}
          {...(row?.phase === "result_unknown"
            ? { outcome: "unknown" as const }
            : {})}
        />
      )}
      {notice && (
        <p className="terminal-notice" role="status">
          {notice}
        </p>
      )}
      {(pending > 0 || pasteBusy.current) && (
        <p className="terminal-notice" role="status">
          Input queued · {pending.toLocaleString("en-US")} bytes
          {pasteBusy.current ? " · Pasting" : ""}
        </p>
      )}
      {descriptor?.runtime.execution.recordError && (
        <p className="file-warning">
          Could not save the record. You can still type in this terminal or close the session.
        </p>
      )}
      <div
        ref={host}
        data-local-text-drop="console"
        className="terminal-host"
        onDragOverCapture={(event) => {
          event.preventDefault();
          const accepts =
            !!captureFileTarget() && event.dataTransfer.types.includes("Files");
          event.dataTransfer.dropEffect = accepts ? "copy" : "none";
          setFileOver(accepts);
        }}
        onDragLeaveCapture={(event) => {
          if (
            !(event.relatedTarget instanceof Node) ||
            !event.currentTarget.contains(event.relatedTarget)
          )
            setFileOver(false);
        }}
        onDropCapture={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setFileOver(false);
          try {
            const file = nativeDropFile(event.nativeEvent);
            if (file) void previewFile(file, captureFileTarget());
          } catch (error) {
            setNotice(
              error instanceof Error
                ? error.message
                : "Select one text file.",
            );
          }
        }}
        onPointerDown={() => setMenu(false)}
      >
        <div className="terminal-viewport" ref={viewport} />
      </div>
      {fileOver && (
        <p className="terminal-notice" role="status">
          Drop here to preview text before sending it to this terminal
        </p>
      )}
      {menu && (
        <menu className="terminal-context">
          <li>
            <button
              onClick={() => {
                setMenu(false);
                copy();
              }}
            >
              Copy selection
            </button>
          </li>
          <li>
            <button
              disabled={!ready}
              onClick={() => {
                setMenu(false);
                void nativePaste();
              }}
            >
              Paste
            </button>
          </li>
          <li>
            <button onClick={() => setMenu(false)}>Close</button>
          </li>
        </menu>
      )}
      {paste &&
        createPortal(
          <TerminalPasteDialog
            preview={paste}
            confirm={() => sendPaste(paste)}
            cancel={() => {
              void window.sshOS.terminal
                .releasePaste(paste.confirmationToken)
                .catch(() => {});
              void finishPaste();
            }}
          />,
          document.getElementById("root") ?? document.body,
        )}
    </section>
  );
}
