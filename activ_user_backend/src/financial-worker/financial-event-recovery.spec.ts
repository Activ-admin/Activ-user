import {
  RECOVERY_CAPTURE_EVENT_IDS,
  RECOVERY_CANCELLATION_EVENT_ID,
  buildRecoveryPlan,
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
});
