// Web components (shadcn/ui based)
export * from "./components/missing-organization";
export * from "./components/button";
export * from "./components/dialog";
export * from "./components/erp-modal";
export * from "./components/input";
export * from "./components/label";
export * from "./components/theme-provider";
export * from "./components/csv-import-modal";
export * from "./lib/csv-import-preview";
export * from "./lib/csv-import-columns";
// form.tsx: exclude FormField (conflicts with lib/form-types FormField type)
export { Form, FormItem, FormLabel, FormControl, FormDescription, FormMessage } from "./components/form";
export * from "./components/toast";
export * from "./components/toaster";
export { Toaster as SonnerToaster } from "./components/sonner";
export * from "./components/contextual-help";
export * from "./components/workflow-progress-bar";
export * from "./components/document-chain";
export * from "./components/process-tree";
export * from "./components/process-timeline";
export * from "./reports/report-context-bar";
export * from "./hooks/use-mobile";
export * from "./lib/utils";
export * from "./lib/theme-colors";

// Entity views (config-driven table + detail)
export * from "./entity-views/entity-view";
export * from "./entity-views/entity-table";
export * from "./entity-views/entity-detail";
export * from "./entity-views/entity-board";
export * from "./entity-views/entity-board-card";
export * from "./lib/entity-view-types"; // exports FieldWidth, ColumnType
export * from "./lib/entity-row-utils";
export * from "./lib/currency-context";
export * from "./lib/kanban-board-types";
export * from "./kanban/kanban-board";
export * from "./kanban/kanban-column";
export * from "./kanban/kanban-draggable-card";
export * from "./kanban/kanban-card";
export * from "./lib/entity-configs";

// Modular forms
export * from "./forms/modular-form";
export * from "./forms/form-modal";
export * from "./forms/runtime-form-modal";
export * from "./forms/use-form-dialog";
export * from "./lib/runtime-form-config";
export * from "./lib/runtime-list-config";
// form-types: exclude FieldWidth (already in entity-view-types), include everything else
export type {
  FieldType,
  BaseField,
  TextField,
  NumberField,
  TextareaField,
  SelectField,
  CheckboxField,
  SwitchField,
  RadioField,
  DateField,
  FileField,
  HiddenField,
  CustomField,
  FormField,
  FormSection,
  FormConfig,
} from "./lib/form-types";
export { fieldWidthClasses } from "./lib/form-types";
export * from "./lib/form-config-merge";
export * from "./lib/form-configs";
export * from "./lib/accounting-form-configs";
export * from "./lib/accounting-entity-configs";
export * from "./lib/sales-entity-configs";
export * from "./lib/sales-form-configs";
export * from "./lib/crm-entity-configs";
export * from "./lib/crm-form-configs";
export * from "./lib/projects-entity-configs";
export * from "./lib/projects-form-configs";
export * from "./lib/inventory-entity-configs";
export * from "./lib/inventory-form-configs";
export * from "./lib/purchasing-entity-configs";
export * from "./lib/purchasing-form-configs";
export * from "./lib/manufacturing-entity-configs";
export * from "./lib/manufacturing-form-configs";
export * from "./lib/manufacturing-row-action-forms";
export * from "./lib/hr-csv-import-forms";
export * from "./lib/projects-csv-import-forms";
export * from "./lib/csv-import-form";
export * from "./import-assistant/import-assistant-wizard";
export * from "./import-assistant/import-mapping-table";
export * from "./import-assistant/import-preview-grid";
export * from "./import-assistant/import-job-status-panel";
export * from "./import-assistant/abandoned-accounting-import-cleanup";
export * from "./import-assistant/import-template-controls";
export * from "./lib/hr-entity-configs";
export * from "./lib/hr-form-configs";
export * from "./lib/documents-entity-configs";
export * from "./lib/documents-form-configs";
export * from "./documents/record-attachments-panel";
export * from "./documents/file-browser";
export * from "./productivity/productivity-widgets";
export * from "./lib/calendar-types";
export * from "./lib/calendar-entity-configs";
export * from "./lib/calendar-form-configs";
export * from "./lib/reports-entity-configs";
export * from "./lib/reports-form-configs";
export * from "./lib/subscriptions-entity-configs";
export * from "./lib/subscriptions-form-configs";
export * from "./lib/expenses-entity-configs";
export * from "./lib/expenses-form-configs";
export * from "./lib/helpdesk-entity-configs";
export * from "./lib/helpdesk-form-configs";
export * from "./lib/helpdesk-row-forms";
export * from "./lib/workflows-entity-configs";
export * from "./lib/workflows-form-configs";
export * from "./lib/messages-entity-configs";
export * from "./lib/messages-form-configs";
export * from "./lib/proposals-entity-configs";
export * from "./lib/proposals-form-configs";
export * from "./lib/pos-form-configs";
export * from "./lib/pos-entity-configs";
export * from "./lib/proposal-workspace-types";
export * from "./lib/auth-form-configs";
export * from "./lib/fleet-entity-configs";
export * from "./lib/fleet-form-configs";
export * from "./lib/iot-entity-configs";
export * from "./lib/iot-form-configs";

// Dashboard pages & widgets
export * from "./pages/dashboard-grid";
export * from "./pages/dashboard-header";
export * from "./components/history-period-select";
export * from "./pages/notification-bell";
export * from "./lib/notification-bell-model";
export * from "./lib/dashboard-time-range";
export * from "./lib/module-history-filter";
export * from "./components/trend-badge";
export * from "./components/kpi-strip";
export * from "./lib/kpi-tiles";
export * from "./pages/dashboard-sidebar";
export * from "./pages/dashboard-workspace";
export * from "./pages/dashboard-widget-renderer";
export * from "./pages/stored-dashboard-view";
export * from "./lib/dashboard-types";
export * from "./lib/chart-format";
export * from "./charts/combo-trend-chart";
export * from "./charts/step-anomaly-chart";
export * from "./charts/ranked-bar-list";
export * from "./components/inline-meta";
export * from "./components/provider-logo";
export * from "./components/show-more-list";
export * from "./charts/segmented-share-bar";
export * from "./charts/radial-gauge";
export * from "./lib/dashboard-config";
export * from "./lib/dashboard-drill-down";
export * from "./lib/stored-dashboard-drill-target";
export * from "./lib/report-export-provenance";
export * from "./lib/stored-dashboard-resolver";
export * from "./lib/export-dashboard-png";
export * from "./lib/export-csv";

// Module view (config-driven tabs + entity views + forms)
export * from "./lib/module-types";
export * from "./pages/module-view";
export { PowerListToolbar, type PowerListTools } from "./composed/power-list-toolbar";
export { useWorkspaceView, type WorkspaceView } from "./lib/power-view";
export type { WorkspaceToolsConfig, WorkspaceDuty, WorkspaceShortcut, ColumnPreset } from "./lib/workspace-access";

// RBAC
export * from "./lib/rbac-types";
export * from "./lib/rbac-defaults";
export * from "./lib/rbac-context";

// Feature types
export * from "./lib/ai-chat-types";
// entry-table-types: exclude ColumnType (already in entity-view-types)
export type {
  ColumnWidth,
  BaseColumn,
  TextColumn,
  NumberColumn,
  DateColumn,
  CurrencyColumn,
  ImageColumn,
  AvatarColumn,
  BadgeColumn,
  StatusColumn,
  ProgressColumn,
  ActionsColumn,
  CustomColumn,
  TableColumn,
  EntryData,
  EntryTableConfig,
} from "./lib/entry-table-types";
export { columnWidthClasses } from "./lib/entry-table-types";
export * from "./lib/forensic-report-types";
export * from "./lib/journal-types";
export * from "./lib/task-board-types";
// form-config-types: exclude FieldType (already in form-types)
export type {
  FieldOption,
  FieldValidation,
  ConfigurableField,
  FormConfiguration,
  UserCustomField,
} from "./lib/form-config-types";
export {
  defaultJournalFormConfig,
  defaultForensicFormConfig,
  getMergedFormFields,
} from "./lib/form-config-types";
// notebook-types: exclude ReportTemplate/reportTemplates (already in forensic-report-types)
export type {
  CellType as NotebookCellType,
  CellStatus,
  OutputType,
  CellOutput,
  NotebookCell,
  Notebook,
  NotebookMetadata,
  KernelState,
  CodeSuggestion,
  NotebookDataContext,
  MLModelOutput,
  ChartConfig,
} from "./lib/notebook-types";
export { mlSnippets, reportTemplates as notebookReportTemplates } from "./lib/notebook-types";

// Feature components
export * from "./ai-chat/ai-chat-panel";
export * from "./ai-chat/chat-history-panel";
export * from "./ai-chat/action-skill-list";
export * from "./ai-chat/chat-decision-card";
export * from "./lib/chat-decision-types";
export * from "./ai-chat/ai-action-draft-card";
export * from "./ai-chat/ai-action-draft-diff-panel";
export * from "./entry-table/entry-table-viewer";
export * from "./entry-table/entry-detail-modal";
export * from "./entry-table/entry-table-cell";
export * from "./forensics/report-card";
export * from "./forensics/report-detail-modal";
export * from "./forensics/create-report-modal";
export * from "./journal/journal-panel";
export * from "./notebook/notebook-panel";
export * from "./notebook/notebook-cell";
export * from "./tasks/task-board-view";
export * from "./tasks/task-detail-modal";
export * from "./tasks/create-task-modal";
export * from "./settings/settings-module";
export * from "./settings/user-management";
export * from "./settings/role-management";
export * from "./settings/profile-settings";
export * from "./settings/company-switcher";
export * from "./settings/audit-log";
export * from "./settings/field-permissions-editor";
export * from "./settings/sso-settings";
export * from "./settings/user-custom-fields";
export * from "./settings/country-pack-readiness";
export * from "./settings/country-pack-readiness-panel";

// Hooks
export * from "./hooks/use-toast";

// Accounting components
export * from "./accounting-components/invoice-list-view";
export * from "./accounting-components/invoice-detail-modal";
export * from "./accounting-components/invoice-composer";
export * from "./accounting-components/invoice-preview";
export * from "./accounting-components/invoice-preview-model";
export * from "./accounting-components/invoice-math";
export * from "./accounting-components/printable-invoice";
export * from "./accounting-components/invoice-print";
export * from "./accounting-components/create-invoice-modal";
export * from "./accounting-components/bills-list-view";
export * from "./accounting-components/bill-intake-review";
export * from "./accounting-components/bill-source-documents";
export * from "./accounting-components/accounting-worklist-model";
export * from "./accounting-components/accounting-worklist-toolbar";
export * from "./accounting-components/reconciliation-workbench";
export * from "./accounting-components/reconciliation-workbench-model";
export * from "./accounting-components/invoice-email-review-dialog";
export * from "./accounting-components/invoice-email-review";
export * from "./accounting-components/collections-workspace";
export * from "./crm-components/crm-utm-settings";
export * from "./crm-components/crm-record-chatter";
export * from "./crm-components/chatter-attachments";
export * from "./accounting-components/chart-of-accounts-view";
export * from "./accounting-components/chart-structure-workspace";
export * from "./accounting-components/general-ledger-view";
export * from "./accounting-components/account-gl-drilldown-panel";
export * from "./accounting-components/period-close-checklist";
export type { AccountAccount, AccountMove } from "./lib/accounting-types";
export * from "./accounting-components/budgets-workspace";
export * from "./accounting-components/consolidation-workspace";
export * from "./accounting-components/fx-revaluation-panel";
export * from "./accounting-components/partner-credit-control-panel";
export * from "./accounting-components/amortization-panel";
export * from "./accounting-components/accounting-setup-readiness";
export * from "./accounting-components/accounting-setup-readiness-panel";

// Calendar components
export * from "./calendar-components/calendar-view";
export * from "./calendar-components/event-detail-panel";

// Map components — MapView is intentionally NOT exported from this barrel.
// Leaflet requires browser APIs and cannot be bundled via server/SSR paths.
// Use dynamic() in your client component instead:
//   dynamic(() => import("@lumiere/ui/map-components/map-view").then(m => m.MapView), { ssr: false })
export * from "./map-components/map-pin-hover-card";
export * from "./map-components/map-layer-legend";
export * from "./lib/map-types";
export * from "./lib/map-pin-configs";

// Proposal workspace
export * from "./proposal-workspace/proposal-workspace";
export * from "./proposal-workspace/project-conversion";
export * from "./proposal-workspace/document-input-panel";
export * from "./proposal-workspace/compliance-checklist";
export * from "./proposal-workspace/version-history-bar";
export * from "./proposal-workspace/version-diff-modal";

export * from "./pos/pos-page";

export * from "./components/empty";

// 3D Warehouse Viewer types and context (safe for SSR — no Three.js imports)
export * from "./stock-3d/types";
export * from "./stock-3d/warehouse-3d-context";
// NOTE: WarehouseViewer and other Three.js components are NOT re-exported here because
// @react-three/fiber breaks SSR. Import them directly with dynamic():
//   dynamic(() => import("@lumiere/ui/stock-3d/warehouse-viewer").then(m => m.WarehouseViewer), { ssr: false })

export * from "./entity-views/entity-record-sheet";
export * from "./entity-views/record-workflow-actions";
export * from "./entity-views/record-page";
export * from "./entity-views/status-bar";
export * from "./entity-views/smart-buttons";
export * from "./entity-views/use-entity-table";
export * from "./components/record-picker";
export * from "./components/date-picker";
export * from "./components/editable-number";
export * from "./lib/sale-order-line-totals";
export {
  OrderLineGrid,
  type OrderLineGridProps,
  type OrderLineEdit,
  type NewOrderLine,
  type OrderLineGridOption,
  type OrderLineGridTaxOption,
} from "./entity-views/order-line-grid";
export * from "./entity-views/sale-order-line-grid";
export * from "./lib/entity-table-engine";
export * from "./lib/entity-table-export";
export * from "./lib/workflow-actions";
export * from "./lib/workflow-toast";
export * from "./lib/semantic-operation-outcome";
export * from "./lib/module-url-filters";

export * from "./pages/erp-command-palette";

export * from "./entity-views/record-audit-tab";
export * from "./entity-views/record-business-history";
export * from "./entity-views/record-change-history";
export * from "./entity-views/account-move-changes";
export * from "./lib/audit-log-utils";
export * from "./lib/identity-label";
export * from "./hooks/use-identity-label-map";
export * from "./forms/navigation-guard-provider";

export { useUnsavedChangesGuard } from "./forms/use-unsaved-changes-guard"

export { DashboardWidgetRenderer } from "./pages/dashboard-widget-renderer"
export * from "./accounting-components/asset-depreciation-schedule";
export * from "./lib/assistant-guide-types";
export * from "./ai-chat/assistant-guide-viewer";

export * from "./components/file-identity";
export * from "./components/file-upload-field";
