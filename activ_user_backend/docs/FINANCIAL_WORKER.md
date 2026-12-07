# Financial worker, ledger, and settlement operations

## Decision

ACTIV uses a dedicated Nest application-context worker with PostgreSQL-backed
jobs and leases. It does not open an HTTP port. PostgreSQL is already the
authoritative financial store and the codebase already uses durable inboxes,
`FOR UPDATE SKIP LOCKED`, compare-and-set updates, and advisory locks.

BullMQ was not selected. The current Redis instances are shared cache/rate-limit
instances without an established queue durability, `noeviction`, connection,
or backup contract. Adding BullMQ would require separate durable Redis
operations while leaving PostgreSQL authoritative. RabbitMQ would add still
more infrastructure with no current routing or fan-out requirement. Either can
be reconsidered after measured PostgreSQL contention or queue latency exists.

## Existing architecture audit

The audit covered all six applications.

- User API: `src/app.module.ts` starts Nest scheduling in every HTTP instance.
  `src/payments/payments.service.ts` previously owned webhook recovery, payment
  reconciliation, and refunds as 30-second API crons. Those three financial
  cron decorators are removed; the dedicated worker now invokes the same
  hardened services. Booking expiry/completion, account anonymization,
  keep-alive, and notification outbox remain API-owned and are outside payout
  accounting.
- User outbox: `src/outbox/outbox.service.ts` has durable rows but an in-process
  dispatch guard. It is retained for notifications; financial work uses its own
  PostgreSQL events and claims so an external notification failure cannot lose
  ledger work.
- User Redis: `src/security/rate-limit.service.ts` uses `ioredis`; local Compose
  supplies Redis 7. This remains disposable cache/rate-limit infrastructure and
  is not a financial dependency.
- Partner API: `src/modules/email/email-delivery.service.ts` owns a persistent
  email retry loop inside the API. It is not reused for finance. The existing
  `src/modules/payouts/payouts.service.ts` records manual payouts and does not
  initiate funds, so automated settlement does not reuse it.
- Partner Redis is cache-only with PostgreSQL fallback. Existing advisory locks
  in financial-policy/slot flows and the user payment service's
  `FOR UPDATE SKIP LOCKED` refund claims established the database pattern reused
  here.
- Both mobile apps and both admin apps were checked for financial display. INR
  remains integer paise at API/storage boundaries and is rendered with exactly
  two decimal places.

The former API crons were multi-instance scheduling risks: each replica woke
the same jobs; some database claims were safe, while other work relied on an
in-memory guard. The financial worker's wake-up timer is not authoritative.
The `financial_worker_jobs` rows, leases, retries, and source-state queries are.

## Runtime ownership

| Job                            | Durable source / idempotency              | Default interval | Failure recovery                             |
| ------------------------------ | ----------------------------------------- | ---------------: | -------------------------------------------- |
| financial-ledger-posting       | `financial_events.source_event_key`       |              15s | bounded exponential backoff, stale lease     |
| payment-reconciliation         | payment provider order + existing service |              30s | next database schedule                       |
| webhook-recovery               | durable webhook inbox lease               |              30s | stale inbox lease                            |
| refund-processing              | refund row lock/provider refund ID        |              30s | `SKIP LOCKED`, stable refund idempotency key |
| refund-reconciliation          | authoritative refund rows/exceptions      |               5m | visible exception and next schedule          |
| venue-daily-close              | unique journal membership                 |               1m | query unclosed entries after restart         |
| settlement-eligibility         | journal/capture/calendar                  |               5m | recomputed from PostgreSQL                   |
| settlement-batch-generation    | unique journal allocation                 |               5m | advisory lock + unique allocation            |
| payout-execution               | batch + persistent attempt key            |               1m | UNKNOWN is reconciled, never re-keyed        |
| payout-reconciliation          | persistent payout attempt                 |               5m | verified provider result only                |
| financial-exception-monitoring | unique exception key                      |               5m | repeatable upsert                            |

Intervals are stored in `financial_worker_jobs` and may be changed operationally
without a deploy. Venue rows own their cutoff (21:00 IST by default).
Environment variables control concurrency, T+2 days, limits, provider, and kill
switches.

## Financial invariants

- Every authoritative amount is signed integer paise; policies remain basis
  points. The deferred database trigger rejects any unbalanced journal entry.
- Journal entries and postings reject update/delete. Every source event is
  unique, so duplicate delivery is harmless.
- Capture entries reuse the booking's immutable policy snapshot. No current
  policy is applied historically. The migration deliberately leaves historical
  `payments.captured_at` null.
- Discount funding other than `NONE`, invalid entitlement math, absent verified
  capture, absent gateway settlement, pending refunds, inactive KYC, or an
  unverified beneficiary prevents automatic allocation.
- Venue closes use UTC evidence timestamps, an IST cutoff (default 21:00), and
  unique journal membership. A late event creates a higher immutable close
  version rather than rewriting the earlier statement.
- T+2 is calculated from verified capture over weekends and
  `banking_holidays`. It is payout eligibility, not guaranteed bank credit.
- Allocations consolidate all currently eligible entries by partner legal
  entity, approved bank-account version, currency, cycle, and provider. A
  unique journal allocation prevents double settlement across workers.
- A payout attempt is persisted before provider work. No transaction spans a
  provider call. UNKNOWN attempts retain the same idempotency key until
  reconciliation. Completion requires verified provider evidence.

`SETTLEMENT_PROVIDER=DISABLED`, `PAYOUT_AUTOMATION_ENABLED=false`, and
`PAYOUT_KILL_SWITCH=true` are the safe defaults. The deterministic `FAKE`
provider remains non-production-only. `RAZORPAYX` uses Contacts, Fund Accounts,
live-only bank validation, account-balance verification, NEFT payout creation,
status fetching, UTRs, and signed durable webhooks. Test and live provider IDs
are stored in separate namespaces. Live automation remains operationally
disabled until the blockers below are cleared.

The public RazorpayX webhook is
`POST /api/v1/payments/webhook/razorpayx`. It has no customer JWT guard and
requires a valid `X-Razorpay-Signature` over the original request bytes.

## Local start

Apply shared migrations from the sole migration owner:

```sh
cd activ-partner/activ-backend
npm run prisma:migrate:deploy
```

Start the API and worker in separate terminals:

```sh
cd activ-user/activ_user_backend
npm run start:dev

FINANCIAL_WORKER_ENABLED=true \
PAYOUT_AUTOMATION_ENABLED=false \
PAYOUT_KILL_SWITCH=true \
SETTLEMENT_PROVIDER=DISABLED \
npm run worker:dev
```

For RazorpayX Test Mode, provide test keys and account number, set
`SETTLEMENT_PROVIDER=RAZORPAYX`, `RAZORPAYX_MODE=TEST`, and `PAYOUT_MODE=NEFT`.
Keep automation disabled while validating Contacts/Fund Accounts and signed
webhooks. Razorpay does not offer penny-drop validation in Test Mode, so no
test-mode validation call is attempted.

Production-equivalent commands from the built image are `node dist/main.js`
for the API and `node dist/worker.main.js` for the worker. The user image does
not apply shared migrations. Deploy migrations once from the partner backend,
then deploy one worker replica, verify heartbeat/job recovery, and scale only
after contention testing. A continuously running worker service is required;
serverless request processes are unsuitable.

## Monitoring and recovery

Authorized admins can read `GET /api/v1/admin/finance/operations`. It reports
fresh heartbeats, pending/failed/stale jobs, event backlog, last venue close,
settlement status totals, and open exceptions. No public queue-control or
payout endpoint exists.

Recovery steps:

1. Keep the payout kill switch on during investigation.
2. Check heartbeat age, `financial_worker_jobs.last_error`, open financial
   exceptions, and PostgreSQL connectivity.
3. Restart the worker. Expired job/event leases are reclaimed automatically;
   do not delete rows or generate new payout idempotency keys.
4. Reconcile every UNKNOWN payout/refund using provider evidence before any
   retry. A provider timeout is not a failure.
5. For a missed close, leave the original rows intact; the next close job finds
   unassigned journal entries. Late evidence becomes an adjustment version.
6. For a queue outage, no Redis action is needed. PostgreSQL jobs remain due.

## Deployment blockers

This code is not authorization to move money. Before live settlement, finance
and legal must approve marketplace fund flow, RazorpayX or Route eligibility,
commercial terms, beneficiary/KYC policy, tax and discount funding treatment,
bank-holiday ownership, gateway-settlement evidence, payout funding checks,
limits/approvals, static outbound IP allowlisting, API access/approval workflow,
and reconciliation procedures. Complete provider Test Mode acceptance and a
finance-approved Live Mode penny-drop/payout drill before changing the safe
defaults.
