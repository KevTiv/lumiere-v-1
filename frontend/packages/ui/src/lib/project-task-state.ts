import { projectTaskState, type ProjectTaskStateId } from "@lumiere/erp-shared/state-registry"
import type { TFunction } from "i18next"

// Preserve board and filter order independently of transport declaration order.
const taskVariants = {
  InProgress: "info",
  ChangesRequested: "warning",
  Approved: "default",
  Done: "success",
  Cancelled: "destructive",
} as const satisfies Record<ProjectTaskStateId, string>

export const TASK_BOARD_STATES = Object.freeze(Object.keys(taskVariants).filter(projectTaskState.isId))

export function taskStateBadges(t: TFunction) {
  return {
    badgeVariants: taskVariants,
    badgeLabels: {
      InProgress: t("projects.tasks.states.InProgress", { defaultValue: "In progress" }),
      ChangesRequested: t("projects.tasks.states.ChangesRequested", { defaultValue: "Changes requested" }),
      Approved: t("projects.tasks.states.Approved", { defaultValue: "Approved" }),
      Done: t("projects.tasks.states.Done", { defaultValue: "Done" }),
      Cancelled: t("projects.tasks.states.Cancelled", { defaultValue: "Cancelled" }),
    } satisfies Record<ProjectTaskStateId, string>,
  }
}

export function taskStateOptions(t: TFunction) {
  const { badgeLabels } = taskStateBadges(t)
  return TASK_BOARD_STATES.map((value) => ({ value, label: badgeLabels[value] }))
}
