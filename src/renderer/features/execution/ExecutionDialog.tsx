import { useModalDialog } from "../../use-modal-dialog";
import { ErrorPanel } from "../../ErrorPanel";
import { errorCodeOf } from "../../../shared/errors";
import { reportWindowLimit } from "../desktop/window-limit";
import { useEffect, useRef, useState } from "react";
import type {
  ExecutionContext,
  ExecutionPreview,
} from "../../../shared/execution-ui";
import type { WindowModel } from "../../../shared/windows";
export function ExecutionDialog({
  entryToken,
  directories,
  close,
  started,
}: {
  entryToken: string;
  directories: { token: string; path: string }[];
  close(): void;
  started(window: WindowModel): void;
}) {
  const dialog = useModalDialog(),
    alive = useRef(true),
    token = useRef<string | null>(null);
  const [context, setContext] = useState<ExecutionContext | null>(null),
    [preview, setPreview] = useState<ExecutionPreview | null>(null),
    [mode, setMode] = useState<"direct" | "sh" | "bash">("direct"),
    [argv, setArgv] = useState<string[]>([]),
    [cwdToken, setCwdToken] = useState(""),
    [posix, setPosix] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    alive.current = true;
    void window.sshOS.execution
      .context(entryToken)
      .then((value) => {
        if (alive.current) {
          setContext(value);
          setPosix(value.posixConfirmed);
        }
      })
      .catch((failure) => {
        if (alive.current) setError(errorCodeOf(failure));
      });
    return () => {
      alive.current = false;
      if (token.current)
        void window.sshOS.execution
          .releasePreview(token.current)
          .catch(() => {});
    };
  }, [entryToken]);
  const submit = async () => {
    if (busy || !context) return;
    setBusy(true);
    setError("");
    try {
      if (preview) {
        const registered = await window.sshOS.execution.start(
          preview.confirmationToken,
        );
        token.current = null;
        if (alive.current) {
          started(registered);
          close();
        }
      } else {
        const view = await window.sshOS.execution.preview({
          entryToken,
          ...(cwdToken ? { cwdToken } : {}),
          mode,
          argv,
          posixCompatible: posix,
        });
        if (alive.current) {
          token.current = view.confirmationToken;
          setPreview(view);
        }
      }
    } catch (failure) {
      reportWindowLimit(failure);
      if (alive.current) {
        setError(errorCodeOf(failure));
        setPreview(null);
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  return (
    <dialog
      ref={dialog}
      className="connection-dialog execution-dialog"
      aria-label="Confirm program execution"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) close();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            (event.nativeEvent.isComposing || event.keyCode === 229)
          )
            event.preventDefault();
        }}
      >
        <h2>Run program</h2>
        {context && (
          <>
            <p>
              {context.serverName} · {context.endpoint}
            </p>
            <code>{context.path}</code>
          </>
        )}
        {preview ? (
          <>
            <p>Working directory</p>
            <code>{preview.cwd}</code>
            <p>Execution method {preview.mode}</p>
            <ol className="execution-arguments">
              {preview.argv.map((value, index) => (
                <li key={index}>
                  <code>{value === "" ? "(empty argument)" : value}</code>
                </li>
              ))}
            </ol>
            {preview.argv.length === 0 && <p>No arguments</p>}
            <code>{preview.hostKeyFingerprint}</code>
            <p>
              Confirm within 60 seconds. This non-interactive command keeps stdin open. Programs waiting for input may show no output. Use a terminal for interactive programs.
            </p>
          </>
        ) : (
          <>
            <label>
              Execution method
              <select
                aria-label="Execution method"
                value={mode}
                disabled={busy}
                onChange={(event) => setMode(event.target.value as typeof mode)}
              >
                <option value="direct">Direct execution</option>
                <option value="sh">sh · /bin/sh</option>
                <option value="bash">bash · /bin/bash</option>
              </select>
            </label>
            <label>
              Working directory
              <select
                aria-label="Working directory"
                value={cwdToken}
                disabled={busy}
                onChange={(event) => setCwdToken(event.target.value)}
              >
                <option value="">
                  {context?.cwd ?? "Checking source folder"} (source folder)
                </option>
                {directories.map((row) => (
                  <option key={row.token} value={row.token}>
                    {row.path}
                  </option>
                ))}
              </select>
            </label>
            <p>
              Enter one argument per line. Spaces are preserved. A blank line passes an empty argument.
            </p>
            <div className="execution-arguments">
              {argv.map((value, index) => (
                <label key={index}>
                  Argument {index + 1}
                  <input
                    aria-label={`Argument ${index + 1}`}
                    value={value}
                    disabled={busy}
                    onChange={(event) =>
                      setArgv((values) =>
                        values.map((old, i) =>
                          i === index ? event.target.value : old,
                        ),
                      )
                    }
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      setArgv((values) => values.filter((_, i) => i !== index))
                    }
                  >
                    Remove argument
                  </button>
                </label>
              ))}
            </div>
            <button
              type="button"
              disabled={busy || argv.length >= 64}
              onClick={() => setArgv((values) => [...values, ""])}
            >
              Add argument
            </button>
            {!context?.posixConfirmed && (
              <label className="check">
                <input
                  type="checkbox"
                  checked={posix}
                  disabled={busy}
                  onChange={(event) => setPosix(event.target.checked)}
                />
                I have confirmed that this account's login shell supports POSIX command syntax.
              </label>
            )}
          </>
        )}
        {error && (
          <ErrorPanel
            error={error}
            phase={null}
            target={context?.path ?? null}
          />
        )}
        <button type="submit" disabled={busy || !context || !posix}>
          {busy
            ? "Processing…"
            : preview
              ? "Confirm and run"
              : "Preview server and arguments"}
        </button>
        {preview && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (token.current)
                void window.sshOS.execution
                  .releasePreview(token.current)
                  .catch(() => {});
              token.current = null;
              setPreview(null);
            }}
          >
            Edit input
          </button>
        )}
        <button type="button" disabled={busy} onClick={close}>
          Cancel
        </button>
      </form>
    </dialog>
  );
}
