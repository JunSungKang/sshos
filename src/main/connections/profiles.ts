import { dialog, type BrowserWindow } from "electron";
import { profileView } from "./profile-view";
import { basename } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  profileDraftSchema,
  type Profile,
  type ProfileDraft,
  type ProfileView,
} from "../../shared/models";
import { StateRepository } from "../persistence/state-repository";
import { NativeDialogGate } from "../native-dialogs";
import { receiptUnresolved, type FileReceipt } from "../../shared/receipts";

export function hasBlockingProfileWork(
  id: string,
  rows: readonly (FileReceipt & { recordError?: boolean })[],
  active: (taskId: string) => boolean,
): boolean {
  return rows.some(
    (row) =>
      (row.serverId === id ||
        (row.kind === "server_relay" && row.target.serverId === id)) &&
      (receiptUnresolved(row) ||
        active(row.taskId) ||
        row.recordError === true),
  );
}

export class ProfileController {
  private generation = 0;
  private pendingWrites = 0;
  get writing(): boolean {
    return this.pendingWrites > 0;
  }
  invalidate(): void {
    this.generation++;
    this.selectedKeys.clear();
  }
  private readonly selectedKeys = new Map<
    string,
    { path: string; expires: number }
  >();
  constructor(
    private readonly repository: StateRepository,
    private readonly window: () => BrowserWindow | null,
    private readonly busy: (id: string) => boolean,
    private readonly dialogGate = new NativeDialogGate(),
  ) {}
  private pruneKeys(): void {
    const now = performance.now();
    for (const [id, entry] of this.selectedKeys)
      if (entry.expires <= now) this.selectedKeys.delete(id);
  }
  list(): ProfileView[] {
    return this.repository
      .snapshot()
      .profiles.map((profile) => profileView(profile));
  }
  private materialize(draft: ProfileDraft, previous?: Profile) {
    const { keyToken, ...value } = draft;
    if (value.authentication === "password") return value;
    this.pruneKeys();
    const selected =
      keyToken === undefined ? undefined : this.selectedKeys.get(keyToken);
    if (keyToken !== undefined && !selected) throw new Error("KEY_INVALID");
    const path =
      selected?.path ??
      (previous?.authentication === "key" ? previous.keyPath : undefined);
    if (!path) throw new Error("KEY_INVALID");
    return { ...value, keyPath: path };
  }
  async handle(action: string, payload: unknown): Promise<unknown> {
    if (action === "profile:list") {
      if (payload !== undefined) throw new Error("INPUT_INVALID");
      return this.list();
    }
    if (action === "profile:create") {
      const input = this.materialize(profileDraftSchema.parse(payload));
      this.pendingWrites++;
      try {
        return profileView(await this.repository.create(input));
      } finally {
        this.pendingWrites--;
      }
    }
    if (action === "profile:update") {
      const parsed = z
        .object({ id: z.uuid(), input: profileDraftSchema })
        .strict()
        .parse(payload);
      const old = this.repository
        .snapshot()
        .profiles.find((p) => p.id === parsed.id);
      if (!old) throw new Error("PROFILE_NOT_FOUND");
      const input = this.materialize(parsed.input, old);
      this.pendingWrites++;
      try {
        return profileView(
          await this.repository.update(parsed.id, input, this.busy),
        );
      } finally {
        this.pendingWrites--;
      }
    }
    if (action === "profile:setHidden") {
      const { id, hidden } = z.object({ id: z.uuid(), hidden: z.boolean() })
        .strict().parse(payload);
      this.pendingWrites++;
      try {
        await this.repository.store.update((state) => {
          const profile = state?.profiles.find((p) => p.id === id);
          if (!state || !profile) throw new Error("PROFILE_NOT_FOUND");
          if (hidden && this.busy(id)) throw new Error("PROFILE_BUSY");
          profile.hiddenFromSidebar = hidden;
          return state;
        });
      } finally {
        this.pendingWrites--;
      }
      return;
    }
    if (action === "profile:delete") {
      const id = z.uuid().parse(payload);
      this.pendingWrites++;
      try {
        await this.repository.remove(id, this.busy);
        return undefined;
      } finally {
        this.pendingWrites--;
      }
    }
    if (action === "profile:pickKey") {
      if (payload !== undefined) throw new Error("INPUT_INVALID");
      this.pruneKeys();
      const win = this.window();
      if (!win || win.isDestroyed()) throw new Error("INPUT_INVALID");
      const generation = this.generation;
      return this.dialogGate.run(win.webContents.id, async () => {
        const result = await dialog.showOpenDialog(win, {
          title: "Choose SSH private key",
          properties: ["openFile"],
        });
        if (
          generation !== this.generation ||
          this.window() !== win ||
          win.isDestroyed()
        )
          throw new Error("REQUEST_CANCELLED");
        const path = result.filePaths[0];
        if (result.canceled || !path) return null;
        if (path.endsWith(".pub") || this.selectedKeys.size >= 20)
          throw new Error("KEY_INVALID");
        const token = randomUUID();
        this.selectedKeys.set(token, {
          path,
          expires: performance.now() + 120000,
        });
        return { token, filename: basename(path) };
      });
    }
    throw new Error("INPUT_INVALID");
  }
}
