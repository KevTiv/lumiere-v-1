import type { TFunction } from "i18next"
import { describe, expect, it } from "vitest"
import {
  accountingFormConfigs,
  momoRwandaSetupForm,
  requestMomoPaymentForm,
  stageBankStatementImportForm,
} from "./accounting-form-configs"

const t = ((key: string) => key) as TFunction

describe("accounting form registry", () => {
  it("exposes the MoMo forms through both the public exports and the registry", () => {
    const forms = accountingFormConfigs(t)
    expect(forms["momo-rwanda-setup"]).toEqual(momoRwandaSetupForm(t))
    expect(forms["request-momo-payment"]).toEqual(requestMomoPaymentForm(t))
  })

  it("keeps the MoMo statement format opt-in", () => {
    const form = stageBankStatementImportForm(t)
    expect(accountingFormConfigs(t)["stage-bank-statement-import"]).toEqual(form)
    const preset = form.sections.flatMap((section) => section.fields).find((field) => field.name === "csvPreset")
    expect(preset).toMatchObject({
      type: "select",
      defaultValue: "generic",
      options: [{ value: "generic" }, { value: "mtn_momo_rw" }],
    })
  })
})
