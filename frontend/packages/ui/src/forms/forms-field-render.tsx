"use client"

import type { FocusEvent } from "react"
import { useTranslation } from "@lumiere/i18n"
import { cn } from "../lib/utils"
import type { FormField, FormValues } from "../lib/form-types"
import { fieldWidthClasses, isPlainTextareaField } from "../lib/form-types"
import { Input } from "../components/input"
import { FileUploadField } from "../components/file-upload-field"
import { Textarea } from "../components/textarea"
import { NumericInput } from "../components/numeric-input"
import { Checkbox } from "../components/checkbox"
import { Switch } from "../components/switch"
import { Label } from "../components/label"
import { ExplainPopover } from "../components/contextual-help"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/select"
import { RecordPicker } from "../components/record-picker"
import { MultiRecordPicker } from "../components/multi-record-picker"
import { DatePicker, DateTimePicker } from "../components/date-picker"
import {
  radixSelectControlledValue,
  radixSelectItemValue,
  storedValueFromRadixSelect,
} from "./utils/radix-select-empty-value"

const inputBase =
  "border-input focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:border-ring transition-colors duration-150"

function autoCompleteForField(field: FormField): string | undefined {
  if (field.autoComplete) return field.autoComplete
  if (field.type === "email") return "email"
  if (field.type === "tel") return "tel"
  if (field.type === "url") return "url"
  if (field.type === "password") return "off"
  return undefined
}

function inputModeForField(field: FormField): FormField["inputMode"] {
  if (field.inputMode) return field.inputMode
  if (field.type === "tel") return "tel"
  if (field.type === "url") return "url"
  if (field.type === "number") return "decimal"
  return undefined
}

interface FormFieldRendererProps {
  field: FormField
  values?: FormValues
  value: unknown
  onChange: (value: unknown) => void
  onBlur?: (event: FocusEvent<HTMLDivElement>) => void
  error?: string
  alignControl?: boolean
  aiSuggestion?: {
    confidence: number
    note?: string
  }
}

export function FormFieldRenderer({
  field,
  values,
  value,
  onChange,
  onBlur,
  error,
  alignControl,
  aiSuggestion,
}: FormFieldRendererProps) {
  const { t } = useTranslation()
  const width = field.width || "full"
  const recoveryId = field.recoveryHelp ? `${field.id}-recovery` : undefined
  const errorId = error ? `${field.id}-error` : undefined
  const describedBy = [recoveryId, errorId].filter(Boolean).join(" ") || undefined

  const baseHelp =
    typeof field.help === "string"
      ? { title: field.label || field.name, description: field.help }
      : field.help
        ? { title: field.help.title || field.label || field.name, ...field.help }
        : null
  const helpConfig = baseHelp
    ? field.description && field.description !== baseHelp.description
      ? {
          ...baseHelp,
          description: (
            <>
              <span>{baseHelp.description}</span>
              <span className="mt-1.5 block">{field.description}</span>
            </>
          ),
        }
      : baseHelp
    : field.description
      ? { title: field.label || field.name, description: field.description }
      : null

  const renderField = () => {
    switch (field.type) {
      case "text":
      case "email":
      case "password":
      case "tel":
      case "url":
        return (
          <Input
            id={field.id}
            name={field.name}
            data-testid={`form-field-${field.name}`}
            type={field.type}
            placeholder={field.placeholder}
            value={(value as string) || ""}
            onChange={(e) => onChange(e.target.value)}
            disabled={field.disabled}
            required={field.required}
            autoComplete={autoCompleteForField(field)}
            inputMode={inputModeForField(field)}
            aria-invalid={!!error}
            aria-describedby={describedBy}
            className={cn(inputBase, error && "border-destructive focus-visible:ring-destructive/20")}
          />
        )

      case "number":
        return (
          <Input
            id={field.id}
            name={field.name}
            data-testid={`form-field-${field.name}`}
            type="number"
            placeholder={field.placeholder}
            value={(value as number) ?? ""}
            onChange={(e) => {
              const next = e.target.valueAsNumber
              onChange(Number.isNaN(next) ? "" : next)
            }}
            disabled={field.disabled}
            required={field.required}
            step={field.step}
            min={field.validation?.min}
            max={field.validation?.max}
            inputMode={inputModeForField(field)}
            aria-invalid={!!error}
            aria-describedby={describedBy}
            className={cn(inputBase, error && "border-destructive focus-visible:ring-destructive/20")}
          />
        )

      case "money":
      case "percent":
      case "quantity":
        return (
          <NumericInput
            id={field.id}
            name={field.name}
            data-testid={`form-field-${field.name}`}
            kind={field.type}
            currency={field.type === "money" ? field.currency : undefined}
            unit={field.type === "quantity" ? field.unit : undefined}
            decimals={field.decimals}
            placeholder={field.placeholder}
            value={value}
            onValueChange={onChange}
            disabled={field.disabled}
            required={field.required}
            aria-invalid={!!error}
            aria-describedby={describedBy}
            className={cn(inputBase, error && "border-destructive focus-visible:ring-destructive/20")}
          />
        )

      case "textarea":
        return (
          <Textarea
            variant={isPlainTextareaField(field) ? "plain" : "rich"}
            id={field.id}
            name={field.name}
            data-testid={`form-field-${field.name}`}
            placeholder={field.placeholder}
            value={(value as string) || ""}
            onChange={(e) => onChange(e.target.value)}
            disabled={field.disabled}
            required={field.required}
            rows={field.rows || 3}
            aria-invalid={!!error}
            aria-describedby={describedBy}
            className={cn(
              inputBase,
              "min-h-[80px] resize-none",
              error && "border-destructive focus-visible:ring-destructive/20"
            )}
          />
        )

      case "select":
        if (field.searchable) {
          return (
            <RecordPicker
              id={field.id}
              value={typeof value === "string" || typeof value === "number" || typeof value === "bigint" ? String(value) : ""}
              onChange={onChange}
              options={field.options}
              unavailableLabel={(missing) => t("common.form.unavailableSelection", { value: missing, defaultValue: "Unavailable selection: {{value}}" })}
              placeholder={field.placeholder}
              disabled={field.disabled}
              invalid={!!error}
              data-testid={`form-field-${field.name}`}
              aria-describedby={describedBy}
              createLabel={field.quickCreate?.label}
              onCreateNew={field.quickCreate
                ? async (name) => onChange(await field.quickCreate!.create(name))
                : undefined}
            />
          )
        }
        return (
          <Select
            value={radixSelectControlledValue(value as string | undefined, field.options)}
            onValueChange={(v) => onChange(storedValueFromRadixSelect(v))}
            disabled={field.disabled}
          >
            <SelectTrigger
              id={field.id}
              data-testid={`form-field-${field.name}`}
              className={cn(
                "w-full",
                inputBase,
                error && "border-destructive focus-visible:ring-destructive/20"
              )}
              aria-invalid={!!error}
              aria-describedby={describedBy}
            >
              <SelectValue placeholder={field.placeholder || "Select..."} />
            </SelectTrigger>
            <SelectContent>
              {field.options.map((option, idx) => (
                <SelectItem
                  key={`${radixSelectItemValue(option, idx)}-${idx}`}
                  value={radixSelectItemValue(option, idx)}
                  disabled={option.disabled}
                >
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )

      case "multiselect":
        // Disabled and no-longer-listed values stay selected as locked chips.
        return (
          <MultiRecordPicker
            id={field.id}
            value={Array.isArray(value) ? value : []}
            onChange={onChange}
            options={field.options}
            placeholder={field.placeholder || t("common.form.multiSelect.placeholder", { defaultValue: "Add..." })}
            searchPlaceholder={t("common.form.multiSelect.search", { defaultValue: "Search..." })}
            emptyText={t("common.form.multiSelect.empty", { defaultValue: "No matches" })}
            removeLabel={(label) => t("common.form.multiSelect.remove", { value: label, defaultValue: "Remove {{value}}" })}
            unavailableLabel={(missing) => t("common.form.unavailableSelection", { value: missing, defaultValue: "Unavailable selection: {{value}}" })}
            disabled={field.disabled}
            invalid={!!error}
            data-testid={`form-field-${field.name}`}
            aria-describedby={describedBy}
          />
        )

      case "checkbox":
        return (
          <div className="flex items-center gap-3 pt-2">
            <Checkbox
              id={field.id}
              data-testid={`form-field-${field.name}`}
              aria-label={field.label}
              checked={(value as boolean) || false}
              onCheckedChange={onChange}
              disabled={field.disabled}
              aria-invalid={!!error}
              aria-describedby={describedBy}
            />
            {field.label && (
              <div className="flex min-w-0 items-center gap-1.5">
                <Label
                  htmlFor={field.id}
                  className="text-sm text-muted-foreground cursor-pointer"
                >
                  {field.label}
                </Label>
                {helpConfig ? (
                  <ExplainPopover
                    title={helpConfig.title}
                    description={helpConfig.description}
                    formula={helpConfig.formula}
                    learnMoreHref={helpConfig.learnMoreHref}
                    learnMoreLabel={helpConfig.learnMoreLabel}
                  />
                ) : null}
              </div>
            )}
          </div>
        )

      case "switch":
        return (
          <div className="flex items-center justify-between gap-(--section-gap) rounded-(--control-radius) border border-border bg-card px-3 py-2.5 shadow-xs">
            <div className="flex min-w-0 items-center gap-1.5">
              {field.label && (
                <Label
                  htmlFor={field.id}
                  className="cursor-pointer text-sm font-medium text-foreground"
                >
                  {field.label}
                </Label>
              )}
              {helpConfig ? (
                <ExplainPopover
                  title={helpConfig.title}
                  description={helpConfig.description}
                  formula={helpConfig.formula}
                  learnMoreHref={helpConfig.learnMoreHref}
                  learnMoreLabel={helpConfig.learnMoreLabel}
                />
              ) : null}
            </div>
            <Switch
              id={field.id}
              data-testid={`form-field-${field.name}`}
              aria-label={field.label}
              checked={(value as boolean) || false}
              onCheckedChange={onChange}
              disabled={field.disabled}
              aria-invalid={!!error}
              aria-describedby={describedBy}
            />
          </div>
        )

      case "radio":
        return (
          <div
            className={cn(
              "flex gap-2 pt-1",
              field.layout === "vertical" ? "flex-col" : "flex-row flex-wrap"
            )}
          >
            {field.options.map((option) => {
              const selected = value === option.value
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  data-testid={`form-field-${field.name}-${option.value}`}
                  aria-checked={selected}
                  disabled={field.disabled || option.disabled}
                  onClick={() => onChange(option.value)}
                  className={cn(
                    "min-h-(--control-height) rounded-(--control-radius) border px-3 py-(--control-padding-y) text-sm font-medium transition-colors duration-150 pointer-coarse:min-h-11",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/20",
                    selected
                      ? "border-primary bg-primary text-primary-foreground"
                      : "bg-background text-foreground border-input hover:bg-muted/50",
                    (field.disabled || option.disabled) && "opacity-50 cursor-not-allowed"
                  )}
                >
                  {option.label}
                </button>
              )
            })}
          </div>
        )

      case "date":
      case "datetime": {
        const Picker = field.type === "datetime" ? DateTimePicker : DatePicker
        return (
          <Picker
            id={field.id}
            name={field.name}
            data-testid={`form-field-${field.name}`}
            value={(value as string) || ""}
            onChange={(next) => onChange(next)}
            min={field.minDate}
            max={field.maxDate}
            timeZone={field.timeZone}
            disabled={field.disabled}
            required={field.required}
            aria-invalid={!!error}
            aria-describedby={describedBy}
            className={cn(inputBase, error && "border-destructive focus-visible:ring-destructive/20")}
          />
        )
      }

      case "time":
        return (
          <Input
            id={field.id}
            name={field.name}
            data-testid={`form-field-${field.name}`}
            type="time"
            value={(value as string) || ""}
            onChange={(e) => onChange(e.target.value)}
            min={field.minDate}
            max={field.maxDate}
            disabled={field.disabled}
            required={field.required}
            aria-invalid={!!error}
            aria-describedby={describedBy}
            className={cn(inputBase, error && "border-destructive focus-visible:ring-destructive/20")}
          />
        )

      case "file": {
        const selected: File[] = Array.isArray(value)
          ? value
          : typeof FileList !== "undefined" && value instanceof FileList ? Array.from(value) : []
        return (
          <FileUploadField
            id={field.id}
            name={field.name}
            aria-label={field.label}
            data-testid={`form-field-${field.name}`}
            accept={field.accept}
            multiple={field.multiple}
            onSelect={onChange}
            files={selected.map((file, index) => ({ id: String(index), name: file.name, size: file.size, mimetype: file.type }))}
            onRemove={(id) => {
              const remaining = selected.filter((_, index) => String(index) !== id)
              onChange(remaining.length ? remaining : field.defaultValue)
            }}
            chooseLabel={field.multiple
              ? t("common.form.file.chooseMultiple", { defaultValue: "Choose files" })
              : t("common.form.file.choose", { defaultValue: "Choose file" })}
            removeLabel={(name) => t("common.form.file.remove", { name, defaultValue: "Remove {{name}}" })}
            status={selected.length
              ? t("common.form.file.selected", { defaultValue: "Selected for submission" })
              : undefined}
            disabled={field.disabled}
            required={field.required}
            aria-invalid={!!error}
            aria-describedby={describedBy}
          />
        )
      }

      case "hidden":
        return (
          <input data-testid={`form-field-${field.name}`} type="hidden" name={field.name} value={(value as string) || ""} />
        )

      case "custom": {
        const CustomComponent = field.component
        return (
          <CustomComponent
            field={field}
            values={values}
            value={value}
            onChange={onChange}
            error={error}
          />
        )
      }

      default:
        return null
    }
  }

  // Don't render wrapper for hidden fields
  if (field.type === "hidden") {
    return renderField()
  }

  // Checkbox and switch handle their own labels
  const showLabel = field.type !== "checkbox" && field.type !== "switch"

  return (
    <div
      data-form-field={field.name}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          onBlur?.(event)
        }
      }}
      className={cn(
        fieldWidthClasses[width] ?? "col-span-12",
        "rounded-md",
        alignControl ? "row-span-2 grid grid-rows-subgrid gap-y-1.5" : "space-y-1.5",
        aiSuggestion && "border border-info/30 bg-info/5 p-2",
        field.className,
      )}
    >
      {showLabel && field.label && (
        <div className="flex min-w-0 items-center gap-1.5">
          <Label
            htmlFor={field.id}
            className="min-w-0 text-sm font-medium text-foreground [overflow-wrap:anywhere]"
          >
            {field.label}
            {field.required && <span className="ml-1 text-muted-foreground" aria-label="required">*</span>}
          </Label>
          {helpConfig ? (
            <ExplainPopover
              title={helpConfig.title}
              description={helpConfig.description}
              formula={helpConfig.formula}
              learnMoreHref={helpConfig.learnMoreHref}
              learnMoreLabel={helpConfig.learnMoreLabel}
            />
          ) : null}
        </div>
      )}
      <div className={cn("min-w-0 space-y-1.5", alignControl && "row-start-2")}>
        {renderField()}
        {field.recoveryHelp && (
          <div id={recoveryId} className="space-y-1 text-xs leading-5 text-muted-foreground">
            <p>{field.recoveryHelp.message}</p>
            {field.recoveryHelp.retry && (
              <button type="button" onClick={field.recoveryHelp.retry.onRetry} className="inline-block font-medium text-primary underline underline-offset-4 pointer-coarse:py-3">
                {field.recoveryHelp.retry.label}
              </button>
            )}
            {field.recoveryHelp.action && (
              <a
                href={field.recoveryHelp.action.href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-block font-medium text-primary underline underline-offset-4 pointer-coarse:py-3"
              >
                {field.recoveryHelp.action.label}{" "}
                <span>({t("common.form.setupOpensNewTab", { defaultValue: "opens in a new tab" })})</span>
              </a>
            )}
          </div>
        )}
        {error && (
          <p id={errorId} className="flex items-center gap-1 text-xs leading-5 text-destructive" role="alert">
            <span className="inline-block h-1 w-1 flex-shrink-0 rounded-full bg-destructive" />
            {error}
          </p>
        )}
        {aiSuggestion ? (
          <p className="text-xs leading-5 text-info">
            AI suggestion applied ({Math.round(aiSuggestion.confidence * 100)}% confidence)
            {aiSuggestion.note ? `: ${aiSuggestion.note}` : ""}
          </p>
        ) : null}
      </div>
    </div>
  )
}
