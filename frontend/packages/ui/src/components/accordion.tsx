"use client"

import * as React from "react"
import { Accordion as AccordionPrimitive } from "@base-ui/react/accordion"
import { ChevronDown } from "lucide-react"

import { cn } from "@/lib/utils"

type AccordionCompatProps = Omit<AccordionPrimitive.Root.Props, "value" | "defaultValue" | "onValueChange"> & {
  type?: "single" | "multiple"
  collapsible?: boolean
  value?: string | string[]
  defaultValue?: string | string[]
  onValueChange?: (value: any) => void
}

function Accordion({
  type,
  collapsible: _collapsible,
  multiple,
  value,
  defaultValue,
  onValueChange,
  ...props
}: AccordionCompatProps) {
  const isMultiple = multiple ?? type === "multiple"
  const normalizedValue = value === undefined ? undefined : Array.isArray(value) ? value : value ? [value] : []
  const normalizedDefault =
    defaultValue === undefined ? undefined : Array.isArray(defaultValue) ? defaultValue : defaultValue ? [defaultValue] : []

  return (
    <AccordionPrimitive.Root
      data-slot="accordion"
      multiple={isMultiple}
      value={normalizedValue}
      defaultValue={normalizedDefault}
      onValueChange={
        onValueChange
          ? (next) => onValueChange(isMultiple ? next : (next[0] ?? ""))
          : undefined
      }
      {...props}
    />
  )
}

function AccordionItem({ className, ...props }: AccordionPrimitive.Item.Props) {
  return (
    <AccordionPrimitive.Item
      data-slot="accordion-item"
      className={cn("border-b", className)}
      {...props}
    />
  )
}

function AccordionTrigger({ className, children, ...props }: AccordionPrimitive.Trigger.Props) {
  return (
    <AccordionPrimitive.Header className="flex">
      <AccordionPrimitive.Trigger
        data-slot="accordion-trigger"
        className={cn(
          "flex flex-1 items-center justify-between py-4 font-medium transition-colors hover:underline [&[data-panel-open]>svg]:rotate-180",
          className,
        )}
        {...props}
      >
        {children}
        <ChevronDown className="h-4 w-4 shrink-0 transition-transform duration-200" />
      </AccordionPrimitive.Trigger>
    </AccordionPrimitive.Header>
  )
}

function AccordionContent({ className, children, ...props }: AccordionPrimitive.Panel.Props) {
  return (
    <AccordionPrimitive.Panel
      data-slot="accordion-content"
      className="overflow-hidden text-sm transition-[height,opacity] data-closed:animate-accordion-up data-open:animate-accordion-down"
      {...props}
    >
      <div className={cn("pb-4 pt-0", className)}>{children}</div>
    </AccordionPrimitive.Panel>
  )
}

export { Accordion, AccordionItem, AccordionTrigger, AccordionContent }
