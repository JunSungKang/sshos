/** Fixed messages from development specification13; no remote text interpolation. */
export const errorMessages = {
  ARCHIVE_UNAVAILABLE: "Required Python 3 standard library modules are unavailable on the server.",
  ARCHIVE_INVALID: "The archive is damaged or contains unsupported entries.",
  ARCHIVE_LIMIT: "The archive exceeded a size, entry count, or processing time limit.",
  COMMAND_UNAVAILABLE: "Could not run a required SSH command on the server.",
  COMMAND_FAILED: "The remote file operation failed.",
  COMMAND_OUTPUT_INVALID: "The server returned invalid file metadata.",
  INPUT_INVALID: "Invalid input format.",
  HOST_TRUST_REQUIRED: "First connection to this server. Verify its host fingerprint.",
  HOST_KEY_CHANGED: "The server key differs from the saved key. Connection stopped.",
  CONNECT_TIMEOUT: "The SSH connection timed out.",
  CONNECTION_LOST: "The SSH connection was lost.",
  AUTH_FAILED: "The server rejected authentication.",
  KEY_INVALID: "Unsupported private key format or authentication method.",
  AUTH_UNSUPPORTED: "Unsupported private key format or authentication method.",
  SECRET_UNAVAILABLE: "Saved credentials are unavailable.",
  SFTP_UNAVAILABLE: "File transfer is unavailable on this connection.",
  OS_UNSUPPORTED: "The detected server OS is unsupported.",
  OS_UNKNOWN: "Could not identify the server OS.",
  PATH_UNSUPPORTED: "Unsupported name or file type.",
  ACCESS_POLICY_UNSUPPORTED: "Could not verify file permissions safely. The operation stopped.",
  PERMISSION_DENIED: "Permission denied for this operation at the selected path.",
  NAME_CONFLICT: "An item with this name already exists.",
  NOREPLACE_UNSUPPORTED:
    "The server could not guarantee a rename without overwriting. No rename was performed.",
  HARDLINK_UNSUPPORTED:
    "This location does not support finalizing a file without replacing existing files.",
  SOURCE_CHANGED: "The source file changed after selection.",
  VERIFY_READ_DENIED: "Permission denied when reading back uploaded content.",
  VERIFY_MISMATCH: "The transferred content does not match the destination.",
  LOCAL_DISK_FULL: "Insufficient local disk space.",
  LOCAL_QUOTA_EXCEEDED: "Local account disk quota reached.",
  LOCAL_SPACE_UNKNOWN: "Could not determine available space on the local staging volume.",
  REMOTE_DISK_FULL: "Insufficient space on the destination server.",
  REMOTE_QUOTA_EXCEEDED: "Destination account disk quota reached.",
  REMOTE_WRITE_FAILED: "The destination server could not finish writing.",
  IO_TIMEOUT: "The operation timed out waiting for a response.",
  CANCEL_TOO_LATE: "The final file is being created. Cancellation is unavailable.",
  STORAGE_FAILED:
    "Could not save the local record. New changes are blocked.",
  RESULT_UNKNOWN:
    "Outcome unknown. The request will not be repeated automatically.",
  PARTIAL_RENAME:
    "The new name was created, but removal of the old name is unconfirmed.",
  INTERNAL_ERROR: "An internal error stopped the operation.",
  ATOMIC_RENAME_UNSUPPORTED:
    "This server does not support safely replacing the text file.",
  TEXT_IDENTITY_UNAVAILABLE: "Could not verify the source file. Opened in read-only mode.",
  TEXT_EDIT_UNSUPPORTED: "Files with mixed or CR-only line endings are read-only.",
  TEXT_UNSAVED:
    "Save or discard your edits before closing.",
  INPUT_LIMIT:
    "Input queue limit reached. Excess input was not sent.",
  CLIPBOARD_FAILED: "Could not complete the clipboard request.",
  DIRECTORY_SYNC_UNAVAILABLE:
    "Could not sync the storage folder to disk. Changes may be lost during a power failure.",
  ASSET_DENIED: "Local app resource request denied.",
  CLOSE_CONFIRM_REQUIRED: "Confirm before closing the window for a running task.",
  EXEC_CANCELLED_NOT_SENT: "Canceled before sending the remote execution request.",
  FILE_LIMIT: "The transfer is outside the supported scope.",
  IO_FAILED: "Could not confirm the file I/O response.",
  KEY_UNAVAILABLE: "The private key for this connection is unavailable.",
  RENDER_TIMEOUT: "File preview timed out.",
  RESTORE_FAILED: "Could not verify terminal display recovery.",
  SIGNING_DENIED: "SSH signing request denied.",
  STORAGE_EXISTS: "Local records already exist at this location.",
  STORAGE_FUTURE_SCHEMA:
    "These records were created by a newer version. Writes are disabled.",
  STORAGE_INVALID: "Could not verify the format or integrity of the local records.",
  STORAGE_UNAVAILABLE: "Local records are unavailable.",
  TASK_LIMIT: "The transfer queue exceeds its 100-item limit.",
  UNRESOLVED_LIMIT: "Review the 100 tasks with unconfirmed outcomes first.",
  EXEC_PERMISSION:
    "This file is not executable. You can explicitly select sh or bash.",
  WINDOW_LIMIT:
    "Window limit reached. Select or close a window in Open windows.",
  PROFILE_LIMIT: "You can save up to 10 servers.",
  PROFILE_BUSY: "Finish editing and close this profile’s connections and tasks first.",
  PROFILE_NOT_FOUND: "Server profile not found.",
  SESSION_LIMIT: "Connection or execution channel limit reached.",
  SESSION_BUSY: "A connection operation is already in progress for this server.",
  SESSION_UNAVAILABLE: "No server connection available.",
  ENGINE_STOPPED: "Connection engine stopped.",
  REQUEST_BUSY: "A previous request is still running. Try again shortly.",
  TOKEN_EXPIRED: "Request expired. Check the target and current status again.",
  VIEW_LIMIT: "File preview exceeded its size or read limit.",
  VIEW_FORMAT_UNSUPPORTED: "Unsupported preview format or damaged file.",
  PATH_CHANGED: "The path changed since it was read. Refresh and try again.",
  DISPLAY_LIMIT: "Terminal display memory limit reached. Select Start new display.",
  RESTORE_REQUIRED: "Restore the terminal display to enable input.",
  INPUT_RESULT_UNKNOWN:
    "Input delivery is unknown. Input will not be resent automatically.",
  EXEC_RESULT_UNKNOWN:
    "Execution outcome unknown. The program will not be run again automatically.",
  EXEC_REJECTED: "The server rejected the execution request.",
  PTY_UNAVAILABLE: "The server rejected the terminal request.",
  STOP_UNCONFIRMED: "Could not confirm remote process termination after the stop request.",
  REQUEST_CANCELLED: "Request canceled.",
  IPC_DENIED: "Request from this view denied.",
} as const;
export type ErrorCode = keyof typeof errorMessages;
export function errorCodeOf(value: unknown): ErrorCode {
  const raw =
    value instanceof Error
      ? value.message
      : typeof value === "string"
        ? value
        : "";
  const match = /(?:^|Error: )([A-Z_]{1,64})$/u.exec(raw),
    code = match?.[1];
  return code && Object.hasOwn(errorMessages, code)
    ? (code as ErrorCode)
    : "INTERNAL_ERROR";
}
export const userMessage = (value: unknown): string =>
  errorMessages[errorCodeOf(value)];
