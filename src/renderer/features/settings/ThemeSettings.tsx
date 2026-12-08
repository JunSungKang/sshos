import {
  getTheme,
  themes,
  themeIdSchema,
  type ThemeId,
} from "../../../shared/themes";

export function ThemeSettings({
  value,
  disabled,
  change,
}: {
  value: ThemeId;
  disabled: boolean;
  change(action: () => Promise<void>): Promise<void>;
}) {
  const theme = getTheme(value);
  return (
    <section
      className="settings-section appearance-settings"
      aria-labelledby="appearance-heading"
    >
      <div className="settings-section-heading">
        <h3 id="appearance-heading">Themes and colors</h3>
        <p>
          Choose a background pattern and palette. The theme applies immediately and persists after restart.
        </p>
      </div>
      <div className="appearance-layout">
        <div className="appearance-choice">
          <label htmlFor="theme-choice">App theme</label>
          <select
            id="theme-choice"
            aria-label="Theme"
            value={value}
            disabled={disabled}
            onChange={(event) => {
              const next = event.currentTarget.value;
              void change(() =>
                window.sshOS.settings.setTheme(themeIdSchema.parse(next)),
              );
            }}
          >
            {themes.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label} Theme
              </option>
            ))}
          </select>
          <p>{theme.description}</p>
          <small>Applies to Desktop, Console, file explorers, and Settings.</small>
        </div>
        <div
          className="theme-preview"
          aria-label="Preview selected theme"
          style={{
            background: theme.colors.background,
            color: theme.colors.text,
            borderColor: theme.colors.boundary,
          }}
        >
          <div
            className="theme-preview-title"
            style={{ background: theme.colors.raised }}
          >
            <strong>sshOS</strong>
            <span>{theme.scheme === "dark" ? "Dark" : "Light"}</span>
          </div>
          <div className="theme-preview-scene" aria-hidden="true">
            <i className="preview-folder" />
            <div className="preview-window">
              <i />
              <span />
              <span />
            </div>
            <div className="preview-dock">
              <i />
              <i />
              <i />
            </div>
          </div>
          <div className="theme-preview-content">
            <div className="theme-preview-swatches" aria-hidden="true">
              {[
                theme.colors.sidebar,
                theme.colors.surface,
                theme.colors.accent,
                theme.colors.selected,
              ].map((color, index) => (
                <i
                  key={index}
                  style={{
                    background: color,
                    borderColor: theme.colors.boundary,
                  }}
                />
              ))}
            </div>
            <strong>{theme.label}</strong>
            <span
              className="theme-preview-action"
              style={{
                background: theme.colors.accent,
                color: theme.colors.onAccent,
              }}
            >
              Selected theme
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
