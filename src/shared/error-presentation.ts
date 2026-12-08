import { errorCodeOf, errorMessages, type ErrorCode } from "./errors";
const actions: Partial<Record<ErrorCode, readonly string[]>> = {
  ARCHIVE_INVALID: ["Select a .tar.gz or .tgz archive containing ordinary files and folders."],
  ARCHIVE_LIMIT: ["Split the archive into smaller parts."],
  ARCHIVE_UNAVAILABLE: ["Check that /usr/bin/python3 and its gzip and tarfile modules are available on the server."],
  INPUT_LIMIT: [
    "Wait for queued input to finish. Rejected input is not resent automatically.",
  ],
  CLIPBOARD_FAILED: [
    "Use the system copy shortcut or select Paste again.",
  ],
  RESTORE_REQUIRED: ["Select Reconnect display and check whether input is enabled."],
  DISPLAY_LIMIT: [
    "Select Start new display to clear the display history and resume input and output.",
  ],
  INPUT_INVALID: ["Check the name, address, and arguments."],
  HOST_TRUST_REQUIRED: [
    "Verify the fingerprint in Connect, then approve or cancel.",
  ],
  HOST_KEY_CHANGED: ["Check the connection settings and saved fingerprint."],
  CONNECT_TIMEOUT: ["Check the address and port, then reconnect."],
  CONNECTION_LOST: ["Check the task outcome before reconnecting."],
  AUTH_FAILED: ["Update the account or authentication settings."],
  KEY_INVALID: ["Choose another key or check the supported formats."],
  AUTH_UNSUPPORTED: ["Choose another authentication method or a supported key."],
  SECRET_UNAVAILABLE: ["Enter your credentials again or turn off credential storage."],
  SFTP_UNAVAILABLE: ["Check the connection details."],
  OS_UNSUPPORTED: ["Check the detected OS in Connect."],
  OS_UNKNOWN: [
    "In Connect, confirm Ubuntu 24.04 for this session or continue in read-only mode.",
  ],
  PATH_UNSUPPORTED: ["Choose a different name or skip this item."],
  PERMISSION_DENIED: ["Check the destination path or cancel the request."],
  NAME_CONFLICT: ["Choose a different name, skip this item, or cancel."],
  LOCAL_DISK_FULL: ["Free local disk space, then select Recheck space."],
  LOCAL_SPACE_UNKNOWN: ["Check the local staging volume, then select Recheck space."],
  LOCAL_QUOTA_EXCEEDED: ["Check your local disk quota and try again."],
  REMOTE_DISK_FULL: ["Free space on the destination server and check again."],
  REMOTE_QUOTA_EXCEEDED: ["Check the destination account's disk quota."],
  REMOTE_WRITE_FAILED: ["Check destination folder permissions and available space."],
  HARDLINK_UNSUPPORTED: ["Choose another location."],
  TEXT_IDENTITY_UNAVAILABLE: ["Select Reload, then Edit."],
  SOURCE_CHANGED: ["Select the source again."],
  VERIFY_READ_DENIED: ["Check the outcome and temporary path in Task details."],
  VERIFY_MISMATCH: ["Check the task outcome."],
  IO_TIMEOUT: ["Check the last confirmed step in Task details."],
  CANCEL_TOO_LATE: ["Wait for the final file creation result."],
  STORAGE_FAILED: ["Check the save location and select Recheck storage."],
  RESULT_UNKNOWN: [
    "Inspect the actual location in Task details, then select Acknowledge and close record.",
  ],
  PARTIAL_RENAME: ["Check both the original and new paths in Task details."],
  INPUT_RESULT_UNKNOWN: [
    "Check the terminal and remote state before entering more input. Input will not be resent.",
  ],
  EXEC_RESULT_UNKNOWN: [
    "Check the recorded execution status in Tasks. The program will not be run again automatically.",
  ],
  EXEC_PERMISSION: ["Select sh or bash explicitly, or cancel."],
  STOP_UNCONFIRMED: ["Check the program output and Task details for exit information."],
};
const downloadMessages: Partial<Record<ErrorCode, string>> = {
  SOURCE_CHANGED: "The remote source changed before the download finished.",
  VERIFY_MISMATCH: "The downloaded content does not match the verified local temporary file.",
  NAME_CONFLICT: "An item with this name already exists at the local destination.",
};
export type ErrorPresentation = {
  code: ErrorCode;
  userMessage: string;
  confirmedPhase: string | null;
  affectedTarget: string | null;
  actions: readonly string[];
  technicalDetails: { code: ErrorCode; rawDebugIncluded: false };
};
export function presentError(
  value: unknown,
  context: {
    confirmedPhase?: string | null;
    affectedTarget?: string | null;
    outcome?: "unknown" | "partial_rename";
    download?: boolean;
  } = {},
): ErrorPresentation {
  const code =
    context.outcome === "unknown"
      ? "RESULT_UNKNOWN"
      : context.outcome === "partial_rename"
        ? "PARTIAL_RENAME"
        : errorCodeOf(value);
  return {
    code,
    userMessage:
      (context.download ? downloadMessages[code] : undefined) ??
      errorMessages[code],
    confirmedPhase: context.confirmedPhase ?? null,
    affectedTarget: context.affectedTarget ?? null,
    actions: actions[code] ?? ["Check the error code and task status."],
    technicalDetails: { code, rawDebugIncluded: false },
  };
}
