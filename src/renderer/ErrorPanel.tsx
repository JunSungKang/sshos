import { presentError } from "../shared/error-presentation";
export function ErrorPanel({
  error,
  phase = null,
  target = null,
  outcome,
  download = false,
}: {
  error: unknown;
  phase?: string | null;
  target?: string | null;
  outcome?: "unknown" | "partial_rename";
  download?: boolean;
}) {
  const value = presentError(error, {
    confirmedPhase: phase,
    affectedTarget: target,
    download,
    ...(outcome ? { outcome } : {}),
  });
  return (
    <section role="alert" className="error-panel" aria-label="Request failed">
      <strong>{value.userMessage}</strong>
      <dl>
        <dt>Last confirmed step</dt>
        <dd>{value.confirmedPhase ?? "No confirmed steps"}</dd>
        <dt>Affected item</dt>
        <dd>{value.affectedTarget ?? "No target details"}</dd>
      </dl>
      <ul>
        {value.actions.map((action) => (
          <li key={action}>{action}</li>
        ))}
      </ul>
      <details>
        <summary tabIndex={0}>Technical details</summary>
        <code>{value.technicalDetails.code}</code>
        <p>Raw stack traces, SSH debug output, and credentials are excluded.</p>
      </details>
    </section>
  );
}
