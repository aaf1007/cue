import React, {useState} from 'react';

type Props = {
  value: number | undefined; // undefined: empty, the placeholder shows
  onValue: (v: number | undefined) => void; // each complete number typed; undefined when emptied
  field?: string;
  label?: string; // its name, where no label of its own gives one
  step?: number;
  min?: number;
  max?: number;
  placeholder?: string;
  disabled?: boolean;
  onBlur?: () => void;
};

// A number field that shows what's typed while it's being typed in. The doc's value comes back only on
// blur, so a value the panel clamps or rounds (Size % 20–500, a start of 0) never overwrites a number
// half typed: "1" of "150", "1.0" of "1.05". The draft is the field's own value as the browser reports
// it ("" for "1." or "-"), so React never writes over the field mid-number. (A press on the canvas or
// a lane blurs the field first, releaseFocus in util.ts, so a drag never runs under a draft.)
export const NumInput: React.FC<Props> = ({value, onValue, field, label, step, min, max, placeholder, disabled, onBlur}) => {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      type="number"
      data-field={field}
      aria-label={label}
      step={step}
      min={min}
      max={max}
      placeholder={placeholder}
      disabled={disabled}
      value={draft ?? (value == null ? '' : String(Number(value.toFixed(3))))}
      onChange={(e) => {
        const el = e.target;
        setDraft(el.value);
        if (el.validity.badInput) return; // still typing ("1.", "-")
        if (el.value === '') return onValue(undefined);
        const v = Number(el.value);
        if (Number.isFinite(v)) onValue(v);
      }}
      onBlur={() => {
        setDraft(null);
        onBlur?.();
      }}
    />
  );
};
