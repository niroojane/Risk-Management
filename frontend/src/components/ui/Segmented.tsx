import { cn } from '@/utils/cn';

export interface SegmentedProps<T extends string> {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}

/** A few mutually exclusive choices as one row of buttons (Chart / Table, Normalized / Actual) */
export const Segmented = <T extends string>({ value, options, onChange }: SegmentedProps<T>) => (
  <div className="flex rounded-md border border-border p-0.5 text-xs" role="group">
    {options.map((option) => (
      <button
        key={option.value}
        onClick={() => onChange(option.value)}
        aria-pressed={value === option.value}
        className={cn(
          'rounded px-2.5 py-1',
          value === option.value
            ? 'bg-primary text-primary-foreground'
            : 'text-muted-foreground hover:bg-accent'
        )}
      >
        {option.label}
      </button>
    ))}
  </div>
);
