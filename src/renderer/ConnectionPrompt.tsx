import { useState, type FormEvent, type KeyboardEvent } from "react";
import { useModalDialog } from "./use-modal-dialog";
import type { ProfileView } from "../shared/models";
import type {
  HostChallenge,
  SessionCredentials,
} from "../shared/session-contracts";

// A held key can follow focus from the power button into a modal. Require
// a new press before submitting credentials or accepting a fingerprint.
function preventHeldActivation(event: KeyboardEvent<HTMLDialogElement>) {
  if (!event.repeat) return;
  if (event.key === "Enter" ||
      (event.key === " " && event.target instanceof HTMLButtonElement))
    event.preventDefault();
}

export function ConnectionPrompt({
  profile,
  close,
  submit,
}: {
  profile: ProfileView;
  close(): void;
  submit(input: SessionCredentials): void;
}) {
  const [value, setValue] = useState("");
  const [save, setSave] = useState(false);
  const [saved, setSaved] = useState(profile.hasSavedSecret);
  const box = useModalDialog();
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const input: SessionCredentials = { saveSecret: save };
    if (!saved) {
      if (profile.authentication === "password") input.password = value;
      else if (value) input.passphrase = value;
    }
    setValue("");
    close();
    submit(input);
  };
  return (
    <dialog
      ref={box}
      className="connection-dialog"
      onKeyDownCapture={preventHeldActivation}
      onCancel={(event) => {
        event.preventDefault();
        setValue("");
        close();
      }}
    >
      <form
        onSubmit={onSubmit}
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            (event.nativeEvent.isComposing || event.keyCode === 229)
          )
            event.preventDefault();
        }}
      >
        <h2>Connect to {profile.name}</h2>
        <p>
          {profile.username}@{profile.host}:{profile.port}
        </p>
        {profile.hasSavedSecret && (
          <label className="check">
            <input
              type="checkbox"
              checked={saved}
              onChange={(e) => setSaved(e.target.checked)}
            />
            Use saved credentials
          </label>
        )}
        {!saved && (
          <label>
            {profile.authentication === "password"
              ? "Password"
              : "Private key passphrase (if set)"}
            <input
              autoFocus
              type="password"
              autoComplete="off"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </label>
        )}
        <label className="check">
          <input
            type="checkbox"
            checked={save}
            onChange={(e) => setSave(e.target.checked)}
          />
          Store credentials using OS encryption
        </label>
        <p className="help">
          For a new server, sshOS verifies its fingerprint before authenticating over a new connection.
        </p>
        <button type="submit" className="primary">
          Connect
        </button>
        <button
          type="button"
          onClick={() => {
            setValue("");
            close();
          }}
        >
          Cancel
        </button>
      </form>
    </dialog>
  );
}

export function HostTrustPrompt({
  challenge,
  approve,
  reject,
  busy,
}: {
  challenge: HostChallenge;
  approve(): void;
  reject(): void;
  busy: boolean;
}) {
  const box = useModalDialog();
  return (
    <dialog
      ref={box}
      className="connection-dialog"
      onKeyDownCapture={preventHeldActivation}
      onCancel={(event) => {
        event.preventDefault();
        reject();
      }}
    >
      <h2>Verify server fingerprint</h2>
      <p>{challenge.endpoint}</p>
      <code>{challenge.fingerprint}</code>
      <p>
        Compare this fingerprint with one from a trusted source. Your credentials are sent only after you approve it.
      </p>
      <button disabled={busy} className="primary" onClick={approve}>
        Confirm fingerprint and connect
      </button>
      <button disabled={busy} onClick={reject}>
        Cancel
      </button>
    </dialog>
  );
}
