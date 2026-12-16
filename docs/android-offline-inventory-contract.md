# Offline inventory movements — Web and Android contract

This document is the English companion to the currently implemented Worker contract in [`offline-operations.md`](offline-operations.md). The `/m` PWA and Android may use the recommended one-operation-per-request mode. The Worker also accepts a legacy batch mode, described in §7; the Web queue does not use it.

The scope is field inventory movements (`receive`, `issue`, `count`). Supplier bill receipts remain in the purchase flow (`POST /api/bills/:id/receive`).

## 1. Read placement stock and revision

Before recording an offline movement, read the active locations and the product's placement snapshot:

```http
GET /api/inventory/locations?product_id=42
Authorization: Bearer <session-token>
```

```json
{
  "success": true,
  "data": [
    {
      "location_id": "3",
      "id": 3,
      "code": "MAG",
      "name": "Main warehouse",
      "is_default": 1,
      "quantity": 15,
      "revision": 8
    }
  ]
}
```

`GET /api/inventory/products/:id/placements` also returns the product's placements, including `quantity` and `revision`, in `data.placements`. A new placement starts at revision `0`. The PWA caches product-specific placement snapshots in IndexedDB after reading them online. A product-wide stock total cannot be used to infer quantities at individual locations.

- Send the positive integer location **ID** in `location_id`, never its `code`.
- For `count`, retain the observed revision as `observed_revision`; the Worker compares it with the current revision.
- `observed_quantity` is client context, not authoritative input. The Worker does not use it to overwrite stock.
- If the client has no reliable quantity/revision snapshot for a product/location, it must require an online read before enabling an offline movement. Do not invent a quantity or revision of zero.

## 2. Recommended mode: one operation per request

```http
POST /api/inventory/offline-operations
Authorization: Bearer <session-token>
Idempotency-Key: 550e8400-e29b-41d4-a716-446655440000
X-Device-Id: phone-01
Content-Type: application/json
```

```json
{
  "operation_id": "550e8400-e29b-41d4-a716-446655440000",
  "kind": "count",
  "product_id": 42,
  "location_id": 3,
  "counted_quantity": 17,
  "observed_quantity": 15,
  "observed_revision": 8,
  "note": "Aisle count",
  "client_occurred_at": "2026-12-11T09:30:00Z"
}
```

`operation_id` must exactly match the `Idempotency-Key` header. Generate the key once when the local operation is created, then preserve it for every retry. `X-Device-Id` is optional. Allowed write roles are `owner`, `admin`, `secretaire`, and `stock`.

Fields by operation:

| `kind` | Business fields | Rules |
| --- | --- | --- |
| `receive` | `quantity_delta` | Finite number greater than zero. |
| `issue` | `quantity_delta` | Finite number greater than zero; the Worker rejects an issue that would make stock negative when the corresponding setting forbids negative stock. |
| `count` | `counted_quantity`, `observed_revision` | Finite quantity ≥ 0 and integer revision ≥ 0. The revision must be the one observed when the count was made. |

`product_id` and `location_id` must refer to an existing product and active location. `note` is optional and bounded by the Worker. `client_occurred_at` is a client-supplied audit timestamp, not the authoritative clock.

### Success response

HTTP `200`; the shape is the same for first application and replay:

```json
{
  "success": true,
  "data": {
    "operation_id": "550e8400-e29b-41d4-a716-446655440000",
    "kind": "count",
    "product_id": 42,
    "location_id": 3,
    "previous_quantity": 15,
    "new_quantity": 17,
    "product_total": 17,
    "movement_id": 99,
    "revision": 9,
    "applied_at": "2026-12-11T09:30:02.120Z",
    "replayed": false
  }
}
```

If the key and body match a movement already applied for this account, the Worker returns HTTP `200`, `Idempotent-Replay: true`, and the stored result with `data.replayed: true`; it does not create a second movement. Reusing the same key with a different body returns `409 IDEMPOTENCY_KEY_REUSED`.

## 3. Concurrent writes and conflicts

Stock writes use compare-and-swap (CAS) against the placement revision. The placement quantity, product total, movement, and idempotency receipt are committed through a conditional D1 batch. A conflict does not silently overwrite a concurrent stock change.

A count whose `observed_revision` is stale returns HTTP `409 COUNT_CONFLICT`, with `current_quantity`, `current_revision`, and `product_total` (also under `data`). A CAS race during another operation can return `409 REVISION_CONFLICT` with the current values. Show the conflict, refresh/reconcile stock, and then create a **new** explicit operation; do not silently retry an obsolete count with a substituted revision.

## 4. `/m` Web queue and replay policy

The Web inventory queue is separate from the action/outbox queue. It is persisted in IndexedDB with a local sequence number and durable `operation_id`.

- An offline operation is enqueued only when the client has a reliable placement quantity/revision snapshot.
- When online, operations are sent one at a time in strict FIFO order. A successful response removes only that row.
- `COUNT_CONFLICT` and `REVISION_CONFLICT` become visible conflict rows. Other `4xx` responses not classified as conflicts become terminal failed rows.
- Network errors, `401`, `408`, `425`, `429`, and `5xx` leave the operation pending with the same ID and stop replay at that point. After a conflict or terminal failure, later operations do not overtake it; the user must reconcile or explicitly remove the blocking row.
- The mobile screen shows pending, conflict, and failure counts, available operation details, an online sync action, and explicit remove actions for conflicts/failures. Removing a row does not apply it on the server.
- Background Sync requests the `atlas-offline-inv-ops` tag. The service worker notifies open pages, which then replay the inventory queue. It has neither a user session nor standalone API access: with no page open, replay waits until the app is reopened or an online page becomes active.
- Web mutations, replay and removal share an origin-wide exclusive Web Lock. A new online submission waits for earlier rows; if the head remains blocked, it joins the tail. Without Web Locks these actions fail without sending instead of risking overtaking. This lock does not coordinate other devices or native clients.
- Each new row stores the username and API origin at creation. Replay under a different account or origin is blocked before any network call; return to the original context to resume it. Legacy rows without those fields are blocked and must be reviewed before removal.

A `401` may require signing in again. Keep the operation while authentication is restored, but it will not be replayed under a different account/server. Resolve any account/device change before continuing.

## 5. Error handling

| HTTP / code | Expected handling |
| --- | --- |
| `400 MISSING_IDEMPOTENCY_KEY`, `OPERATION_ID_MISMATCH`, `QTY_INVALID` | Invalid request; correct it and create a new operation. |
| `401` | Restore the session; keep the operation. |
| `403 FORBIDDEN_ROLE` | Terminal for the current role; verify permissions before creating another operation. |
| `404 PRODUCT_NOT_FOUND`, `LOCATION_NOT_FOUND` | Missing/inactive reference; resolve as a terminal failure. |
| `409 COUNT_CONFLICT` or `REVISION_CONFLICT` | Visible inventory conflict; reconcile before unblocking the queue. |
| `409 IDEMPOTENCY_KEY_REUSED` | Terminal failure; never reuse a key with a different body. |
| `408`, `425`, `429`, `5xx`, or interrupted network | Retry later using the same key and body; stop FIFO replay. |
| Other `4xx` | Visible terminal failure, not a background retry loop. |

Idempotency receipts expire after seven days. Reconcile older queued work before that period; the server no longer guarantees deduplication of an expired key.

## 6. Worker invariants and scope

- User identity and role come from the Worker session, never from the operation body.
- `products.stock_quantity` is recomputed from placement quantities after an accepted mutation.
- Placement revisions change on stock writes that affect the placement. A request may observe an intermediate response if another write runs concurrently; read current state after a race.
- Stock webhooks are dispatched for accepted mutations, not idempotent replays.
- Supplier purchase receptions are not offline field operations and retain their separate bill/receipt workflow.

## 7. Legacy compatibility: batch request

The Worker also accepts the previous Android shape with `operations[]` (maximum 200 entries). The `/m` queue does not use this mode. Each entry must have its own `idempotency_key`; a request-level `Idempotency-Key` header is optional and does not replace per-operation keys.

```json
{
  "device_id": "android-old-client",
  "client_ts": "2026-12-11T09:30:00Z",
  "operations": [
    {
      "op": "receive",
      "product_id": 42,
      "location_id": 3,
      "quantity": 5,
      "idempotency_key": "550e8400-e29b-41d4-a716-446655440001",
      "client_ts": "2026-12-11T09:29:00Z",
      "reason": "Field reception"
    },
    {
      "op": "count",
      "product_id": 42,
      "location_id": 3,
      "counted_on_hand": 17,
      "expected_revision": 8,
      "idempotency_key": "550e8400-e29b-41d4-a716-446655440002"
    }
  ]
}
```

`issue` also uses a positive `quantity`. `count` uses `counted_on_hand` and `expected_revision`. The HTTP `200` envelope contains `data[]` in processing order, with an individual status (`applied`, `replayed`, `conflict`, or `rejected`) and its own `http` field for each operation. Partial success is possible. Clients using this mode must inspect every result and manage their own ordering/retry behavior; `success: true` on the envelope does not mean every row succeeded. The Worker processes entries sequentially, but the entire batch is not one atomic transaction.
