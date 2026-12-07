export class DocumentParser {
  private readonly worker: Worker;
  private serial = 0;
  private pending = new Map<
    number,
    {
      resolve: (v: unknown) => void;
      reject: (e: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private closed = false;
  constructor(worker = new Worker(new URL("./document-parser.worker.ts", import.meta.url), { type: "module" })) {
    this.worker = worker;
    this.worker.onmessage = (e) => {
      const call = this.pending.get(e.data.id);
      if (!call) return;
      this.pending.delete(e.data.id);
      clearTimeout(call.timer);
      if (e.data.error) call.reject(new Error(e.data.error));
      else call.resolve(e.data.result);
    };
    this.worker.onerror = (e) => {
      e.preventDefault();
      this.dispose("VIEW_FORMAT_UNSUPPORTED");
    };
    this.worker.onmessageerror = () => this.dispose("VIEW_FORMAT_UNSUPPORTED");
  }
  call<T>(
    action: string,
    payload: Record<string, unknown> = {},
    buffers: ArrayBuffer[] = [],
  ): Promise<T> {
    if (this.closed) return Promise.reject(new Error("REQUEST_CANCELLED"));
    const id = ++this.serial;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => this.dispose("IO_TIMEOUT"), 30000);
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });
      try {
        this.worker.postMessage({ id, action, ...payload }, buffers);
      } catch {
        this.dispose("VIEW_FORMAT_UNSUPPORTED");
      }
    });
  }
  dispose(code = "REQUEST_CANCELLED") {
    this.closed = true;
    this.worker.terminate();
    for (const call of this.pending.values()) {
      clearTimeout(call.timer);
      call.reject(new Error(code));
    }
    this.pending.clear();
  }
}
