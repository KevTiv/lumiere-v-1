"use client"

import type { ComponentProps } from "react"
import { TabsList, TabsTrigger } from "./tabs"
import { cn } from "../lib/utils"
import { workspaceStyles } from "../lib/workspace-styles"

/** Same workspace appearance for small, locally controlled module shells. */
export function WorkspaceTabsList({ className, ...props }: ComponentProps<typeof TabsList>) {
  return <TabsList {...props} variant="line" data-ui="workspace-nav" className={cn(
    workspaceStyles.workspaceNav, "h-auto w-full justify-start p-0 group-data-[orientation=horizontal]/tabs:h-auto", className,
  )} />
}

export function WorkspaceTabsTrigger({ className, ...props }: ComponentProps<typeof TabsTrigger>) {
  return <TabsTrigger {...props} className={cn(
    workspaceStyles.workspaceLink,
    "h-auto flex-none border-0 after:hidden data-active:font-semibold data-active:text-foreground group-data-[variant=line]/tabs-list:data-active:bg-muted dark:group-data-[variant=line]/tabs-list:data-active:bg-muted",
    className,
  )} />
}
