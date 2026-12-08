type TransferMeterProps = {
  label: string;
  count: number;
  total: number;
  speed: number | null;
  compact?: boolean;
  // Preparation, publication and zero-byte stages have no measurable byte fraction.
  measuring: boolean;
};

export function TransferMeter({
  label,
  count,
  total,
  speed,
  compact = false,
  measuring,
}: TransferMeterProps) {
  const value = measuring && total > 0 ? Math.min(count, total) : null;
  const percent = value === null ? null : Math.floor((value * 100) / total) + "%";
  const rate =
    speed === null ? "" : ` · ${Math.round(speed).toLocaleString("en-US")} B/s`;
  const details = `${label} · ${count.toLocaleString("en-US")} / ${total.toLocaleString("en-US")} B${rate}`;
  return (
    <span className="transfer-progress" title={details}>
      <span className="transfer-progress-line">
        <span className="transfer-phase">{compact ? label : details}</span>
        {percent !== null && <span className="transfer-percent">{percent}</span>}
      </span>
      {(measuring || compact) && (
        <progress
          aria-label={label}
          aria-valuetext={percent === null ? label : `${label} ${percent}`}
          max={Math.max(1, total)}
          value={value ?? undefined}
        />
      )}
    </span>
  );
}
