"use client"

import { createContext, useContext } from "react"
import type { ColumnPreset } from "./workspace-access"

export interface WorkspaceView {
  power: boolean
  listScope?: string
  presets?: readonly ColumnPreset[]
}
export const WorkspaceViewContext = createContext<WorkspaceView>({ power: false })
export const useWorkspaceView = () => useContext(WorkspaceViewContext)
