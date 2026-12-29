const strokes = {
  desktop: "M3 3h18v13H3z M8 20h8 M12 16v4",
  console: "M3 4h18v16H3z M7 8l3 3-3 3 M12 15h4",
  connections: "M2 2h20v5H2zM2 9.5h20v5H2zM2 17h20v5H2z M5 4.5h1m-1 7.5h1m-1 7.5h1 M14 4.5h5m-5 7.5h5m-5 7.5h5",
  files: "M3 7h16 M15 3l4 4-4 4 M21 17H5 M9 13l-4 4 4 4",
  settings: "M3 7h6 M13 7h8 M3 17h10 M17 17h4 M9 5h4v4H9z M13 15h4v4h-4z",
  collapse: "M14 6l-6 6 6 6",
  expand: "M9 6l6 6-6 6",
};

export function ShellIcon({ name }: { name: keyof typeof strokes }) {
  return (
    <svg className="shell-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={strokes[name]} fill="none" stroke="currentColor"
        strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
