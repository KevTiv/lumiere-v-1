// Calendar event types for ERP system
export type EventType = "meeting" | "task" | "deadline" | "reminder" | "system" | "shared"
export type ViewMode = "agenda" | "month" | "week" | "day"
export type EventStatus = "scheduled" | "confirmed" | "cancelled" | "completed"

export interface CalendarEvent {
  id: string
  title: string
  description?: string
  startTime: Date
  endTime: Date
  /** An all-day calendar interval; its label omits clock times. */
  allDay?: boolean
  type: EventType
  status: EventStatus
  createdBy: string
  attendees: string[]
  location?: string
  color?: string
  relatedTo?: {
    type: "task" | "invoice" | "order" | "project"
    id: string
  }
  isRecurring?: boolean
  recurrenceRule?: string
  /** Generated occurrences link to the persisted series record. */
  seriesId?: string
  recurringPattern?: "daily" | "weekly" | "monthly" | "yearly"
  reminders?: number[] // minutes before event
  notes?: string
  visibility: "private" | "team" | "public"
}

export interface Calendar {
  id: string
  name: string
  userId: string
  color: string
  isHidden: boolean
  description?: string
}

/** Persisted calendar UI state (not the React `CalendarView` component). */
export interface CalendarViewportState {
  mode: ViewMode
  date: Date
  eventsCount?: number
}

export interface EventCategory {
  type: EventType
  label: string
  color: string
  icon: string
  description: string
}

export interface SharedCalendar {
  calendarId: string
  userId: string
  accessLevel: "view" | "edit"
  sharedBy: string
  sharedAt: Date
}

export interface TeamCalendar {
  id: string
  name: string
  teamId: string
  teamMembers: string[]
  description?: string
}

export const eventTypeConfig: Record<EventType, EventCategory> = {
  meeting: {
    type: "meeting",
    label: "Meeting",
    color: "bg-info",
    icon: "Users",
    description: "Team or one-on-one meetings"
  },
  task: {
    type: "task",
    label: "Task",
    color: "bg-category-3",
    icon: "CheckCircle",
    description: "Work tasks and activities"
  },
  deadline: {
    type: "deadline",
    label: "Deadline",
    color: "bg-destructive",
    icon: "AlertCircle",
    description: "Important deadlines"
  },
  reminder: {
    type: "reminder",
    label: "Reminder",
    color: "bg-warning",
    icon: "Bell",
    description: "Reminders and notifications"
  },
  system: {
    type: "system",
    label: "System Event",
    color: "bg-success",
    icon: "Zap",
    description: "ERP system events (invoices, orders)"
  },
  shared: {
    type: "shared",
    label: "Shared Event",
    color: "bg-category-1",
    icon: "Share2",
    description: "Events shared by team members"
  }
}
