import { resolve } from "node:path"
import { automationCoverage } from "./automation-coverage"

const audit = automationCoverage(resolve(process.cwd(), "../.."))
if (process.argv.includes("--json")) {
  console.log(JSON.stringify(audit, null, 2))
} else {
  console.log(
    "| Surface | Owner | Read | Draft | Execute | Listen | Subscribe | Simulate | Render | Offline | Reviewed subjects |",
  )
  console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |")
  for (const row of audit.surfaces) {
    console.log(
      "| " +
        [
          row.route ?? row.id,
          row.owner,
          row.read,
          row.draft,
          row.execute,
          row.listen,
          row.subscribe,
          row.simulate,
          row.render,
          row.offline === "partial" ? row.proof.offline.bindings.join(", ") : row.offline,
          row.executable.join(", ") || "—",
        ].join(" | ") +
        " |",
    )
  }
  console.log(
    "\nListen covers UI refresh. Subscribe covers workflow record triggers. Offline modes are partial. Use --json for source and test paths. No runtime tests ran during this audit.",
  )
  console.log("\n## Adapter warnings\n")
  console.log(
    audit.warnings.map((value) => "- " + value).join("\n") || "No known adapter mismatches detected.",
  )
}
