# ADR-0002: Platform Parameter Registration Pattern

- **Status:** Accepted
- **Date:** 2026-07-15
- **Decision-maker(s):** REDBot maintainers
- **Sponsor:** _[TBD: sponsor]_
- **Related:** [ADR-0001 – ChatExpress Middleware Engine for Platform Integrations](../ADR-0001/README.md)

## Context

> **Note:** This decision was documented retroactively.

Chat platforms expose many optional send options (silent delivery, paid
broadcast, reply markup, etc.). These options must be:

* configurable per node from the Node-RED editor / Mission Control UI, and
* mapped onto the platform SDK's API fields inside outbound middleware.

Without a shared convention, each option would be wired ad hoc — read from an
arbitrary place, named inconsistently, and invisible to the UI unless someone
hand-edited a node's HTML. We needed one repeatable pattern so that adding a
send option is uniform across every platform in `lib/platforms/`.

This pattern sits on top of the ChatExpress engine described in
[ADR-0001 – ChatExpress Middleware Engine for Platform Integrations](../ADR-0001/README.md).

## Decision

Each platform (e.g. `telegram.js`, `facebook/facebook.js`) exposes
platform-specific send options as **params**, following one pattern:

1. **Read a param** inside an `out` handler: `const param = params(message);`
   then `param('camelCaseName', defaultValue)`.
2. **Pass to API**: map camelCase param names to snake_case API fields
   (e.g. `allowPaidBroadcast` → `allow_paid_broadcast: param('allowPaidBroadcast', false)`).
3. **Register** at the bottom of the file so the UI (Mission Control) can expose
   it as a node option:

   ```js
   Telegram.registerParam('camelCaseName', 'boolean'|'string'|'select', {
     label: 'Human label',
     default: false,
     description: 'Shown in UI',
     // for 'select': options: [{ value, label }, ...]
     // for 'string': placeholder, suggestions: ['{{token}}', ...]
   });
   ```

   Registered params appear as configurable fields on nodes in the Node-RED
   editor.

Parameter types are `'boolean'`, `'string'`, and `'select'`. For `'select'`
add `options: [{ value, label }, ...]`; for `'string'` add `placeholder`
and/or `suggestions: ['{{token}}', ...]`.

## Rationale

The registration pattern gives platform send options the metadata the editor
needs while keeping each platform's options local to that platform. Reading raw
Node-RED message fields would avoid registration but would leave options
invisible to the UI and strip away defaults, labels, and validation.

A central registry would force unrelated platform options into one shared
namespace, while deriving them from SDK typings is not feasible across the
heterogeneous SDKs. The accepted trade-off is manual camelCase-to-snake_case
mapping and a convention that registration must accompany the outbound read.

## Alternatives considered

- **A — Read options directly from the raw Node-RED msg**
  - **Pros:** No registration step.
  - **Cons:** Options invisible to the editor UI; no defaults, labels, or validation.
  - **Not chosen because:** Loses the configurable-field benefit.
- **B — Central param registry shared across platforms**
  - **Pros:** Single source of truth.
  - **Cons:** Platforms have genuinely different options; forced sharing leaks platform specifics.
  - **Not chosen because:** Per-platform registration keeps concerns local.
- **C — Auto-derive params from SDK typings**
  - **Pros:** No manual mapping.
  - **Cons:** SDKs lack consistent machine-readable option metadata.
  - **Not chosen because:** Not feasible across heterogeneous SDKs.

## Consequences

### ✅ Positive

* Adding a send option is a single, uniform three-step change per platform.
* Registered params surface automatically as node fields — no hand-editing of
  node HTML to expose a new option.
* The camelCase-in-code / snake_case-at-the-API-boundary split keeps node
  configuration readable while matching each platform SDK's field names.

### ⚠️ Trade-offs / Risks

* The camelCase→snake_case mapping is manual in each `out` handler; a typo maps
  a param to the wrong API field silently.
* Registration lives at the bottom of each platform file by convention — nothing
  enforces that a param read in middleware was also registered for the UI.

**Standard:** This ADR sets the project standard for platform send options: read
them through `params(message)` in outbound middleware and register them with
`registerParam` so the editor can expose them.

## Reversibility

Two-way door. The convention can be changed platform by platform by replacing
the `params(message)` reads and `registerParam` calls and updating the Mission
Control fields that consume the metadata. There is no data migration, but
reversing it consistently means touching every platform's outbound handlers and
their editor integration.
