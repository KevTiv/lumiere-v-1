import type { TFunction } from "i18next"
import { businessWorkspaceNavigation } from "../business-workspace-navigation"
import {
  type DashboardConfig,
  type ModuleConfig,
  activitiesTableConfig,
  newActivityForm,
  employeesTableConfig,
  departmentsTableConfig,
  leaveRequestsTableConfig,
  leaveAllocationsTableConfig,
  contractsTableConfig,
  payslipsTableConfig,
  newEmployeeForm,
  newLeaveRequestForm,
  newContractForm,
  newPayslipForm,
  jobPositionsTableConfig,
  newJobPositionForm,
  leaveTypesTableConfig,
  payrollStructuresTableConfig,
  salaryRulesTableConfig,
  attendanceTableConfig,
  onboardingTemplatesTableConfig,
  newLeaveTypeForm,
  newPayrollStructureForm,
  newSalaryRuleForm,
  newAttendancePunchForm,
  documentsTableConfig,
  knowledgeArticlesTableConfig,
  knowledgeCategoriesTableConfig,
  documentFoldersTableConfig,
  documentProcessingJobsTableConfig,
  documentAiInsightsTableConfig,
  documentsRecycleBinTableConfig,
  documentTemplatesTableConfig,
  mailTemplatesTableConfig,
  newDocumentForm,
  newKnowledgeArticleForm,
  newKnowledgeCategoryForm,
  newDocumentFolderForm,
  newDocumentProcessingJobForm,
  newDocumentTemplateForm,
  newMailTemplateForm,
  calendarEventsTableConfig,
  newCalendarEventForm,
  helpdeskTicketsTableConfig,
  helpdeskTeamsTableConfig,
  helpdeskStagesTableConfig,
  helpdeskSlasTableConfig,
  newHelpdeskTicketForm,
  newHelpdeskTeamForm,
  newHelpdeskStageForm,
  newHelpdeskSlaForm,
} from "@lumiere/ui"

// ─── HR ───────────────────────────────────────────────────────────────────────

export const hrDashboard: DashboardConfig = {
  id: "hr",
  title: "HR & People",
  description: "Workforce overview, recruitment, attendance, and performance",
  sections: [
    {
      id: "hr-quick-actions-section",
      widgets: [
        {
          id: "hr-quick-actions",
          type: "quick-actions",
          title: "Quick Actions",
          width: "full",
          data: {
            columns: 4,
            actions: [
              { id: "create_employee", label: "Add Employee", icon: "users", color: "blue" },
              { id: "create_leave", label: "Request Leave", icon: "plus", color: "green" },
              { id: "create_contract", label: "New Contract", icon: "file", color: "orange" },
              { id: "create_payslip", label: "Generate Payslip", icon: "download", color: "purple" },
            ],
          },
        },
      ],
    },
    {
      id: "hr-kpis",
      widgets: [
        {
          id: "hr-stat-cards",
          type: "stat-cards",
          title: "Key Metrics",
          width: "full",
          data: {
            stats: [
              { label: "Total Headcount", value: "—", icon: "Users" },
              { label: "Open Positions", value: "—", icon: "UserPlus" },
              { label: "Turnover Rate", value: "—", icon: "UserMinus" },
              { label: "Satisfaction Score", value: "—", icon: "Star" },
            ],
          },
        },
      ],
    },
    {
      id: "hr-workforce",
      title: "Workforce Distribution",
      widgets: [
        {
          id: "hr-by-department",
          type: "bar-chart",
          title: "Headcount by Department",
          width: "1/2",
          data: {
            categoryKey: "dept",
            series: [{ name: "Employees", color: "hsl(var(--chart-1))" }],
            values: [],
          },
        },
        {
          id: "hr-leave-usage",
          type: "metrics",
          title: "Leave Balance Usage",
          width: "1/2",
          data: { metrics: [] },
        },
        {
          id: "hr-headcount-trend",
          type: "line-chart",
          title: "Headcount Trend",
          width: "1/2",
          data: {
            xAxisKey: "month",
            series: [{ name: "Headcount", color: "hsl(var(--chart-1))" }],
            values: [],
          },
        },
      ],
    },
    {
      id: "hr-hiring",
      title: "Active Recruitment",
      widgets: [
        {
          id: "hr-open-roles",
          type: "table",
          title: "Open Positions",
          width: "full",
          data: {
            columns: [
              { key: "role", label: "Role" },
              { key: "dept", label: "Department" },
              { key: "candidates", label: "Candidates", align: "right" },
              { key: "stage", label: "Stage" },
              { key: "posted", label: "Posted" },
            ],
            rows: [],
          },
        },
      ],
    },
  ],
}

export const hrModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "hr",
  title: "HR & People",
  description: "Workforce overview, recruitment, attendance, and performance",
  defaultTab: "dashboard",
  workspaceNav: {
    label: t("modules.workspaces.label"),
    overflowLabel: t("modules.workspaces.advanced"),
    workspaces: [
      { id: "overview", label: t("modules.workspaces.overview"), tabIds: ["dashboard"] },
      {
        id: "people",
        label: t("modules.tabGroups.people", { defaultValue: "People" }),
        tabIds: ["employees", "departments", "org-chart", "job-positions", "recruitment", "onboarding-templates", "performance"],
      },
      {
        id: "timeoff",
        label: t("modules.tabGroups.timeoff", { defaultValue: "Time off" }),
        tabIds: ["leaves", "leave-review", "leave-allocations", "attendance", "leave-types"],
      },
      {
        id: "pay",
        label: t("modules.tabGroups.pay", { defaultValue: "Pay" }),
        tabIds: ["contracts", "payslips", "payroll-structures", "salary-rules", "benefits"],
      },
      { id: "operations", label: t("modules.workspaces.operations"), tabIds: ["operations"] },
    ],
  },
  tabGroups: [
    { label: t("modules.tabGroups.people", { defaultValue: "People" }), tabIds: ["employees", "departments", "org-chart", "job-positions", "recruitment", "onboarding-templates", "performance"] },
    { label: t("modules.tabGroups.timeoff", { defaultValue: "Time off" }), tabIds: ["leaves", "leave-allocations", "attendance", "leave-types"] },
    { label: t("modules.tabGroups.pay", { defaultValue: "Pay" }), tabIds: ["contracts", "payslips", "payroll-structures", "salary-rules", "benefits"] },
  ],
  tabs: [
    {
      id: "dashboard",
      label: "Dashboard",
      type: "dashboard",
      sections: hrDashboard.sections,
    },
    {
      id: "employees",
      label: "Employees",
      type: "entity",
      entityConfig: employeesTableConfig(t),
      createForm: newEmployeeForm(t),
      createLabel: "New Employee",
      createAction: "createEmployee",
      createPermission: { resource: "hr_employee", action: "create" },
    },
    {
      id: "departments",
      label: "Departments",
      type: "entity",
      entityConfig: departmentsTableConfig(t),
    },
    {
      id: "leaves",
      label: "Leave Requests",
      type: "entity",
      entityConfig: leaveRequestsTableConfig(t),
      createForm: newLeaveRequestForm(t),
      createLabel: "New Request",
      createAction: "createLeaveRequest",
    },
    {
      id: "leave-allocations",
      label: t("hr.leaveAllocations.tab", { defaultValue: "Allocations" }),
      type: "entity",
      entityConfig: leaveAllocationsTableConfig(t),
    },
    {
      id: "attendance",
      label: "Attendance",
      type: "entity",
      entityConfig: attendanceTableConfig(t),
      createForm: newAttendancePunchForm(t),
      createLabel: "Record Punch",
      createAction: "createAttendancePunch",
    },
    {
      id: "contracts",
      label: "Contracts",
      type: "entity",
      entityConfig: contractsTableConfig(t),
      createForm: newContractForm(t),
      createLabel: "New Contract",
      createAction: "createContract",
    },
    {
      id: "payslips",
      label: "Payslips",
      type: "entity",
      entityConfig: payslipsTableConfig(t),
      createForm: newPayslipForm(t),
      createLabel: "New Payslip",
      createAction: "createPayslip",
    },
    {
      id: "job-positions",
      label: "Job Positions",
      type: "entity",
      entityConfig: jobPositionsTableConfig(t),
      createForm: newJobPositionForm(t),
      createLabel: "New Position",
      createAction: "createJobPosition",
    },
    {
      id: "recruitment",
      label: "Recruitment",
      type: "entity",
      entityConfig: jobPositionsTableConfig(t),
      createForm: newJobPositionForm(t),
      createLabel: "New Position",
      createAction: "createJobPosition",
    },
    {
      id: "leave-types",
      label: "Leave Types",
      type: "entity",
      entityConfig: leaveTypesTableConfig(t),
      createForm: newLeaveTypeForm(t),
      createLabel: "New Leave Type",
      createAction: "createLeaveType",
    },
    {
      id: "payroll-structures",
      label: "Payroll Structures",
      type: "entity",
      entityConfig: payrollStructuresTableConfig(t),
      createForm: newPayrollStructureForm(t),
      createLabel: "New Structure",
      createAction: "createPayrollStructure",
    },
    {
      id: "salary-rules",
      label: "Salary Rules",
      type: "entity",
      entityConfig: salaryRulesTableConfig(t),
      createForm: newSalaryRuleForm(t),
      createLabel: "New Rule",
      createAction: "createSalaryRule",
    },
    {
      id: "onboarding-templates",
      label: "Onboarding",
      type: "entity",
      entityConfig: onboardingTemplatesTableConfig(t),
      createLabel: "New template",
      createAction: "createOnboardingTemplate",
    },
  ],
})

// ─── Documents ────────────────────────────────────────────────────────────────

export const documentsModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "documents",
  workspaceNav: businessWorkspaceNavigation("documents", t),
  title: "Documents",
  description: "Files, knowledge base, and document management",
  defaultTab: "documents",
  tabs: [
    {
      id: "dashboard",
      label: "Dashboard",
      type: "dashboard",
      sections: [
        {
          id: "docs-quick-actions-section",
          widgets: [
            {
              id: "docs-quick-actions",
              type: "quick-actions",
              title: "Quick Actions",
              width: "full",
              data: {
                columns: 2,
                actions: [
                  { id: "upload_document", label: "Upload Document", icon: "upload", color: "blue" },
                  { id: "create_article", label: "New Article", icon: "plus", color: "green" },
                ],
              },
            },
          ],
        },
        {
          id: "docs-kpis",
          widgets: [
            {
              id: "docs-stat-cards",
              type: "stat-cards",
              title: "Key Metrics",
              width: "full",
              data: {
                stats: [
                  { label: "Total Documents", value: "0", icon: "FileText" },
                  { label: "Shared", value: "0", icon: "Share2" },
                  { label: "Favorites", value: "0", icon: "Star" },
                  { label: "Articles", value: "0", icon: "BookOpen" },
                ],
              },
            },
          ],
        },
      ],
    },
    {
      id: "documents",
      label: t("productivity.navigation.files", { defaultValue: "Files" }),
      type: "entity",
      entityConfig: documentsTableConfig(t),
      createForm: newDocumentForm(t),
      createLabel: t("documents.browser.upload"),
      createAction: "uploadDocument",
    },
    {
      id: "knowledge-base",
      label: "Knowledge Base",
      type: "entity",
      entityConfig: knowledgeArticlesTableConfig(t),
      createForm: newKnowledgeArticleForm(t),
      createLabel: "New Article",
      createAction: "createArticle",
    },
    {
      id: "knowledge-categories",
      label: t("documents.tabs.categories"),
      type: "entity",
      entityConfig: knowledgeCategoriesTableConfig(t),
      createForm: newKnowledgeCategoryForm(t),
      createLabel: t("documents.tabs.newCategory"),
      createAction: "createKnowledgeCategory",
    },
    {
      id: "document-folders",
      label: t("documents.tabs.folders"),
      type: "entity",
      entityConfig: documentFoldersTableConfig(t),
      createForm: newDocumentFolderForm(t),
      createLabel: t("documents.tabs.newFolder"),
      createAction: "createDocumentFolder",
    },
    {
      id: "documents-recycle-bin",
      label: "Recycle bin",
      type: "entity",
      entityConfig: documentsRecycleBinTableConfig(t),
    },
    {
      id: "document-templates",
      label: "Doc templates",
      type: "entity",
      entityConfig: documentTemplatesTableConfig(t),
      createForm: newDocumentTemplateForm(t),
      createLabel: "New document template",
      createAction: "createDocumentTemplate",
    },
    {
      id: "mail-templates",
      label: "Mail templates",
      type: "entity",
      entityConfig: mailTemplatesTableConfig(t),
      createForm: newMailTemplateForm(t),
      createLabel: "New mail template",
      createAction: "createMailTemplate",
    },
    {
      id: "document-processing",
      label: t("documents.tabs.processing"),
      type: "entity",
      entityConfig: documentProcessingJobsTableConfig(t),
      createForm: newDocumentProcessingJobForm(t),
      createLabel: t("documents.processing.newJob"),
      createAction: "createDocumentProcessingJob",
    },
    {
      id: "document-insights",
      label: t("documents.tabs.insights"),
      type: "entity",
      entityConfig: documentAiInsightsTableConfig(t),
    },
  ],
})

// ─── Calendar ─────────────────────────────────────────────────────────────────

export const calendarModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "calendar",
  workspaceNav: businessWorkspaceNavigation("calendar", t),
  title: "Calendar",
  description: "Meetings, appointments, and scheduled events",
  defaultTab: "calendar",
  tabs: [
    {
      id: "dashboard",
      label: "Dashboard",
      type: "dashboard",
      sections: [
        // {
        //   id: "cal-quick-actions-section",
        //   widgets: [
        //     {
        //       id: "cal-quick-actions",
        //       type: "quick-actions",
        //       title: "Quick Actions",
        //       width: "full",
        //       data: {
        //         columns: 3,
        //         actions: [
        //           { id: "new_event", label: "New Event", icon: "plus", color: "blue" },
        //         ],
        //       },
        //     },
        //   ],
        // },
        {
          id: "cal-kpis",
          widgets: [
            {
              id: "cal-stat-cards",
              type: "stat-cards",
              title: "Key Metrics",
              width: "full",
              data: {
                stats: [
                  { label: "Events Today", value: "0", icon: "Calendar" },
                  { label: "Upcoming", value: "0", icon: "Clock" },
                  { label: "Recurring", value: "0", icon: "RefreshCw" },
                  { label: "Total Events", value: "0", icon: "CalendarDays" },
                ],
              },
            },
          ],
        },
      ],
    },
    {
      id: "calendar",
      label: "Calendar",
      type: "entity",
      entityConfig: calendarEventsTableConfig(t),
    },
    {
      id: "events",
      label: "Events",
      type: "entity",
      entityConfig: calendarEventsTableConfig(t),
      createForm: newCalendarEventForm(t),
      createLabel: "New Event",
      createAction: "createEvent",
    },
    {
      id: "activities",
      label: "Activities",
      type: "entity",
      entityConfig: activitiesTableConfig(t),
      createForm: newActivityForm(t),
      createLabel: "New Activity",
      createAction: "createActivity",
    },
  ],
})

// ─── Helpdesk ─────────────────────────────────────────────────────────────────

export const helpdeskModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "helpdesk",
  title: "Helpdesk",
  description: "Customer support tickets and SLA management",
  defaultTab: "dashboard",
  tabs: [
    {
      id: "dashboard",
      label: "Dashboard",
      type: "dashboard",
      sections: [
        {
          id: "hd-quick-actions-section",
          widgets: [
            {
              id: "hd-quick-actions",
              type: "quick-actions",
              title: "Quick Actions",
              width: "full",
              data: {
                columns: undefined,
                actions: [
                  { id: "new_ticket", label: "New Ticket", icon: "plus", color: "red" },
                  { id: "import_tickets_csv", label: t("helpdesk.actions.importTicketsCsv"), icon: "upload", color: "teal" },
                ],
              },
            },
          ],
        },
        {
          id: "hd-kpis",
          widgets: [
            {
              id: "hd-stat-cards",
              type: "stat-cards",
              title: "Key Metrics",
              width: "full",
              data: {
                stats: [
                  { label: "Open Tickets", value: "0", icon: "HelpCircle" },
                  { label: "Solved Today", value: "0", icon: "CheckCircle" },
                  { label: "SLA Breached", value: "0", icon: "AlertTriangle" },
                  { label: "Urgent", value: "0", icon: "Zap" },
                ],
              },
            },
          ],
        },
      ],
    },
    {
      id: "tickets",
      label: "Tickets",
      type: "entity",
      entityConfig: helpdeskTicketsTableConfig(t),
      createForm: newHelpdeskTicketForm(t),
      createLabel: "New Ticket",
      createAction: "createTicket",
      createPermission: { resource: "helpdesk_ticket", action: "create" },
    },
    {
      id: "teams",
      label: t("helpdesk.tabs.teams"),
      type: "entity",
      entityConfig: helpdeskTeamsTableConfig(t),
      createForm: newHelpdeskTeamForm(t),
      createLabel: t("helpdesk.tabs.newTeam"),
      createAction: "createHelpdeskTeam",
    },
    {
      id: "stages",
      label: t("helpdesk.tabs.stages"),
      type: "entity",
      entityConfig: helpdeskStagesTableConfig(t),
      createForm: newHelpdeskStageForm(t),
      createLabel: t("helpdesk.tabs.newStage"),
      createAction: "createHelpdeskStage",
    },
    {
      id: "slas",
      label: t("helpdesk.tabs.slas"),
      type: "entity",
      entityConfig: helpdeskSlasTableConfig(t),
      createForm: newHelpdeskSlaForm(t),
      createLabel: t("helpdesk.tabs.newSla"),
      createAction: "createHelpdeskSla",
    },
  ],
})
