// Forensic Report Types for ERP Incident Analysis

export type IncidentSeverity = "critical" | "high" | "medium" | "low"
export type IncidentStatus = "open" | "investigating" | "resolved" | "closed"
export type IncidentCategory = 
  | "process-failure"
  | "system-error"
  | "data-discrepancy"
  | "compliance-issue"
  | "security-incident"
  | "performance-issue"
  | "customer-complaint"
  | "quality-defect"
  | "supply-chain"
  | "other"

export interface TimelineEvent {
  id: string
  timestamp: string
  description: string
  actor?: string
  type: "action" | "observation" | "discovery" | "resolution" | "escalation"
}

export interface RootCause {
  id: string
  category: "human" | "process" | "system" | "external" | "unknown"
  description: string
  contributing: boolean
  evidence?: string
}

export interface CorrectiveAction {
  id: string
  description: string
  assignee: string
  dueDate: string
  status: "pending" | "in-progress" | "completed" | "overdue"
  priority: "high" | "medium" | "low"
  completedDate?: string
  notes?: string
}

export interface ImpactAssessment {
  financial?: {
    estimated: number
    actual?: number
    currency: string
  }
  operational?: {
    downtime?: string
    affectedProcesses: string[]
    affectedUsers: number
  }
  reputational?: {
    customerAffected: boolean
    publicExposure: boolean
    description?: string
  }
  compliance?: {
    regulatoryImpact: boolean
    regulations?: string[]
    reportingRequired: boolean
  }
}

export interface Attachment {
  id: string
  name: string
  type: string
  size: number
  uploadedBy: string
  uploadedAt: string
  url?: string
}

export interface ForensicReport {
  id: string
  reportNumber: string
  title: string
  summary: string
  category: IncidentCategory
  severity: IncidentSeverity
  status: IncidentStatus
  
  // Dates
  incidentDate: string
  reportedDate: string
  resolvedDate?: string
  closedDate?: string
  
  // People
  reportedBy: string
  assignedTo: string
  teamMembers: string[]
  reviewedBy?: string
  approvedBy?: string
  
  // Details
  description: string
  timeline: TimelineEvent[]
  rootCauses: RootCause[]
  impact: ImpactAssessment
  
  // Actions
  immediateActions: string[]
  correctiveActions: CorrectiveAction[]
  preventiveActions: string[]
  lessonsLearned: string[]
  
  // Meta
  attachments: Attachment[]
  relatedReports?: string[]
  tags: string[]
  department: string
  
  createdAt: string
  updatedAt: string
}

// Category configuration with icons and colors
export const incidentCategories: Record<IncidentCategory, { label: string; color: string; description: string }> = {
  "process-failure": { label: "Process Failure", color: "orange", description: "Breakdown in standard operating procedures" },
  "system-error": { label: "System Error", color: "red", description: "Technical system malfunction or bug" },
  "data-discrepancy": { label: "Data Discrepancy", color: "yellow", description: "Inconsistent or incorrect data" },
  "compliance-issue": { label: "Compliance Issue", color: "purple", description: "Regulatory or policy violation" },
  "security-incident": { label: "Security Incident", color: "red", description: "Security breach or vulnerability" },
  "performance-issue": { label: "Performance Issue", color: "blue", description: "System or process performance degradation" },
  "customer-complaint": { label: "Customer Complaint", color: "amber", description: "Customer-reported issue" },
  "quality-defect": { label: "Quality Defect", color: "orange", description: "Product or service quality issue" },
  "supply-chain": { label: "Supply Chain", color: "teal", description: "Supply chain disruption or issue" },
  "other": { label: "Other", color: "gray", description: "Uncategorized incident" },
}

export const severityConfig: Record<IncidentSeverity, { label: string; color: string; description: string }> = {
  critical: { label: "Critical", color: "red", description: "Immediate action required, major business impact" },
  high: { label: "High", color: "orange", description: "Urgent attention needed, significant impact" },
  medium: { label: "Medium", color: "yellow", description: "Requires timely resolution, moderate impact" },
  low: { label: "Low", color: "green", description: "Can be scheduled, minor impact" },
}

export const statusConfig: Record<IncidentStatus, { label: string; color: string }> = {
  open: { label: "Open", color: "red" },
  investigating: { label: "Investigating", color: "yellow" },
  resolved: { label: "Resolved", color: "blue" },
  closed: { label: "Closed", color: "green" },
}

// Report templates for quick creation
export interface ReportTemplate {
  id: string
  name: string
  category: IncidentCategory
  description: string
  defaultSeverity: IncidentSeverity
  suggestedRootCauses: string[]
  suggestedActions: string[]
}

export const reportTemplates: ReportTemplate[] = [
  {
    id: "tpl-inventory",
    name: "Inventory Discrepancy",
    category: "data-discrepancy",
    description: "Template for inventory count variances",
    defaultSeverity: "medium",
    suggestedRootCauses: [
      "System sync failure",
      "Manual entry error",
      "Theft or shrinkage",
      "Receiving errors",
      "Shipping errors",
    ],
    suggestedActions: [
      "Conduct physical recount",
      "Review transaction logs",
      "Check receiving records",
      "Verify shipping manifests",
    ],
  },
  {
    id: "tpl-system",
    name: "System Outage",
    category: "system-error",
    description: "Template for system failures and outages",
    defaultSeverity: "high",
    suggestedRootCauses: [
      "Hardware failure",
      "Software bug",
      "Network issue",
      "Third-party service failure",
      "Capacity exceeded",
    ],
    suggestedActions: [
      "Activate backup systems",
      "Notify affected users",
      "Engage vendor support",
      "Document timeline",
    ],
  },
  {
    id: "tpl-quality",
    name: "Quality Issue",
    category: "quality-defect",
    description: "Template for product quality problems",
    defaultSeverity: "high",
    suggestedRootCauses: [
      "Material defect",
      "Process deviation",
      "Equipment malfunction",
      "Human error",
      "Environmental factors",
    ],
    suggestedActions: [
      "Quarantine affected items",
      "Stop production line",
      "Conduct root cause analysis",
      "Notify quality team",
    ],
  },
  {
    id: "tpl-customer",
    name: "Customer Complaint",
    category: "customer-complaint",
    description: "Template for customer-reported issues",
    defaultSeverity: "medium",
    suggestedRootCauses: [
      "Product defect",
      "Service failure",
      "Communication breakdown",
      "Delivery issue",
      "Billing error",
    ],
    suggestedActions: [
      "Contact customer immediately",
      "Document complaint details",
      "Investigate internally",
      "Prepare resolution options",
    ],
  },
]

// Analytics types
export interface ForensicAnalytics {
  totalReports: number
  openReports: number
  avgResolutionTime: number // in hours
  bySeverity: Record<IncidentSeverity, number>
  byCategory: Record<IncidentCategory, number>
  byStatus: Record<IncidentStatus, number>
  byDepartment: Record<string, number>
  trendsLastMonth: { date: string; count: number }[]
  topRootCauses: { cause: string; count: number }[]
}
