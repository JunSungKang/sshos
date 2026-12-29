# User Guide

## Servers

The sidebar and the card grid show the same saved servers. Select the rack icon, **Servers** or the expand icon to open the grid. The counter shows connected servers divided by all saved servers, including hidden ones. Save up to ten profiles and connect to up to three at once. Use **+** beside Servers to register from any workspace.

### Save and manage servers

Open **Servers** to see saved servers as cards. Choose `Add server` to open the registration popup, enter a display name, host, port, username and authentication method, then save. Use a password or a supported private-key file; enter its passphrase when connecting if encrypted. Credential storage is off by default. The grid shows four compact cards per row, each about one third the previous height; scroll to reach additional rows. Name, connection state and account/endpoint stay visible. The pencil and trash icons edit/delete the profile. Choose `Details` to expand authentication, OS/SFTP information and Disconnect. When confirmation or error information needs attention, the same toggle reads `Confirm` or `Error`. Expanding details increases only that card's height. Up to ten profiles can be saved. `Refresh list` rereads local saved profiles and does not connect to a server.

Each card identifies its endpoint, account, authentication method and observed connection state. Choose Connect on a disconnected card; a connected card offers `Open` for its workspace and a separate Disconnect action inside its details. Edit opens the same popup with saved values. Cancel or Escape discards the popup draft without changing saved information. Save errors retain the draft; an in-progress save must finish before the popup closes. While connected, only the display name can be edited. Deleting a profile requires confirmation and never deletes remote files; live connections and unresolved work continue to restrict profile changes.

For a new endpoint, compare the displayed SHA-256 host fingerprint with a trusted source before approving. sshOS closes the observation socket before authentication, saves approved trust and reconnects to verify it. A changed host key blocks authentication. Review and remove old trust in Settings only after confirming why it changed; there is no ignore-key-change connection mode.

The initial supported server is Ubuntu 24.04. If the OS cannot be read, a session-specific confirmation is required before write/execute features. A detected unsupported OS stays read-only. SFTP-only and exec/PTY-only restrictions are reported independently.

### Find, hide and reconnect

Saving adds the server to the sidebar without starting a connection. Search by name, host, account or port. Clear the filter with Escape. A successful connection moves the server to the top. Disconnecting, switching workspaces, cancelling and failed logins do not reorder it. Servers without recorded successes follow in reverse registration order. On upgrade, existing profiles start visible without invented connection dates. Restart restores the order and visibility without reconnecting.

Right-click an entry or press Shift+F10 while it has focus. Use the arrow keys, Home or End to move between actions and Escape to close the menu. **Duplicate** opens a new registration form with the original endpoint, account and authentication method. Select the key file again if needed. Saved credentials and connection history stay with the original profile.

**Hide from sidebar** keeps a disconnected profile in the full grid. Active connections, unresolved work and open edits can block hiding or deletion. This includes drafts retained after disconnection. Copy out any unsaved changes before discarding them. Use **Tasks** to reopen available program output even after hiding or removing the profile. Choose **Show in sidebar** on a hidden card or successfully connect from the grid to restore it. **Delete server** asks for confirmation and removes the local profile. It does not delete remote files.

## Desktop and Files

The left sidebar contains sFTP, Settings and the searchable Servers list. Select a server to see its account and endpoint. The lower-left status shows the connection and its SSH response time in milliseconds. Click the thin full-height divider to hide or restore the sidebar. To switch between Desktop and Console, use the monitor and terminal icons at the right end of the bottom status bar. Hover over either icon or focus it with the keyboard to see its label immediately. Under **Servers**, use the round power button in Desktop or Console. Hover over it or focus it with the keyboard to see its action. A green light means connected, gray means disconnected, amber indicates a transition and red indicates a failed connection. The text beside the button also shows the connection state.

Choose **Disconnect** to end that server’s SSH connection. Its button stays in place so you can choose **Reconnect** without opening the full grid. Saved credentials are used directly. If credentials are missing or the last attempt failed, sshOS opens the sign-in dialog. Verify the fingerprint if prompted. Reconnecting starts a new SSH session. It does not restart terminals, programs or transfers, or power the server machine on or off. **Deselect server** clears the selection and keeps all connections, terminals and transfers active.

After authentication, Desktop opens the account home directory in list view. Switch to Icons to display tiles. A double-click or Enter opens the selected folder in place. Choose Open in New Window from a folder’s context menu to keep both locations available. If home lookup fails, the warning offers the SSH start directory as an explicit fallback. Use the task strip to restore file, viewer or output windows. Minimizing a window keeps its work active.

In Settings, use the Desktop display slider to choose a scale from 70% to 150% in steps of five percentage points. The default is 90%. The new scale applies when you return to the Desktop file workspace. The sidebar, Console and transfer controls retain their own sizing. Show hidden files defaults off. Turning it on reveals hidden entries in Desktop and all explorers after saving. Both preferences survive restart.

Use the tree, breadcrumbs or editable address to navigate. The back, forward and parent buttons operate within the current explorer window. The initial order is name ascending. In list view, click Name, Kind, Size or Modified to sort and click again to reverse the order. Folders stay above files in both directions. A dash in the Size column means recursive folder size has not been calculated.

Tab enters the file list once. Use the arrow keys, Home, End, Page Up or Page Down to move between items. Shift+F10 opens the selected item's menu. Esc closes the active menu or dialog first. Alt+Left and Alt+Right step through folder history.

Use Ctrl+F (Cmd+F on macOS) to filter the current list by name. Press Enter or Down to select a match, then Enter to open it. Esc in the filter clears it and returns focus to the list. Ctrl+L (Cmd+L on macOS) switches to the folder address.

Click empty space to clear selection. Drag across a clear area to select a group. Shift-click selects a range and Ctrl-click (Cmd-click on macOS) toggles individual entries. The action menu applies to the current selection. Choose Copy or Cut, open the destination on the same connected server, then choose Paste and confirm the displayed names. Copying to the same directory proposes a new name. Existing items in another folder stop the operation. Copy supports regular files and directories on the source filesystem. Copy checks Linux POSIX access and default ACLs on each affected object before copying its contents. It stops on an extended ACL, an unreadable access policy, or a filesystem outside ext-family, XFS, btrfs and tmpfs. Copies whose owner or group changes grant permissions only to the new owner. Copy preserves the sticky bit on directories and checks the resulting mode. A source directory with setgid or setuid is refused before its destination entry is created. Earlier entries in a directory copy can remain after a partial result. Moving uses a non-replacing rename within a filesystem. A partial batch reports how many items finished. Inspect the corresponding task and destination before retrying.

Double-click a regular file to open its viewer or choose how to open it. File activation never executes a program.

Desktop lists, properties and confirmed file/folder changes use SSH commands. Opening file contents, HTML resources, saving text and transferring files require SFTP separately. Unavailable SFTP does not disable command-backed browsing.

Right-click a regular `.tar.gz` or `.tgz` file in Desktop or a file window and choose **Extract archive…**. Review the suggested new folder name, preview the server and paths, then confirm. The folder is created beside the archive. If the name is taken, enter a different one. Extraction uses Python 3 on the connected server over SSH. The original archive stays in place. Supported archives contain ordinary files and directories. Links and special entries are refused. Limits are 256 MiB of compressed input, 512 MiB of file contents, 10,000 entries or output paths, and 45 seconds of server processing. Tasks reports completion or a possible partial result and identifies the destination to inspect after an interruption.

Use Refresh to see external changes. Viewers require an explicit reread; they do not watch the server. The last listing/content can remain visible read-only after disconnect, with its read time.

## Copy a file between servers

Connect to both servers from this PC. In Desktop, choose **Copy to another server** on a regular file, or drag it onto the bow or a connected destination server's workspace button. Choose the destination folder or enter its absolute path. Review both accounts, filenames and the space estimate, then confirm once. The app receives and verifies a temporary copy on this PC, uploads it and reads it back on the destination before publishing it under the final name. The servers do not need network access to each other.

The working volume on the PC must have the file size plus 10% available after applicable reservations. A 1 GB file needs 1.10 GB. The preview shows any local shortage. Remote capacity can be unavailable even on a working SFTP connection. Destination quota, permissions or filesystem support can still prevent publication. Existing names are preserved. The source stays on the original server.

The transfer shelf and Tasks show one copy and its current phase. If the source has been verified and only the upload failed before publication, use the available retry action in the same app session after reconnecting to the original destination. If publication is uncertain, inspect the destination. A confirmed copy that still has temporary files offers cleanup separately. When restarting after an interruption, use Tasks to inspect evidence and safely discard an owned local remnant. New attempts require user confirmation.

## Transfers and File Changes

Select upload files or a download folder using the native dialog, review the server/path/conflict preview and confirm. A conflicting destination offers another name, skip or cancel. The app never overwrites it.

The persistent shelf separates byte transfer from full content verification. Upload read-back adds download traffic and time. A completed byte bar does not mean finalization has finished. At most two transfers run globally and one per server; at most 100 wait. Closing the explorer does not stop an accepted transfer.

Download verifies the bytes written to the local temporary file after checking the remote file's reported size and modification time. A download started from an open viewer also checks the remote device and inode captured for that preview. Replacing the path with another file can therefore stop the download even if its size and timestamp match. A detected source change stops the download before it creates the final file. Other users can edit a file during the download, and edits that leave the reported attributes unchanged may go undetected. For a point-in-time copy, select an immutable copy or snapshot provided by the server. The task details distinguish observed source changes, temporary file verification failures and local name conflicts.

Right-click an operable file or folder for Open, Delete, Rename and Properties. Rename stays within the same parent and never replaces an existing destination. Delete permanently removes the item and all descendants after confirmation; there is no trash or undo. It uses one server recursive command, not client-side per-entry deletion. A failed deletion may be partial; a disconnect can leave the result unknown. Basic properties refresh the selected item and show numeric owner/group IDs, permissions, size and times. Folder size is the directory entry size, not recursive disk usage. Server-to-server copy accepts a single regular file and leaves the original in place. Folder transfers and permission changes are outside its scope.

Rename is supported only on verified ext-family, btrfs, tmpfs or XFS mounts with Linux 6.8 or later and unfiltered SSH command processes (`Seccomp: 0`). NFS, FUSE, overlay, filtered containers and unverified environments are refused before renaming, with an explicit error. This restriction does not disable browsing, viewing or transfers. Avoid concurrent parent-directory replacement/remounts; the app does not provide a server-side filesystem sandbox.

## Run a Program or Terminal

Choose the explicit Run action on a regular file. Confirm server, account, absolute source path, working directory, direct/sh/bash mode and separate arguments. Opening a `.sh` as text does not execute it. The server must already have the selected executable/interpreter and a compatible account environment.

The output window displays bounded stdout/stderr and observed exit information. Exit code 0 is an observed process result, not proof that a business task or file change succeeded. A GUI program's graphical window is not forwarded. Programs needing interactive input belong in a separate PTY terminal.

Choose Console for the central terminal workspace. Mode changes keep existing terminal sessions and transfers. Use the Console tabs to select an existing terminal, New Terminal to explicitly open another within channel limits, and the selected tab’s × icon for the confirmation flow. Explorer navigation never injects commands into the shell.

The terminal runs the remote account's existing login shell and can run installed tools such as `vi`. Multiline or large paste requires confirmation for the fixed target. Closing a terminal channel or requesting TERM does not prove every remote child/daemon stopped.

## Delays and Unknown Outcomes

The bottom-left response value measures completion of a short `/bin/true` command over the active SSH connection, including server processing. It is not ICMP ping, pure RTT or a server health score. A delayed/unavailable measurement does not by itself cancel file or terminal work.

After a timeout/disconnect, inspect Tasks for the last confirmed phase. `result_unknown` means the app cannot prove the outcome. Opening a location reads current state; it does not retroactively prove the original operation succeeded. Acknowledge/close a record only after reviewing it. Nothing automatically reconnects, reruns a command or resumes a transfer.

## Settings and Exit

Open Settings and use the `Theme` selector under `Themes and colors`. The default is dark chocolate. The following presets are available:

| Preset | Appearance |
| --- | --- |
| Dark chocolate · Default | Chocolate, warm gold and layered arches |
| Atom | Graphite grid and blue atomic orbits |
| Ubuntu | Aubergine and folded orange polygons |
| CentOS | Purple/lime diamond mosaic |
| Kali Linux | Navy dotted grid and blue circuit traces |
| Windows 11 | Soft blue folded ribbons |
| Windows 98 | Pixel steps, gray bevels and navy title bars |
| Windows XP | Original rolling hills, blue title bars and green actions |
| Ghost | Lavender mist, moon and translucent arches |
| City | Teal skyline and illuminated window pattern |
| Countryside | Linen, curved fields and a small farmhouse |
| Fantasy | Original rune circles, floating crystal and distant citadel |
| StarCraft | Original industrial panels and a green radar schematic |
| Nature (River) | Teal flowing contour lines |
| Nature (Sky) | Cloud banks and soft sunlight |
| Nature (Mountains) | Layered mountain ridges and conifers |
| Nature (Island) | Sand island, shoreline rings and palm silhouettes |

The 17 presets include original bundled artwork and a matching wallpaper scene in Settings. They require no theme downloads, external images or fonts. Desktop file labels have a quiet backing; terminal, editor and list surfaces remain opaque. A successful save applies the palette to app-owned surfaces and open terminals without closing their SSH channels, then preserves the choice for the next launch. A failed save keeps the last acknowledged theme. Remote programs can still choose their own terminal colors, and native OS dialogs retain OS appearance.

Dragon Ball and Doraemon presets have been removed; a saved selection of either opens as default chocolate. The former League of Legends selection opens as the original fantasy preset. No game illustrations, characters, maps or logos are bundled. All other unknown stored IDs remain invalid; invalid requests do not silently choose another theme.

Settings manages saved trust and saved credential removal, redacted diagnostics and offline license notices. Review an export before sharing it. Local task records contain endpoint/path information and are not anonymous.

Idle sessions disconnect without a prompt. Closing the app also disconnects idle sessions automatically. If the affected sessions have active or queued transfers, file operations, programs, terminals or text editors in edit mode, sshOS asks before proceeding. Choose **Stay connected** or **Keep running** to go back and save your work. Disconnecting prevents further saves to that session. Quitting discards unsaved edits. When temporary server-to-server copies remain, quitting also offers a choice about retaining them. Closing the app is not a hidden tray-background mode. Reopening the app does not replay old work.

## Insert a local text file

Drop one UTF-8 text file from Finder or Windows Explorer on the text being edited, or use the local file picker. The insertion is a single undoable edit. A read-only viewer offers to enter edit mode when supported. Check the insertion point and choose Save to write to the server. Both the dropped file and the final encoded document must fit the 2 MiB editor limit.

In Console, even a one-line dropped file opens a preview showing the fixed terminal and its input. Select the intended editing mode in the remote program before sending. A newline in the file can execute a command at a shell prompt. sshOS adds no Enter key and sends only after confirmation. Use a file of up to 64 KiB. Switching targets invalidates the pending file input.

## Editing Text and Viewing Images

Double-click a UTF-8 text file in Desktop or an explorer. It opens read-only. Choose `Edit` to put the caret at the beginning of the document. Change the text, then choose `Save` (or Ctrl/Cmd+S). Typing, changing modes or minimizing the window does not save. Successful saving returns to read-only and rereads the file. `Cancel editing` discards the draft only after confirmation when changed. Window close and app exit also warn about editing. Drafts stay in memory and are lost if the app/renderer crashes.

If the server cannot verify the device and inode during a text preview, the document opens read-only. Choose **Reload** to read it again. Editing becomes available after the new read verifies the file identity and satisfies the editing requirements. Text is limited to 2 MiB, preserves an existing UTF-8 BOM and uniform LF/CRLF. Mixed or legacy CR line endings stay read-only. Saving requires a writable supported server session, permission to create a temporary file in the same directory, preservation of owner/group/mode, and OpenSSH POSIX rename support. An observed external change stops Save and retains the draft. SFTP cannot make the conflict check atomic with replacement, so avoid concurrent edits. Failed/uncertain Tasks may retain a hidden temporary path for explicit inspection; there is no automatic retry or cleanup. The editor checks access permissions on the source, its parent and the temporary file. Save requires an ACL-free source and parent on a supported ext-family, XFS, btrfs or tmpfs filesystem, an available system Python 3, and access to the Linux POSIX ACL attributes. The editor keeps files read-only when it cannot verify that policy. Replacement creates a new inode and does not preserve hardlinks or other extended attributes.

The text editor shows line numbers. Large text opens in 256 KiB pages. Choose **Read more** to replace the displayed page with the next one. A file within 2 MiB offers **Open full document** to read and edit the complete document. A partial page cannot be saved over the original file.

| Double-clicked file | What opens in sshOS | Local preview limit |
| --- | --- | --- |
| PNG, JPEG, static WebP | Image viewer with fit and original-scale controls | 20 MiB encoded, 40 million pixels, 16,384 pixels per edge |
| GIF, BMP, ICO, static AVIF, static SVG | Browser image surface with validated dimensions | Same image limits. SVG has a 2 MiB cap and accepts static drawing elements. GIF has additional frame and cumulative pixel limits |
| PDF | Page viewer with previous/next, fit and zoom | 20 MiB, up to 8 million rendered pixels per page. Password-protected documents require a local PDF application |
| XLSX or XLS | Read-only workbook with sheet tabs, cell addresses, formatted values and stored formula text | 10 MiB input, 64 MiB expanded XLSX. Per sheet, up to 1,000 rows and 50 columns. A formula without a cached value shows **No calculated value** |
| TAR.GZ or TGZ | Navigable archive listing. Select an ordinary text or image member to read its contents | Up to 1,000 listed paths and 128 MiB of decompressed scan data. A partial listing is labeled. Viewing does not extract the archive |
| HTML or HTM | Isolated web preview with local project assets | 20 MiB per response, 64 MiB per page load |

File bytes travel over the SSH connection. The document previews decode locally in memory. They require neither Office nor a preview service on the server. Byte progress shows measured reads, while an indeterminate indicator covers processing with no known total. A workbook or decoded image can occupy more memory than its stored file size. Switching to Console or selecting a different server stops pending file opens and document reads. On return, choose **Reload** to reload a suspended preview. An open text editor keeps its unsaved draft in memory. Closing a viewer releases its resources. Use the explicit download action when a preview exceeds its limit.

In Console, use each tab's `×` button to close that specific terminal. An active terminal still asks for confirmation; closing its channel does not prove all remote child processes have terminated.

## Remote HTML Preview

Open an `.html` or `.htm` file to show it in an internal browser window. Relative CSS, images, fonts, JavaScript and JSON resources are read over SFTP; no web server is installed or started. The default resource root is the HTML file’s containing folder. To include parent-folder resources, explicitly set an absolute root that contains the document and choose Apply Root. Root changes reload the page. Symlink files/parents and unsupported resource types remain blocked.

JavaScript is off initially. The per-window checkbox enables it and reloads that preview. The page never receives the sshOS API, Node or local file authority. External internet requests, popups, downloads and embedded frames are blocked. Pages requiring a backend, remote CDN, server routing or external API may therefore be incomplete. This is a static file preview, not a running website.

Each resource is limited to 20 MiB; a load is limited to 64 MiB and 512 requests. Refresh explicitly reloads. Switching to Console or opening Settings hides the browser content; closing its window disposes it. Source HTML and normal image-viewer pixels retain their own colors.
