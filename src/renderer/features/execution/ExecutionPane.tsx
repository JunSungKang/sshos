import { errorCodeOf } from "../../../shared/errors";
import { ErrorPanel } from "../../ErrorPanel";
import { useEffect, useRef, useState } from "react";
import type {
  ExecutionDescriptor,
  ExecutionActionPreview,
} from "../../../shared/execution-ui";
import { GUILogBuffer, type LogLine } from "./gui-log-buffer";
import { ExecutionActionDialog } from "../../ExecutionActionDialog";
import { scheduleViewerFrame } from "../viewers/viewer-stream-scheduler";
const labels: Record<string, string> = {
  prepared: "Preparing to run",
  dispatching: "Requesting execution",
  running: "Execution request accepted",
  stop_requested: "Stop request sent",
  stop_unconfirmed: "Stop outcome unconfirmed",
  exited: "Exit information and channel closure confirmed",
  result_unknown: "Execution outcome unknown",
  cancelled_not_sent: "Canceled before execution",
  rejected: "Server rejected execution",
};
export function ExecutionPane({
  windowId,
  visible,
  onName,
}: {
  windowId: string;
  visible: boolean;
  onName(name: string, serverName: string): void;
}) {
  const [descriptor, setDescriptor] = useState<ExecutionDescriptor | null>(
      null,
    ),
    [lines, setLines] = useState<LogLine[]>([]),
    [omitted, setOmitted] = useState(false),
    [error, setError] = useState(""),
    [action, setAction] = useState<ExecutionActionPreview | null>(null),
    [scroll, setScroll] = useState(0),
    [height, setHeight] = useState(250);
  const viewport = useRef<HTMLDivElement>(null),
    data = useRef<ExecutionDescriptor | null>(null),
    cursor = useRef(0),
    alive = useRef(true),
    reading = useRef(false),
    enabled = useRef(visible),
    buffer = useRef(new GUILogBuffer()),
    streamFault = useRef(false),
    tail = useRef(true);
  enabled.current = visible;
  const update = (value: ExecutionDescriptor) => {
    const previous = data.current;
    data.current = value;
    setDescriptor(value);
    onName(value.name, value.runtime.receipt.endpointSnapshot.name);
    if (!value.outputAvailable) {
      buffer.current.clear();
      setLines([]);
      return;
    }
    if (
      previous?.outputToken !== value.outputToken ||
      previous.readGeneration !== value.readGeneration
    ) {
      cursor.current = 0;
      buffer.current.clear();
      streamFault.current = false;
      setOmitted(false);
      setError("");
      setLines([]);
    }
  };
  useEffect(() => {
    alive.current = true;
    let polling = false;
    const poll = async () => {
      if (polling) return;
      polling = true;
      try {
        const value = await window.sshOS.execution.get(windowId);
        if (alive.current) update(value);
      } catch (failure) {
        if (alive.current) setError(errorCodeOf(failure));
      } finally {
        polling = false;
      }
    };
    void poll();
    const timer = setInterval(() => {
      void poll();
    }, 1000);
    return () => {
      alive.current = false;
      clearInterval(timer);
    };
  }, [windowId]);
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setHeight(element.clientHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let stopped = false;
    const pull = async () => {
      if (
        stopped ||
        reading.current ||
        !enabled.current ||
        !data.current?.outputAvailable ||
        streamFault.current
      )
        return;
      const original = data.current;
      reading.current = true;
      try {
        const frame = await scheduleViewerFrame(() => {
          if (stopped || !enabled.current) throw new Error("REQUEST_CANCELLED");
          return window.sshOS.execution.next(
            original.outputToken,
            original.readGeneration,
            cursor.current,
          );
        });
        if (
          stopped ||
          data.current?.outputToken !== original.outputToken ||
          data.current.readGeneration !== original.readGeneration
        )
          return;
        if (frame.status === "waiting") return;
        const batch = frame.batch;
        if (batch.gap) buffer.current.gap();
        if (batch.omitted) buffer.current.omitted = true;
        for (const part of batch.frames)
          buffer.current.append(part.stream, part.bytes);
        cursor.current = batch.nextOffset;
        if (!batch.frames.length && !data.current.runtime.active)
          buffer.current.finish();
        setOmitted(buffer.current.omitted);
        if (batch.frames.length || !data.current.runtime.active) {
          setLines(buffer.current.snapshot());
          if (tail.current)
            requestAnimationFrame(() => {
              if (viewport.current)
                viewport.current.scrollTop = viewport.current.scrollHeight;
            });
        }
      } catch (failure) {
        if (
          !stopped &&
          alive.current &&
          data.current?.outputToken === original.outputToken &&
          !(
            failure instanceof Error &&
            failure.message.includes("REQUEST_CANCELLED")
          )
        ) {
          streamFault.current = true;
          setError(errorCodeOf(failure));
        }
      } finally {
        reading.current = false;
      }
    };
    const timer = setInterval(() => {
      void pull();
    }, 32);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [windowId]);
  const preview = (kind: "stop" | "close_channel") => {
    if (!descriptor) return;
    void window.sshOS.execution
      .previewAction(descriptor.executionId, kind)
      .then(setAction)
      .catch((failure) => setError(errorCodeOf(failure)));
  };
  const first = Math.max(0, Math.floor(scroll / 20) - 10),
    row = descriptor?.runtime.receipt;
  return (
    <section className="execution-pane" aria-label="Program output">
      <div className="execution-toolbar">
        <strong>{row ? labels[row.phase] : "Checking program status"}</strong>
        <button
          disabled={
            !descriptor?.runtime.active ||
            !row?.channelAccepted ||
            row.channelClosed
          }
          onClick={() => preview("stop")}
        >
          Request stop
        </button>
        <button
          disabled={!descriptor?.runtime.active}
          onClick={() => preview("close_channel")}
        >
          Close channel
        </button>
      </div>
      {row && (
        <div className="execution-location">
          {row.endpointSnapshot.username}@{row.endpointSnapshot.endpoint}
          <code>
            {row.source} · cwd {row.cwd}
          </code>
        </div>
      )}
      {row?.exitObserved && (
        <p className="execution-status">
          {row.exitCode !== null
            ? `Exit code ${row.exitCode}`
            : `Exit signal ${row.exitSignal}`}{" "}
          · {row.channelClosed ? "Channel closure confirmed" : "Channel closure unconfirmed"} · Check the output to confirm the result.
        </p>
      )}
      {descriptor?.runtime.recordPending && (
        <p className="execution-status">Saving observed status</p>
      )}
      {descriptor?.runtime.recordError && (
        <p className="file-warning">
          Could not save the record. The displayed status may differ from the saved record.
        </p>
      )}
      {descriptor?.runtime.cleanupPending && (
        <p className="file-warning">Waiting for channel cleanup. The slot is still reserved.</p>
      )}
      {descriptor && !descriptor.outputAvailable && (
        <p className="file-warning">
          No output remains in memory for this session. Showing the saved status without running the program again.
        </p>
      )}
      {(error || row?.errorCode) && (
        <ErrorPanel
          error={error || row?.errorCode}
          phase={row?.lastConfirmedPhase ?? null}
          target={row?.source ?? null}
          {...(row?.phase === "result_unknown"
            ? { outcome: "unknown" as const }
            : {})}
        />
      )}
      {omitted && (
        <p className="execution-status">
          Earlier output omitted because the memory or display limit was reached.
        </p>
      )}
      <div
        ref={viewport}
        className="execution-lines"
        aria-label="Program output log"
        onScroll={(event) => {
          setScroll(event.currentTarget.scrollTop);
          tail.current =
            event.currentTarget.scrollHeight -
              event.currentTarget.scrollTop -
              event.currentTarget.clientHeight <
            40;
        }}
      >
        <div style={{ height: lines.length * 20, position: "relative" }}>
          {lines
            .slice(first, first + Math.ceil(height / 20) + 20)
            .map((line, index) => (
              <div
                className={`execution-line ${line.stream}`}
                key={line.key}
                style={{
                  position: "absolute",
                  top: (first + index) * 20,
                  height: 20,
                }}
              >
                <span>{line.stream}</span>
                <code>{line.text || " "}</code>
              </div>
            ))}
        </div>
      </div>
      {lines.length === 0 && descriptor?.runtime.active && (
        <p className="execution-status">
          No output. A program waiting for input may remain active.
        </p>
      )}
      {action && (
        <ExecutionActionDialog preview={action} close={() => setAction(null)} />
      )}
    </section>
  );
}
