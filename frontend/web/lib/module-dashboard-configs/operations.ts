import type { TFunction } from "i18next"
import {
  type DashboardConfig,
  type ModuleConfig,
  fleetVehiclesTableConfig,
  fleetServiceRecordsTableConfig,
  fleetInspectionsTableConfig,
  newFleetVehicleForm,
  assignFleetDriverForm,
  recordFleetServiceForm,
  recordFleetInspectionForm,
  type FleetFormOption,
  projectsTableConfig,
  tasksTableConfig,
  timesheetsTableConfig,
  rateCardsTableConfig,
  newProjectForm,
  newTaskForm,
  newProjectRateCardForm,
  qualityChecksTableConfig,
  manufacturingOrdersTableConfig,
  bomsTableConfig,
  bomLinesTableConfig,
  bomByproductsTableConfig,
  workordersTableConfig,
  workcentersTableConfig,
  routingOperationsTableConfig,
  newManufacturingOrderForm,
  newBomForm,
  newWorkcenterForm,
  employeesTableConfig,
  iotPairingTokensTableConfig,
  iotHubsTableConfig,
  iotDevicesTableConfig,
  iotActionsTableConfig,
  iotTelemetryTableConfig,
  iotAlertsTableConfig,
  iotThresholdsTableConfig,
  newIotHubForm,
  newIotDeviceForm,
} from "@lumiere/ui"

// ─── Manufacturing ────────────────────────────────────────────────────────────

export const manufacturingDashboard: DashboardConfig = {
  id: "manufacturing",
  title: "Manufacturing",
  description: "Production orders, work center utilization, and quality metrics",
  sections: [
    {
      id: "mfg-quick-actions-section",
      widgets: [
        {
          id: "mfg-quick-actions",
          type: "quick-actions",
          title: "Quick Actions",
          width: "full",
          data: {
            columns: 4,
            actions: [
              { id: "create_mo", label: "New Mfg Order", icon: "settings", color: "blue" },
              { id: "create_bom", label: "New BOM", icon: "file", color: "green" },
              { id: "create_workcenter", label: "New Work Center", icon: "trending", color: "purple" },
              { id: "schedule_production", label: "Schedule Production", icon: "refresh", color: "teal" },
            ],
          },
        },
      ],
    },
    {
      id: "mfg-kpis",
      widgets: [
        {
          id: "mfg-stat-cards",
          type: "stat-cards",
          title: "Key Metrics",
          width: "full",
          data: {
            stats: [
              { label: "Active Orders", value: "—", icon: "Factory" },
              { label: "On-Time Rate", value: "—", icon: "CheckCircle" },
              { label: "OEE Efficiency", value: "—", icon: "Settings" },
              { label: "Scrap Rate", value: "—", icon: "Trash2" },
            ],
          },
        },
      ],
    },
    {
      id: "mfg-output",
      title: "Production Output",
      widgets: [
        {
          id: "mfg-output-trend",
          type: "area-chart",
          title: "Weekly Production Output",
          width: "2/3",
          data: {
            xAxisKey: "week",
            series: [
              { name: "Planned", color: "hsl(var(--muted-foreground))" },
              { name: "Actual", color: "hsl(var(--chart-1))" },
            ],
            values: [],
          },
        },
        {
          id: "mfg-work-centers",
          type: "metrics",
          title: "Work Center Utilization",
          width: "1/3",
          data: { metrics: [] },
        },
      ],
    },
    {
      id: "mfg-orders",
      title: "Active Orders",
      widgets: [
        {
          id: "mfg-orders-table",
          type: "table",
          title: "Production Orders",
          width: "full",
          data: {
            columns: [
              { key: "ref", label: "Order" },
              { key: "product", label: "Product" },
              { key: "qty", label: "Qty", align: "right" },
              { key: "progress", label: "Progress", align: "right" },
              { key: "due", label: "Due Date" },
              { key: "status", label: "Status" },
            ],
            rows: [],
          },
        },
      ],
    },
  ],
}

export const manufacturingModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "manufacturing",
  title: "Manufacturing",
  description: "Production orders, work center utilization, and quality metrics",
  defaultTab: "dashboard",
  workspaceNav: {
    label: t("modules.workspaces.label"),
    overflowLabel: t("modules.workspaces.advanced"),
    workspaces: [
      { id: "overview", label: t("modules.workspaces.overview"), tabIds: ["dashboard"] },
      { id: "production", label: "Production", tabIds: ["orders", "workorders"] },
      { id: "engineering", label: "Engineering", tabIds: ["boms", "bom-lines", "bom-byproducts", "workcenters", "routing-operations"] },
      { id: "quality", label: t("modules.tabGroups.quality"), tabIds: ["quality", "cost-settings"] },
    ],
  },
  tabs: [
    {
      id: "dashboard",
      label: "Dashboard",
      type: "dashboard",
      sections: manufacturingDashboard.sections,
    },
    {
      id: "orders",
      label: "Manufacturing Orders",
      type: "entity",
      entityConfig: manufacturingOrdersTableConfig(t),
      createForm: newManufacturingOrderForm(t),
      createLabel: "New Order",
      createAction: "createManufacturingOrder",
      createPermission: { resource: "mrp_production", action: "create" },
    },
    {
      id: "boms",
      label: "Bills of Materials",
      type: "entity",
      entityConfig: bomsTableConfig(t),
      createForm: newBomForm(t),
      createLabel: "New BOM",
      createAction: "createBom",
    },
    {
      id: "bom-lines",
      label: t("manufacturing.bomLines.tabLabel"),
      type: "entity",
      entityConfig: bomLinesTableConfig(t),
    },
    {
      id: "bom-byproducts",
      label: "BOM Byproducts",
      type: "entity",
      entityConfig: bomByproductsTableConfig(t),
    },
    {
      id: "workorders",
      label: "Work Orders",
      type: "entity",
      entityConfig: workordersTableConfig(t),
    },
    {
      id: "workcenters",
      label: "Work Centers",
      type: "entity",
      entityConfig: workcentersTableConfig(t),
      createForm: newWorkcenterForm(t),
      createLabel: "New Work Center",
      createAction: "createWorkcenter",
    },
    {
      id: "routing-operations",
      label: t("manufacturing.routingOperations.tabLabel"),
      type: "entity",
      entityConfig: routingOperationsTableConfig(t),
    },
    {
      id: "quality",
      label: "Quality Checks",
      type: "entity",
      entityConfig: qualityChecksTableConfig(t),
    },
    {
      id: "cost-settings",
      label: "Costing & Valuation",
      type: "custom",
    },
  ],
})

// ─── Projects ─────────────────────────────────────────────────────────────────

export const projectsDashboard: DashboardConfig = {
  id: "projects",
  title: "Projects",
  description: "Project portfolio, milestones, team utilization, and budget health",
  sections: [
    {
      id: "proj-quick-actions-section",
      widgets: [
        {
          id: "proj-quick-actions",
          type: "quick-actions",
          title: "Quick Actions",
          width: "full",
          data: {
            columns: 4,
            actions: [
              { id: "create_project", label: "New Project", icon: "file", color: "blue" },
              { id: "create_task", label: "New Task", icon: "plus", color: "green" },
              { id: "log_timesheet", label: "Log Time", icon: "refresh", color: "orange" },
              { id: "start_timer", label: "Start Timer", icon: "trending", color: "teal" },
            ],
          },
        },
      ],
    },
    {
      id: "proj-kpis",
      widgets: [
        {
          id: "proj-stat-cards",
          type: "stat-cards",
          title: "Key Metrics",
          width: "full",
          data: {
            stats: [
              { label: "Active Projects", value: "—", icon: "FolderKanban" },
              { label: "To validate", value: "—", icon: "CheckSquare" },
              { label: "Unbilled hours", value: "—", icon: "AlertCircle" },
              { label: "Hours logged", value: "—", icon: "Clock" },
            ],
          },
        },
      ],
    },
    {
      id: "proj-progress",
      title: "Portfolio Health",
      widgets: [
        {
          id: "proj-progress-bars",
          type: "metrics",
          title: "Project Progress",
          width: "1/2",
          data: { metrics: [] },
        },
        {
          id: "proj-budget-health",
          type: "bar-chart",
          title: "Budget vs Spent",
          width: "1/2",
          data: {
            categoryKey: "project",
            series: [
              { name: "Budget", color: "hsl(var(--muted-foreground))" },
              { name: "Spent", color: "hsl(var(--chart-1))" },
            ],
            values: [],
          },
        },
      ],
    },
    {
      id: "proj-milestones",
      title: "Upcoming Milestones",
      widgets: [
        {
          id: "proj-milestones-table",
          type: "table",
          title: "Next 14 Days",
          width: "full",
          data: {
            columns: [
              { key: "milestone", label: "Milestone" },
              { key: "project", label: "Project" },
              { key: "owner", label: "Owner" },
              { key: "due", label: "Due" },
              { key: "status", label: "Status" },
            ],
            rows: [],
          },
        },
      ],
    },
  ],
}

export const projectsModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "projects",
  title: "Projects",
  description: "Project portfolio, milestones, team utilization, and budget health",
  defaultTab: "dashboard",
  workspaceNav: {
    label: t("modules.workspaces.label"),
    overflowLabel: t("modules.workspaces.advanced"),
    workspaces: [
      { id: "overview", label: t("modules.workspaces.overview"), tabIds: ["dashboard"] },
      { id: "delivery", label: "Delivery", tabIds: ["projects", "tasks", "gantt"] },
      { id: "time", label: "Time & Billing", tabIds: ["timesheets", "timesheet-review", "timesheet-approvals", "rate-cards"] },
      { id: "planning", label: t("modules.tabGroups.planning"), tabIds: ["resource-allocation", "utilisation", "resources", "advanced-psa"] },
    ],
  },
  tabs: [
    {
      id: "dashboard",
      label: "Dashboard",
      type: "dashboard",
      sections: projectsDashboard.sections,
    },
    {
      id: "projects",
      label: "Projects",
      type: "entity",
      entityConfig: projectsTableConfig(t),
      createForm: newProjectForm(t),
      createLabel: "New Project",
      createAction: "createProject",
      createPermission: { resource: "project_project", action: "create" },
    },
    {
      id: "tasks",
      label: "Tasks",
      type: "entity",
      entityConfig: tasksTableConfig(t),
      createForm: newTaskForm(t),
      createLabel: "New Task",
      createAction: "createTask",
    },
    {
      id: "timesheets",
      label: "Timesheets",
      type: "entity",
      entityConfig: timesheetsTableConfig(t),
    },
    {
      id: "rate-cards",
      label: "Rate cards",
      type: "entity",
      entityConfig: rateCardsTableConfig(t),
      createForm: newProjectRateCardForm(t),
      createLabel: "New rate card",
      createAction: "createRateCard",
    },
    {
      id: "resources",
      label: "Resources",
      type: "entity",
      entityConfig: employeesTableConfig(t),
    },
  ],
})

// Custom tabs (gantt, resource allocation) are injected in projects-client.tsx

// ─── IoT ──────────────────────────────────────────────────────────────────────

export const iotDashboard: DashboardConfig = {
  id: "iot",
  title: "IoT",
  description: "Connected devices, sensor streams, alerts, and hub status",
  sections: [
    {
      id: "iot-quick-actions-section",
      widgets: [
        {
          id: "iot-quick-actions",
          type: "quick-actions",
          title: "Quick Actions",
          width: "full",
          data: {
            columns: 3,
            actions: [
              {
                id: "generate_pairing_token",
                label: "Generate pairing token",
                icon: "refresh",
                color: "blue",
              },
              { id: "register_hub", label: "Register hub", icon: "plus", color: "green" },
              { id: "register_device", label: "Register device", icon: "package", color: "purple" },
              { id: "sync_devices_dev", label: "Sync devices", icon: "template", color: "teal" },
            ],
          },
        },
      ],
    },
    {
      id: "iot-kpis",
      widgets: [
        {
          id: "iot-stat-cards",
          type: "stat-cards",
          title: "Key Metrics",
          width: "full",
          data: {
            stats: [
              { label: "Total Devices", value: "0", icon: "Cpu" },
              { label: "Hubs", value: "0", icon: "Wifi" },
              { label: "Pending actions", value: "0", icon: "Bell" },
              { label: "Pairing tokens (unused)", value: "0", icon: "Activity" },
            ],
          },
        },
      ],
    },
    {
      id: "iot-activity",
      title: "Activity",
      widgets: [
        {
          id: "iot-events-trend",
          type: "area-chart",
          title: "Events (Last 24h)",
          width: "2/3",
          data: {
            xAxisKey: "time",
            series: [
              { name: "Events", color: "hsl(var(--chart-1))" },
              { name: "Alerts", color: "hsl(var(--destructive))" },
            ],
            values: [],
          },
        },
        {
          id: "iot-hub-status",
          type: "metrics",
          title: "Hub Connectivity",
          width: "1/3",
          data: { metrics: [] },
        },
      ],
    },
    {
      id: "iot-alerts",
      title: "Active Alerts",
      widgets: [
        {
          id: "iot-alerts-table",
          type: "table",
          title: "Recent Alerts",
          width: "full",
          data: {
            columns: [
              { key: "device", label: "Device" },
              { key: "hub", label: "Hub" },
              { key: "type", label: "Type" },
              { key: "message", label: "Message" },
              { key: "time", label: "Time" },
              { key: "severity", label: "Severity" },
            ],
            rows: [],
          },
        },
      ],
    },
  ],
}

export const iotModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "iot",
  title: t("iot.title"),
  description: t("iot.description"),
  defaultTab: "dashboard",
  workspaceNav: {
    label: t("modules.workspaces.label"),
    overflowLabel: t("modules.workspaces.advanced"),
    workspaces: [
      { id: "overview", label: t("modules.workspaces.overview"), tabIds: ["dashboard"] },
      { id: "devices", label: t("iot.tabs.devices"), tabIds: ["iot-hubs", "iot-devices", "iot-pairing-tokens", "iot-actions"] },
      { id: "monitoring", label: "Monitoring", tabIds: ["iot-telemetry", "iot-alerts", "iot-thresholds"] },
    ],
  },
  tabs: [
    {
      id: "dashboard",
      label: t("iot.tabs.dashboard"),
      type: "dashboard",
      sections: iotDashboard.sections,
    },
    {
      id: "iot-pairing-tokens",
      label: t("iot.tabs.pairing"),
      type: "entity",
      entityConfig: iotPairingTokensTableConfig(t),
    },
    {
      id: "iot-hubs",
      label: t("iot.tabs.hubs"),
      type: "entity",
      entityConfig: iotHubsTableConfig(t),
      createForm: newIotHubForm(t),
      createLabel: t("iot.hubs.registerManual"),
      createAction: "registerIotHub",
    },
    {
      id: "iot-devices",
      label: t("iot.tabs.devices"),
      type: "entity",
      entityConfig: iotDevicesTableConfig(t),
      createForm: newIotDeviceForm(t),
      createLabel: t("iot.devices.register"),
      createAction: "registerIotDevice",
    },
    {
      id: "iot-actions",
      label: t("iot.tabs.actions"),
      type: "entity",
      entityConfig: iotActionsTableConfig(t),
    },
    {
      id: "iot-alerts",
      label: "Alerts",
      type: "entity",
      entityConfig: iotAlertsTableConfig(t),
    },
    {
      id: "iot-telemetry",
      label: t("iot.tabs.telemetry"),
      type: "entity",
      entityConfig: iotTelemetryTableConfig(t),
    },
    {
      id: "iot-thresholds",
      label: "Thresholds",
      type: "entity",
      entityConfig: iotThresholdsTableConfig(t),
    },
  ],
})

// ─── Fleet ────────────────────────────────────────────────────────────────────

export interface FleetModuleOptions {
  vehicles?: FleetFormOption[]
  employees?: FleetFormOption[]
  serviceTypes?: FleetFormOption[]
  journals?: FleetFormOption[]
  expenseAccounts?: FleetFormOption[]
  offsetAccounts?: FleetFormOption[]
}

export const fleetModuleConfig = (
  t: TFunction,
  {
    vehicles = [],
    employees = [],
    serviceTypes = [],
    journals = [],
    expenseAccounts = [],
    offsetAccounts = [],
  }: FleetModuleOptions = {},
): ModuleConfig => ({
  id: "fleet",
  title: t("fleet.title"),
  description: t("fleet.description"),
  defaultTab: "fleet-vehicles",
  tabs: [
    {
      id: "fleet-vehicles",
      label: t("fleet.subtitle"),
      type: "entity",
      entityConfig: fleetVehiclesTableConfig(t),
      createForm: newFleetVehicleForm(t),
      createLabel: t("fleet.create"),
      createAction: "createFleetVehicle",
    },
    {
      id: "fleet-driver-assignment",
      label: t("fleet.lifecycle.assignments.title"),
      type: "entity",
      entityConfig: fleetVehiclesTableConfig(t),
      createForm: assignFleetDriverForm(t, vehicles, employees),
      createLabel: t("fleet.lifecycle.assignments.action"),
      createAction: "assignFleetDriver",
    },
    {
      id: "fleet-service-records",
      label: t("fleet.lifecycle.service.title"),
      type: "entity",
      entityConfig: fleetServiceRecordsTableConfig(t),
      createForm: recordFleetServiceForm(
        t,
        vehicles,
        serviceTypes,
        journals,
        expenseAccounts,
        offsetAccounts,
      ),
      createLabel: t("fleet.lifecycle.service.action"),
      createAction: "recordFleetService",
    },
    {
      id: "fleet-inspections",
      label: t("fleet.lifecycle.inspections.title"),
      type: "entity",
      entityConfig: fleetInspectionsTableConfig(t),
      createForm: recordFleetInspectionForm(t, vehicles, employees),
      createLabel: t("fleet.lifecycle.inspections.action"),
      createAction: "recordFleetInspection",
    },
  ],
})
