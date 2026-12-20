import type { CSSProperties } from 'react';
import { Check, Pipette } from 'lucide-react';

interface ColorSwatchesProps {
  colors: string[];
  value: string;
  onChange: (color: string) => void;
  size?: 'sm' | 'md';
}

function contrastColor(hex: string): string {
  const luminance = (value: string): number => {
    const match = /^#?([0-9a-fA-F]{6})$/.exec(value.trim());
    if (!match) return 0;
    const int = parseInt(match[1], 16);
    const channel = (c: number) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return (
      0.2126 * channel((int >> 16) & 0xff) +
      0.7152 * channel((int >> 8) & 0xff) +
      0.0722 * channel(int & 0xff)
    );
  };
  const background = luminance(hex);
  const againstDark = (background + 0.05) / (luminance('#1f1b16') + 0.05);
  const againstLight = (luminance('#fdfbf7') + 0.05) / (background + 0.05);
  return againstDark >= againstLight ? '#1f1b16' : '#fdfbf7';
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
          style={
            {
              background: swatch,
              color: contrastColor(swatch),
              '--swatch-color': swatch,
            } as CSSProperties
          }
          onClick={() => onChange(swatch)}
          aria-label={`Use colour ${swatch}`}
          aria-pressed={value === swatch}
        >
          {value === swatch ? <Check size={icon} /> : null}
        </button>
      ))}
      <label
        className={`color-swatch color-swatch-custom ${box} ${customActive ? 'selected' : ''}`}
        style={
          {
            background: customActive ? value : undefined,
            color: customActive ? contrastColor(value) : undefined,
            '--swatch-color': customActive ? value : 'currentColor',
          } as CSSProperties
        }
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
