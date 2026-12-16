"use client"
import { i18n, useTranslation } from "@lumiere/i18n"


import * as React from "react"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"

import { cn } from "@lumiere/ui/lib/utils"
import { Button } from "@lumiere/ui/components/button"
import { XIcon } from "lucide-react"
import { Skeleton } from "./skeleton"
import { constrainOverlayStyle, mergeOverlayClassName, overlayWidths, type OverlaySize } from "./overlay-sizes"

function Dialog({ ...props }: DialogPrimitive.Root.Props) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

function DialogTrigger({ ...props }: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({ ...props }: DialogPrimitive.Portal.Props) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({ ...props }: DialogPrimitive.Close.Props) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: DialogPrimitive.Backdrop.Props) {
  return (
    <DialogPrimitive.Backdrop
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 isolate z-50 bg-black/10 duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
        className
      )}
      {...props}
    />
  )
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  closeLabel = i18n.t("common.close"),
  closeButtonProps,
  size,
  layout,
  viewport,
  ref,
  style,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Popup> & {
  showCloseButton?: boolean
  closeLabel?: string
  closeButtonProps?: Omit<DialogPrimitive.Close.Props, "children" | "render">
  size?: OverlaySize
  /** Use with DialogHeader, DialogBody and DialogFooter to scroll the body. */
  layout?: "bounded"
  viewport?: "fullscreen" | "fullscreen-on-mobile"
}) {
  useTranslation()
  const popupRef = React.useRef<HTMLDivElement>(null)
  const setPopupRef = React.useCallback((popup: HTMLDivElement | null) => {
    popupRef.current = popup
    if (typeof ref === "function") {
      const cleanup = ref(popup)
      if (typeof cleanup === "function") return () => {
        popupRef.current = null
        cleanup()
      }
    } else if (ref) {
      ref.current = popup
    }
  }, [ref])
  const overlaySize = size ?? (layout === "bounded" ? "confirmation" : undefined)
  const fullscreen = viewport === "fullscreen"
  const fullscreenOnMobile = viewport === "fullscreen-on-mobile"
  const maxWidth = `min(${overlaySize ? overlayWidths[overlaySize] : "24rem"}, calc(100% - 2rem))`
  const maxHeight = "calc(100dvh - 2rem)"
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Popup
        ref={setPopupRef}
        initialFocus={(interactionType) => {
          const popup = popupRef.current
          // Read long dialogs from their heading rather than jumping to a footer action.
          if (layout === "bounded" || size === "record" || size === "review" || size === "document") {
            return popup?.querySelector<HTMLElement>('[data-slot="dialog-title"]') ?? popup ?? true
          }
          return popup && (interactionType === "touch" || popup.scrollHeight > popup.clientHeight) ? popup : true
        }}
        data-slot="dialog-content"
        data-size={overlaySize}
        data-layout={layout}
        data-viewport={viewport}
        data-reserve-close={overlaySize && showCloseButton ? layout ?? "legacy" : undefined}
        className={mergeOverlayClassName(
          cn(
            "fixed top-1/2 left-1/2 z-50 max-h-[calc(100dvh-2rem)] w-full min-w-0 max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-(--section-gap) overflow-y-auto rounded-(--panel-radius) bg-background px-4 py-(--panel-padding) text-sm [overflow-wrap:anywhere] ring-1 ring-foreground/10 duration-100 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
            layout === "bounded" ? "flex flex-col" : "grid grid-cols-1",
            overlaySize ? "group/dialog min-h-0" : "sm:max-w-sm",
            fullscreen && "inset-0 h-dvh max-h-dvh max-w-none translate-x-0 translate-y-0 rounded-none sm:max-w-none",
            fullscreenOnMobile && "max-sm:inset-0 max-sm:h-dvh max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:[--dialog-max-width:100dvw] max-sm:[--dialog-max-height:100dvh]",
          ),
          className,
        )}
        style={viewport || overlaySize ? constrainOverlayStyle(style, {
          maxWidth: fullscreen ? "100dvw" : fullscreenOnMobile ? `var(--dialog-max-width, ${maxWidth})` : maxWidth,
          maxHeight: fullscreen ? "100dvh" : fullscreenOnMobile ? `var(--dialog-max-height, ${maxHeight})` : maxHeight,
          ...(layout === "bounded" ? { minWidth: 0, minHeight: 0 } : {}),
        }) : style}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            {...closeButtonProps}
            render={
              <Button
                variant="ghost"
                className="absolute end-2 top-2 z-20 pointer-coarse:top-1"
                size="icon-sm"
              />
            }
          >
            <XIcon />
            <span className="sr-only">{closeLabel}</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Popup>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn(
        "flex min-w-0 flex-col gap-2 group-data-[layout=bounded]/dialog:shrink-0 group-data-[reserve-close=legacy]/dialog:pe-9 group-data-[reserve-close=bounded]/dialog:pe-12 pointer-coarse:group-data-[reserve-close=bounded]/dialog:min-h-12 pointer-coarse:group-data-[reserve-close=bounded]/dialog:pe-14",
        className,
      )}
      {...props}
    />
  )
}

function DialogBody({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-body"
      className={cn(
        // The popup scrolls on very short screens, keeping the entire body reachable.
        "min-h-[min(2lh,15dvh)] min-w-0 flex-auto overflow-y-auto [@media(max-height:24rem)]:min-h-0 [@media(max-height:24rem)]:flex-none [@media(max-height:24rem)]:overflow-visible",
        className,
      )}
      {...props}
    />
  )
}

function DialogSkeleton({ label, variant = "form", className }: {
  label?: string
  variant?: "form" | "document"
  className?: string
}) {
  const { t } = useTranslation()
  return (
    <div role="status" data-slot="dialog-skeleton" className={cn("min-w-0 flex-1", className)}>
      <span className="sr-only">{label ?? t("common.loading", { defaultValue: "Loading…" })}</span>
      <div aria-hidden="true" className="space-y-(--section-gap) [&_[data-slot=skeleton]]:motion-reduce:animate-none">
        {variant === "document" ? (
          <>
            <Skeleton className="h-5 w-1/3" />
            <Skeleton className="h-[min(40dvh,20rem)] w-full" />
          </>
        ) : (
          <>
            {[0, 1, 2].map((field) => (
              <div key={field} className="space-y-2">
                <Skeleton className="h-3 w-24 max-w-full" />
                <Skeleton className="h-(--control-height) pointer-coarse:min-h-11 w-full" />
              </div>
            ))}
            <div className="flex justify-end gap-2 border-t pt-(--section-gap)">
              <Skeleton className="h-(--control-height) pointer-coarse:min-h-11 w-20 max-w-[40%]" />
              <Skeleton className="h-(--control-height) pointer-coarse:min-h-11 w-28 max-w-[50%]" />
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function DialogFooter({
  className,
  showCloseButton = false,
  closeLabel = i18n.t("common.close"),
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean
  closeLabel?: string
}) {
  useTranslation()
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "-mx-4 -mb-(--panel-padding) flex flex-col-reverse gap-2 rounded-b-(--panel-radius) border-t bg-muted/50 px-4 py-(--panel-padding) sm:flex-row sm:justify-end",
        "group-data-[layout=bounded]/dialog:min-w-0 group-data-[layout=bounded]/dialog:shrink-0 group-data-[layout=bounded]/dialog:flex-col sm:group-data-[layout=bounded]/dialog:flex-row sm:group-data-[layout=bounded]/dialog:flex-wrap",
        "group-data-[layout=bounded]/dialog:[&_:is(button,[data-slot=button])]:h-auto group-data-[layout=bounded]/dialog:[&_:is(button,[data-slot=button])]:min-h-(--control-height) group-data-[layout=bounded]/dialog:[&_:is(button,[data-slot=button])]:max-w-full group-data-[layout=bounded]/dialog:[&_:is(button,[data-slot=button])]:whitespace-normal pointer-coarse:group-data-[layout=bounded]/dialog:[&_:is(button,[data-slot=button])]:min-h-11",
        className
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close render={<Button variant="outline" />}>
          {closeLabel}
        </DialogPrimitive.Close>
      )}
    </div>
  )
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      tabIndex={-1}
      className={cn("text-base leading-none font-medium", className)}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className
      )}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogSkeleton,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
