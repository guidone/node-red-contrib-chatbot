# Architecture Decision Records

Architectural decisions for node-red-contrib-chatbot (REDBot) are recorded
here, one directory per decision, named `ADR-NNNN` (four-digit, zero-padded
number). Each directory contains a `README.md` whose title is
`ADR-NNNN: <short decision title>`.

Each ADR follows the `adr-writer` format: a Status/Date/Decision-maker(s)/
Sponsor/Related header, followed by **Context**, **Decision**, **Rationale**,
**Alternatives considered**, **Consequences**, and **Reversibility**. Missing
ownership or related-link information is marked with a `_[TBD: …]_` placeholder
rather than inferred. Decisions written up after the fact keep **Accepted**
status and carry a retroactive-documentation note in their Context section.

## Working with ADRs

- **Before** making an architectural change (new dependency, cross-cutting
  pattern, platform-integration approach), check the ADRs — don't drift from a
  recorded convention without flagging it.
- **When** a change introduces such a decision, add a new ADR with the next
  free number, following the format above, and add a row to the index below.

## Index

| ADR | Title | Status |
| --- | --- | --- |
| 0001 | [ChatExpress Middleware Engine for Platform Integrations](ADR-0001/README.md) | Accepted (documented retroactively) |
| 0002 | [Platform Parameter Registration Pattern](ADR-0002/README.md) | Accepted (documented retroactively) |
| 0003 | [Response Bridge for Browser Widget Platforms](ADR-0003/README.md) | Accepted |
| 0004 | [WebSocket Endpoints in ChatExpress](ADR-0004/README.md) | Accepted |
| 0005 | [Node Documentation Is Generated from Notion](ADR-0005/README.md) | Accepted (documented retroactively) |
| 0006 | [Telegram Updates Through a Single Dispatcher](ADR-0006/README.md) | Accepted |
| 0007 | [Telegram Poll Answers Through a Send-Time Registry](ADR-0007/README.md) | Accepted |
| 0008 | [Telegram Widget Queries Answered by the Flow with a Deadline Safety Net](ADR-0008/README.md) | Accepted |
| 0009 | [Slack Integration Through Bolt and ChatExpress](ADR-0009/README.md) | Accepted (documented retroactively) |