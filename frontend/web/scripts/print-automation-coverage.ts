import { resolve } from "node:path"
import { automationCoverage } from "./automation-coverage"

const audit = automationCoverage(resolve(process.cwd(), "../.."))
if (process.argv.includes("--json")) {
  console.log(JSON.stringify(audit, null, 2))
} else {
  console.log(
    "| Surface | Owner | Read | Draft | Execute | Subscribe | Simulate | Render | Reviewed subjects |",
  )
  console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- |")
  for (const row of audit.surfaces) {
    console.log(
      "| " +
        [
          row.route ?? row.id,
          row.owner,
          row.read,
          row.draft,
          row.execute,
          row.subscribe,
          row.simulate,
          row.render,
          row.executable.join(", ") || "—",
        ].join(" | ") +
        " |",
    )
  }
  console.log("\n## Adapter warnings\n")
  console.log(
    audit.warnings.map((value) => "- " + value).join("\n") || "No known adapter mismatches detected.",
  )
}
