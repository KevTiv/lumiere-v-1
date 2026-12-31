"use client"

import * as React from "react"
import { useTranslation } from "@lumiere/i18n"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"


import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Checkbox } from "@/components/ui/checkbox"
import { Switch } from "@/components/ui/switch"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Slider } from "@/components/ui/slider"
import { Badge } from "@/components/ui/badge"
import { Calendar } from "@/components/ui/calendar"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { CalendarIcon, X, Bot } from "lucide-react"
import { format } from "date-fns"
import type { ParsedFormField, FieldOption } from "../config/types"
import { isPlainTextareaField } from "../../lib/form-types"
import { FileUploadField } from "../../components/file-upload-field"
import {
  radixSelectControlledValue,
  radixSelectItemValue,
  storedValueFromRadixSelect,
} from "../utils/radix-select-empty-value"

// ═════════════════════════════════════════════════════════════════════════════
// FIELD RENDERER COMPONENT
// ═════════════════════════════════════════════════════════════════════════════

interface FormFieldRendererProps {
  field: ParsedFormField
  value: unknown
  onChange: (value: unknown) => void
  onBlur?: () => void
  error?: string
  disabled?: boolean
}

export function FormFieldRenderer({
  field,
  value,
  onChange,
  onBlur,
  error,
  disabled,
}: FormFieldRendererProps) {
  const { t } = useTranslation()
  const fileInputId = React.useId()
  const renderField = () => {
    switch (field.type) {
      case "Text":
      case "Email":
      case "Password":
      case "Tel":
      case "Url":
        return (
          <Input
            type={field.type.toLowerCase()}
            placeholder={field.placeholder}
            value={(value as string) || ""}
            onChange={(e) => onChange(e.target.value)}
            onBlur={onBlur}
            disabled={disabled}
            aria-invalid={Boolean(error)}
            className={cn(error && "border-destructive")}
          />
        )

      case "Textarea":
        return (
          <Textarea
            variant={isPlainTextareaField({ name: field.name }) ? "plain" : "rich"}
            placeholder={field.placeholder}
            value={(value as string) || ""}
            onChange={(e) => onChange(e.target.value)}
            onBlur={onBlur}
            disabled={disabled}
            aria-invalid={Boolean(error)}
            className={cn(error && "border-destructive", "min-h-[100px]")}
          />
        )

      case "Number":
        return (
          <Input
            type="number"
            placeholder={field.placeholder}
            value={(value as number) || ""}
            onChange={(e) => onChange(e.target.value === "" ? "" : Number(e.target.value))}
            onBlur={onBlur}
            disabled={disabled}
            aria-invalid={Boolean(error)}
            className={cn(error && "border-destructive")}
          />
        )

      case "Select":
        return (
          <Select
            value={radixSelectControlledValue(value as string | undefined, field.options)}
            onValueChange={(v) => onChange(storedValueFromRadixSelect(v))}
            disabled={disabled}
          >
            <SelectTrigger aria-invalid={Boolean(error)} className={cn(error && "border-destructive")}>
              <SelectValue placeholder={field.placeholder || "Select..."} />
            </SelectTrigger>
            <SelectContent>
              {field.options?.map((option, idx) => (
                <SelectItem
                  key={`${radixSelectItemValue(option, idx)}-${idx}`}
                  value={radixSelectItemValue(option, idx)}
                  disabled={option.disabled}
                >
                  <div className="flex items-center gap-2">
                    {option.color && (
                      <div
                        className="w-2 h-2 rounded-full"
                        style={{ backgroundColor: option.color }}
                      />
                    )}
                    {option.label}
                  </div>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )

      case "MultiSelect":
        return (
          <MultiSelectField
            options={field.options || []}
            value={(value as string[]) || []}
            onChange={onChange}
            placeholder={field.placeholder}
            disabled={disabled}
          />
        )

      case "Checkbox":
        return (
          <Checkbox
            checked={(value as boolean) || false}
            onCheckedChange={onChange}
            disabled={disabled}
            aria-invalid={Boolean(error)}
          />
        )

      case "Switch":
        return (
          <Switch
            checked={(value as boolean) || false}
            onCheckedChange={onChange}
            disabled={disabled}
            aria-invalid={Boolean(error)}
          />
        )

      case "Radio":
        return (
          <RadioGroup
            value={(value as string) || ""}
            onValueChange={onChange}
            disabled={disabled}
            aria-invalid={Boolean(error)}
            className="flex flex-col gap-2"
          >
            {field.options?.map((option) => (
              <div key={option.value} className="flex items-center space-x-2">
                <RadioGroupItem value={option.value} id={`${field.fieldId}-${option.value}`} />
                <label
                  htmlFor={`${field.fieldId}-${option.value}`}
                  className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70 flex items-center gap-2"
                >
                  {option.color && (
                    <div
                      className="w-2 h-2 rounded-full"
                      style={{ backgroundColor: option.color }}
                    />
                  )}
                  {option.label}
                </label>
              </div>
            ))}
          </RadioGroup>
        )

      case "Date":
        return (
          <DatePicker
            value={(value as string) || ""}
            onChange={onChange}
            disabled={disabled}
            invalid={Boolean(error)}
          />
        )

      case "DateTime":
        return (
          <DateTimePicker
            value={(value as string) || ""}
            onChange={onChange}
            disabled={disabled}
            invalid={Boolean(error)}
          />
        )

      case "Rating":
        return (
          <RatingField
            value={(value as number) || 0}
            onChange={onChange}
            max={field.validation?.max || 5}
            disabled={disabled}
          />
        )

      case "Slider":
        return (
          <div className="space-y-2">
            <Slider
              value={[(value as number) || field.validation?.min || 0]}
              onValueChange={(next) => {
                const v = Array.isArray(next) ? next[0] : next
                onChange(v)
              }}
              min={field.validation?.min || 0}
              max={field.validation?.max || 10}
              step={1}
              disabled={disabled}
            />
            <div className="flex justify-between text-xs text-muted-foreground">
              <span>{field.validation?.min || 0}</span>
              <span className="font-medium">
                {String((value as number) || field.validation?.min || 0)}
              </span>
              <span>{field.validation?.max || 10}</span>
            </div>
          </div>
        )

      case "Tags":
        return (
          <TagsField
            value={(value as string[]) || []}
            onChange={onChange}
            placeholder={field.placeholder}
            disabled={disabled}
            invalid={Boolean(error)}
          />
        )

      case "File": {
        const selected: File[] = Array.isArray(value) ? value : []
        return (
          <FileUploadField
            id={fileInputId}
            name={field.name}
            aria-label={field.label}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? `${fileInputId}-error` : undefined}
            multiple
            required={field.validation?.required}
            files={selected.map((file, index) => ({ id: String(index), name: file.name, size: file.size, mimetype: file.type }))}
            onSelect={(files) => onChange([...selected, ...files])}
            onRemove={(id) => onChange(selected.filter((_, index) => String(index) !== id))}
            chooseLabel={t("common.form.file.chooseMultiple", { defaultValue: "Choose files" })}
            removeLabel={(name) => t("common.form.file.remove", { name, defaultValue: "Remove {{name}}" })}
            status={selected.length
              ? t("common.form.file.selected", { defaultValue: "Selected for submission" })
              : undefined}
            onBlur={onBlur}
            disabled={disabled}
          />
        )
      }

      case "UserSelect":
        return (
          <UserSelectField
            options={field.options || []}
            value={(value as string) || ""}
            onChange={onChange}
            disabled={disabled}
            invalid={Boolean(error)}
          />
        )

      default:
        return (
          <Input
            placeholder="Unsupported field type"
            disabled
            value={`Unsupported: ${field.type}`}
          />
        )
    }
  }

  return (
    <div className="space-y-2">
      {renderField()}
      {field.aiSuggestions && field.aiSuggestions.length > 0 && (
        <AISuggestions
          suggestions={field.aiSuggestions}
          onSelect={(suggestion) => onChange(suggestion)}
        />
      )}
      {error && <p id={field.type === "File" ? `${fileInputId}-error` : undefined} className="text-sm text-destructive">{error}</p>}
    </div>
  )
}

// ═════════════════════════════════════════════════════════════════════════════
// SUB-COMPONENTS
// ═════════════════════════════════════════════════════════════════════════════

function MultiSelectField({
  options,
  value,
  onChange,
  placeholder: _placeholder,
  disabled,
}: {
  options: FieldOption[]
  value: string[]
  onChange: (value: string[]) => void
  placeholder?: string
  disabled?: boolean
}) {
  const toggleOption = (optionValue: string) => {
    if (value.includes(optionValue)) {
      onChange(value.filter((v) => v !== optionValue))
    } else {
      onChange([...value, optionValue])
    }
  }

  return (
    <div className="flex flex-wrap gap-2">
      {options.map((option) => (
        <Badge
          key={option.value}
          variant={value.includes(option.value) ? "default" : "outline"}
          className={cn(
            "cursor-pointer transition-colors",
            disabled && "cursor-not-allowed opacity-50"
          )}
          onClick={() => !disabled && toggleOption(option.value)}
        >
          {option.color && (
            <div
              className="w-2 h-2 rounded-full mr-1"
              style={{ backgroundColor: option.color }}
            />
          )}
          {option.label}
        </Badge>
      ))}
    </div>
  )
}

function DatePicker({
  value,
  onChange,
  disabled,
  invalid,
}: {
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  invalid?: boolean
}) {
  const date = value ? new Date(value) : undefined

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            variant="outline"
            aria-invalid={invalid}
            className={cn(
              "w-full justify-start text-left font-normal",
              !value && "text-muted-foreground",
              invalid && "border-destructive",
            )}
            disabled={disabled}
          >
            <CalendarIcon className="mr-2 h-4 w-4" />
            {date ? format(date, "PPP") : <span>Pick a date</span>}
          </Button>
        }
      />
      <PopoverContent className="w-auto p-0" align="start">
        <Calendar
          mode="single"
          selected={date}
          onSelect={(d) => onChange(d ? d.toISOString() : "")}
          initialFocus
        />
      </PopoverContent>
    </Popover>
  )
}

function DateTimePicker({
  value,
  onChange,
  disabled,
  invalid,
}: {
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  invalid?: boolean
}) {
  const date = value ? new Date(value) : undefined

  return (
    <div className="flex gap-2">
      <Popover>
        <PopoverTrigger
          render={
            <Button
              variant="outline"
              aria-invalid={invalid}
              className={cn(
                "flex-1 justify-start text-left font-normal",
                !value && "text-muted-foreground",
                invalid && "border-destructive",
              )}
              disabled={disabled}
            >
              <CalendarIcon className="mr-2 h-4 w-4" />
              {date ? format(date, "PPP") : <span>Pick date</span>}
            </Button>
          }
        />
        <PopoverContent className="w-auto p-0" align="start">
          <Calendar
            mode="single"
            selected={date}
            onSelect={(d) => {
              if (d) {
                const currentDate = date || new Date()
                d.setHours(currentDate.getHours(), currentDate.getMinutes())
                onChange(d.toISOString())
              } else {
                onChange("")
              }
            }}
            initialFocus
          />
        </PopoverContent>
      </Popover>
      <Input
        type="time"
        aria-invalid={invalid}
        className={cn("w-[140px]", invalid && "border-destructive")}
        disabled={disabled}
        value={date ? format(date, "HH:mm") : ""}
        onChange={(e) => {
          if (date && e.target.value) {
            const [hours, minutes] = e.target.value.split(":")
            const newDate = new Date(date)
            newDate.setHours(parseInt(hours), parseInt(minutes))
            onChange(newDate.toISOString())
          }
        }}
      />
    </div>
  )
}

function RatingField({
  value,
  onChange,
  max,
  disabled,
}: {
  value: number
  onChange: (value: number) => void
  max: number
  disabled?: boolean
}) {
  return (
    <div className="flex gap-1">
      {Array.from({ length: max }, (_, i) => i + 1).map((star) => (
        <button
          key={star}
          type="button"
          disabled={disabled}
          className={cn(
            "text-2xl transition-colors",
            star <= value ? "text-warning" : "text-muted-foreground",
            disabled && "cursor-not-allowed"
          )}
          onClick={() => onChange(star)}
        >
          ★
        </button>
      ))}
    </div>
  )
}

function TagsField({
  value,
  onChange,
  placeholder,
  disabled,
  invalid,
}: {
  value: string[]
  onChange: (value: string[]) => void
  placeholder?: string
  disabled?: boolean
  invalid?: boolean
}) {
  const [inputValue, setInputValue] = React.useState("")

  const addTag = () => {
    if (inputValue.trim() && !value.includes(inputValue.trim())) {
      onChange([...value, inputValue.trim()])
      setInputValue("")
    }
  }

  const removeTag = (tagToRemove: string) => {
    onChange(value.filter((tag) => tag !== tagToRemove))
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {value.map((tag) => (
          <Badge key={tag} variant="secondary" className="gap-1">
            {tag}
            {!disabled && (
              <X
                className="size-3.5 cursor-pointer"
                onClick={() => removeTag(tag)}
              />
            )}
          </Badge>
        ))}
      </div>
      {!disabled && (
        <div className="flex gap-2">
          <Input
            placeholder={placeholder || "Add tag..."}
            value={inputValue}
            aria-invalid={invalid}
            className={cn(invalid && "border-destructive")}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault()
                addTag()
              }
            }}
          />
          <Button type="button" variant="outline" onClick={addTag}>
            Add
          </Button>
        </div>
      )}
    </div>
  )
}

function UserSelectField({
  options,
  value,
  onChange,
  disabled,
  invalid,
}: {
  options: FieldOption[]
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  invalid?: boolean
}) {
  const selectedIsAvailable = options.some(option => option.value === value)
  const displayOptions = value && !selectedIsAvailable
    ? [
        ...options,
        {
          value,
          label: `Unavailable user (${value.length > 10 ? `${value.slice(0, 8)}…` : value})`,
          disabled: true,
        },
      ]
    : options
  const hasSelectableUser = displayOptions.some(option => !option.disabled)

  return (
    <Select
      value={radixSelectControlledValue(value, displayOptions)}
      onValueChange={(next) => onChange(storedValueFromRadixSelect(next))}
      disabled={disabled || !hasSelectableUser}
    >
      <SelectTrigger aria-invalid={invalid} className={cn(invalid && "border-destructive")}>
        <SelectValue placeholder={options.length > 0 ? "Select user..." : "No users available"} />
      </SelectTrigger>
      <SelectContent>
        {displayOptions.map((option, index) => (
          <SelectItem
            key={`${radixSelectItemValue(option, index)}-${index}`}
            value={radixSelectItemValue(option, index)}
            disabled={option.disabled}
          >
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function AISuggestions({
  suggestions,
  onSelect,
}: {
  suggestions: string[]
  onSelect: (suggestion: string) => void
}) {
  return (
    <div className="flex items-center gap-2 flex-wrap">
      <Bot className="size-3.5 text-primary" aria-hidden="true" />
      <span className="text-xs text-muted-foreground">Suggestions:</span>
      {suggestions.map((suggestion, index) => (
        <button
          key={index}
          type="button"
          onClick={() => onSelect(suggestion)}
          className="text-xs text-primary hover:underline"
        >
          {suggestion}
        </button>
      ))}
    </div>
  )
}
