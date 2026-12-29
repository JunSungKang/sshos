import { useState } from "react";
import { errorCodeOf, userMessage } from "../../../shared/errors";
import { ErrorPanel } from "../../ErrorPanel";
import type { ProfileDraft, ProfileView } from "../../../shared/models";
import type { SessionView } from "../../../shared/session-contracts";
import { ProfileEditor } from "./ProfileEditor";
import { ProfileCard } from "./ProfileCard";
import { hasLiveConnection } from "./connection-status";
import "./connections.css";

const profileTarget = (profile: ProfileView) =>
  `${profile.name} | ${profile.username}@${profile.host}:${profile.port}`;

export function useServerLibrary(
  profiles: ProfileView[],
  sessions: SessionView[],
  refresh: () => Promise<SessionView[]>,
  unavailable: boolean,
  notify: (message: string) => void,
) {
  const [editor, setEditor] = useState<{ profile: ProfileView | null; copy?: ProfileView }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [errorTarget, setErrorTarget] = useState<string | null>(null);
  const report = (value: unknown, target: string | null) => {
    setError(errorCodeOf(value));
    setErrorTarget(target);
    notify(userMessage(errorCodeOf(value)));
  };
  const disabled = unavailable || busy;
  const save = async (draft: ProfileDraft) => {
    setBusy(true);
    setError("");
    try {
      if (editor?.profile) await window.sshOS.profile.update(editor.profile.id, draft);
      else await window.sshOS.profile.create(draft);
      // A successful write must never be retried on a failed refresh.
      await refresh().catch((e) => report(e, "Saved connection profiles"));
    } finally {
      setBusy(false);
    }
  };
  const change = async (profile: ProfileView, run: () => Promise<void>) => {
    if (disabled) return;
    setBusy(true);
    setError("");
    try {
      await run();
      await refresh();
    } catch (e) {
      report(e, profileTarget(profile));
    } finally {
      setBusy(false);
    }
  };
  const remove = (profile: ProfileView) => {
    if (window.confirm(`Delete the local profile for ${profile.name}? Remote files will be preserved.`))
      void change(profile, () => window.sshOS.profile.delete(profile.id));
  };
  const dialog = editor && (
    <ProfileEditor
      profile={editor.profile}
      {...(editor.copy ? { copy: editor.copy } : {})}
      disabled={unavailable}
      identityLocked={sessions.some((s) =>
        s.serverId === editor.profile?.id && hasLiveConnection(s.status))}
      save={save}
      close={() => setEditor(undefined)}
    />
  );
  return {
    profiles, sessions, refresh, disabled, dialog, error, errorTarget, report, setError, remove,
    add: () => setEditor({ profile: null }),
    edit: (profile: ProfileView) => setEditor({ profile }),
    duplicate: (copy: ProfileView) => setEditor({ profile: null, copy }),
    setHidden: (profile: ProfileView, hidden: boolean) =>
      void change(profile, () => window.sshOS.profile.setHidden(profile.id, hidden)),
    disconnect: (profile: ProfileView) =>
      void change(profile, () => window.sshOS.session.disconnect(profile.id)),
  };
}

export type ServerLibrary = ReturnType<typeof useServerLibrary>;

export function ProfileManager({ library, selectServer, connect }: {
  library: ServerLibrary;
  selectServer(id: string): void;
  connect(input: { profile: ProfileView; onError(error: unknown): void }): void;
}) {
  const { profiles, sessions, disabled, error, errorTarget, setError, refresh,
    report, disconnect, remove } = library;
  return (
    <section className="connection-library" aria-label="Server manager">
      <div className="connection-library-heading">
        <div>
          <h2>
            Servers{" "}
            <span>
              {profiles.length}
              <small> / 10</small>
            </span>
          </h2>
          <p>Manage saved servers and sidebar shortcuts.</p>
        </div>
        <div className="connection-library-actions">
          <button
            disabled={disabled}
            onClick={() => {
              setError("");
              void refresh().catch((e) => report(e, "Saved connection profiles"));
            }}
          >
            Refresh list
          </button>
          <button
            className="primary"
            disabled={disabled || profiles.length >= 10}
            onClick={() => {
              setError("");
              library.add();
            }}
          >
            <span aria-hidden="true">＋</span> Add server
          </button>
        </div>
      </div>
      {error && <ErrorPanel error={error} phase={null} target={errorTarget} />}
      {profiles.length === 0 ? (
        <div className="connection-library-empty">
          <span aria-hidden="true">＋</span>
          <h3>Add your first server</h3>
          <p>
            Connection details are stored on this device.
            <br />
            Enter your password or key passphrase when you connect.
          </p>
          <button
            className="primary"
            disabled={disabled}
            onClick={() => library.add()}
          >
            Add first server
          </button>
        </div>
      ) : (
        <div className="profile-card-grid">
          {profiles.map((profile) => (
            <ProfileCard
              key={profile.id}
              profile={profile}
              session={sessions.find((row) => row.serverId === profile.id)}
              disabled={disabled}
              connect={() => {
                setError("");
                connect({ profile, onError: (e) => report(e, profileTarget(profile)) });
              }}
              disconnect={() => disconnect(profile)}
              open={() => selectServer(profile.id)}
              edit={() => {
                setError("");
                library.edit(profile);
              }}
              remove={() => remove(profile)}
              restore={() => library.setHidden(profile, false)}
              confirmOS={() => {
                const session = sessions.find(
                  (row) => row.serverId === profile.id,
                );
                if (session)
                  void window.sshOS.session
                    .confirmOS(profile.id, session.generation)
                    .catch((e) => report(e, profileTarget(profile)));
              }}
            />
          ))}
        </div>
      )}
    </section>
  );
}
