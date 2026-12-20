import accounting from "./accounting.json"
import ai from "./ai.json"
import auth from "./auth.json"
import common from "./common.json"
import crm from "./crm.json"
import documents from "./documents.json"
import expenses from "./expenses.json"
import hr from "./hr.json"
import inventory from "./inventory.json"
import manufacturing from "./manufacturing.json"
import messages from "./messages.json"
import operations from "./operations.json"
import projects from "./projects.json"
import purchasing from "./purchasing.json"
import reports from "./reports.json"
import sales from "./sales.json"
import settings from "./settings.json"
import subscriptions from "./subscriptions.json"
import workflow from "./workflow.json"
import workspace from "./workspace.json"

const en = {
  ...accounting,
  ...ai,
  ...auth,
  ...common,
  ...crm,
  ...documents,
  ...expenses,
  ...hr,
  ...inventory,
  ...manufacturing,
  ...messages,
  ...operations,
  ...projects,
  ...purchasing,
  ...reports,
  ...sales,
  ...settings,
  ...subscriptions,
  ...workflow,
  ...workspace,
} as const

export default en
