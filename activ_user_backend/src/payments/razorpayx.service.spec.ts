import { razorpayXTransition, RazorpayXService } from "./razorpayx.service";

function serviceWith(config: Record<string, string> = {}) {
  config = { EXTERNAL_FINANCIAL_OPERATIONS_ENABLED: "true", ...config };
  const prisma = {
    $queryRaw: jest.fn(),
    $executeRaw: jest.fn(),
    $transaction: jest.fn(),
  };
  const service = new RazorpayXService(
    prisma as never,
    {
      get: jest.fn((key: string) => config[key]),
    } as never,
  );
  return { service: service as any, prisma };
}

describe("RazorpayX mode isolation", () => {
  it.each([
    ["TEST", "RAZORPAYX_TEST"],
    ["LIVE", "RAZORPAYX_LIVE"],
  ])("uses a distinct provider namespace for %s", (mode, provider) => {
    expect(serviceWith({ RAZORPAYX_MODE: mode }).service.provider()).toBe(
      provider,
    );
  });
});

describe("external financial operation guard", () => {
  it("blocks every RazorpayX mutation before making a provider request", async () => {
    const fetchMock = jest.spyOn(global, "fetch");
    const { service } = serviceWith({
      RAZORPAYX_KEY_ID: "key",
      RAZORPAYX_KEY_SECRET: "secret",
      EXTERNAL_FINANCIAL_OPERATIONS_ENABLED: "false",
    });
    await expect((service as any).request("/payouts", { method: "POST", body: {} }))
      .rejects.toThrow("EXTERNAL_FINANCIAL_OPERATIONS_ENABLED=false");
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockRestore();
  });
});

describe("RazorpayX out-of-order payout states", () => {
  const now = new Date("2026-12-07T12:00:00Z");
  const older = new Date("2026-12-07T11:00:00Z");

  it("ignores an older pending event after processing", () => {
    expect(razorpayXTransition("CONFIRMED", now, "pending", older)).toBeNull();
  });

  it("never lets processed overwrite a reversal", () => {
    expect(razorpayXTransition("REVERSED", older, "processed", now)).toBeNull();
  });

  it.each(["failed", "rejected", "cancelled"])(
    "never lets late %s evidence overwrite processed money movement",
    (status) => {
      expect(razorpayXTransition("CONFIRMED", older, status, now)).toBeNull();
    },
  );

  it("accepts a reversal even when it arrives out of order", () => {
    expect(razorpayXTransition("CONFIRMED", now, "reversed", older)).toEqual(
      expect.objectContaining({
        terminal: true,
        localStatus: "REVERSED",
        batchStatus: "REVERSED",
      }),
    );
  });

  it.each(["failed", "rejected", "cancelled"])(
    "treats authoritative %s status as definitive failure",
    (status) => {
      expect(razorpayXTransition("UNKNOWN", null, status, now)).toEqual(
        expect.objectContaining({ failed: true, localStatus: "FAILED" }),
      );
    },
  );
});

describe("RazorpayX selected webhook events", () => {
  it.each([
    ["payout.reversed", "payout"],
    ["payout.processed", "payout"],
    ["payout.pending", "payout"],
    ["payout.updated", "payout"],
    ["payout.queued", "payout"],
    ["payout.initiated", "payout"],
    ["payout.rejected", "payout"],
    ["fund_account.validation.completed", "validation"],
    ["fund_account.validation.failed", "validation"],
  ])("dispatches %s", async (event, kind) => {
    const { service } = serviceWith({ RAZORPAYX_MODE: "TEST" });
    const payout = jest
      .spyOn(service, "applyPayout")
      .mockResolvedValue(undefined);
    const validation = jest
      .spyOn(service, "applyValidation")
      .mockResolvedValue(undefined);
    await service.processWebhook({
      event,
      created_at: 1_797_000_000,
      payload:
        kind === "payout"
          ? { payout: { entity: { id: "pout_test", status: "pending" } } }
          : {
              "fund_account.validation": {
                entity: { id: "fav_test", status: "completed" },
              },
            },
    });
    expect(kind === "payout" ? payout : validation).toHaveBeenCalledTimes(1);
  });

  it("records an active completed bank-account validation", async () => {
    const { service, prisma } = serviceWith({ RAZORPAYX_MODE: "LIVE" });
    prisma.$executeRaw.mockResolvedValue(1);
    await service.processWebhook({
      event: "fund_account.validation.completed",
      payload: {
        "fund_account.validation": {
          entity: {
            id: "fav_live",
            status: "completed",
            fund_account: { id: "fa_live" },
            validation_results: { account_status: "active" },
          },
        },
      },
    });
    const values = prisma.$executeRaw.mock.calls.flatMap((call) =>
      call.slice(1),
    );
    expect(values).toContain("completed");
    expect(values).toContain("LIVE");
    expect(values.some((value) => value instanceof Date)).toBe(true);
  });
});

describe("RazorpayX recovery", () => {
  it("keeps a timed-out provider request unknown for stable-key recovery", async () => {
    const { service, prisma } = serviceWith({
      PAYOUT_AUTOMATION_ENABLED: "true",
      PAYOUT_KILL_SWITCH: "false",
      SETTLEMENT_PROVIDER: "RAZORPAYX",
      RAZORPAYX_MODE: "TEST",
      RAZORPAYX_KEY_ID: "key",
      RAZORPAYX_KEY_SECRET: "secret",
      RAZORPAYX_ACCOUNT_NUMBER: "123",
    });
    prisma.$executeRaw.mockResolvedValue(1);
    prisma.$queryRaw.mockResolvedValueOnce([
      {
        batch_id: "00000000-0000-4000-8000-000000000002",
        amount_paise: 100n,
        currency: "INR",
        bank_account_id: "00000000-0000-4000-8000-000000000003",
        bank_account_version: 1,
        fund_account_id: "fa_test",
      },
    ]);
    const tx = {
      $executeRaw: jest.fn(),
      $queryRaw: jest.fn().mockResolvedValue([{ status: "REQUESTING" }]),
    };
    prisma.$transaction.mockImplementation((work: (tx: unknown) => unknown) =>
      work(tx),
    );
    jest.spyOn(service, "request").mockRejectedValue(new Error("timeout"));

    await service.submitAttempt({
      id: "00000000-0000-4000-8000-000000000001",
      idempotencyKey: "act-00000000000040008000000000000001",
    });

    const values = tx.$executeRaw.mock.calls.flatMap((call) => call.slice(1));
    expect(values).toContain("UNKNOWN");
    expect(values).not.toContain("CONFIRMED");
  });

  it("keeps provider acceptance recoverable when the worker crashes before local confirmation", async () => {
    const { service, prisma } = serviceWith({
      PAYOUT_AUTOMATION_ENABLED: "true",
      PAYOUT_KILL_SWITCH: "false",
      SETTLEMENT_PROVIDER: "RAZORPAYX",
      RAZORPAYX_MODE: "TEST",
      RAZORPAYX_KEY_ID: "key",
      RAZORPAYX_KEY_SECRET: "secret",
      RAZORPAYX_ACCOUNT_NUMBER: "123",
    });
    const attempt = "00000000-0000-4000-8000-000000000101";
    const batch = "00000000-0000-4000-8000-000000000102";
    prisma.$queryRaw.mockResolvedValueOnce([
      {
        batch_id: batch,
        amount_paise: 100n,
        currency: "INR",
        bank_account_id: "00000000-0000-4000-8000-000000000103",
        bank_account_version: 1,
        fund_account_id: "fa_test",
      },
    ]);
    prisma.$executeRaw.mockResolvedValue(1);
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ status: "REQUESTING" }]),
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    prisma.$transaction.mockImplementation((work: (tx: unknown) => unknown) =>
      work(tx),
    );
    jest.spyOn(service, "request").mockResolvedValue({
      id: "pout_accepted_before_crash",
      status: "pending",
      amount: 100,
      currency: "INR",
    });
    jest
      .spyOn(service, "applyPayout")
      .mockRejectedValue(new Error("synthetic worker crash"));

    await service.submitAttempt({ id: attempt, idempotencyKey: "stable-key" });

    expect(service.request).toHaveBeenCalledWith(
      "/payouts",
      expect.objectContaining({ method: "POST", idempotencyKey: "stable-key" }),
    );
    const values = tx.$executeRaw.mock.calls.flatMap((call) => call.slice(1));
    expect(values).toContain("UNKNOWN");
    expect(values).toContain(batch);
    expect(prisma.$executeRaw.mock.calls.flatMap((call) => call.slice(1))).toContain(
      "pout_accepted_before_crash",
    );
  });

  it("does not submit recovery attempts while payout automation is disabled", async () => {
    const { service, prisma } = serviceWith({
      RAZORPAYX_MODE: "TEST",
      RAZORPAYX_KEY_ID: "key",
      RAZORPAYX_KEY_SECRET: "secret",
      RAZORPAYX_ACCOUNT_NUMBER: "123",
    });
    prisma.$queryRaw.mockResolvedValue([
      { id: "attempt", provider_reference: "pout_test" },
    ]);
    const request = jest
      .spyOn(service, "request")
      .mockResolvedValue({ id: "pout_test", status: "pending" });
    jest.spyOn(service, "applyPayout").mockResolvedValue(undefined);
    await service.reconcilePayouts();
    expect(request).toHaveBeenCalledTimes(1);
    await service.submitAttempt({
      id: "attempt",
      idempotencyKey: "stable-key",
    });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("uses only the matching account's available integer paise", async () => {
    const { service, prisma } = serviceWith({ RAZORPAYX_ACCOUNT_NUMBER: "wanted" });
    jest.spyOn(service, "request").mockResolvedValue({
      items: [
        { account_number: "other", currency: "INR", available_amount: 9999 },
        { account_number: "wanted", currency: "INR", available_amount: 500 },
      ],
    });
    prisma.$queryRaw.mockResolvedValue([{ total: 0n }]);
    await expect(service.hasFunding(501n)).resolves.toBe(false);
    await expect(service.hasFunding(500n)).resolves.toBe(true);
  });

  it.each([
    [false, "SETTLEMENT_ALLOCATION", "PAYOUT_FAILED"],
    [true, "COMPLETED_PAYOUT", "PAYOUT_REVERSED"],
  ] as const)(
    "restores entitlement with an immutable compensating entry (reversed=%s)",
    async (reversed, sourceAccount, eventType) => {
      const { service } = serviceWith({ RAZORPAYX_MODE: "TEST" });
      const tx = {
        $queryRaw: jest
          .fn()
          .mockResolvedValueOnce([
            {
              id: "allocation",
              booking_id: "booking",
              venue_id: "venue",
              amount_paise: 500n,
              partner_id: "partner",
              currency: "INR",
            },
          ])
          .mockResolvedValueOnce(
            reversed ? [{ exists: true }] : [{ id: "entry" }],
          )
          .mockResolvedValueOnce([{ id: "entry" }]),
        $executeRaw: jest.fn().mockResolvedValue(1),
      };
      if (!reversed)
        tx.$queryRaw
          .mockReset()
          .mockResolvedValueOnce([
            {
              id: "allocation",
              booking_id: "booking",
              venue_id: "venue",
              amount_paise: 500n,
              partner_id: "partner",
              currency: "INR",
            },
          ])
          .mockResolvedValueOnce([{ id: "entry" }]);
      const postings = jest
        .spyOn(service, "insertPostings")
        .mockResolvedValue(undefined);
      await service.recoverBatchEntitlement(
        tx,
        "attempt",
        "batch",
        eventType,
        reversed,
      );
      expect(postings).toHaveBeenCalledWith(tx, expect.any(String), "INR", [
        { account: sourceAccount, amount: 500n },
        { account: "PARTNER_ENTITLEMENT", amount: -500n },
      ]);
      expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    },
  );

  it("does not call RazorpayX when a crash retry no longer passes bank/KYC eligibility", async () => {
    const { service, prisma } = serviceWith({ RAZORPAYX_MODE: "TEST" });
    prisma.$queryRaw.mockResolvedValue([]);
    const request = jest.spyOn(service, "request");
    await service.submitAttempt({
      id: "attempt",
      idempotencyKey: "stable-key",
    });
    expect(request).not.toHaveBeenCalled();
  });
});
