import assert from "node:assert/strict"
import { describe, it } from "node:test"
import React, { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { hrOperationsQueueHref } from "./hr-operations-nav"
import { HrAdvancedWfmPanel, HrOpsQueuePanel } from "./hr-panels"

;(globalThis as { React?: typeof React }).React = React

describe("HR Operations tab navigation helpers and panels", () => {
  it("routes leave approval queue to leave-review when user can approve and falls back to filtered leaves otherwise", () => {
    assert.equal(hrOperationsQueueHref("leavesToApprove", { canApproveLeave: true }), "/hr?tab=leave-review")
    assert.equal(hrOperationsQueueHref("leavesToApprove"), "/hr?tab=leave-review")
    assert.equal(
      hrOperationsQueueHref("leavesToApprove", { canApproveLeave: false }),
      "/hr?tab=leaves&filter=state%3AConfirm",
    )
  })

  it("routes payslips to export to the Payslips tab filtered by Verify state", () => {
    assert.equal(hrOperationsQueueHref("payslipsToExport"), "/hr?tab=payslips&filter=state%3AVerify")
  })

  it("renders interactive leave and payslip cards while keeping pending integrations and workforce planning informational", () => {
    const opsHtml = renderToStaticMarkup(
      createElement(HrOpsQueuePanel, {
        leavesToApprove: 3,
        payslipsToExport: 5,
        hrIntegrationIntentsPending: 1,
        onOpenLeavesToApprove: () => {},
        onOpenPayslipsToExport: () => {},
      }),
    )

    assert.match(opsHtml, /data-testid="hr-ops-leaves-to-approve"[^>]*role="button"/)
    assert.match(opsHtml, /data-testid="hr-ops-payslips-to-export"[^>]*role="button"/)
    assert.doesNotMatch(opsHtml, /data-testid="hr-ops-pending-integrations"[^>]*role="button"/)
    assert.match(opsHtml, /Open approval queue/)
    assert.match(opsHtml, /View waiting payslips/)

    const wfmHtml = renderToStaticMarkup(
      createElement(HrAdvancedWfmPanel, {
        laborCostSnapshots: 2,
        shiftOptJobs: 1,
        globalAssignments: 4,
        capacityForecast: 7,
      }),
    )
    assert.doesNotMatch(wfmHtml, /role="button"/)
  })

  it("omits the leave card when leavesToApprove is null", () => {
    const html = renderToStaticMarkup(
      createElement(HrOpsQueuePanel, {
        leavesToApprove: null,
        payslipsToExport: 2,
        onOpenPayslipsToExport: () => {},
      }),
    )

    assert.doesNotMatch(html, /hr-ops-leaves-to-approve/)
    assert.match(html, /data-testid="hr-ops-payslips-to-export"[^>]*role="button"/)
  })
})
