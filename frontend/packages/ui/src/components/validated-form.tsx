"use client"

import * as React from "react"
import { createPortal } from "react-dom"
import { useTranslation } from "@lumiere/i18n"

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
type Translate = ReturnType<typeof useTranslation>["t"]
type FieldProblem = { field: Field; control: HTMLElement; host: HTMLElement; id: string; message: string }

const emptyRecord = (field: Field) => field.type === "hidden" && field.hasAttribute("data-required") && !field.value

function problemMessage(field: Field, t: Translate): string | null {
  if (emptyRecord(field)) return field.matches(":disabled") ? null : t("common.validation.required")
  if (!field.willValidate || field.validity.valid) return null
  const { validity } = field
  const input = field as HTMLInputElement
  if (validity.customError) return field.validationMessage
  if (validity.badInput) return t(`common.validation.${field.type === "number" ? "invalidNumber" : "invalidFormat"}`)
  if (validity.valueMissing) return t("common.validation.required")
  if (validity.typeMismatch) return t(`common.validation.${field.type === "url" ? "invalidUrl" : "invalidEmail"}`)
  if (validity.tooShort) return t("common.validation.minLength", { min: input.minLength })
  if (validity.tooLong) return t("common.validation.maxLength", { max: input.maxLength })
  if (validity.rangeUnderflow) return t("common.validation.min", { min: input.min })
  if (validity.rangeOverflow) return t("common.validation.max", { max: input.max })
  if (validity.stepMismatch && Number(input.step || 1) === 1) return t("common.validation.wholeNumber")
  return t("common.validation.invalidFormat")
}

/** Selects, record pickers and the rich text area keep a hidden native field beside the control people use. */
function visibleControl(field: Field): HTMLElement {
  if (field.type !== "hidden" && field.getAttribute("aria-hidden") !== "true") return field
  const candidates = field.parentElement?.querySelectorAll<HTMLElement>("[role=combobox], [role=textbox], [role=checkbox], [role=switch], button")
  return candidates?.[0] ?? field
}

function labelsOf(field: Field, control: HTMLElement): HTMLLabelElement[] {
  const labels = (control as HTMLInputElement).labels ?? field.labels
  if (labels?.length) return [...labels]
  const wrapping = control.closest("label")
  return wrapping ? [wrapping] : []
}

/** The message goes after the whole control, icons and buttons included, and never inside its label. */
function messageAnchor(form: HTMLFormElement, control: HTMLElement, label?: HTMLLabelElement): HTMLElement {
  if (label?.contains(control)) return label
  let anchor = control
  while (label && anchor.parentElement && anchor.parentElement !== form && !anchor.parentElement.contains(label)) anchor = anchor.parentElement
  return anchor.parentElement?.contains(label ?? null) ? anchor : control
}

function markRequiredLabels(form: HTMLFormElement) {
  const marked = new Set<Element>()
  for (const element of form.elements) {
    const field = element as Field
    if (!field.required && !field.hasAttribute("data-required")) continue
    const control = visibleControl(field)
    const label = labelsOf(field, control)[0]
    if (!label || /[*]|\(required\)/.test(label.textContent ?? "")) continue
    let mark = label.querySelector("[data-required-mark]")
    if (!mark) {
      mark = document.createElement("span")
      mark.setAttribute("data-required-mark", "")
      mark.setAttribute("aria-hidden", "true")
      const holder = [...label.children].find((child) => child.contains(control))
      if (holder?.previousSibling) holder.before(mark)
      else label.append(mark)
    }
    marked.add(mark)
  }
  for (const mark of form.querySelectorAll("[data-required-mark]")) if (!marked.has(mark)) mark.remove()
}

function findProblems(form: HTMLFormElement, t: Translate, only?: ReadonlySet<Field>): Array<{ field: Field; message: string }> {
  const groups = new Set<string>()
  return [...form.elements].flatMap((element) => {
    const field = element as Field
    if (!("validity" in field) || (only && !only.has(field))) return []
    const message = problemMessage(field, t)
    if (!message) return []
    // One message for a radio group, under its first option.
    if (field.type === "radio") {
      if (groups.has(field.name)) return []
      groups.add(field.name)
    }
    return [{ field, message }]
  })
}

/**
 * A form that keeps the browser's own rules (`required`, `min`, `type="email"`…) but shows each problem
 * under its field in the reader's language, as ModularForm does, instead of a browser pop-up.
 * Mark the hidden field of a custom picker with `data-required` to include it.
 */
export function ValidatedForm({ onSubmit, children, ref, ...props }: Omit<React.ComponentProps<"form">, "action" | "noValidate">) {
  const { t } = useTranslation()
  const form = React.useRef<HTMLFormElement | null>(null)
  const nextId = React.useRef(0)
  const idBase = React.useId()
  const [problems, setProblems] = React.useState<FieldProblem[]>([])
  React.useImperativeHandle(ref, () => form.current!, [])

  const recheck = React.useCallback(() => {
    setProblems((current) => {
      if (!current.length || !form.current) return current
      const found = new Map(findProblems(form.current, t, new Set(current.map((problem) => problem.field))).map(({ field, message }) => [field, message]))
      const next = current.filter((problem) => found.has(problem.field))
        .map((problem) => found.get(problem.field) === problem.message ? problem : { ...problem, message: found.get(problem.field)! })
      return next.length === current.length && next.every((problem, index) => problem === current[index]) ? current : next
    })
  }, [t])

  React.useEffect(() => {
    const element = form.current!
    markRequiredLabels(element)
    const observer = new MutationObserver(() => {
      markRequiredLabels(element)
      recheck()
    })
    observer.observe(element, { attributeFilter: ["required", "disabled", "value"], childList: true, subtree: true })
    return () => observer.disconnect()
  }, [recheck])

  React.useLayoutEffect(() => {
    const undo = problems.map(({ field, control, host, id }) => {
      const invalid = control.getAttribute("aria-invalid")
      const described = control.getAttribute("aria-describedby")
      control.setAttribute("aria-invalid", "true")
      control.setAttribute("aria-describedby", [described, id].filter(Boolean).join(" "))
      messageAnchor(form.current!, control, labelsOf(field, control)[0]).after(host)
      // Add space only where the surrounding layout has none of its own.
      const spaced = Number.parseFloat(getComputedStyle(host.parentElement!).rowGap) || Number.parseFloat(getComputedStyle(host.previousElementSibling!).marginBottom)
      host.classList.toggle("mt-1.5", !spaced)
      return () => {
        if (invalid === null) control.removeAttribute("aria-invalid")
        else control.setAttribute("aria-invalid", invalid)
        if (described === null) control.removeAttribute("aria-describedby")
        else control.setAttribute("aria-describedby", described)
        host.remove()
      }
    })
    return () => undo.forEach((restore) => restore())
  }, [problems])

  return (
    <form
      {...props}
      ref={form}
      noValidate
      onInput={(event) => {
        props.onInput?.(event)
        recheck()
      }}
      onChange={(event) => {
        props.onChange?.(event)
        recheck()
      }}
      onSubmit={(event) => {
        // Submits from a dialog's own form bubble here through React.
        if (event.target !== event.currentTarget) {
          onSubmit?.(event)
          return
        }
        const found = findProblems(event.currentTarget, t).map(({ field, message }) => ({
          field, message, control: visibleControl(field), host: document.createElement("div"), id: `${idBase}-problem-${nextId.current++}`,
        }))
        for (const { host } of found) host.className = "min-w-0 basis-full"
        setProblems(found)
        if (!found.length) {
          onSubmit?.(event)
          return
        }
        event.preventDefault()
        found[0]!.control.focus()
      }}
    >
      {children}
      {problems.map(({ host, id, message }) => createPortal(
        <p id={id} role="alert" className="flex items-center gap-1 text-xs leading-5 font-normal text-destructive">
          <span aria-hidden="true" className="inline-block size-1 shrink-0 rounded-full bg-destructive" />
          {message}
        </p>,
        host,
        id,
      ))}
    </form>
  )
}
