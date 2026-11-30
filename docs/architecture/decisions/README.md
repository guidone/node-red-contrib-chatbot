# Architecture Decision Records

Architectural decisions for node-red-contrib-chatbot (REDBot) are recorded
here, one file per decision, named `ADR NNN – Title.md` (zero-padded number,
en-dash).

Each ADR follows the same format: a Status/Date/Authors header, then
**Context**, **Decision**, **Consequences** (positive + trade-offs), and an
**Alternatives Considered** table. Decisions written up after the fact are
marked **Accepted (documented retroactively)**.

## Working with ADRs

- **Before** making an architectural change (new dependency, cross-cutting
  pattern, platform-integration approach), check the ADRs — don't drift from a
  recorded convention without flagging it.
- **When** a change introduces such a decision, add a new ADR with the next
  free number, following the format above, and add a row to the index below.

## Index

| ADR | Title | Status |
| --- | --- | --- |
| 001 | [ChatExpress Middleware Engine for Platform Integrations](ADR%20001%20%E2%80%93%20ChatExpress%20Middleware%20Engine%20for%20Platform%20Integrations.md) | Accepted (documented retroactively) |
| 002 | [Platform Parameter Registration Pattern](ADR%20002%20%E2%80%93%20Platform%20Parameter%20Registration%20Pattern.md) | Accepted (documented retroactively) |
| 003 | [Response Bridge for Browser Widget Platforms](ADR%20003%20%E2%80%93%20Response%20Bridge%20for%20Browser%20Widget%20Platforms.md) | Accepted |
| 004 | [WebSocket Endpoints in ChatExpress](ADR%20004%20%E2%80%93%20WebSocket%20Endpoints%20in%20ChatExpress.md) | Accepted |
| 005 | [Node Documentation Is Generated from Notion](ADR%20005%20%E2%80%93%20Node%20Documentation%20Is%20Generated%20from%20Notion.md) | Accepted (documented retroactively) |
| 006 | [Telegram Updates Through a Single Dispatcher](ADR%20006%20%E2%80%93%20Telegram%20Updates%20Through%20a%20Single%20Dispatcher.md) | Accepted |
| 007 | [Telegram Poll Answers Through a Send-Time Registry](ADR%20007%20%E2%80%93%20Telegram%20Poll%20Answers%20Through%20a%20Send-Time%20Registry.md) | Accepted |
| 008 | [Telegram Widget Queries Answered by the Flow with a Deadline Safety Net](ADR%20008%20%E2%80%93%20Telegram%20Widget%20Queries%20Answered%20by%20the%20Flow%20with%20a%20Deadline%20Safety%20Net.md) | Accepted |
