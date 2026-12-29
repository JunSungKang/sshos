import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ProfileDraft, ProfileView } from "../../../shared/models";
import { errorCodeOf } from "../../../shared/errors";
import { ErrorPanel } from "../../ErrorPanel";
import { ServerGlyph } from "./ServerGlyph";

export function ProfileEditor({
  profile,
  identityLocked,
  copy,
  disabled,
  save,
  close,
}: {
  profile: ProfileView | null;
  identityLocked: boolean;
  copy?: ProfileView;
  disabled: boolean;
  save(draft: ProfileDraft): Promise<void>;
  close(): void;
}) {
  const [draft, setDraft] = useState<ProfileDraft>(() => ({
    name: copy ? Array.from(copy.name).slice(0, 57).join("") + " (copy)" : profile?.name ?? "",
    host: (profile ?? copy)?.host ?? "",
    port: (profile ?? copy)?.port ?? 22,
    username: (profile ?? copy)?.username ?? "",
    authentication: (profile ?? copy)?.authentication ?? "password",
  }));
  const [keyName, setKeyName] = useState(profile?.keyFilename ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    const node = dialog.current!;
    const opener = document.activeElement;
    node.showModal();
    nameInput.current?.focus();
    return () => {
      alive.current = false;
      node.close();
      requestAnimationFrame(() => {
        if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
      });
    };
  }, []);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || disabled) return;
    setBusy(true);
    setError("");
    try {
      await save(draft);
      close();
    } catch (e) {
      if (alive.current) setError(errorCodeOf(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  return (
    <dialog
      ref={dialog}
      className="connection-dialog profile-editor"
      aria-label={profile ? "Edit connection settings" : "Add server"}
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="profile-editor-heading">
        <span className="profile-server-icon">
          <ServerGlyph />
        </span>
        <div>
          <h2>{profile ? "Edit connection settings" : "Add a server"}</h2>
          <p>{copy ? "Credentials are not copied. Select the private key again if required." : "Save the connection details to connect later."}</p>
        </div>
        <button
          type="button"
          aria-label="Close connection settings"
          disabled={busy}
          onClick={close}
        >
          ×
        </button>
      </div>
      <form
        onSubmit={(event) => {
          void submit(event);
        }}
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            (event.nativeEvent.isComposing || event.keyCode === 229)
          )
            event.preventDefault();
        }}
      >
        <fieldset disabled={disabled || busy}>
          <label>
            Server name
            <input
              ref={nameInput}
              required
              value={draft.name}
              placeholder="Example: Development server"
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          <fieldset disabled={identityLocked}>
            <label>
              Host
              <input
                required
                placeholder="Hostname or IP address"
                value={draft.host}
                onChange={(e) => setDraft({ ...draft, host: e.target.value })}
              />
            </label>
            <div className="field-row">
              <label>
                Port
                <input
                  required
                  type="number"
                  min="1"
                  max="65535"
                  value={draft.port}
                  onChange={(e) =>
                    setDraft({ ...draft, port: Number(e.target.value) })
                  }
                />
              </label>
              <label>
                Username
                <input
                  required
                  value={draft.username}
                  onChange={(e) =>
                    setDraft({ ...draft, username: e.target.value })
                  }
                />
              </label>
            </div>
            <label>
              Authentication method
              <select
                aria-label="Authentication method"
                value={draft.authentication}
                onChange={(e) => {
                  const { keyToken: _token, ...rest } = draft;
                  setDraft({
                    ...rest,
                    authentication:
                      e.target.value === "key" ? "key" : "password",
                  });
                  setKeyName("");
                }}
              >
                <option value="password">Password</option>
                <option value="key">SSH private key</option>
              </select>
            </label>
            {draft.authentication === "key" && (
              <div className="key-picker">
                <button
                  type="button"
                  onClick={() => {
                    void window.sshOS.profile
                      .pickKey()
                      .then((selected) => {
                        if (selected && alive.current) {
                          setDraft((current) =>
                            current.authentication === "key"
                              ? { ...current, keyToken: selected.token }
                              : current,
                          );
                          setKeyName(selected.filename);
                        }
                      })
                      .catch((e) => {
                        if (alive.current) setError(errorCodeOf(e));
                      });
                  }}
                >
                  Choose private key
                </button>
                <span>{keyName || "No file selected"}</span>
              </div>
            )}
          </fieldset>
          {identityLocked && (
            <p className="profile-editor-note">
              While connected, you can only change the server name.
            </p>
          )}
          <p className="help">
            Enter your password or key passphrase when connecting. Credentials are not saved by default.
          </p>
          {error && (
            <ErrorPanel
              error={error}
              phase={null}
              target={`${draft.name} | ${draft.username}@${draft.host}:${draft.port}`}
            />
          )}
          <div className="dialog-actions">
            <button type="button" onClick={close}>
              Cancel
            </button>
            <button className="primary" type="submit">
              {busy ? "Saving…" : profile ? "Save settings" : "Save server"}
            </button>
          </div>
        </fieldset>
      </form>
    </dialog>
  );
}
