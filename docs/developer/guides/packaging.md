# Development Packaging and Release Gates

## Build

Use the pinned Node toolchain and a clean committed tree:

```sh
node scripts/install.mjs
npm run typecheck
npm run test:unit
npm run build
npm run package:win
```

On a macOS build host, run `npm run package:mac` for one universal ZIP containing both arm64 and x86_64 slices. Build Windows and macOS sequentially because dist/build resources are shared. Current scripts create **development** artifacts only and do not search for or require publisher credentials. No publication is performed.

Outputs go to `.local/packages/<source-prefix>-<target>-<uuid>/`. Each includes actual executable/ZIP names, build-report.json, SHA256SUMS and a Git corresponding-source tar. Reports bind clean source revision, lock SHA256, tool versions/build host, fuses, ASAR integrity, notices, size and signature limitations. Untracked or changed source during packaging is rejected. Never commit executables, caches, dist or secrets.

The two application downloads are `sshOS-<version>-Windows-x64.exe` and `sshOS-<version>-macOS-universal.zip`. The macOS check verifies both CPU architectures in the executable and the security fuses in each Electron framework slice. Exact filenames and SHA-256 hashes are recorded in the build reports.

## Static Safeguards

Production packaging enables 6 security fuses, ASAR header/member integrity, no untracked/unpacked executable payload, test fixtures or optional native SSH accelerators. Size caps remain 250 MiB compressed/750 MiB unpacked. macOS development app is ad-hoc signed and verified deep/strict; Windows is unsigned. Neither result is publisher trust or native launch acceptance.

Keep `ssh2/lib/protocol/crypto/poly1305.js` in the archive. ssh2 initializes this portable JavaScript/WebAssembly module before starting every SSH handshake, including AES-only connections. Only its optional native build/source files are excluded. Removing the entire `crypto` directory breaks connections before host-key observation.

Each target archive also runs `scripts/package-ssh-smoke.mjs`: the host development Electron forks the actual archived connection worker against an ephemeral loopback fixture. It checks host-key observation with zero authentication requests, explicitly pinned password authentication, SFTP OS/home inspection and directory enumeration. A failure stops packaging. This requires a usable desktop session and is recorded under `packageChecks[].archivedSSH`; it does not launch the fused target executable or validate the target OS/OpenSSH matrix. The test uses a workspace-local temporary profile and does not change the user's running app or saved connections.

License preparation reads exact installed runtime licenses. afterPack replaces Electron/Chromium notices with actual target archive bytes. Windows uses the pinned NSIS/StdUtils manifest in `docs/developer/architecture/third-party`, retains original notices/corresponding source, and verifies hashes. Do not translate those upstream bytes. See [Dependency Review](dependency-review.md).

## Beta distribution

Version 1.0.0-beta.1 is distributed as a GitHub prerelease for testing. Its release notes identify the unsigned Windows build, the ad-hoc macOS signature, pending notarization and incomplete native qualification. Each release download is built from the tagged source revision.

## Stable public release

Public-release readiness remains false until all applicable technical acceptance, clean native launch, OS vault/accessibility/controlled performance, publisher signatures/mac notarization-stapling and supply-chain/license decisions pass. Attach AGPL text/notices/CycloneDX/lock/source/hash/build instructions. Applicable unresolved high/critical or unknown/incompatible license blocks. Usability research remains separately reported, not fabricated. No GitHub release/publishing or visibility change is authorized by a documentation update.
