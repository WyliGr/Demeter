import { Check, Pipette } from 'lucide-react';

interface ColorSwatchesProps {
  colors: string[];
  value: string;
  onChange: (color: string) => void;
  size?: 'sm' | 'md';
}

export function ColorSwatches({ colors, value, onChange, size = 'md' }: ColorSwatchesProps) {
  const customActive = !colors.includes(value);
  const box = size === 'sm' ? '!h-6 !w-6' : '';
  const icon = size === 'sm' ? 12 : 13;
  return (
    <div className="color-swatches">
      {colors.map((swatch) => (
        <button
          type="button"
          key={swatch}
          className={`color-swatch ${box} ${value === swatch ? 'selected' : ''}`}
          style={{ background: swatch, color: swatch }}
          onClick={() => onChange(swatch)}
          aria-label={`Use colour ${swatch}`}
          aria-pressed={value === swatch}
        >
          {value === swatch ? <Check size={icon} /> : null}
        </button>
      ))}
      <label
        className={`color-swatch color-swatch-custom ${box} ${customActive ? 'selected' : ''}`}
        style={customActive ? { background: value, color: value } : undefined}
        title="Custom colour"
      >
        {customActive ? <Check size={icon} /> : <Pipette size={icon} />}
        <input
          type="color"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-label="Pick a custom colour"
        />
      </label>
    </div>
  );
}
