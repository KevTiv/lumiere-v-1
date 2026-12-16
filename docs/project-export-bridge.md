# Project payroll and e-invoice delivery

The project worker can release an **already reviewed, immutable document** through an operator-managed HTTPS gateway. Payroll and e-invoice delivery have separate configuration and credentials. Both are off by default.

The gateway must already hold the document and be authorized to deliver it to the correct provider. Its duties include country-specific formatting, approvals, authentication, certification where applicable, delivery and verification with that provider. A verified delivery records provider acceptance. It makes no claim about payment, payroll calculation or legal compliance.

## Configure a worker

Configure one binding per operation per worker process. Set all four variables for a binding or leave all four absent. A partial or invalid binding stops startup.

| Operation | Provider key | Variable prefix |
| --- | --- | --- |
| `payroll_export` | `payroll_bridge` | `LUMIERE_PROJECT_PAYROLL_BRIDGE_` |
| `e_invoice` | `einvoice_bridge` | `LUMIERE_PROJECT_EINVOICE_BRIDGE_` |

| Suffix | Value |
| --- | --- |
| `ORGANIZATION_ID` | Positive decimal organization ID |
| `COMPANY_ID` | Positive decimal company ID within that organization |
| `URL` | Canonical HTTPS origin such as `https://gateway.example.org`, without credentials, path, query or fragment |
| `TOKEN` | Secret bearer token issued only for this organization, company and operation. Use visible ASCII with no spaces and at most 4,096 bytes. |

Provision the token through the deployment’s secret manager. The worker must also hold the project's organization-scoped service binding and run against an active placement. If several worker processes use different bindings, keep each binding pointed at the same durable gateway for the lifetime of its outstanding deliveries. Changing gateways can break lookup after a worker restart.

## Stage a document

1. The gateway stages a reviewed artifact and binds its ID and SHA-256 digest to the authorized organization, company, project and operation.
2. An authorized user queues the project delivery with the correct project and operation. Its payload is a JSON object with exactly three fields.

```json
{
  "provider": "payroll_bridge",
  "document_id": "file_7-v1",
  "document_sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}
```

Use the digest of the actual staged bytes, encoded as 64 lowercase hexadecimal characters. The sample digest above is illustrative. The document ID is an opaque identifier of 1–128 ASCII letters, digits, periods, underscores or hyphens. The values `.` and `..` are invalid. Keep the payload at or below 1,024 bytes. Never put employee names, wages, invoice contents, URLs or credentials in an ID or payload.

The worker handles only explicit delivery requests. Historical, unavailable and review-required intents stay outside automatic submission. The separate HR payroll, subscription tax settlement and statutory reporting queues do not use this gateway.

## Implement the gateway

Both HTTP methods use `/v1/project-deliveries/{delivery_id}` on the configured origin. Authenticate the bearer token and enforce the binding on every request. Disable response caching. The worker disables redirects, proxy discovery and request retries. Each request has an eight-second timeout.

The delivery ID is the lowercase hexadecimal SHA-256 digest of the following UTF-8 string with decimal IDs, no padding and no trailing newline.

```text
lumiere:project:{operation}:v1:{organization_id}:{company_id}:{intent_id}
```

For a newly claimed intent the worker first sends a GET. Only an authoritative HTTP 404 with this matching JSON body permits one POST.

```json
{
  "status": "not_found",
  "delivery_id": "9b14c65586864d5644d6501e0916f007c8806bda7f87c07c7492668ec67e0ede"
}
```

The POST carries the same delivery ID in the `Idempotency-Key` header. The full request body is shown below. These are all the fields sent. All values are strings to preserve 64-bit IDs.

```json
{
  "delivery_id": "9b14c65586864d5644d6501e0916f007c8806bda7f87c07c7492668ec67e0ede",
  "provider": "payroll_bridge",
  "operation": "payroll_export",
  "organization_id": "7",
  "company_id": "9",
  "project_id": "18446744073709551615",
  "intent_id": "17",
  "document_id": "file_7-v1",
  "document_sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}
```

The gateway must check the artifact's scope, digest and approval before any downstream action. Atomically bind the delivery ID to that exact request. Reject conflicting reuse and prevent duplicate deliveries of the same approved artifact, even under a different delivery ID. Retain the outcome for reconciliation and never return `not_found` for a pending, uncertain or previously accepted request.

After the POST, including a timeout, conflict or successful response, the worker sends a second GET. A successful lookup requires HTTP 200 and a JSON object containing exactly these fields.

| Field | Required value |
| --- | --- |
| `status` | `verified` after the gateway has confirmed acceptance with the provider |
| `submission` | The complete original POST object, matching every field |
| `provider_reference` | Opaque provider-issued reference, 1–200 characters, without control characters or surrounding whitespace |

The reference must identify a real provider outcome. The worker rejects obvious placeholders and echoes of the document ID, digest or delivery ID. Keep lookup bodies within 8 KiB. Return an unresolved status instead of inventing a reference when verification is unavailable.

## Recover a delivery

The worker also accepts a verified receipt on its initial lookup, without submitting again. After restart it looks up an outstanding claim only when the stored reference matches the deterministic delivery ID. Recovery never sends a POST, even after a 404.

For a missing or mismatched receipt, inspect the gateway's durable record and the downstream provider using the original delivery ID. Reconcile the original request before authorizing any replacement. A POST response or locally calculated digest alone cannot establish completion.

## Verify the implementation

Run `cargo test -p api-server --lib project_integration_worker::export_bridge::tests` from the repository root. The tests use loopback fixtures, synthetic tokens and no deployment settings. Before enabling a real binding, independently verify provider acceptance, deduplication, lookup after a lost response and isolation between companies in the gateway's sandbox.
