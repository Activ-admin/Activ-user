import {
  RECOVERY_CAPTURE_EVENT_IDS,
  RECOVERY_CANCELLATION_EVENT_ID,
  buildRecoveryPlan,
  recoverFinancialEvents,
  historicalExceptionIdentityReason,
  historicalRecoveryFingerprint,
} from "./financial-event-recovery";

const row = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  source_event_key: `test:${id}`,
  event_type: "PAYMENT_CAPTURED",
  booking_id: "09751f68-0ffd-4cad-9466-c4d4b6387090",
  payment_id: "00000000-0000-0000-0000-000000000001",
  status: "FAILED",
  attempt_count: 10,
  last_error: "Invalid immutable booking financial snapshot",
  journal_exists: false,
  refund_count: 0n,
  allocation_count: 0n,
  payout_count: 0n,
  ...overrides,
});

describe("financial event recovery guardrails", () => {
  const evidence = (amountPaise = "100") => ({
    databaseIdentity: "postgresql://supabase.example:6543/postgres|role:postgres",
    event: { id: RECOVERY_CAPTURE_EVENT_IDS[0], sourceEventKey: "capture:1", eventType: "PAYMENT_CAPTURED", bookingId: "booking", paymentId: "payment", status: "PROCESSED" },
    journal: { id: "journal", sourceEventKey: "capture:1", eventType: "PAYMENT_CAPTURED", bookingId: "booking", paymentId: "payment", currency: "INR", postings: [
      { id: "posting-a", account: "CUSTOMER_COLLECTION", amountPaise, currency: "INR" },
      { id: "posting-b", account: "PARTNER_GROSS", amountPaise: "-100", currency: "INR" },
    ] },
    exception: { id: "exception", exceptionKey: `exhausted-event:${RECOVERY_CAPTURE_EVENT_IDS[0]}`, category: "FINANCIAL_EVENT_RETRIES_EXHAUSTED", entityType: "financial_event", entityId: RECOVERY_CAPTURE_EVENT_IDS[0], status: "OPEN" },
  });

  it("binds the fingerprint to ordered financial evidence without bigint precision loss", () => {
    const base = { id: RECOVERY_CAPTURE_EVENT_IDS[0], exceptionKey: `exhausted-event:${RECOVERY_CAPTURE_EVENT_IDS[0]}`, eligible: true, reason: "eligible", evidence: evidence("9007199254740993") };
    const changed = { ...base, evidence: evidence("9007199254740994") };
    expect(historicalRecoveryFingerprint([base])).not.toBe(historicalRecoveryFingerprint([changed]));
  });

  it("rejects incorrect exception identity", () => {
    expect(historicalExceptionIdentityReason({ ...evidence().exception, category: "OTHER" }, RECOVERY_CAPTURE_EVENT_IDS[0])).toMatch(/invalid/);
    expect(historicalExceptionIdentityReason({ ...evidence().exception, entityId: "other" }, RECOVERY_CAPTURE_EVENT_IDS[0])).toMatch(/invalid/);
    expect(historicalExceptionIdentityReason({ ...evidence().exception, status: "RESOLVED" }, RECOVERY_CAPTURE_EVENT_IDS[0])).toMatch(/invalid/);
  });

  it("aborts the atomic apply transaction when audit insertion fails", async () => {
    const makeRows = () => RECOVERY_CAPTURE_EVENT_IDS.map((id, index) => ({
      id, source_event_key: `capture:${id}`, event_type: "PAYMENT_CAPTURED",
      booking_id: `booking-${id}`, payment_id: `payment-${id}`, status: "PROCESSED",
      journal_id: `journal-${id}`, journal_source_event_key: `capture:${id}`,
      journal_event_type: "PAYMENT_CAPTURED", journal_booking_id: `booking-${id}`,
      journal_payment_id: `payment-${id}`, journal_currency: "INR",
      posting_id: `posting-${id}-${index}`, posting_account: "CUSTOMER_COLLECTION",
      posting_amount_paise: 100n, posting_currency: "INR",
      exception_id: `exception-${id}`, exception_key: `exhausted-event:${id}`,
      exception_category: "FINANCIAL_EVENT_RETRIES_EXHAUSTED", exception_entity_type: "financial_event",
      exception_entity_id: id, exception_status: "OPEN",
    }));
    const makePrisma = (auditFails: boolean, apply = false) => {
      let queryCount = 0;
      let executeCount = 0;
      const tx = {
        $queryRaw: jest.fn().mockImplementation(async () => {
          queryCount += 1;
          const inspectQuery = apply ? queryCount === 3 : queryCount === 1;
          if (inspectQuery) return makeRows();
          if (apply && queryCount <= 2) return [];
          const index = queryCount - (apply ? 4 : 2);
          const id = RECOVERY_CAPTURE_EVENT_IDS[index];
          return [{ id: `journal-${id}`, event_type: "PAYMENT_CAPTURED", booking_id: `booking-${id}`, payment_id: `payment-${id}`, refund_id: null, currency: "INR", payment_currency: "INR", posting_count: 2n, total: 0n, accounts: ["CUSTOMER_COLLECTION", "PARTNER_GROSS"] }];
        }),
        $executeRaw: jest.fn().mockImplementation(async () => {
          executeCount += 1;
          if (auditFails && executeCount === 2) throw new Error("audit insert failed");
          return executeCount === 1 ? 1 : 0;
        }),
      };
      return { $transaction: jest.fn(async (callback: any) => callback(tx)) } as any;
    };
    const dryPrisma = makePrisma(false);
    const dry = await (await import("./financial-event-recovery")).resolveHistoricalStaleExceptions(dryPrisma, false, undefined, "isolated-test");
    const applyPrisma = makePrisma(true, true);
    await expect((await import("./financial-event-recovery")).resolveHistoricalStaleExceptions(applyPrisma, true, dry.fingerprint, "isolated-test"))
      .rejects.toThrow("audit insert failed");
    expect(applyPrisma.$transaction).toHaveBeenCalledTimes(1);
  });
  it("requires every capture ID and produces requeue-only plans", () => {
    const plan = buildRecoveryPlan(
      RECOVERY_CAPTURE_EVENT_IDS.map((id) => row(id)),
      "captures",
      true,
    );
    expect(plan.rows.map((item) => item.action)).toEqual([
      "REQUEUE",
      "REQUEUE",
      "REQUEUE",
      "REQUEUE",
    ]);
  });

  it("refuses an unexpected event ID or failure reason", () => {
    expect(() =>
      buildRecoveryPlan(
        [row(RECOVERY_CAPTURE_EVENT_IDS[0], { last_error: "other" })],
        "captures",
        true,
      ),
    ).toThrow("Recovery event ID not found");
  });

  it("does not duplicate an existing journal", () => {
    const plan = buildRecoveryPlan(
      RECOVERY_CAPTURE_EVENT_IDS.map((id, index) =>
        row(id, index === 0 ? { journal_exists: true } : {}),
      ),
      "captures",
      true,
    );
    expect(plan.rows[0].action).toBe("MARK_PROCESSED");
  });

  it("blocks cancellation recovery until accounting approval exists", () => {
    const plan = buildRecoveryPlan(
      [
        row(RECOVERY_CANCELLATION_EVENT_ID, {
          event_type: "CANCELLATION_ADJUSTMENT",
          last_error: "Unsupported financial event CANCELLATION_ADJUSTMENT",
        }),
      ],
      "cancellation",
      true,
    );
    expect(plan.rows[0].action).toBe("BLOCKED");
  });

  it("allows accounting recovery while statutory reversal components remain independently gated", () => {
    const plan = buildRecoveryPlan(
      [
        row(RECOVERY_CANCELLATION_EVENT_ID, {
          event_type: "CANCELLATION_ADJUSTMENT",
          last_error: "Unsupported financial event CANCELLATION_ADJUSTMENT",
        }),
      ],
      "cancellation",
      true,
      { cancellationAccountingEnabled: "true" },
    );
    expect(plan.rows[0].action).toBe("REQUEUE");
  });

  it("still requires an exhausted cancellation event before requeue", () => {
    expect(() =>
      buildRecoveryPlan(
        [
          row(RECOVERY_CANCELLATION_EVENT_ID, {
            event_type: "CANCELLATION_ADJUSTMENT",
            last_error: "Unsupported financial event CANCELLATION_ADJUSTMENT",
            attempt_count: 9,
          }),
        ],
        "cancellation",
        true,
        { cancellationAccountingEnabled: "true" },
      ),
    ).toThrow("only 9 attempts");
  });

  it("keeps cancellation recovery resumable before and after GST approval", () => {
    const input = [
      row(RECOVERY_CANCELLATION_EVENT_ID, {
        event_type: "CANCELLATION_ADJUSTMENT",
        last_error: "Unsupported financial event CANCELLATION_ADJUSTMENT",
      }),
    ];
    expect(
      buildRecoveryPlan(input, "cancellation", true, {
        cancellationAccountingEnabled: "true",
      }).rows[0].action,
    ).toBe("REQUEUE");
    expect(
      buildRecoveryPlan(input, "cancellation", true, {
        cancellationAccountingEnabled: "true",
        cancellationGstReversalEnabled: "true",
      }).rows[0].action,
    ).toBe("REQUEUE");
  });

  it("rejects a blocked apply plan before opening a mutation transaction", async () => {
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([
        row(RECOVERY_CANCELLATION_EVENT_ID, {
          event_type: "CANCELLATION_ADJUSTMENT",
          last_error: "Unsupported financial event CANCELLATION_ADJUSTMENT",
        }),
      ]),
      $transaction: jest.fn(),
    } as any;
    await expect(
      recoverFinancialEvents(prisma, "cancellation", true, {}),
    ).rejects.toThrow("BLOCKED");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("leaves a dry-run read-only", async () => {
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue(
        RECOVERY_CAPTURE_EVENT_IDS.map((id) => row(id)),
      ),
      $transaction: jest.fn(),
    } as any;
    const plan = await recoverFinancialEvents(prisma, "captures", false);
    expect(plan.rows.every((item) => item.action === "REQUEUE")).toBe(true);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
