import { usePreferences } from "./preferences";
import { ThemeSettings } from "./ThemeSettings";
import { errorCodeOf } from "../../../shared/errors";
import { ErrorPanel } from "../../ErrorPanel";
import { LicenseDialog } from "./LicenseDialog";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DiagnosticPreview } from "../../../shared/diagnostics";
import type { SettingsView } from "../../../shared/settings";

function DesktopScaleControl({ value, disabled, save }: {
  value: number;
  disabled: boolean;
  save(value: number): Promise<void>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const saveLatest = useRef(save);
  saveLatest.current = save;
  const pending = useRef<number | null>(null);
  const writing = useRef(false);
  const [draft, setDraft] = useState<number | null>(null);
  useEffect(() => {
    const slider = input.current;
    if (!slider) return;
    // A native range change commits on release (or a keyboard step).
    // Pointer input updates the displayed percentage without writing on every move.
    const commit = async () => {
      pending.current = slider.valueAsNumber;
      if (writing.current) return;
      writing.current = true;
      try {
        while (pending.current !== null) {
          const next = pending.current;
          pending.current = null;
          await saveLatest.current(next);
        }
      } finally {
        writing.current = false;
        setDraft(null);
      }
    };
    slider.addEventListener("change", commit);
    return () => slider.removeEventListener("change", commit);
  }, []);
  const shown = draft ?? value;
  return (
    <label className="desktop-scale-setting">
      <span>Desktop display scale <output>{shown}%</output></span>
      <span className="desktop-scale-range">
        <small aria-hidden="true">70%</small>
        <input ref={input} aria-label="Desktop display scale" aria-valuetext={`${shown}%`}
          type="range" min={70} max={150} step={5} disabled={disabled} value={shown}
          onChange={(event) => setDraft(event.currentTarget.valueAsNumber)} />
        <small aria-hidden="true">150%</small>
      </span>
    </label>
  );
}

export function SettingsPane({
  version,
  visible = true,
}: {
  version: string;
  visible?: boolean;
}) {
  const preferences = usePreferences();
  const [licensesOpen, setLicensesOpen] = useState(false);
  const [preview, setPreview] = useState<DiagnosticPreview | null>(null),
    [diagnosticNotice, setDiagnosticNotice] = useState("");
  const diagnosticDialog = useRef<HTMLDialogElement>(null),
    previewRef = useRef<DiagnosticPreview | null>(null);
  previewRef.current = preview;
  useEffect(() => {
    if (preview) diagnosticDialog.current?.showModal();
  }, [preview]);
  useEffect(
    () => () => {
      if (previewRef.current)
        void window.sshOS.settings
          .releaseDiagnostics(previewRef.current.token)
          .catch(() => {});
    },
    [],
  );
  const closePreview = () => {
    if (preview)
      void window.sshOS.settings
        .releaseDiagnostics(preview.token)
        .catch(() => {});
    setPreview(null);
  };
  const [data, setData] = useState<SettingsView | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const read = () => window.sshOS.settings.get().then(setData);
  useEffect(() => {
    setData(preferences);
  }, [preferences]);
  useEffect(() => {
    if (!visible) return;
    let alive = true;
    void window.sshOS.settings.get().then(
      (value) => {
        if (alive) setData(value);
      },
      (failure) => {
        if (alive) setError(errorCodeOf(failure));
      },
    );
    return () => {
      alive = false;
    };
  }, [visible]);
  // Restore only after React re-enables controls. A frame callback can run
  // before the commit, leaving keyboard focus on the document body.
  const returnFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (busy) return;
    const control = returnFocus.current;
    returnFocus.current = null;
    if (visible && document.activeElement === document.body && control?.isConnected)
      control.focus({ preventScroll: true });
  }, [busy, visible]);
  const change = async (action: () => Promise<void>) => {
    if (busy) return;
    const control = document.activeElement;
    if (control instanceof HTMLElement && control.closest(".settings-pane"))
      returnFocus.current = control;
    setBusy(true);
    setError("");
    try {
      await action();
      await read();
    } catch (failure) {
      setError(errorCodeOf(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="app-content settings-pane">
      <div className="settings-intro">
        <div>
          <h2>sshOS</h2>
          <p>Version {version} · Project license AGPL-3.0-only</p>
        </div>
        <button onClick={() => setLicensesOpen(true)}>Open source licenses</button>
      </div>
      {licensesOpen && <LicenseDialog close={() => setLicensesOpen(false)} />}
      {error && <ErrorPanel error={error} phase={null} target={"Local settings"} />}
      <ThemeSettings
        value={preferences?.theme ?? "chocolate"}
        disabled={busy || !preferences}
        change={change}
      />
      <section className="settings-section">
        <div className="settings-section-heading">
          <h3>Display and files</h3>
          <p>Choose how files appear in the explorer.</p>
        </div>
        <DesktopScaleControl
          value={preferences?.desktopScale ?? 90}
          disabled={busy || !preferences}
          save={async (value) => {
            try {
              setError("");
              await window.sshOS.settings.setDesktopScale(value);
            } catch (failure) {
              setError(errorCodeOf(failure));
            }
          }}
        />
        <label className="settings-toggle">
          <input
            type="checkbox"
            checked={preferences?.showHiddenFiles ?? false}
            disabled={busy || !preferences}
            onChange={(event) => {
              const checked = event.target.checked;
              void change(() => window.sshOS.settings.setHidden(checked));
            }}
          />
          <span>
            <strong>Show hidden files</strong>
            <small>
              Applies to Desktop and all explorer windows and persists after restart.
            </small>
          </span>
        </label>
      </section>
      <section className="settings-section">
        <div className="settings-section-heading">
          <h3>Saved host fingerprints</h3>
          <p>
            Removing a fingerprint closes all connections and queued tasks for that endpoint. Verify the fingerprint again on the next connection.
          </p>
        </div>
        {data?.hostTrust.length === 0 && <p>No saved fingerprints</p>}
        {data?.hostTrust.map((row) => (
          <article key={row.endpoint} className="settings-record">
            <div>
              <strong>{row.endpoint}</strong>
              <code>{row.fingerprint}</code>
              <p>
                {row.trusted ? "Approved by user" : "Recovered copy · Approval required"} ·{" "}
                {row.approvedAt}
              </p>
            </div>
            <button
              disabled={busy}
              onClick={() => {
                void change(() =>
                  window.sshOS.settings.removeTrust(row.endpoint),
                );
              }}
            >
              Disconnect and remove fingerprint
            </button>
          </article>
        ))}
      </section>
      <section className="settings-section">
        <div className="settings-section-heading">
          <h3>Saved credentials</h3>
          <p>
            Passwords and key passphrases are hidden. Removal closes this profile's tasks and connections before deleting the encrypted local credentials.
          </p>
        </div>
        {data?.savedSecrets.length === 0 && <p>No saved credentials</p>}
        {data?.savedSecrets.map((row) => (
          <article key={row.profileId} className="settings-record">
            <div>
              <strong>{row.name}</strong>
              <p>
                {row.username}@{row.endpoint} ·{" "}
                {row.authentication === "password"
                  ? "Password"
                  : "Key passphrase"}
              </p>
            </div>
            <button
              disabled={busy}
              onClick={() => {
                void change(() =>
                  window.sshOS.settings.removeSecret(row.profileId),
                );
              }}
            >
              Disconnect and remove saved credentials
            </button>
          </article>
        ))}
      </section>
      <section className="settings-section">
        <div className="settings-section-heading">
          <h3>Diagnostics and privacy</h3>
          <p>
            Default logs contain error codes, task IDs, states, times, and versions. Task records containing server and path details are stored separately on this device. Diagnostics exclude server addresses, usernames, paths, credentials, file contents, commands, and terminal text.
          </p>
        </div>
        <button
          disabled={busy}
          onClick={() => {
            void change(async () => {
              setDiagnosticNotice("");
              setPreview(await window.sshOS.settings.previewDiagnostics());
            });
          }}
        >
          Preview diagnostics
        </button>
        {diagnosticNotice && <p role="status">{diagnosticNotice}</p>}
        {preview && (
          <dialog
            ref={diagnosticDialog}
            className="diagnostics-dialog"
            onCancel={(event) => {
              event.preventDefault();
              closePreview();
            }}
          >
            <h3>Diagnostics to export</h3>
            <p>
              Only the JSON below will be saved. Existing files are preserved. The preview expires after 60 seconds.
            </p>
            <pre tabIndex={0}>{preview.json}</pre>
            <div className="dialog-actions">
              <button
                disabled={busy}
                onClick={() => {
                  void change(async () => {
                    const result =
                      await window.sshOS.settings.exportRedactedDiagnostics(
                        preview.token,
                      );
                    setPreview(null);
                    setDiagnosticNotice(
                      result.saved
                        ? "Diagnostics saved."
                        : "Save canceled.",
                    );
                  });
                }}
              >
                Choose save location
              </button>
              <button disabled={busy} onClick={closePreview}>
                Close
              </button>
            </div>
          </dialog>
        )}
      </section>
      <section className="settings-section">
        <div className="settings-section-heading">
          <h3>Credential storage</h3>
          <p>
            Choose whether to save credentials each time you connect. Saving is off by default.
          </p>
        </div>
      </section>
    </section>
  );
}
