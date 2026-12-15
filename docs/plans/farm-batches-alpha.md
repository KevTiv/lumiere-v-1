# Production & Jobs poultry acceptance

Production & Jobs and Distributor are available without company pack activation while payment processing is pending. Existing pack settings remain stored and have no effect on access. The active company, membership and role permissions still apply. The batches page, imports and Assistant actions require `farm_batch` read access and the relevant action permissions. Distributor uses Inventory access and the underlying sales, delivery and financial permissions.

## Set up a company workflow

Open **Operations → Production & Jobs → Templates** with company write and batch read permissions. Choose **Use chicken preset** for flock work. See the [Production & Jobs guide](production-and-jobs.md) for company templates, source records, sign-off, service jobs, reporting and release checks.

By default, completing a step records progress only. A company can configure a step to consume materials, generate a draft invoice or post an approved payslip. Record poultry events separately to update livestock counts. Existing flocks and historical imports retain their event history and do not acquire steps automatically. General production batches stay out of flock reports and farm event imports.

## Poultry observations

Use the farm event tools for dated intake, weigh-ins, feed, mortality, transfers, processing records, and links to verified ERP records. CSV and values-only XLSX use the saved import task and the same farm event owner as manual entry. Historic observations preserve the original business date. Existing inventory and accounting entries can be linked where their exact identities are known.

Processing uses a compatible Manufacturing order and BOM, with exact live and output lots. Retained orders and movements support checking or resuming an interrupted run. The financial view distinguishes verified linked posted costs from complete cost per sellable kilogram and margin. Those metrics require reconciled production costs and a native allocation from posted invoice and credit lines to the exact delivery and return lots.

For pilot acceptance, reconcile one flock from import through its native batch, stock, and accounting records. Verify replay after interruptions and compare as-of headcount and metrics to independently checked totals. Enter and read back events through the workspace and the built-in Assistant.
