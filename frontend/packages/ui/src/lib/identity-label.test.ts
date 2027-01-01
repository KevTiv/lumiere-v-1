import { expect, test } from "vitest"

import { identityToHex } from "./identity-label"

test("message and CRM identities agree for plain text and SDK values", () => {
  const sdk = { value: "AbC", toHex() { return this.value } }
  expect(identityToHex(" ABC ")).toBe("abc")
  expect(identityToHex(sdk)).toBe("abc")
  expect(identityToHex({ some: sdk })).toBe("abc")
  expect(identityToHex(["0xAbC"])).toBe("0xabc")
  expect(identityToHex([])).toBe("")
  expect(identityToHex(null)).toBe("")
})
