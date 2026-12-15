"use client"

import { avatarColor } from "./avatar-color"
import { useTranslation } from "@lumiere/i18n"
import { cn } from "@/lib/utils"
import type { ProposalPresence } from "@lumiere/stdb/proposal-row-types"
import { rowString } from "./row-field-utils"

 
type Section = Record<string, any>

interface PresenceBarProps {
  presenceRows: ProposalPresence[]
  sections: Section[]
  currentUserId?: string
}

export function PresenceBar({ presenceRows, sections, currentUserId }: PresenceBarProps) {
  const { t } = useTranslation()
  if (presenceRows.length === 0) return null

  const getSectionTitle = (sectionId: unknown): string | null => {
    if (sectionId == null || sectionId === "") return null
    const sec = sections.find((s) => String(s.id) === String(sectionId))
    const t = sec?.title
    return t != null ? String(t) : null
  }

  return (
    <div className="flex items-center gap-1" title={t("proposalWorkspace.presenceBar.activeCollaborators")}>
      {presenceRows.map((p) => {
        const userId = String(p.userId)
        const isSelf = userId === currentUserId
        const sectionTitle = getSectionTitle(p.sectionId)
        const initials = String(p.userName ?? "?").slice(0, 2).toUpperCase()
        const displayName = rowString(p.userName)
        const tooltip = isSelf
          ? (sectionTitle ? t("proposalWorkspace.presenceBar.youWithSection", { section: sectionTitle }) : t("proposalWorkspace.presenceBar.you"))
          : (sectionTitle ? t("proposalWorkspace.presenceBar.userWithSection", { name: displayName, section: sectionTitle }) : displayName)

        return (
          <div
            key={userId}
            title={tooltip}
            className={cn(
              "w-6 h-6 rounded-full text-[11px] font-bold text-white flex items-center justify-center cursor-default select-none",
              isSelf && "ring-2 ring-primary ring-offset-1"
            )}
            style={{ backgroundColor: avatarColor(userId) }}
          >
            {initials}
          </div>
        )
      })}
    </div>
  )
}
