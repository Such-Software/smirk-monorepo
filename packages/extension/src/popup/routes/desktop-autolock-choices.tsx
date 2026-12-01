export function DesktopAutoLockChoices({ value, options, onChange }: {
  value: number;
  options: readonly { value: number; label: string }[];
  onChange(minutes: number): void;
}) {
  return (
    <fieldset data-testid="settings-autolock-choices" style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
      <legend style={{ padding: 0, marginBottom: 6, fontSize: 12, opacity: 0.8 }}>Auto-lock wallet</legend>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', gap: 6 }}>
        {options.map(option => (
          <label key={option.value} style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 32, fontSize: 13 }}>
            <input
              type="radio"
              name="desktop-auto-lock"
              value={String(option.value)}
              checked={value === option.value}
              data-testid={option.value === 0 ? 'settings-autolock-immediately' : `settings-autolock-${option.value}`}
              onChange={(event) => { if (event.currentTarget.checked) onChange(option.value); }}
            />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
