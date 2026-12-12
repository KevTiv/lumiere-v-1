# Shop Sales and dashboard publication

Daily Shop Sales uses one accepted, single-day shop sale observation per source record ID in the selected company. Its effective calendar date is the observation’s period start, which must equal the period end. The selected page time zone determines the inclusive start and exclusive end of the date range. UTC is the fallback. The measure sums positive integer RWF amounts. Other currencies are excluded. Fractional francs, ambiguous dates, unsafe totals, duplicate IDs, broken cursors and incomplete reads block the result. The source never joins POS or sales orders, which can represent the same sale again.

A linked product uses product ID plus optional variant ID. The newest observation provides its display name. Unlinked products and shops use their exact trimmed source labels because the source has no stable ID for them. Distinct accepted observations with different IDs remain distinct. Duplicate review takes place at import.

The query builder, module placements and Reports dashboards share the viewer’s authorized source and resolver. Shop Sales still requires an unrestricted administrator with Sales access. Shop and product selections further narrow saved filters. Chart limits affect the visible series only. The total and paginated source links cover all matching groups. The loader reads at most 200 pages of 100 observations and rejects unfinished reads.

## Layouts

A saved widget ID references a reusable insight. Its version 1 configuration binds the measure, time field and missing-data policy. Editing an insight through page composition creates a separate definition. Attaching an existing insight leaves its definition and default size unchanged.

Company dashboard owners and full administrators with write access can publish order and grid widths. Publication verifies current membership, company, exact widget IDs, audience and expected revision. The first publication records the original arrangement as version 0. The dashboard retains at most 20 layouts for up to 100 widgets. Restoring a layout publishes a new revision, keeps newer attachments and skips unavailable IDs. Restoring a layout never restores access grants.

Private layouts use the existing personal Reports page API and a separate revision per viewer and dashboard. Personal order and widths survive team publications. New attachments follow existing cards. Resetting a private layout follows the latest team version.

Sharing accepts explicit member identities and current organization role IDs. Historical group IDs have no role authority until an owner or administrator explicitly shares the dashboard with a validated role. Recipients receive the active layout only. Their own source permissions continue to govern every insight.
