# Spreadsheet viewing and source selections

The shared document viewer provides a read-only grid for saved CSV and XLSX files. Documents and ERP attachment entry points retain their existing scope, version, and download checks.

## Processing and access

- CSV previews preserve source strings, including leading zeros and whitespace. Comma, semicolon, and tab separators are detected; ambiguous choices remain visible and can be overridden. BOM-marked UTF-16 is supported. Legacy Windows-1252 requires an explicit viewer choice.
- XLSX previews use the isolated workbook worker in viewer mode. Sheets, sparse cells, merged ranges, cached formula results, and number-format metadata are returned without executing formulas, macros, or external links. Unsupported number formats expose the original value and a warning.
- The metadata, range, and search endpoints authorize the parent document and selected version on every request, including processed-cache hits. Requests and responses bind the document, concrete version, and checksum. The `current` alias supports current-document reads without requiring historical-version access.
- Parsed-workbook caching is bounded and separate from HTTP caching. HTTP responses remain private and uncached. Range reads are bounded; the grid renders only visible rows and columns and retains a bounded tile cache.
- File admission, read-only viewing, assistant evidence, and import preparation retain distinct inspection policies. Admitting a file for viewing does not automatically admit it for AI indexing or ERP import.

## Interaction

The grid supports worksheet selection (hidden sheets are labeled), column resizing, frozen coordinates, keyboard and pointer range selection, clipboard copy, full-cell inspection, worksheet search, and an expanded viewport. Source coordinates do not change when navigating the grid.

CSV parse options can be changed without overwriting the original. Preview failures retain the authorized original download action; authorization or integrity failures clear the preview. Reloads, scope changes, version changes, and unmounts cancel pending reads.

Selection actions retain source version, checksum, worksheet, coordinates, and parsing options. Assistant analysis resolves evidence from authorized server bytes. Import preparation verifies managed originals and preserves the existing review/approval flow before any ERP write.

## Keeping a Sales register connected

In Settings, open Data import and select Sales orders in the guided import. Register a connected workbook, choose a column with a stable unique value for each order, and map the source headings. A customer-provided order reference works when it is present and unique for the life of the register. Publish any shared Sales custom fields in the form designer before mapping the corresponding headings. An unmapped column stays in the saved original. The Sales order table can display published fields as columns. Reports can group order counts by supported text and choice fields.

For the next upload, select the existing workbook and supply the revised file. Keep the approved sheet name and mapped headings. A change of row order or Excel tab position preserves the binding. The preview shows new, changed and missing keys and compares accepted values with the current draft. Review the differences and approve the proposal. Missing rows leave their orders in Sales. Conflicting edits and ineligible order changes require resolution before the proposal can be applied. Approval is tied to the exact source and proposal. A retry of that approval returns its saved receipt.

Documents → Connected Sales workbooks lets you search the operating company’s registers by name. Open Version history to download any accepted original or inspect its tracked import receipt. Recent activity also links directly to the accepted source and receipt. The source link binds the workbook, revision and SHA-256 digest, so an earlier revision can still be downloaded after a later approval. In the Assistant, “Show recent workbook activity” reads the same company feed.

Each company has an ordered activity cursor. An authorized harness client can read up to 50 events at a time from `GET /v1/internal/harness/sales-workbook-activity?after=0`. Save `nextCursor` after processing and continue while `hasMore` is true. Consumers can deduplicate their own notifications by organization, company and position. A verified Google Drive change notification yields a checkOriginal action. The harness can resume from its cursor after being offline. Review and publication actions still require the appropriate operator approval. Set up a Google Drive source to retrieve and publish changes to a linked original. [Google Drive setup](../workbook-google-drive.md)

## Supported limits and intentional exclusions

Existing upload byte limits still apply (CSV 2 MB; XLSX 5 MB). Workbook inspection additionally bounds expanded archive size, cells, sheet count, execution time, and output. These are explicit rejection limits, not silent truncation. A virtualized grid does not imply unlimited workbook admission.

This is not a spreadsheet editor or formula calculation engine. Password-protected and legacy XLS files are not supported. Complex Excel styling, charts, and print layout are not reproduced. Files without a managed document/version identity cannot be opened as a saved document merely by matching their filename.

## Validation

Regression coverage lives in the document-viewer and document-workbook client tests, shared viewer component tests, document-viewer Playwright fixture, workbook extraction tests, file-inspection tests, and spreadsheet backend tests. Browser fixtures use synthetic records; they do not certify deployed authentication or ERP effects.

## Importing saved Excel results into Sales

In the guided import, select **Sale orders** and upload an XLSX or XLSM. The sheet picker lists up to 24 visible worksheets. Choose a sheet to review its rows, original cell addresses, formula expressions and the results stored by Excel. Shared formulas point to their original formula cell. The saved results can predate the latest edits. Select **Use these saved values** to proceed to mapping. A workbook with missing or error results needs a recalculated copy.

Admission preserves the original workbook bytes, the selected worksheet, the normalized dataset fingerprint and the digest of the evidence confirmed by the operator. The Sales import reads numeric, text, boolean and date results from the file without calculating formulas. It holds hidden sheets, unsupported array calculations, external relationships and embedded active objects. An XLSM with a recognized VBA project is available for static inspection. Import requires a macro-free copy. The source and worksheet selection remain part of the approval when a connected workbook is revised.

## Reviewed Sales workbook updates

The Sales workbook receipt can prepare a reviewed download from the exact approved file. Select the saved original or supply a local copy with the same SHA-256. Enter an existing output heading on the first row. The worker matches each saved order with the approved stable key and previews the destination cells and exact order IDs. Empty and already-matching cells are eligible on a first write. For continuing remote updates, Lumiere can change a cell whose text still matches the value recorded in a prior publication. A conflicting value, missing or repeated key, affected formula range, calculated table column, pivot output, merged cell, or protected sheet requires review of the source before preparing another copy. This workflow supports ordinary XLSX and UTF-8 CSV.

XLSX preparation copies the original archive members and patches only necessary XML spans. Other uncompressed members keep their exact bytes. A styled destination keeps its style and stores the ERP ID as text. Workbook calculations are marked for a full recalculation when formulas or charts are present. Affected chart reference caches are removed for direct ranges that cover edited cells. Excel applies the saved calculation mode when it opens the workbook, and remaining formula and chart caches can reflect the previous calculation until then. Package compression and ZIP offsets can differ. The worker declines signed and active-content packages. CSV preparation preserves original UTF-8 or UTF-8 BOM, field quoting, delimiters, and line endings around the changed fields. A CSV stores exact record ID digits and its reader determines how to interpret them.

The worker tests verify stale-file rejection, unchanged member payloads, preservation of formula expressions and styling, chart cache invalidation, and replay with the same output digest. A local round trip generated a workbook with XlsxWriter and reopened the patched result with openpyxl, verifying a table, chart, note, styled cell, and exact order IDs. Excel desktop and provider-specific writeback behavior remain separate release checks.


For release verification, run the native `run_data_ops_commit_test` reducer in a disposable dev-module database. It exercises repeated approvals, new workbook revisions, missing rows and conflicting draft edits. The database migration compatibility suite runs the workbook activity fixture on PostgreSQL. The isolated file tests can be run with `python3 -m unittest discover -s scripts/tests -p 'test_workbook*.py'`.
