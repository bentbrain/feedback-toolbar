import { Field, FieldLabel } from './ui/field.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select.js';

export function Choice({
  label,
  value,
  options,
  onChange,
  disabled = false,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <Field>
      <FieldLabel className="text-xs text-secondary-foreground">{label}</FieldLabel>
      <Select
        value={value}
        onValueChange={(next) => {
          if (typeof next === 'string') onChange(next);
        }}
        items={options}
        disabled={disabled}
      >
        <SelectTrigger className="w-full min-w-0 max-w-full bg-card" aria-label={label}>
          <SelectValue data-feedback-content />
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false}>
          {options.map((item) => (
            <SelectItem key={item.value} value={item.value} data-feedback-content>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}
