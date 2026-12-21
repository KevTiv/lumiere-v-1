import { expect, test, vi } from "vitest"

import { ledgerDate } from "./accounting-move-display"

test("ledger dates preserve exact microsecond truncation and skip missing dates", () => {
  const format = vi.fn((millis: number) => String(millis))
  expect(ledgerDate(null, format)).toBe("—")
  expect(ledgerDate({ microsSinceUnixEpoch: "bad" }, format)).toBe("—")
  expect(format).not.toHaveBeenCalled()
  expect(ledgerDate({ microsSinceUnixEpoch: "9007199254740999" }, format)).toBe("9007199254740")
})
