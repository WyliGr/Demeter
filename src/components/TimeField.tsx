import { useEffect, useId, useState } from 'react';

interface TimeFieldProps {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  label?: string;
  stepMinutes?: number;
}

function isValidTime(value: string): boolean {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  return match !== null;
}

export function normalizeTime(value: string): string | null {
  const match = /^(\d{1,2})[:hH.]?([0-5]\d)?$/.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2] ?? '0');
  if (hours > 23 || minutes > 59) return null;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

export function TimeField({ value, onChange, disabled = false, label, stepMinutes = 30 }: TimeFieldProps) {
  const listId = useId();
  const [text, setText] = useState(value);

  useEffect(() => {
    setText(value);
  }, [value]);

  const options: string[] = [];
  for (let minutes = 0; minutes < 24 * 60; minutes += stepMinutes) {
    options.push(
      `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`,
    );
  }

  function commit() {
    const normalized = normalizeTime(text);
    if (normalized) {
      onChange(normalized);
      setText(normalized);
    } else {
      setText(value);
    }
  }

  return (
    <>
      <input
        className="time-field-input"
        list={listId}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          if (isValidTime(event.target.value)) onChange(event.target.value);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit();
        }}
        placeholder="hh:mm"
        inputMode="numeric"
        disabled={disabled}
        aria-label={label ?? 'Time'}
      />
      <datalist id={listId}>
        {options.map((time) => (
          <option key={time} value={time} />
        ))}
      </datalist>
    </>
  );
}
