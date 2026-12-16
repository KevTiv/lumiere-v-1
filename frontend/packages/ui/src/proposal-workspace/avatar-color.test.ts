import { expect, test } from "vitest"

import { avatarColor } from "./avatar-color"
import { unwrapSome } from "./proposal-option"

test("proposal authors retain their original colors across all views", () => {
  expect(avatarColor("AB")).toBe("hsl(281, 60%, 50%)")
  expect(avatarColor("")).toBe("hsl(0, 60%, 50%)")
})

test("empty proposal options are null and zero is preserved", () => {
  expect(unwrapSome({ none: [] })).toBeNull()
  expect(unwrapSome({ some: 0 })).toBe(0)
})
