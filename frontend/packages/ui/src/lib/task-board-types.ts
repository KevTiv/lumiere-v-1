// Jira-like Task Board Types

export type TaskStatus = "backlog" | "todo" | "in-progress" | "review" | "done"
export type TaskPriority = "low" | "medium" | "high" | "urgent"
export type TaskType = "task" | "bug" | "feature" | "story" | "epic"

export interface TaskComment {
  id: string
  userId: string
  userName: string
  userAvatar?: string
  content: string
  createdAt: string
}

export interface TaskAttachment {
  id: string
  name: string
  url: string
  type: string
  size: number
  uploadedBy: string
  uploadedAt: string
}

export interface Task {
  id: string
  key: string // e.g., "ERP-123"
  title: string
  description?: string
  type: TaskType
  status: TaskStatus
  priority: TaskPriority
  assigneeId?: string
  assigneeName?: string
  assigneeAvatar?: string
  reporterId: string
  reporterName: string
  labels: string[]
  storyPoints?: number
  dueDate?: string
  createdAt: string
  updatedAt: string
  comments: TaskComment[]
  attachments: TaskAttachment[]
  subtasks?: Task[]
  parentId?: string
  sprintId?: string
}

export interface TaskColumn {
  id: TaskStatus
  title: string
  color: string
  limit?: number // WIP limit
}

export interface Sprint {
  id: string
  name: string
  goal?: string
  startDate: string
  endDate: string
  status: "planning" | "active" | "completed"
}

export interface TeamMember {
  id: string
  name: string
  email: string
  avatar?: string
  role: string
  capacity: number // hours per sprint
}

export interface Project {
  id: string
  key: string
  name: string
  description?: string
  leadId: string
  members: string[]
  createdAt: string
}

export interface TaskBoardConfig {
  columns: TaskColumn[]
  showSubtasks: boolean
  showAssignee: boolean
  showPriority: boolean
  showLabels: boolean
  showDueDate: boolean
  enableDragDrop: boolean
  enableQuickAdd: boolean
}

// Default columns configuration
export const defaultColumns: TaskColumn[] = [
  { id: "backlog", title: "Backlog", color: "bg-muted-foreground" },
  { id: "todo", title: "To Do", color: "bg-info" },
  { id: "in-progress", title: "In Progress", color: "bg-warning" },
  { id: "review", title: "Review", color: "bg-category-3" },
  { id: "done", title: "Done", color: "bg-success" },
]

// Priority configuration
export const priorityConfig: Record<TaskPriority, { label: string; color: string; icon: string }> = {
  low: { label: "Low", color: "text-muted-foreground", icon: "arrow-down" },
  medium: { label: "Medium", color: "text-info", icon: "minus" },
  high: { label: "High", color: "text-warning", icon: "arrow-up" },
  urgent: { label: "Urgent", color: "text-destructive", icon: "alert-triangle" },
}

// Task type configuration
export const taskTypeConfig: Record<TaskType, { label: string; color: string; icon: string }> = {
  task: { label: "Task", color: "bg-info", icon: "check-square" },
  bug: { label: "Bug", color: "bg-destructive", icon: "bug" },
  feature: { label: "Feature", color: "bg-success", icon: "zap" },
  story: { label: "Story", color: "bg-category-3", icon: "book-open" },
  epic: { label: "Epic", color: "bg-category-1", icon: "layers" },
}

