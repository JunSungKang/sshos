import type { ProbeView } from "../../../shared/probes";
export function ProbeStatus({
  value,
  serverId,
  generation,
}: {
  value: ProbeView | undefined;
  serverId: string;
  generation: number;
}) {
  const current =
    value?.serverId === serverId && value.generation === generation
      ? value
      : null;
  const state = current?.status ?? "waiting";
  let text = "Waiting for measurement";
  if (
    state === "sample" &&
    current?.sample?.elapsedMs !== null &&
    current?.sample?.elapsedMs !== undefined
  )
    text =
      current.sample.elapsedMs < 1
        ? "SSH response <1 ms"
        : `SSH response ${Math.round(current.sample.elapsedMs)} ms`;
  else if (state === "measuring") text = "Measuring";
  else if (state === "delayed") text = "Slow SSH response";
  else if (state === "unavailable") text = "Response time unavailable";
  else if (state === "paused") text = "Measurement paused";
  return (
    <span
      className={`probe-status ${state}`}
      data-testid="ssh-response"
      title={`Time for a short command to complete over this SSH connection, including network and server processing time.${current?.sample?.transferActive ? " Measured during a transfer." : ""}`}
    >
      <span aria-hidden="true">●</span> {text}
    </span>
  );
}
