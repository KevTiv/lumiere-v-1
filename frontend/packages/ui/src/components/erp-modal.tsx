"use client"

import type * as React from "react"
import { useTranslation } from "@lumiere/i18n"

import { cn } from "@lumiere/ui/lib/utils"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./dialog"
import {
  modalActionsClass,
  modalBodyClass,
  modalContainedBodyClass,
  modalFooterClass,
  modalRegionClass,
  modalSurfaceClass,
} from "./erp-modal-styles"
import { mergeOverlayClassName } from "./overlay-sizes"

const stackSpacing = {
  standard: "gap-(--section-gap)",
  compact: "gap-3",
} as const

type ModalSpacing = keyof typeof stackSpacing

type ErpModalContentProps = Omit<React.ComponentProps<typeof DialogContent>, "layout"> & {
  "data-testid"?: string
}

function ErpModalContent({ className, closeLabel, viewport, ...props }: ErpModalContentProps) {
  const { t } = useTranslation()
  return (
    <DialogContent
      data-erp-modal=""
      layout="bounded"
      viewport={viewport}
      closeLabel={closeLabel ?? t("common.close", { defaultValue: "Close" })}
      className={mergeOverlayClassName(
        cn(
          "gap-0 p-0",
          modalSurfaceClass,
          viewport === "fullscreen" && "rounded-none",
        ),
        className,
      )}
      {...props}
    />
  )
}

function ErpModalHeader({ className, ...props }: React.ComponentProps<typeof DialogHeader>) {
  return (
    <DialogHeader
      data-modal-region="header"
      className={cn(modalRegionClass, "border-b border-border", className)}
      {...props}
    />
  )
}

type ErpModalBodyProps = React.ComponentProps<typeof DialogBody> & {
  padding?: "default" | "none"
  spacing?: ModalSpacing
  /** Use contained for viewers or editors that own scrolling inside their content. */
  scroll?: "body" | "contained"
}

function ErpModalBody({ className, padding = "default", spacing = "standard", scroll = "body", ...props }: ErpModalBodyProps) {
  return (
    <DialogBody
      data-modal-region="body"
      data-scroll={scroll}
      className={cn(
        "flex flex-col",
        padding === "default" && modalRegionClass,
        scroll === "contained" ? modalContainedBodyClass : cn(modalBodyClass, stackSpacing[spacing]),
        className,
      )}
      {...props}
    />
  )
}

function ErpModalFooter({ className, closeLabel, ...props }: React.ComponentProps<typeof DialogFooter>) {
  const { t } = useTranslation()
  return (
    <DialogFooter
      data-modal-region="footer"
      closeLabel={closeLabel ?? t("common.close", { defaultValue: "Close" })}
      className={cn("m-0 rounded-none", modalRegionClass, modalFooterClass, modalActionsClass, className)}
      {...props}
    />
  )
}

function ModalStack({ className, spacing = "standard", ...props }: React.ComponentProps<"div"> & { spacing?: ModalSpacing }) {
  return <div data-slot="modal-stack" className={cn("flex min-w-0 flex-col", stackSpacing[spacing], className)} {...props} />
}

function ModalSection({ className, spacing = "standard", ...props }: React.ComponentProps<"section"> & { spacing?: ModalSpacing }) {
  return <section data-slot="modal-section" className={cn("flex min-w-0 flex-col", stackSpacing[spacing], className)} {...props} />
}

const splitLayout = {
  standard: {
    start: "@min-[48rem]/modal-split:grid-cols-[minmax(0,var(--modal-aside-width))_minmax(0,1fr)]",
    end: "@min-[48rem]/modal-split:grid-cols-[minmax(0,1fr)_minmax(0,var(--modal-aside-width))]",
    first: "@min-[48rem]/modal-split:order-first",
    fill: "@min-[48rem]/modal-split:grid-rows-[minmax(0,1fr)] @min-[48rem]/modal-split:overflow-visible",
  },
  document: {
    start: "@min-[51rem]/modal-split:grid-cols-[minmax(0,var(--modal-aside-width))_minmax(0,1fr)]",
    end: "@min-[51rem]/modal-split:grid-cols-[minmax(0,1fr)_minmax(0,var(--modal-aside-width))]",
    first: "@min-[51rem]/modal-split:order-first",
    fill: "@min-[51rem]/modal-split:grid-rows-[minmax(0,1fr)] @min-[51rem]/modal-split:overflow-visible",
  },
  wide: {
    start: "@min-[53rem]/modal-split:grid-cols-[minmax(0,var(--modal-aside-width))_minmax(0,1fr)]",
    end: "@min-[53rem]/modal-split:grid-cols-[minmax(0,1fr)_minmax(0,var(--modal-aside-width))]",
    first: "@min-[53rem]/modal-split:order-first",
    fill: "@min-[53rem]/modal-split:grid-rows-[minmax(0,1fr)] @min-[53rem]/modal-split:overflow-visible",
  },
} as const

type ModalSplitProps = React.ComponentProps<"div"> & {
  aside: React.ReactNode
  asideSide?: "start" | "end"
  asideWidth?: "compact" | "standard"
  stackOrder?: "main-first" | "aside-first"
  /** Minimum inner width for two panes. */
  splitAt?: keyof typeof splitLayout
  /** Fill a flex parent's available height when there is room for two panes. */
  fill?: boolean
  mainClassName?: string
  asideClassName?: string
}

function ModalSplit({
  aside,
  asideSide = "end",
  asideWidth = "standard",
  stackOrder = asideSide === "start" ? "aside-first" : "main-first",
  splitAt = "standard",
  fill = false,
  mainClassName,
  asideClassName,
  className,
  children,
  ...props
}: ModalSplitProps) {
  const hasAside = aside != null && aside !== false
  const asideFirst = stackOrder === "aside-first"
  const layout = splitLayout[splitAt]
  const asidePane = hasAside && (
    <aside data-slot="modal-split-aside" className={cn(
      "min-h-0 min-w-0",
      !asideFirst && asideSide === "start" && layout.first,
      asideClassName,
    )}>
      {aside}
    </aside>
  )
  return (
    <div
      data-slot="modal-split"
      className={cn("@container/modal-split min-w-0", fill && "flex min-h-0 flex-1 flex-col", className)}
      {...props}
    >
      <div
        data-slot="modal-split-layout"
        className={cn(
          "grid min-w-0 grid-cols-1 gap-(--section-gap) [reading-flow:grid-rows]",
          asideWidth === "compact" ? "[--modal-aside-width:18rem]" : "[--modal-aside-width:20rem]",
          hasAside && layout[asideSide],
          fill && "min-h-0 flex-1 overflow-y-auto [@media(max-height:24rem)]:flex-none [@media(max-height:24rem)]:overflow-visible",
          fill && layout.fill,
        )}
      >
        {asideFirst && asidePane}
        <div data-slot="modal-split-main" className={cn(
          "min-h-0 min-w-0",
          asideFirst && asideSide === "end" && layout.first,
          mainClassName,
        )}>
          {children}
        </div>
        {!asideFirst && asidePane}
      </div>
    </div>
  )
}

function ModalActions({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="modal-actions" className={cn(modalActionsClass, className)} {...props} />
}

type ErpModalProps = Omit<React.ComponentProps<typeof Dialog>, "children"> & {
  title: React.ReactNode
  description?: React.ReactNode
  actions?: React.ReactNode
  trigger?: React.ReactNode
  children: React.ReactNode
  size?: ErpModalContentProps["size"]
  contentProps?: Omit<ErpModalContentProps, "children" | "size">
  bodyProps?: Omit<ErpModalBodyProps, "children">
}

function ErpModal({ title, description, actions, trigger, children, size = "form", contentProps, bodyProps, ...props }: ErpModalProps) {
  return (
    <Dialog {...props}>
      {trigger}
      <ErpModalContent size={size} {...contentProps}>
        <ErpModalHeader>
          <DialogTitle>{title}</DialogTitle>
          {description != null && <DialogDescription>{description}</DialogDescription>}
        </ErpModalHeader>
        <ErpModalBody {...bodyProps}>{children}</ErpModalBody>
        {actions != null && actions !== false && <ErpModalFooter>{actions}</ErpModalFooter>}
      </ErpModalContent>
    </Dialog>
  )
}

export { ErpModal, ErpModalBody, ErpModalContent, ErpModalFooter, ErpModalHeader, ModalActions, ModalSection, ModalSplit, ModalStack }
