import { useModalDialog } from "../../use-modal-dialog";
import { useEffect, useState } from "react";
import type { FileProperties } from "../../../shared/files";
import { errorCodeOf } from "../../../shared/errors";
import { ErrorPanel } from "../../ErrorPanel";
export function FilePropertiesDialog({
  token,
  close,
}: {
  token: string;
  close(): void;
}) {
  const dialog = useModalDialog();
  const [data, setData] = useState<FileProperties | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    void window.sshOS.file.properties(token).then(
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
  }, [token]);
  return (
    <dialog
      ref={dialog}
      className="connection-dialog file-properties"
      aria-label="Properties"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <h2>Properties</h2>
      {error && <ErrorPanel error={error} phase={null} target={null} />}
      <dl>
        {data
          ? Object.entries({
              Path: data.path,
              Kind: data.type,
              Size: `${data.size.toLocaleString("en-US")} bytes${data.type === "directory" ? " · Directory entry size" : ""}`,
              "Modified": new Date(data.mtime * 1000).toLocaleString("en-US"),
              Permissions: data.mode.toString(8).padStart(4, "0"),
              "Owner UID": data.uid,
              "Group GID": data.gid,
              Inode: data.inode,
              Device: data.device,
              "Hard links": data.links,
              "Last read": new Date(data.listedAt).toLocaleString("en-US"),
            }).map(([name, value]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{value}</dd>
              </div>
            ))
          : !error && <p>Loading properties.</p>}
      </dl>
      <button onClick={close}>Close</button>
    </dialog>
  );
}
