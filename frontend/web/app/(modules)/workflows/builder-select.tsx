"use client"

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@lumiere/ui/components/select"

interface Props {
  label: string
  value?: string
  options: readonly { value: string; label?: string; disabled?: boolean }[]
  onChange: (value: string) => void
  disabled?: boolean
  className?: string
}

// Radix reserves "" for an unselected trigger. The builder also has selectable
// empty values for clearing a condition or choosing the fallback branch.
const optionId = (value: string) => "option:" + value

export function BuilderSelect({ label, value, options, onChange, disabled, className }: Props) {
  return (
    <Select
      value={value === undefined ? "" : optionId(value)}
      disabled={disabled || options.length === 0}
      onValueChange={(id) => {
        const option = options.find((item) => optionId(item.value) === id)
        if (option && !option.disabled) onChange(option.value)
      }}
    >
      <SelectTrigger aria-label={label} className={className}>
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent>
        {options.map((item) => (
          <SelectItem key={item.value} value={optionId(item.value)} disabled={item.disabled}>
            {item.label ?? item.value}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
