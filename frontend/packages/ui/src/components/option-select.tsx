"use client"

import * as React from "react"
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "./select"

// Radix keeps the empty string for "nothing chosen", so an empty choice such as "All" needs its own value.
const EMPTY = "__empty__"

type OptionProps = React.ComponentProps<"option">
type OptionSelectProps = Omit<React.ComponentProps<typeof SelectTrigger>, "value" | "defaultValue" | "onChange" | "name"> & {
  value?: string | number
  defaultValue?: string
  onValueChange?: (value: string) => void
  name?: string
  required?: boolean
  /** Plain `<option>` and `<optgroup>` elements. */
  children: React.ReactNode
}

function flatten(children: React.ReactNode): React.ReactElement<OptionProps>[] {
  return React.Children.toArray(children).filter((child) => React.isValidElement<OptionProps>(child))
}

const optionValue = ({ value, children }: OptionProps) => String(value ?? React.Children.toArray(children).join(""))

/**
 * The shared Select, written with `<option>` elements. An empty option that is disabled, or that belongs
 * to a required field, is the placeholder; any other empty option can be chosen.
 */
export function OptionSelect({ value, defaultValue, onValueChange, name, required, disabled, children, ...trigger }: OptionSelectProps) {
  const options = flatten(children)
  const empty = options.find((option) => option.type === "option" && optionValue(option.props) === "")
  const chooseEmpty = empty !== undefined && !required && !empty.props.disabled
  // Like a native select, an uncontrolled field without a default starts on its first option.
  const first = value === undefined && defaultValue === undefined ? options[0] : undefined
  const outward = (next: string) => (next === EMPTY ? "" : next)
  const inward = (next: string | number | undefined) => (next === "" && chooseEmpty ? EMPTY : next === undefined ? undefined : String(next))
  const item = (option: React.ReactElement<OptionProps>) => {
    const own = optionValue(option.props)
    if (own === "" && !chooseEmpty) return null
    return <SelectItem key={option.key ?? own} value={own || EMPTY} disabled={option.props.disabled}>{option.props.children}</SelectItem>
  }

  return (
    <Select
      value={inward(value)}
      defaultValue={inward(first ? optionValue(first.props) : defaultValue)}
      onValueChange={(next) => onValueChange?.(outward(next))}
      name={name}
      required={required}
      disabled={disabled}
    >
      <SelectTrigger {...trigger}>
        <SelectValue placeholder={empty?.props.children} />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => option.type === "optgroup" ? (
          <SelectGroup key={option.key}>
            <SelectLabel>{option.props.label}</SelectLabel>
            {flatten(option.props.children).map(item)}
          </SelectGroup>
        ) : item(option))}
      </SelectContent>
    </Select>
  )
}
