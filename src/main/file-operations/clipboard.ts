import { posix } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { filePropertiesSchema, validName } from "../../shared/files";
import { errorCodeOf } from "../../shared/errors";
import type { InitialStat, MutationSpec } from "../../shared/mutations";
import type { EntryCapability, FileController } from "./files";

type Mode = "cut" | "copy";
type Source = { entry: EntryCapability; stat: InitialStat };
type Shelf = { sources: Source[]; mode: Mode };
type Prepared = { spec: MutationSpec; stat: InitialStat | null };
type Browser = EntryCapability["browser"];

export class RemoteClipboard<P extends Prepared> {
  private version = 0;
  private shelf: Shelf | null = null;
  private pending: {
    token: string;
    directory: string;
    deadline: number;
    shelf: Shelf;
    operations: P[];
  } | null = null;

  constructor(
    private readonly files: FileController,
    private readonly prepare: (
      spec: MutationSpec,
      browser: Browser,
    ) => Promise<P>,
    private readonly commit: (prepared: P) => Promise<void>,
  ) {}

  async set(raw: unknown) {
    const { windowId, entryTokens, mode } = z
      .object({
        windowId: z.uuid(),
        entryTokens: z.array(z.uuid()).min(1).max(100),
        mode: z.enum(["copy", "cut"]),
      })
      .strict()
      .parse(raw);
    const version = ++this.version;
    this.shelf = null;
    this.pending = null;
    const sources: Source[] = [];
    const seen = new Set<string>();
    for (const token of entryTokens) {
      const entry = this.files.resolveEntry(token);
      if (entry.browser.windowId !== windowId || seen.has(entry.rawName))
        throw new Error("TOKEN_EXPIRED");
      seen.add(entry.rawName);
      const stat = filePropertiesSchema.parse(
        await this.files.handle("file:properties", token),
      );
      if (this.version !== version) throw new Error("REQUEST_CANCELLED");
      sources.push({
        entry,
        stat: {
          identity: stat.device + ":" + stat.inode,
          type: entry.type,
          size: stat.size,
          mtime: stat.mtime,
          mode: stat.mode,
        },
      });
    }
    this.shelf = { sources, mode };
    return { count: sources.length, mode };
  }

  async preview(raw: unknown) {
    const directory = z.uuid().parse(raw),
      target = this.files.resolveDirectory(directory),
      shelf = this.shelf;
    if (!shelf) throw new Error("TOKEN_EXPIRED");
    this.pending = null;
    const operations: P[] = [];
    const occupied = new Set<string>();
    for (const { entry, stat } of shelf.sources) {
      const owner = entry.browser,
        destination = target.browser;
      if (
        owner.serverId !== destination.serverId ||
        owner.generation !== destination.generation
      )
        throw new Error("TOKEN_EXPIRED");
      const source = posix.join(entry.path, entry.rawName);
      if (
        entry.type === "directory" &&
        (target.path === source || target.path.startsWith(source + "/"))
      )
        throw new Error("PATH_UNSUPPORTED");
      const same = entry.path === target.path;
      if (same && shelf.mode === "cut") throw new Error("NAME_CONFLICT");
      let index = same ? 1 : 0;
      for (; ; index++) {
        const ext =
          entry.type === "file"
            ? entry.rawName.toLowerCase().endsWith(".tar.gz")
              ? entry.rawName.slice(-7)
              : posix.extname(entry.rawName)
            : "";
        const stem = ext ? entry.rawName.slice(0, -ext.length) : entry.rawName;
        const name =
          index === 0
            ? entry.rawName
            : stem + " (copy" + (index === 1 ? "" : " " + index) + ")" + ext;
        if (index > 100 || !validName(name)) throw new Error("NAME_CONFLICT");
        if (occupied.has(name)) {
          if (same) continue;
          throw new Error("NAME_CONFLICT");
        }
        const spec: MutationSpec = {
          operation: shelf.mode === "copy" ? "copy" : "move",
          type: entry.type,
          source,
          parent: entry.path,
          destination: posix.join(target.path, name),
        };
        let prepared: P;
        try {
          prepared = await this.prepare(spec, destination);
        } catch (e) {
          if (same && errorCodeOf(e) === "NAME_CONFLICT") continue;
          throw e;
        }
        if (
          !prepared.stat ||
          Object.entries(stat).some(
            ([key, v]) => v !== prepared.stat?.[key as keyof InitialStat],
          )
        )
          throw new Error("SOURCE_CHANGED");
        occupied.add(name);
        operations.push(prepared);
        break;
      }
    }
    this.files.resolveDirectory(directory);
    if (this.shelf !== shelf) throw new Error("TOKEN_EXPIRED");
    const token = randomUUID();
    this.pending = {
      token,
      shelf,
      operations,
      directory,
      deadline: performance.now() + 60000,
    };
    return {
      id: token,
      count: operations.length,
      mode: shelf.mode,
      names: operations.map((p) => posix.basename(p.spec.destination!)),
      directory: target.path,
    };
  }

  async apply(raw: unknown) {
    const token = z.uuid().parse(raw),
      batch = this.pending;
    if (
      !batch ||
      batch.token !== token ||
      batch.shelf !== this.shelf ||
      performance.now() > batch.deadline
    )
      throw new Error("TOKEN_EXPIRED");
    this.pending = null;
    this.files.resolveDirectory(batch.directory);
    if (batch.shelf.mode === "cut") this.shelf = null;
    let completed = 0;
    for (const operation of batch.operations) {
      try {
        this.files.resolveDirectory(batch.directory);
        await this.commit(operation);
        completed++;
      } catch (e) {
        return { completed, errorCode: errorCodeOf(e) };
      }
    }
    return { completed, errorCode: null };
  }
}
