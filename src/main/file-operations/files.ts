import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import { z } from "zod";
import {
  filePropertiesSchema,
  filePageSchema,
  remotePathSchema,
  validName,
  type DirectoryPage,
  type EntryView,
  type FilePage,
} from "../../shared/files";
import type { ConnectionController } from "../connections/connections";
import type { DesktopController } from "../desktop/desktop";
import type { EngineGateway } from "../engine-gateway";

type Browser = {
  windowId: string;
  browserId: string;
  serverId: string;
  generation: number;
  sessionToken: string;
  activePage: string | null;
  cached: Map<number, FilePage>;
};
type Directory = { browser: Browser; path: string };
export type EntryCapability = Directory & {
  rawName: string;
  type: "file" | "directory";
  listedAt: string;
  listedFile?: {size:number;mtime:number};
  viewerFile?: {size:number;mtime:number;identity:string};
};
export type ViewerEntryAction="download"|"extract";
export class FileController {
  private viewerEntry?: (token:string,action:ViewerEntryAction)=>EntryCapability;
  registerViewerEntryResolver(resolve:(token:string,action:ViewerEntryAction)=>EntryCapability) {
    this.viewerEntry=resolve;
  }
  private readonly listings = new Map<
    string,
    { path: string; sequence: number; promise: Promise<DirectoryPage> }
  >();
  private readonly listSequence = new Map<string, number>();
  private readonly browsers = new Map<string, Browser>();
  private readonly initialDirectories = new Map<string, string>();
  private readonly directoryIndex = new Map<string, Map<string, string>>();
  private readonly directories = new Map<string, Directory>();
  private readonly entries = new Map<string, EntryCapability>();
  private readonly pages = new Map<
    string,
    Directory & { snapshotId: string; nextOffset: number | null; busy: boolean }
  >();
  constructor(
    private readonly desktop: DesktopController,
    private readonly connections: ConnectionController,
    private readonly gateway: EngineGateway,
  ) {}
  private fileWindow(id: string) {
    const row = this.desktop.findWindow(id);
    if (!row || !["files", "home"].includes(row.kind))
      throw new Error("TOKEN_EXPIRED");
    return row;
  }
  private check(browser: Browser, requireConnection = true): void {
    const window = this.fileWindow(browser.windowId);
    if (
      window.serverId !== browser.serverId ||
      window.sessionGeneration !== browser.generation
    )
      throw new Error("TOKEN_EXPIRED");
    if (requireConnection) {
      const session = this.connections.sessionCapability(browser.sessionToken);
      if (
        session.serverId !== browser.serverId ||
        session.generation !== browser.generation
      )
        throw new Error("TOKEN_EXPIRED");
    }
  }
  private directory(browser: Browser, path: string): string {
    remotePathSchema.parse(path);
    const old = this.directoryIndex.get(browser.browserId)?.get(path);
    if (old && this.directories.has(old)) return old;
    if ((this.directoryIndex.get(browser.browserId)?.size ?? 0) >= 20000)
      throw new Error("FILE_LIMIT");
    const token = randomUUID();
    this.directories.set(token, { browser, path });
    let index = this.directoryIndex.get(browser.browserId);
    if (!index) {
      index = new Map();
      this.directoryIndex.set(browser.browserId, index);
    }
    index.set(path, token);
    return token;
  }
  resolveEntry(token: string, action?:ViewerEntryAction): EntryCapability {
    const entry = this.entries.get(token);
    if (!entry && action && this.viewerEntry) return this.viewerEntry(token,action);
    if (!entry) throw new Error("TOKEN_EXPIRED");
    this.check(entry.browser);
    return entry;
  }
  resolveDirectory(token: string): Directory {
    const value = this.directories.get(token);
    if (!value) throw new Error("TOKEN_EXPIRED");
    this.check(value.browser);
    return value;
  }
  private list(directory: Directory): Promise<DirectoryPage> {
    const id = directory.browser.browserId,
      pending = this.listings.get(id);
    if (pending?.path === directory.path) return pending.promise;
    const sequence = (this.listSequence.get(id) ?? 0) + 1;
    this.listSequence.set(id, sequence);
    const promise = this.listOnce(directory, sequence).finally(() => {
      if (this.listings.get(id)?.promise === promise) this.listings.delete(id);
    });
    this.listings.set(id, { path: directory.path, sequence, promise });
    return promise;
  }
  private async listOnce(
    directory: Directory,
    sequence: number,
  ): Promise<DirectoryPage> {
    const { browser, path } = directory;
    this.check(browser);
    const response = filePageSchema.parse(
      await this.gateway.request({
        action: "file:list",
        serverId: browser.serverId,
        generation: browser.generation,
        browserId: browser.browserId,
        path,
      }),
    );
    this.check(browser);
    if (this.listSequence.get(browser.browserId) !== sequence)
      throw new Error("REQUEST_CANCELLED");
    browser.cached.clear();
    browser.cached.set(0, response);
    if (this.fileWindow(browser.windowId).kind === "files")
      this.initialDirectories.set(browser.windowId, response.path);
    return this.publish(browser, response);
  }
  private publish(browser: Browser, response: FilePage): DirectoryPage {
    for (const [token, value] of this.entries)
      if (value.browser === browser) this.entries.delete(token);
    for (const [token, value] of this.pages)
      if (value.browser === browser) this.pages.delete(token);
    const pageToken = randomUUID();
    browser.activePage = pageToken;
    this.pages.set(pageToken, {
      browser,
      path: response.path,
      snapshotId: response.snapshotId,
      nextOffset: response.nextOffset,
      busy: false,
    });
    return this.convert(browser, response, pageToken);
  }
  private convert(
    browser: Browser,
    response: z.infer<typeof filePageSchema>,
    pageToken: string,
  ): DirectoryPage {
    const entries: EntryView[] = response.entries.map(({ rawName, ...row }) => {
      let entryToken: string | null = null;
      if (
        row.operable &&
        validName(rawName) &&
        ["file", "directory"].includes(row.type)
      ) {
        entryToken = randomUUID();
        this.entries.set(entryToken, {
          browser,
          path: response.path,
          rawName,
          type: row.type as "file" | "directory",
          listedAt: response.listedAt,
          ...(row.type==="file" && row.size!==null && row.mtime!==null?{listedFile:{size:row.size,mtime:row.mtime}}:{}),
        });
      }
      return {
        ...row,
        entryToken,
        directoryToken:
          entryToken && row.type === "directory"
            ? this.directory(browser, posix.join(response.path, rawName))
            : null,
      };
    });
    const { snapshotId: _snapshot, ...rest } = response;
    return {
      ...rest,
      entries,
      pageToken,
      directoryToken: this.directory(browser, response.path),
      parentToken:
        response.path === "/"
          ? null
          : this.directory(browser, posix.dirname(response.path)),
    };
  }
  async closeWindow(id: string): Promise<void> {
    const browser = this.browsers.get(id);
    if (!browser) return;
    this.listings.delete(browser.browserId);
    this.listSequence.delete(browser.browserId);
    this.browsers.delete(id);
    this.directoryIndex.delete(browser.browserId);
    this.initialDirectories.delete(id);
    for (const map of [this.directories, this.entries, this.pages])
      for (const [token, value] of map)
        if (value.browser === browser) map.delete(token);
    await this.gateway.request({
      action: "file:close",
      browserId: browser.browserId,
      serverId: browser.serverId,
      generation: browser.generation,
    });
  }
  async handle(action: string, payload: unknown): Promise<unknown> {
    if (action === "file:properties") {
      const entry = this.resolveEntry(z.uuid().parse(payload));
      const { serverId, generation } = entry.browser;
      const result = filePropertiesSchema.parse(
        await this.gateway.request({
          action: "file:properties",
          serverId,
          generation,
          path: posix.join(entry.path, entry.rawName),
        }),
      );
      this.check(entry.browser);
      if (result.type !== entry.type) throw new Error("SOURCE_CHANGED");
      return result;
    }

    if (action === "file:openFolder") {
      const directory = this.resolveDirectory(z.uuid().parse(payload));
      for (const [id, path] of this.initialDirectories) {
        const row = this.desktop.findWindow(id);
        if (
          path === directory.path &&
          row?.serverId === directory.browser.serverId &&
          row.sessionGeneration === directory.browser.generation
        )
          return row;
      }
      const row = this.desktop.handle("desktop:registerWindow", {
        kind: "files",
        resourceToken: directory.browser.sessionToken,
      }) as import("../../shared/windows").WindowModel;
      this.initialDirectories.set(row.windowId, directory.path);
      return row;
    }
    if (action === "file:open") {
      const input =
        typeof payload === "string"
          ? { id: z.uuid().parse(payload), start: false }
          : z
              .object({ id: z.uuid(), start: z.literal(true) })
              .strict()
              .parse(payload);
      const id = input.id;
      const window = this.fileWindow(id);
      const existing = this.browsers.get(id);
      const cached = existing?.cached.get(0);
      if (existing && cached) {
        this.check(existing, false);
        return this.publish(existing, cached);
      }
      const session = this.connections
        .views()
        .find(
          (row) =>
            row.serverId === window.serverId &&
            row.generation === window.sessionGeneration,
        );
      if (
        !session?.sessionToken ||
        !session.initialPath ||
        session.metadata === "unavailable"
      )
        throw new Error("COMMAND_UNAVAILABLE");
      let browser = this.browsers.get(id);
      if (!browser) {
        browser = {
          windowId: id,
          browserId: window.resourceId!,
          serverId: session.serverId,
          generation: session.generation,
          sessionToken: session.sessionToken,
          activePage: null,
          cached: new Map(),
        };
        this.browsers.set(id, browser);
      }
      const path =
        this.initialDirectories.get(id) ??
        (window.kind === "home" && !input.start
          ? session.homePath
          : session.initialPath);
      if (!path) throw new Error("PATH_UNSUPPORTED");
      return this.list({ browser, path });
    }
    if (action === "file:atPath") {
      const input = z.object({ windowId: z.uuid(), path: remotePathSchema }).strict().parse(payload);
      const browser = this.browsers.get(input.windowId);
      if (!browser) throw new Error("TOKEN_EXPIRED");
      return this.list({ browser, path: input.path });
    }
    if (action === "file:list") {
      const value = this.directories.get(z.uuid().parse(payload));
      if (!value) throw new Error("TOKEN_EXPIRED");
      return this.list(value);
    }
    if (action === "file:enter") {
      const entry = this.resolveEntry(z.uuid().parse(payload));
      if (entry.type !== "directory") throw new Error("PATH_UNSUPPORTED");
      return this.list({
        browser: entry.browser,
        path: posix.join(entry.path, entry.rawName),
      });
    }
    if (action === "file:page") {
      const input = z
        .object({ token: z.uuid(), offset: z.int().min(0).max(10000) })
        .strict()
        .parse(payload);
      const page = this.pages.get(input.token);
      if (
        !page ||
        page.browser.activePage !== input.token ||
        page.nextOffset !== input.offset
      )
        throw new Error("TOKEN_EXPIRED");
      this.check(page.browser, false);
      if (page.busy) throw new Error("REQUEST_BUSY");
      page.busy = true;
      try {
        const response =
          page.browser.cached.get(input.offset) ??
          filePageSchema.parse(
            await this.gateway.request({
              action: "file:page",
              serverId: page.browser.serverId,
              generation: page.browser.generation,
              browserId: page.browser.browserId,
              snapshotId: page.snapshotId,
              offset: input.offset,
            }),
          );
        this.check(page.browser, false);
        if (page.browser.activePage !== input.token)
          throw new Error("TOKEN_EXPIRED");
        page.browser.cached.set(input.offset, response);
        page.nextOffset = response.nextOffset;
        return this.convert(page.browser, response, input.token);
      } finally {
        page.busy = false;
      }
    }
    throw new Error("INPUT_INVALID");
  }
}
