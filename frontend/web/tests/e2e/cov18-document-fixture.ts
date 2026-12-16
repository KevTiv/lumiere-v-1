import type { Page } from "@playwright/test"
import { callReducerBff } from "./helpers"

const none = { none: [] as [] }
const some = <T>(value: T) => ({ some: value })

export async function createFixtureDocument(
  page: Page,
  organizationId: number,
  companyId: number,
  name: string,
) {
  // Setup only: the document is fixture data; the transitions under test are
  // driven through the /documents UI.
  await callReducerBff(page, "create_document", [
    organizationId,
    some(companyId),
    {
      name,
      description: some("COV-18 fixture"),
      file_name: `${name}.txt`,
      file_size: 42,
      mimetype: "text/plain",
      url: "s3://lumiere-docs-test/cov18-fixture.txt",
      checksum: "b".repeat(64),
      folder_id: none,
      res_model: none,
      res_id: none,
      partner_id: none,
      tag_ids: [],
      is_favorite: false,
      classification_id: none,
      retention_days: none,
      fiscal_kind: none,
      residency_region: none,
      metadata: none,
    },
  ])
}
