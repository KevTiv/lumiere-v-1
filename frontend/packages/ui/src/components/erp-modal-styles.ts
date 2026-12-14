export const modalSurfaceClass = "overflow-x-hidden rounded-(--panel-radius) bg-background text-sm ring-1 ring-foreground/10 motion-reduce:animate-none"

export const modalRegionClass = "px-4 py-(--panel-padding) sm:px-(--modal-padding-inline)"

export const modalBodyClass =
  "min-h-[min(2lh,15dvh)] min-w-0 flex-auto overflow-y-auto overscroll-y-contain [@media(max-height:24rem)]:min-h-0 [@media(max-height:24rem)]:flex-none [@media(max-height:24rem)]:overflow-visible"

export const modalContainedBodyClass =
  "min-h-0 min-w-0 flex-auto overflow-hidden [@media(max-height:24rem)]:flex-none [@media(max-height:24rem)]:overflow-visible"

export const modalFooterClass = "shrink-0 border-t border-border bg-muted/50"

export const modalActionsClass =
  "flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-end [&_:is(button,[data-slot=button])]:h-auto [&_:is(button,[data-slot=button])]:min-h-(--control-height) [&_:is(button,[data-slot=button])]:max-w-full [&_:is(button,[data-slot=button])]:whitespace-normal pointer-coarse:[&_:is(button,[data-slot=button])]:min-h-11"
