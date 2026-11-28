# Backend API Design

## Conventions

- Base path: `/api/v1`
- JSON request and response bodies
- JWT bearer authentication
- Restaurant scope is derived server-side
- Mutating requests use domain DTO validation
- Swagger is published at `/docs`
- WhatsApp webhooks are exposed at `/api/v1/webhooks/whatsapp`

## Authentication and platform administration

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/auth/request-otp` | Request a WhatsApp OTP for an invited restaurant user |
| POST | `/auth/verify-otp` | Verify OTP and issue a restaurant-user session |
| POST | `/auth/login` | Super-admin email/password/MFA login only |
| POST | `/auth/refresh` | Rotate refresh token and return the user profile |
| POST | `/auth/logout` | Revoke refresh token |
| GET | `/platform/overview` | Super-admin platform counts |
| GET, POST | `/platform/restaurants` | List tenants or create a tenant and invited owner |
| GET | `/platform/users` | List platform users (super admin only) |
| GET | `/platform/access-audits` | List recent API access audit events |
| POST | `/platform/users/:id/invite` | Send a WhatsApp OTP invitation |

Restaurant OTPs are HMAC-hashed, expire after five minutes, allow at most five attempts, and are
rate-limited before resending. Delivery uses a configured WhatsApp Cloud API template. Restaurant
users cannot authenticate with email/password. Super-admin password login requires a valid TOTP
MFA code. Initial identities are provisioned by the operator-only `seed:super-admin` and
`seed:owner` scripts; there is no public registration or password-recovery endpoint.

Restaurant login bodies:

```json
{ "phoneNumber": "+97455112233" }
```

```json
{ "phoneNumber": "+97455112233", "otp": "123456" }
```

Super-admin login adds an `mfaCode` six-digit TOTP field to the `email` and `password` fields.
Successful login and refresh responses include `accessToken`, `refreshToken`, `expiresIn` and a
safe `user` profile; secret hashes are never returned.

## Implemented tenant resources

| Resource | Base endpoint |
|---|---|
| Branches | `/branches` |
| Categories | `/menu/categories` |
| Menu items | `/menu/items` |
| Orders | `/orders` |
| Customers | `/customers` |
| Reservations | `/reservations` |
| Restaurant knowledge base | `/knowledge-base` |

Tenant endpoints require a bearer access token and a restaurant role. Restaurant scope is derived
from signed token claims, never from a caller-supplied `restaurantId`. Branch managers are limited
to assigned branch IDs. Platform endpoints require `SUPER_ADMIN` and do not use tenant context.
API requests are recorded in the `access_audits` collection without request bodies.

| Method | Endpoint | Purpose |
|---|---|---|
| GET, POST | `/branches` | List or create branches |
| PATCH | `/branches/:id/status` | Activate/deactivate branch |
| PATCH | `/branches/:id/hours` | Update a branch's weekly operating hours |
| GET, POST | `/menu/categories` | List or create categories |
| GET, POST | `/menu/items` | List or create branch menu items |
| PATCH | `/menu/items/:id/availability` | Update item availability |
| GET, POST | `/customers` | List or create customers |
| GET, POST | `/orders` | List or create orders |
| PATCH | `/orders/:id/status` | Advance/cancel order status |
| GET, POST | `/reservations` | List or create reservations |
| PATCH | `/reservations/:id/status` | Confirm, cancel or complete a reservation |
| GET, POST | `/knowledge-base` | List or add restaurant FAQ/policy documents |
| PATCH, DELETE | `/knowledge-base/:id` | Update or remove a tenant knowledge document |

Reservation list and status updates are tenant-scoped; branch managers are limited to assigned
branches. WhatsApp guests can request, view and cancel their own upcoming reservations through the
conversation flow.

Order totals are calculated from stored menu prices; callers cannot submit prices or totals.
Availability, branch assignment and legal order-state transitions are checked server-side.

## WhatsApp webhooks

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/webhooks/whatsapp` | Verify Meta subscription using `hub.verify_token` |
| POST | `/webhooks/whatsapp` | Persist, deduplicate and process incoming customer messages |
| GET | `/webhooks/whatsapp/debug` | Return WhatsApp configuration readiness flags |
| POST | `/webhooks/whatsapp/test` | Log a development-only test message |

Configure Meta's callback URL as `https://<public-api-host>/api/v1/webhooks/whatsapp` and set
its verification token to match `WHATSAPP_VERIFY_TOKEN`. In production, set `WHATSAPP_APP_SECRET`;
POST requests are checked against Meta's `X-Hub-Signature-256` header using the original raw body.
The POST handler maps `phone_number_id` to an active restaurant, stores each message once by its
unique provider message ID, and acknowledges status-only notifications. Text and interactive
messages enter the GPT-5 assistant through the OpenAI Responses API. Its bounded function-call
loop uses application services for menu, opening hours, restaurant knowledge, reservations, order
tracking, contact details and explicitly requested customer preferences. The model never receives
tenant IDs, customer phone numbers or database models as tool arguments. Configure `OPENAI_API_KEY`;
`OPENAI_MODEL` is optional and defaults to `gpt-5`. Requests use `store: false`, a 30-second timeout
and a bounded recent conversation history. MongoDB full-text search currently provides lexical,
tenant-scoped FAQ retrieval; vector search is not enabled.
Image, audio and document messages are stored with their provider metadata; voice transcription is
not enabled yet. Outbound messages are persisted before sending and their delivery result is stored.
Provider send failures are logged without causing duplicate replies.
Detailed request bodies and message text are logged outside production by default; set
`WHATSAPP_DEBUG_LOGGING=false` to suppress them. `WHATSAPP_DEBUG_BYPASS_SIGNATURE=true` is a
local-only diagnostic switch and prevents startup in production. Set `WHATSAPP_WEBHOOK_URL` if
startup diagnostics should display the public tunnel URL instead of localhost.

Conversations and messages are stored in the `conversations` and `messages` collections. Reservations
are stored in `reservations`; a WhatsApp reservation request creates a pending reservation at the
first active branch unless a branch is supplied through the authenticated API.
Knowledge documents are stored in `knowledge_documents`; only restaurant owners and managers can
manage their own tenant's documents.

## Response

Successful endpoints currently return their resource JSON directly.

Errors use:

```json
{
  "error": {
    "code": "RESOURCE_NOT_FOUND",
    "message": "Order was not found",
    "details": []
  }
}
```
