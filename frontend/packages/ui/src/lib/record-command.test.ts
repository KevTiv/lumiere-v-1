import { describe, expect, it } from "vitest"
import { matchRecordCommand, recordCommands } from "./record-command"

describe("record commands", () => {
  const commands = recordCommands((key, options) =>
    key.endsWith("inspect.aliases") ? "inspecter|contrôler le véhicule" : options.defaultValue)

  it("matches complete words in the current locale and preserves the reference", () => {
    expect(matchRecordCommand("  CONTROLER  le véhicule  Zoë-42  ", commands)).toMatchObject({
      command: { key: "inspect" },
      reference: "Zoë-42",
    })
    expect(matchRecordCommand("inspection notes", commands)).toBeUndefined()
    expect(matchRecordCommand("inspect A-23", commands)?.reference).toBe("A-23")
  })

  it("prefers the longest prefix and leaves phrases without a reference to the catalog", () => {
    expect(matchRecordCommand("service history VAN-12", commands)?.reference).toBe("VAN-12")
    expect(matchRecordCommand("service history", commands)).toBeUndefined()
    expect(matchRecordCommand("close register", commands)).toBeUndefined()
    expect(matchRecordCommand("contract", commands)).toBeUndefined()
  })
})
