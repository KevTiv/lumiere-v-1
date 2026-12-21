import { useId, useState } from "react"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@lumiere/ui/components/select"

type Choice = { value: string; label: string }
type Props = {
  label: string
  options: readonly Choice[]
  placeholder?: string
  emptyLabel?: string
  name?: string
  required?: boolean
  value?: string
  defaultValue?: string
  onValueChange?: (value: string) => void
}

const emptyChoice = "__formalities_empty__"

/** Keep submitted values identical to the native form contract (including optional empty values). */
export function FormalitySelect({
  label,
  options,
  placeholder = "Select an option",
  emptyLabel,
  name,
  required,
  value,
  defaultValue = "",
  onValueChange,
}: Props) {
  const id = useId()
  const [uncontrolled, setUncontrolled] = useState(defaultValue)
  const selected = value ?? uncontrolled
  // A permission refresh can temporarily remove a selected person or document. Keep the
  // selection for retry, but do not display or submit an option outside the current directory.
  const available = options.some((option) => option.value === selected) ? selected : ""
  const displayed = available || (emptyLabel ? emptyChoice : "")
  return (
    <div className="min-w-0 space-y-1">
      <label htmlFor={id}>{label}</label>
      <Select
        required={required}
        value={displayed}
        onValueChange={(next) => {
          // Ignore the shared Select's native change event when its options are re-mounted.
          if (
            next === displayed ||
            (!options.some((option) => option.value === next) && !(emptyLabel && next === emptyChoice))
          )
            return
          const choice = next === emptyChoice ? "" : next
          setUncontrolled(choice)
          onValueChange?.(choice)
        }}
      >
        <SelectTrigger id={id}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {emptyLabel && <SelectItem value={emptyChoice}>{emptyLabel}</SelectItem>}
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {/* Radix's native select can default to its first item during an option refresh.
          Only the explicit, currently available selection is a submitted value. */}
      {name && <input type="hidden" name={name} value={available} />}
    </div>
  )
}
