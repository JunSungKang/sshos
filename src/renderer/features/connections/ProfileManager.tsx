import { createPortal } from "react-dom";
import { useEffect, useRef, useState } from "react";
import { errorCodeOf } from "../../../shared/errors";
import { ErrorPanel } from "../../ErrorPanel";
import {
  profileViewSchema,
  type ProfileDraft,
  type ProfileView,
} from "../../../shared/models";
import type { SessionView } from "../../../shared/session-contracts";
import { ProfileEditor } from "./ProfileEditor";
import { ProfileCard } from "./ProfileCard";
import { hasLiveConnection } from "./connection-status";
import "./connections.css";

const profileTarget = (profile: ProfileView) =>
  `${profile.name} | ${profile.username}@${profile.host}:${profile.port}`;

export function ProfileManager({
  disabled,
  selectServer,
  sessions,
  connect,
  visible,
}: {
  disabled: boolean;
  selectServer(id: string): void;
  sessions: SessionView[];
  connect(input: { profile: ProfileView; onError(error: unknown): void }): void;
  visible: boolean;
}) {
  const [profiles, setProfiles] = useState<ProfileView[]>([]);
  const [editor, setEditor] = useState<{ profile: ProfileView | null } | null>(
    null,
  );
  const [error, setError] = useState("");
  const [errorTarget, setErrorTarget] = useState<string | null>(null);
  const report = (value: unknown, target: string | null) => {
    setError(errorCodeOf(value));
    setErrorTarget(target);
  };
  const [busy, setBusy] = useState(false);
  const profileRead = useRef(0);
  const refresh = async () => {
    const request = ++profileRead.current;
    const rows = (await window.sshOS.profile.list()).map((row) =>
      profileViewSchema.parse(row),
    );
    if (request === profileRead.current) setProfiles(rows);
  };
  useEffect(() => {
    if (!disabled && visible)
      void refresh().catch((e) => report(e, "Saved connection profiles"));
  }, [disabled, visible]);
  const save = async (draft: ProfileDraft) => {
    setBusy(true);
    setError("");
    try {
      if (editor?.profile)
        await window.sshOS.profile.update(editor.profile.id, draft);
      else await window.sshOS.profile.create(draft);
      // The write ACK is final. A list-read failure must not keep a successful
      // create dialog open and encourage duplicate submission.
      await refresh().catch((e) => report(e, "Saved connection profiles"));
    } finally {
      setBusy(false);
    }
  };
  const disconnect = (profile: ProfileView) => {
    setBusy(true);
    setError("");
    void window.sshOS.session
      .disconnect(profile.id)
      .catch((e) => report(e, profileTarget(profile)))
      .finally(() => setBusy(false));
  };
  const remove = (profile: ProfileView) => {
    if (
      !window.confirm(
        `Delete the local profile for ${profile.name}? Remote files will be preserved.`,
      )
    )
      return;
    setBusy(true);
    setError("");
    void window.sshOS.profile
      .delete(profile.id)
      .then(refresh)
      .catch((e) => report(e, profileTarget(profile)))
      .finally(() => setBusy(false));
  };
  const host = document.getElementById("root") ?? document.body;
  return (
    <section className="connection-library" aria-label="Connection manager">
      <div className="connection-library-heading">
        <div>
          <span className="connection-eyebrow">CONNECT</span>
          <h2>
            My servers{" "}
            <span>
              {profiles.length}
              <small> / 10</small>
            </span>
          </h2>
          <p>Connect to a saved server or open its workspace.</p>
        </div>
        <div className="connection-library-actions">
          <button
            disabled={disabled || busy}
            onClick={() => {
              setError("");
              void refresh().catch((e) => report(e, "Saved connection profiles"));
            }}
          >
            Refresh list
          </button>
          <button
            className="primary"
            disabled={disabled || busy || profiles.length >= 10}
            onClick={() => {
              setError("");
              setEditor({ profile: null });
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
            disabled={disabled || busy}
            onClick={() => setEditor({ profile: null })}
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
              disabled={disabled || busy}
              connect={() => {
                setError("");
                connect({ profile, onError: (e) => report(e, profileTarget(profile)) });
              }}
              disconnect={() => disconnect(profile)}
              open={() => selectServer(profile.id)}
              edit={() => {
                setError("");
                setEditor({ profile });
              }}
              remove={() => remove(profile)}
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
      {editor &&
        createPortal(
          <ProfileEditor
            profile={editor.profile}
            disabled={disabled}
            identityLocked={Boolean(
              editor.profile &&
                sessions.some(
                  (row) =>
                    row.serverId === editor.profile!.id &&
                    hasLiveConnection(row.status),
                ),
            )}
            save={save}
            close={() => setEditor(null)}
          />,
          host,
        )}
    </section>
  );
}
