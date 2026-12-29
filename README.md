<img src="src/renderer/public/sshos-icon.png" width="72" height="72" alt="">

# sshOS

sshOS gives your SSH account a desktop. Connect to a Linux server from Windows or macOS and your home directory opens as a file explorer. Double-click a file to read it, or switch to **Console** to run a command on the same server. The windows run on your computer. The server needs an existing SSH service and account. There is no sshOS agent or database to install.

## Try sshOS

Get **sshOS 1.0.0 Beta 4** for your computer. The Windows executable is portable. On macOS, extract the ZIP and open sshOS.app.

**[Download for Windows 11 x64](https://github.com/JunSungKang/sshos/releases/download/v1.0.0-beta.4/sshOS-1.0.0-beta.4-Windows-x64.exe)** · **[Download for macOS 14 (Apple silicon and Intel)](https://github.com/JunSungKang/sshos/releases/download/v1.0.0-beta.4/sshOS-1.0.0-beta.4-macOS-universal.zip)**

The [beta release notes](https://github.com/JunSungKang/sshos/releases/tag/v1.0.0-beta.4) include SHA-256 checksums and signing information.

| Where it runs | Development target |
| --- | --- |
| Windows client | Windows 11 x64, portable `.exe` |
| macOS client | macOS 14, one universal ZIP for Apple silicon and Intel |
| Remote server | Ubuntu Server 24.04 LTS (amd64 or arm64) with OpenSSH |

Testing on the target operating systems is still in progress. Current Windows development builds are unsigned. macOS development builds are ad-hoc signed and lack Apple notarization. See the [installation guide](docs/developer/guides/installation.md) for package and server requirements.

### Run from source

Install Git and **Node.js 24.23.0** (including npm). Run these commands from the directory where you want to keep the project.

```sh
git clone https://github.com/JunSungKang/sshos.git
cd sshos
node scripts/install.mjs
npm run build
npm start
```

### Connect to your first server

1. Select **+** beside **Servers** in the sidebar, or open **Servers** and choose **Add server**.
2. Enter a display name, host, SSH port (usually `22`) and username. Choose **Password** or **SSH private key**. For a key, use **Choose private key** to select the file on your computer. Select **Save server**.
3. Press the server’s power button in the sidebar or select **Connect** on its card. In the dialog, enter the account password or the key's passphrase. Leave the field empty for an unencrypted key. Select **Connect** again.
4. On first connection, compare the displayed SHA-256 host fingerprint with one you obtained from the server administrator through a trusted channel. If they match, choose **Confirm fingerprint and connect**.
5. **Desktop** opens at the remote account's home directory (`~/`). Double-click a folder to enter it. Use the terminal icon at the bottom right to switch to **Console**.

### Find and reconnect to a server

Saved servers appear in the sidebar even before the first connection. Search by name, host or account. Successful connections move to the top. Use the same power button to disconnect or reconnect. Restarting sshOS restores the list without connecting.

Right-click a server or press Shift+F10 to edit, duplicate or hide it. **Hide from sidebar** keeps the profile. Open **Servers** and choose **Show in sidebar** on the hidden card to bring it back.

## Working with remote files

| Task | How it works |
| --- | --- |
| Browse and organize | Navigate by tree or address bar. Copy, move, rename or delete files and folders. Use Refresh to pick up changes made by another session. |
| Read and edit | Double-click UTF-8 text to read it. Choose **Edit**, then **Save** to write changes to the server. |
| Preview a file | Open images, PDFs, Excel workbooks (`.xls` and `.xlsx`) and static HTML in the app. Inspect a `.tar.gz` or `.tgz` archive before extracting it. |
| Transfer a file | Upload or download in the background and follow transfer and SHA-256 verification progress. To copy one file between two connected servers, sshOS stages it on your computer. The servers only need to be reachable from your computer. |
| Use the shell | Open terminal tabs in **Console** for interactive programs such as `vi`. Switch back to **Desktop** to continue browsing. |

Directory listings and file properties use SSH commands. Reading file contents, saving edits and transferring files also require SFTP. Interactive terminals require SSH PTY access. Some file operations, including text saves and archive extraction, use Python 3 on the server. The [user guide](docs/developer/guides/user-guide.md) covers permissions, preview size limits and what happens if a transfer is interrupted.

## Help and contributions

- For [bugs and feature requests](https://github.com/JunSungKang/sshos/issues), include the app version and the OS you used.
- To report a vulnerability privately, follow the [security policy](SECURITY.md).
- To contribute a change, start with the [contributing guide](CONTRIBUTING.md) and [developer setup](docs/developer/onboarding/sshos-onboarding.md). The [documentation index](docs/README.md) links to the architecture and test guides.

## License

sshOS code is licensed under the [GNU Affero General Public License, version 3 only (AGPL-3.0-only)](LICENSE). Third-party components retain their own licenses. See [NOTICE](NOTICE) for attribution and the [packaging guide](docs/developer/guides/packaging.md) for how the build includes notices and source archives.
