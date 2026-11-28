# Agentic Restaurant Operating System

## Status and scope

This document describes the target architecture and the current implementation boundary. The
repository has authenticated tenant-scoped restaurant APIs, WhatsApp Cloud API webhooks, persisted
conversations/messages, a GPT-5 customer assistant with strict function tools, MongoDB full-text
knowledge retrieval, bounded conversation history and reservation workflows. BullMQ workers, voice
transcription, proactive insights and agent audit persistence remain future work.

The MVP should validate one restaurant's real workflow before adding autonomous marketing or
analytics:

1. Customer Agent: menu discovery, order tracking/creation, branch discovery and reservations.
2. Operations Agent: item availability, menu edits, price changes and order operations.
3. Voice: WhatsApp audio -> transcription -> the same orchestrator used by text.
4. Shared foundations: tenant-safe tool execution, knowledge retrieval, explicit AI audit and
   asynchronous processing.

Marketing and Analytics Agents are deliberately deferred. Do not silently execute unsupported
marketing/analytics requests in the MVP.

## Target topology

```text
WhatsApp text/audio                         Admin API
       |                                         |
       +---- webhook verification / auth --------+
                            |
                 normalized inbound envelope
                            |
             tenant + actor + branch resolution
                            |
            AI ingress (idempotency and limits)
                            |
                 AI task queue (BullMQ)
                            |
               AgentOrchestratorService
             intent -> plan -> agent selection
                  /                 \
        Customer Agent          Operations Agent
          |       |                |       |
    Knowledge  Customer         Menu    Order / Branch
    retrieval  /Order/           application services
              Reservation                |
                  \                      /
                   validated tool runner
                            |
                     repositories
                            |
                    MongoDB / Atlas
                            |
              audit + memory + event outbox
                            |
           response queue -> WhatsApp Cloud API
```

Voice is an input adapter, not another agent: it produces a normalized transcript and enters this
same flow. A shared Knowledge capability can serve both MVP agents. It does not get unrestricted
write tools.

## Orchestrator contract and flow

`AgentOrchestratorService` owns orchestration but not restaurant business rules:

1. Accept a normalized message ID and load the tenant-scoped conversation/message.
2. Resolve a verified actor: customer, owner, manager or branch manager. Unknown senders receive no
   write-capable context.
3. Load bounded recent context, relevant structured memory and restaurant/branch knowledge.
4. Classify intent and create a small plan. Route by both intent and actor permissions; role alone
   must never authorize a tool.
5. Ask the selected specialist agent for a response or typed tool call.
6. Validate tool name, JSON schema, tenant, branch, actor permission and confirmation policy.
7. Execute tools through application services only. Never pass a Mongoose model or raw query to a
   model or agent.
8. Append tool results and continue the provider loop up to a configured step/time/token budget.
9. Persist the final response and append-only audit records before enqueueing outbound delivery.
10. On timeout, policy failure, provider failure or unsupported intent, return a safe handoff or
    clarification; never report an unexecuted action as successful.

The current provider uses the OpenAI Responses API. Set `OPENAI_API_KEY` and optionally
`OPENAI_MODEL` (defaults to `gpt-5`) in the runtime environment. Requests have a 30-second timeout,
an 800-token response limit, and `store: false`. Provider output is untrusted; only the declared
strict function schemas are accepted and the application executes tools through services. Gemini
support and provider selection remain future work.

## Agents

### Customer Agent — MVP

Current customer tools: read menu and opening hours, retrieve restaurant FAQs, inspect this
customer's preferences and order/reservation status, save/remove an explicitly requested
preference, and create/cancel a reservation. Order creation, reservation availability checks and
reservation updates are not currently exposed to the assistant.

It uses the verified customer identity/phone, restaurant policies and branch context. It cannot
change prices, availability, campaigns or staff data.

### Operations Agent — MVP

Read tools: menu, branches, pending orders and operational context.
Write tools: mark an item unavailable/available, add/update menu items, update prices and perform
allowed order/branch operations.

Manager identity must map to an active user and tenant. Branch managers are limited to assigned
branches. Bulk or destructive changes require a confirmation summary showing the affected records
before execution.

### Knowledge capability — MVP shared service

Answers policy, menu, opening-hour and branch questions using tenant-filtered retrieval. It cites
the source document internally and declines when evidence is missing or stale. It cannot mutate
business data.

### Marketing and Analytics Agents — later phases

Marketing adds segmentation, campaign drafts, consent checks, template validation, send limits and
approval before broadcast. Analytics adds deterministic reporting tools and explanations over
tenant-scoped aggregates. Both remain disabled until their domain services, audit rules and tests
exist.

## Tool boundary

```ts
interface AgentTool<Input, Output> {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  authorize(context: AgentContext, input: Input): Promise<void>;
  execute(context: AgentContext, input: Input): Promise<Output>;
}
```

Execution path:

```text
Agent -> ToolRegistry -> authorization + DTO validation
      -> application service -> tenant-scoped repository -> MongoDB
```

`AgentContext` is created by trusted ingress code and contains `restaurantId`, actor ID/type,
branch grants, customer ID, channel, conversation ID and correlation ID. Never derive tenant scope
or role from model output or user-supplied tool arguments.

MVP tools should include:

- Customer: `findMenuItem`, `findCategory`, `findNearestBranch`, `createOrder`, `trackOrder`,
  `checkReservationAvailability`, `createReservation`, `updateReservation`, `cancelReservation`.
- Operations: `markUnavailable`, `markAvailable`, `addMenuItem`, `updateMenuItem`,
  `updateMenuPrice`, `listPendingOrders`, `updateOrder`.
- Knowledge: `retrieveRestaurantKnowledge`.

Each tool has strict input bounds, idempotency where writes can be retried, a defined permission
set, and audit metadata. Tool implementations invoke existing or new application services; they
must not duplicate business logic.

## Queues and reliability

Use BullMQ queues with separate concurrency and retry policies:

| Queue | MVP use |
|---|---|
| `ai-jobs` | Intent planning and bounded agent/tool orchestration |
| `voice-jobs` | Media fetch, format validation and speech transcription |
| `campaign-jobs` | Reserved for later Marketing Agent rollout |
| `reporting-jobs` | Reserved for later Analytics Agent rollout |

Queue payloads should contain tenant ID, persisted message/media ID, correlation ID and idempotency
key—not full conversation history or secrets. Workers reload scoped records from repositories.
Use bounded exponential retries, dead-letter handling, queue-age monitoring and deduplication by
provider message ID. Do not retry non-idempotent tools without an idempotency key.

The webhook should verify provider signatures, persist/deduplicate inbound events and enqueue work
before acknowledging. Outbound send failures are retried separately from agent execution.

## Voice processing — MVP

```text
Verified WhatsApp audio message
 -> tenant/message persistence
 -> voice-jobs queue
 -> fetch media from the configured WhatsApp Graph API host
 -> validate size, MIME and file signature
 -> speech-to-text provider
 -> transcript with detected language and confidence
 -> common AgentOrchestratorService
 -> tool audit and response queue
```

Support English, Arabic, Hindi, Urdu and Malayalam through provider language detection and
restaurant-aware terminology hints. Low-confidence or empty transcripts require clarification.
Never fetch an arbitrary URL supplied by a user/model. Apply upload/download size limits, timeout,
retention and deletion policies. Store transcript metadata and a media reference; avoid retaining
raw audio longer than required.

## Knowledge base and RAG

Ingestion sources: FAQs, policies, offers and approved business rules. The current admin API
supports tenant-scoped create, list, update and delete operations for knowledge documents. MongoDB
full-text search retrieves up to five active documents for a tenant and passes bounded excerpts to
the assistant. It is lexical retrieval, not embedding/vector search; menu and opening-hour data
continue to come from their business services.

Every query includes `restaurantId` and active status in the service query. Search results include
the document title/source for grounding. Branch-specific knowledge scopes, embeddings, vector
search and confidence thresholds are not implemented yet; do not treat this lexical MVP as
semantic retrieval.

The schema creates a tenant-prefixed text index. Production deployments should run
`npm run db:indexes` after building to create MongoDB indexes. Atlas Vector Search can be added
later without changing the assistant's service-only tool boundary.

## Long-term memory

The current conversational memory replays at most 12 recent text messages for the tenant/phone
conversation, capped per message; failed outbound messages are excluded. Structured customer
preferences are stored on the tenant-scoped customer record and are only added/removed when the
customer explicitly requests it. Preference values are bounded to 120 characters.

This is not a long-term preference-provenance system: inferred preferences, expiry and automated
retention are not implemented. Memory supplements but never overrides current customer instructions
or restaurant policies.

## Reservations

Reservation is a first-class domain module used by the Customer Agent and REST API. Availability
checks must be race-safe: reserve a time/table using a unique tenant/branch/time/table constraint or
an atomic capacity allocation. Confirm date, timezone, branch and guest count before booking.
Cancellation and modification use explicit state transitions and are audited.

## Proactive AI and insights — later phases

Business events (`SalesDropped`, `OutOfStock`, `CampaignCompleted`, `CustomerInactive`) are
published through an outbox so database writes and event publication cannot silently diverge.
Consumers calculate deterministic metrics first; AI explains them and proposes actions second.

Store recommendations with evidence window, metric values, explanation, confidence, expiry and
status. Owners approve actions such as campaigns or price changes. MVP may emit out-of-stock
operational alerts; it must not autonomously send promotional broadcasts or change prices.

## Audit and governance

Append an `agent_audits` record for every model tool proposal, authorization decision, tool
execution and final outcome. Capture tenant, actor, channel, conversation/message IDs, selected
agent, provider/model/prompt version, tool name, redacted input/output, result, duration, status and
timestamp. Do not store API keys, raw secrets, unnecessary personal data or full hidden reasoning.

Use append-only access for application code. Provide tenant-scoped audit reads for business admins
and platform-level monitoring for technical admins. Retention and deletion rules must comply with
the product's privacy obligations.

## Admin separation

- Business Admin: restaurant/branch users, menu, orders, customers, reservations and approved AI
  recommendations; always tenant-scoped.
- Technical Admin: platform operators, subscription/tenant status, queue/provider health and
  aggregate AI usage. Cross-tenant access is privileged, explicit and audited.

## Implementation sequence

1. Establish actor/tenant context and the application-service tool boundary.
2. Add webhook ingress, message persistence, idempotent `ai-jobs`, Customer/Operations agents and
   tool audit; launch text-only with one restaurant.
3. Add reservation service and tenant-filtered knowledge ingestion/retrieval.
4. Add voice media/transcription through `voice-jobs`, reusing the text orchestrator.
5. Validate success rate, safe clarifications, latency and operator handoffs with a real restaurant.
6. Add proactive out-of-stock and sales events after reliable instrumentation.
7. Add Marketing and Analytics agents only after consent, campaign governance and reporting
   correctness have been validated.

## Current implementation boundary

`AgentOrchestratorService` calls GPT-5 through the Responses API and runs a bounded function-call
loop. Its `AgentToolsService` invokes `MenuService`, `CustomerService`, `BranchService`,
`OrderService`, `ReservationService`, `TenantService`, `KnowledgeService` and
`ConversationService`; the model receives no tenant ID, customer phone, Mongoose model or raw query.
WhatsApp `phone_number_id` is resolved to an active restaurant before processing. Inbound and
outbound messages remain tenant-scoped and persisted. Audio payloads are not transcribed.
Reservations created through the assistant are pending requests at an active branch; availability
and table-capacity allocation are not implemented. OpenAI requests are not stored by the API, but
conversation messages and customer preferences are retained according to the application's
database retention practices.
