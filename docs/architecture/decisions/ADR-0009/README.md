# ADR-0009: Slack Integration Through Bolt and ChatExpress

- **Status:** Accepted
- **Date:** 2026-12-10
- **Decision-maker(s):** _[TBD: decision-maker(s)]_
- **Sponsor:** _[TBD: sponsor]_
- **Related:** [ADR-0001 – ChatExpress Middleware Engine for Platform Integrations](../ADR-0001/README.md), [ADR-0002 – Platform Parameter Registration Pattern](../ADR-0002/README.md), [Bolt/Socket Mode migration (13ffa45)](https://github.com/guidone/node-red-contrib-chatbot/commit/13ffa455d34a619d85f79434892da3d96cd2abf2)

## Context

> **Note:** This decision was documented retroactively on 2026-12-10 from the
> current implementation and its history. The architecture described here was
> introduced by commit `13ffa45` on 2022-03-18; Slack support itself predates
> that change.

Slack does not deliver one uniform message shape. A bot can receive Events API
callbacks, slash commands, legacy interactive-message callbacks, dialog
submissions, Block Kit actions, file metadata, and workspace events. Interactive
payloads must be acknowledged promptly — Slack's deadline is three seconds —
while the answer may be produced later by a Node-RED flow.

Before the current implementation, Slack support was split across
`@slack/events-api`, `@slack/web-api`, and a hand-written Express server with
separate event, interaction, and command handlers. That made the transport
responsible for request parsing, routing, response semantics, and API access at
once, without a Socket Mode option.

Two deployment constraints shape the integration:

- Socket Mode is preferable for local development and installations without a
  public HTTPS endpoint, but it needs an app-level token and must be enabled in
  the Slack app.
- HTTP webhooks need a publicly reachable, TLS-terminated Request URL. The
  Slack editor documentation also records that the Slack libraries are not
  compatible with Node-RED's middleware stack, so the webhook listener cannot be
  mounted like an ordinary ChatExpress route on `RED.httpNode`.

At the same time, flows must keep seeing RedBot's normalized message model
rather than Slack payloads, and send options must remain visible to the
Node-RED editor as required by ADR-0001 and ADR-0002.

## Decision

Implement Slack as a **ChatExpress platform backed by one `@slack/bolt` `App`
per configured bot**. Bolt is the only Slack receiver and Web API client. The
platform supports both connection modes and translates Slack payloads before
they reach the flow.

```
Slack
  ├── Socket Mode (appToken, useWebSocket: true) ───────┐
  └── HTTPS webhook → standalone Bolt HTTP receiver ────┤
                                                       ▼
                                             @slack/bolt App
                                                       │
                                    boltMiddleware: ack + classify
                                                       │
                                                       ▼
                                           chatServer.receive()
                                                       │
                                                       ▼
                                       ChatExpress inbound middleware
                                                       │
                                                       ▼
                                                Node-RED flow
                                                       │
                                                       ▼
                                      ChatExpress outbound middleware
                                                       │
                                                       ▼
                                      Slack Web API through Bolt client
```

`onStart` constructs the `App` with the bot token, signing secret, optional
app-level token, and the `socketMode` flag, then exposes `server.client` as
`options.client`. `onStop` stops it. In HTTP mode the Bolt receiver listens on
its own configurable `serverPort` (default `3001`), separate from Node-RED.

### One inbound routing table

`boltMiddleware` is registered with `server.use()` and is the only place where
Slack payload families are classified:

| Slack payload | Handling | RedBot representation |
| --- | --- | --- |
| Slash command (`payload.command`) | Await `ack()`, map `channel_id`/`user_id` to `channel`/`user`, split the command text into arguments | `type: command`, with `content` set to the command and `arguments` to its whitespace-separated parameters |
| Events API `message` | Normalize the event timestamp to ISO and remove the extra leading slash used to escape Slack commands | The message type derived from files or subtype; `.in('message')` moves `text` to `payload.content` |
| Legacy `interactive_message` with a `dialog_` value | Acknowledge, preserve `trigger_id` and `callback_id`, emit optional button feedback as an ephemeral message | `type: dialog`, with the button value as content |
| Other legacy `interactive_message` | Acknowledge, emit optional ephemeral feedback | `type: message`, with the action value as content |
| `dialog_submission` | Acknowledge | `type: response`, with `submission` as content |
| `block_actions` | Acknowledge and reduce actions to a `block_id -> value` map; button, overflow, static-select, and multi-static-select values are supported | `type: response`, with the parsed map as content and raw actions retained |
| Any other `event_callback` | Resolve a channel where possible and retain the event without its `type` field | `type: event`, with `eventType` and `eventPayload` |

The constructor classifies an incoming file by the first attachment's MIME type
into `photo`, `audio`, `video`, or `document`; otherwise it falls back to the
Slack subtype. Inbound middleware removes Slack bookkeeping fields, drops
`message_changed` echoes, handles command/event/dialog/response payloads, and
downloads media from `url_private_download` using the bot token as a Bearer
credential.

### Outbound mapping and state

Outbound ChatExpress middleware maps RedBot message types to Slack Web API
calls:

- `message` uses `chat.postMessage`, including Markdown, thread timestamp, and
  optional username/icon overrides. `blocks` sends Block Kit content with
  fallback text, and `location` sends a Google Maps attachment.
- `photo`, `audio`, `video`, and `document` use `files.uploadV2` through
  `sendBuffer`, with a generated filename when none is supplied.
- `inline-buttons` and `generic-template` translate RedBot buttons into Slack
  attachment actions. Dialog buttons are marked with a `dialog_` prefix so the
  inbound middleware can recover the dialog trigger.
- `dialog` opens the legacy Slack dialog with `dialog.open`, translating
  RedBot's camelCase element fields to Slack's snake_case fields.
- A catch-all outbound handler implements `deleteMessageId` by calling
  `chat.delete` and clearing the payload, so the type-specific send handler does
  not also post a message.
- The main send paths store Slack's returned `ts` in chat context as
  `messageId` and, where applicable, `outboundMessageId`, and copy it back to
  the outbound payload.

`username`, `icon_emoji`, `markdown`, and `deleteMessageId` are registered as
platform parameters. Message types, Slack event names, and media extension
validators are registered so the editor can expose the integration without
hand-written Slack-specific forms.

### Implementation map

| Concern | File |
| --- | --- |
| Bolt lifecycle, inbound router, ChatExpress middleware, registrations | [`lib/platforms/slack/index.js`](../../../../lib/platforms/slack/index.js) |
| Slack bot credentials, Socket Mode option, receiver/sender node registration | [`nodes/chatbot-slack-receive.js`](../../../../nodes/chatbot-slack-receive.js) |
| Slack connection settings and setup documentation | [`nodes/chatbot-slack-receive.html`](../../../../nodes/chatbot-slack-receive.html) |
| Block Kit payload construction | [`nodes/chatbot-slack-blocks.js`](../../../../nodes/chatbot-slack-blocks.js) |
| Slack configuration validation | [`lib/helpers/validators.js`](../../../../lib/helpers/validators.js) |

## Rationale

Bolt is the smallest single dependency that covers the receiver and client
responsibilities the integration actually has: HTTP request verification, Socket
Mode, payload parsing, acknowledgement support, and the Slack Web API client.
Keeping it behind the ChatExpress platform boundary means those concerns do not
leak into Node-RED flows.

The previous split stack required RedBot to maintain an Express application,
body parsing, URL verification, event adapter wiring, interaction routes,
command routes, and a separate `WebClient`. Consolidating on Bolt removes that
bespoke plumbing and gives HTTP and Socket Mode one middleware and lifecycle
model. It also makes the acknowledgement point explicit before a potentially
slow flow runs.

Running Bolt's HTTP receiver on its own port preserves the standalone-server
constraint already imposed by Slack's libraries without forcing Socket Mode on
webhook deployments. Keeping Socket Mode as the recommended editor option
gives installations without a public endpoint a simpler path, while HTTP mode
keeps existing webhook-based Slack apps viable.

The accepted costs are a second HTTP listener in webhook mode, more
Slack-specific credentials, and continued support for legacy Slack interaction
constructs alongside Block Kit. The design deliberately favors one
platform-local translation layer over spreading Slack payload knowledge across
nodes.

## Alternatives considered

- **A — Keep the pre-Bolt Slack adapters and custom Express handlers**
  - **Pros:** No migration; explicit control over `/events`, `/interactions`,
    and `/commands` routes.
  - **Cons:** Three Slack/HTTP libraries plus RedBot-owned body parsing,
    verification, URL verification, and response handling; Socket Mode would
    still need a separate implementation.
  - **Not chosen because:** Bolt supplies those receiver concerns in one
    supported package and removes a duplicate, hand-maintained routing stack.
- **B — Mount Slack webhooks as ChatExpress routes on Node-RED's HTTP server**
  - **Pros:** One HTTP listener and no additional firewall port; reuse of
    `httpNodeRoot` and the ChatExpress route lifecycle.
  - **Cons:** The Slack editor documentation records a middleware
    incompatibility with Node-RED's stack; it would not address Socket Mode or
    remove the need for Bolt's receiver semantics.
  - **Not chosen because:** The standalone receiver is the supported way to
    keep Slack's HTTP handling isolated from Node-RED.
- **C — Use the Slack Web API and Socket Mode protocol directly**
  - **Pros:** Full control over connections and no Bolt abstraction.
  - **Cons:** RedBot would own request-signature verification, event dispatch,
    acknowledgement behavior, Socket Mode connection management, and Web API
    details.
  - **Not chosen because:** It recreates functionality Bolt already provides
    and increases the amount of protocol code to maintain and test.
- **D — Support Socket Mode only**
  - **Pros:** No public endpoint or webhook listener port; one connection model.
  - **Cons:** Requires an app-level token and Socket Mode on every Slack app;
    excludes deployments that must use HTTP Request URLs.
  - **Not chosen because:** Socket Mode is the recommended default, but HTTP
    webhooks remain necessary for existing and network-constrained
    installations.
- **E — Support HTTP webhooks only**
  - **Pros:** One connection model and no app-level token requirement.
  - **Cons:** Every installation needs public HTTPS, proxy/firewall
    configuration, and a reachable standalone port, including local
    development.
  - **Not chosen because:** It makes the common development and private
    deployment cases unnecessarily difficult.

## Consequences

### Positive

- Slack messages, commands, events, dialogs, buttons, blocks, locations, and
  media all enter the same normalized ChatExpress pipeline used by other
  transports. Flow authors do not need to parse Bolt or Slack payloads.
- One middleware is the single inbound routing table for both HTTP and Socket
  Mode, so connection mode does not change the message model seen by a flow.
- Socket Mode removes the need for a public webhook in development and private
  deployments; HTTP mode remains available when a Slack app is configured with
  Request URLs.
- Bolt owns request verification and receiver behavior, while RedBot retains
  only Slack-specific normalization and outbound mapping.
- Registered message types, events, media validators, and send parameters keep
  Slack support integrated with the generic Node-RED nodes and Mission Control.

### Trade-offs / Risks

- **Webhook mode has an extra network surface.** The Bolt listener uses a
  separate port (default `3001`) that must be free, reachable through the
  configured proxy/firewall, and matched by the Slack app's Request URL. Two
  HTTP-mode bots cannot share the same port.
- **Credentials are mode-dependent.** HTTP mode needs the bot token and signing
  secret; Socket Mode additionally needs an app-level token. Tokens are stored
  in the Slack bot node's Node-RED credentials, not in the flow definition.
- **Legacy and current Slack UI models coexist.** Dialogs and attachment
  actions sit beside Block Kit. `parseButtons` only emits `postback` and
  `dialog` buttons, so other RedBot button kinds are not represented as Slack
  attachment actions.
- **Button feedback is process-local.** `_buttonFeedbacks` is an in-memory map
  keyed by button name, so feedback is lost on redeploy and can collide between
  conversations using the same name.
- **Only the first incoming file drives type detection.** Additional
  attachments do not produce separate RedBot messages, and media is downloaded
  into memory before being passed to the flow.
- **HTTP startup output is stale.** The non-Socket-Mode branch still prints
  `/events`, `/interactions`, `/commands`, and `/test`. Bolt 4 defaults to
  `/slack/events`, which is also what the bundled Slack manifest uses; the
  startup banner must be reconciled with the actual receiver.
- **The typing action needs verification.** `Slack.out('action')` calls
  `this.getConnector().sendTyping(...)`, while `onStart` exposes Bolt's
  `server.client` as `options.client` and does not set `options.connector`.
  Other outbound handlers use `options.client`; this path should be aligned or
  explicitly tested.
- **Platform-level test coverage is thin.** Existing Slack tests mostly verify
  node payload construction. There is no dedicated test of `boltMiddleware`,
  its acknowledgements, both connection modes, media download, or lifecycle
  behavior.

### Follow-up work

- Add direct tests for `boltMiddleware` payload families, `ack()` calls,
  `onStart`/`onStop`, and both Socket Mode and HTTP configuration.
- Correct the HTTP startup banner to report Bolt's actual endpoint and verify
  the Socket Mode and webhook setup guides against the current code.
- Fix or remove the connector-based typing path, and decide whether button
  feedback should be keyed by conversation and persisted.
- Treat Slack modals or a fuller Block Kit action model as a separate decision
  rather than extending the legacy dialog path implicitly.

**Standard:** This ADR does not change the cross-platform standards of ADR-0001
or ADR-0002. It sets the Slack-local standard that Bolt is the only receiver
and Web API client; new Slack connection or interaction work extends
`boltMiddleware` and the ChatExpress middleware chains instead of adding a
second HTTP routing stack.

## Reversibility

Two-way door, with a moderate migration cost. The decision is contained in the
Slack platform and its configuration nodes: flows consume normalized RedBot
messages and would not need to change unless a replacement dropped
Slack-specific message types or parameters. Reverting to separate Slack SDKs
would require rebuilding request verification, acknowledgement routing, Socket
Mode or webhook handling, Web API calls, media transfer, and the associated
tests, then reconfiguring affected Slack apps.

There is no Slack-specific database to migrate. Chat context already contains
the RedBot message IDs used by flows, while button feedback and any live
socket/server state are process-local and would be discarded on restart.