import { FinancialWorkerService } from "./financial-worker.service";

function serviceWith(config: Record<string, string>) {
  const prisma = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    $executeRaw: jest.fn().mockResolvedValue(1),
    $transaction: jest.fn(),
  };
  const service = new FinancialWorkerService(
    prisma as never,
    {} as never,
    { get: jest.fn((key: string) => config[key]) } as never,
  );
  return { service: service as any, prisma };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const job = (key: string) => ({
  job_key: key,
  interval_seconds: 30,
  claim_token: "00000000-0000-4000-8000-000000000001",
});

describe("financial worker lifecycle", () => {
  it("keeps its polling and heartbeat timers referenced while idle", async () => {
    const { service } = serviceWith({});

    await service.onModuleInit();

    expect(service.timer.hasRef()).toBe(true);
    expect(service.heartbeatTimer.hasRef()).toBe(true);
    await service.onModuleDestroy();
  });

  it("coalesces overlapping polls and never exceeds configured concurrency", async () => {
    const { service } = serviceWith({ FINANCIAL_WORKER_CONCURRENCY: "2" });
    const firstClaim = deferred<ReturnType<typeof job> | null>();
    const claim = jest
      .spyOn(service, "claimJob")
      .mockReturnValueOnce(firstClaim.promise)
      .mockResolvedValueOnce(job("second"));
    const running = deferred<void>();
    jest.spyOn(service, "run").mockReturnValue(running.promise);

    const firstPoll = service.scheduleTick();
    const overlappingPoll = service.scheduleTick();
    expect(overlappingPoll).toBe(firstPoll);
    expect(claim).toHaveBeenCalledTimes(1);

    firstClaim.resolve(job("first"));
    await firstPoll;

    expect(claim).toHaveBeenCalledTimes(2);
    expect(service.active).toBe(2);
    running.resolve();
    await Promise.resolve();
  });

  it("releases a job claimed during shutdown without executing it", async () => {
    const { service, prisma } = serviceWith({});
    const pendingClaim = deferred<ReturnType<typeof job> | null>();
    jest.spyOn(service, "claimJob").mockReturnValue(pendingClaim.promise);
    const run = jest.spyOn(service, "run");

    void service.scheduleTick();
    const shutdown = service.onModuleDestroy();
    pendingClaim.resolve(job("claimed-during-shutdown"));
    await shutdown;

    expect(run).not.toHaveBeenCalled();
    expect(sqlText(prisma.$executeRaw)).toContain(
      "attempt_count = GREATEST(0, attempt_count - 1)",
    );
  });

  it("waits for active jobs to drain", async () => {
    const { service } = serviceWith({});
    service.active = 1;
    const shutdown = service.onModuleDestroy();
    let drained = false;
    void shutdown.then(() => {
      drained = true;
    });

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(drained).toBe(false);
    service.active = 0;
    await shutdown;
    expect(drained).toBe(true);
  });

  it("leaves an over-time job leased for stale-lease recovery", async () => {
    jest.useFakeTimers();
    const { service, prisma } = serviceWith({});
    const warn = jest.spyOn(service.logger, "warn").mockImplementation();
    service.active = 1;

    const shutdown = service.onModuleDestroy();
    await jest.advanceTimersByTimeAsync(30_050);
    await shutdown;

    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("leases will expire"),
    );
    jest.useRealTimers();
  });

  it("contains heartbeat database failures", async () => {
    const { service, prisma } = serviceWith({});
    const error = jest.spyOn(service.logger, "error").mockImplementation();
    prisma.$executeRaw.mockRejectedValueOnce(new Error("database unavailable"));

    await expect(service.scheduleHeartbeat(false)).resolves.toBeUndefined();

    expect(error).toHaveBeenCalledWith(
      "Financial worker heartbeat failed",
      expect.any(Error),
    );
  });

  it("keeps only the secondary lease-renewal timer unreferenced", async () => {
    const { service } = serviceWith({});
    jest.spyOn(service, "handle").mockResolvedValue(undefined);
    const intervals = jest.spyOn(global, "setInterval");

    await service.run(job("lease-renewal"));

    const renewal = intervals.mock.results[0]?.value as NodeJS.Timeout;
    expect(renewal.hasRef()).toBe(false);
    intervals.mockRestore();
  });
});

function sqlText(mock: jest.Mock): string {
  return mock.mock.calls
    .map((call) =>
      Array.isArray(call[0]) ? call[0].join(" ") : String(call[0]),
    )
    .join("\n");
}

describe("financial payout safety gates", () => {
  it.each([
    ["automation disabled", { PAYOUT_AUTOMATION_ENABLED: "false" }],
    [
      "kill switch enabled",
      { PAYOUT_AUTOMATION_ENABLED: "true", PAYOUT_KILL_SWITCH: "true" },
    ],
    [
      "provider disabled",
      {
        PAYOUT_AUTOMATION_ENABLED: "true",
        PAYOUT_KILL_SWITCH: "false",
        SETTLEMENT_PROVIDER: "DISABLED",
      },
    ],
  ])("does no financial work when %s", async (_label, config) => {
    const { service, prisma } = serviceWith(config);
    await service.executePayouts();
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe("immutable snapshot validation", () => {
  const valid = {
    schemaVersion: 2,
    total: 10_500,
    tax: 0,
    financial: {
      netSlotAmountPaise: 10_000,
      discountFunding: "NONE",
      customerPlatformFee: { amountPaise: 500 },
      partnerCommission: { amountPaise: 1_000 },
    },
  };

  it("accepts the frozen booking values without reading current policy", () => {
    const { service } = serviceWith({});
    expect(service.readSnapshot(valid)).toEqual(valid);
  });

  it("rejects historical or unsafe numeric snapshots", () => {
    const { service } = serviceWith({});
    expect(() => service.readSnapshot({ ...valid, schemaVersion: 1 })).toThrow(
      /immutable booking financial snapshot/i,
    );
    expect(() =>
      service.readSnapshot({ ...valid, total: Number.MAX_SAFE_INTEGER + 1 }),
    ).toThrow(/immutable booking financial snapshot/i);
  });
});

describe("fake payout reconciliation", () => {
  const attempt = {
    id: "00000000-0000-4000-8000-000000000001",
    batch_id: "00000000-0000-4000-8000-000000000002",
    amount_paise: 12_345n,
    currency: "INR",
    partner_id: "00000000-0000-4000-8000-000000000003",
    provider_reference: "fake:batch:1",
  };

  it("leaves an unknown attempt untouched after a provider timeout", async () => {
    const { service, prisma } = serviceWith({
      SETTLEMENT_PROVIDER: "FAKE",
      FAKE_PAYOUT_RESULT: "TIMEOUT",
    });
    prisma.$queryRaw.mockResolvedValue([attempt]);

    await service.reconcilePayouts();

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("records provider rejection without pretending money moved", async () => {
    const { service, prisma } = serviceWith({
      SETTLEMENT_PROVIDER: "FAKE",
      FAKE_PAYOUT_RESULT: "FAILED",
    });
    const tx = { $executeRaw: jest.fn() };
    prisma.$queryRaw.mockResolvedValue([attempt]);
    prisma.$transaction.mockImplementation(
      (work: (client: unknown) => unknown) => work(tx),
    );

    await service.reconcilePayouts();

    expect(tx.$executeRaw).toHaveBeenCalledTimes(2);
    const values = tx.$executeRaw.mock.calls.flatMap((call) => call.slice(1));
    expect(values).toContain(attempt.id);
    expect(values).toContain(attempt.batch_id);
  });

  it("posts an immutable reversal and marks both records reversed", async () => {
    const { service, prisma } = serviceWith({
      SETTLEMENT_PROVIDER: "FAKE",
      FAKE_PAYOUT_RESULT: "REVERSED",
    });
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ exists: false }])
        .mockResolvedValueOnce([
          {
            booking_id: "00000000-0000-4000-8000-000000000004",
            venue_id: "00000000-0000-4000-8000-000000000005",
          },
        ]),
      $executeRaw: jest.fn(),
    };
    prisma.$queryRaw.mockResolvedValue([attempt]);
    prisma.$transaction.mockImplementation(
      (work: (client: unknown) => unknown) => work(tx),
    );

    await service.reconcilePayouts();

    const values = tx.$executeRaw.mock.calls.flatMap((call) => call.slice(1));
    expect(values).toContain("PAYOUT_REVERSED");
    expect(values).toContain("REVERSAL");
    expect(values).toContain("REVERSED");
  });
});

describe("payout race and restart safeguards", () => {
  const enabled = {
    PAYOUT_AUTOMATION_ENABLED: "true",
    PAYOUT_KILL_SWITCH: "false",
    SETTLEMENT_PROVIDER: "FAKE",
    PAYOUT_FAKE_PROVIDER_ENABLED: "true",
  };
  const batch = {
    id: "00000000-0000-4000-8000-000000000010",
    amount_paise: 100n,
    payout_limit_paise: null,
  };

  function payoutTransaction(
    queryResults: unknown[],
    config: Record<string, string> = {},
  ) {
    const { service, prisma } = serviceWith({ ...enabled, ...config });
    const tx = {
      $queryRaw: jest.fn(),
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    for (const result of queryResults)
      tx.$queryRaw.mockResolvedValueOnce(result);
    prisma.$queryRaw.mockResolvedValue([]);
    prisma.$transaction.mockImplementation(
      (work: (client: unknown) => unknown) => work(tx),
    );
    return { service, tx };
  }

  it("rechecks refunds while bookings and the batch are locked", async () => {
    const { service, tx } = payoutTransaction([
      [batch],
      [],
      [],
      [batch],
      [],
      [{ exists: true }],
      [],
    ]);

    await service.executePayouts();

    expect(sqlText(tx.$executeRaw)).toContain("REFUND_AFTER_ALLOCATION");
    expect(sqlText(tx.$executeRaw)).not.toContain(
      "INSERT INTO payout_attempts",
    );
  });

  it("holds a payout when the transactionally locked daily limit is exhausted", async () => {
    const { service, tx } = payoutTransaction(
      [
        [batch],
        [],
        [],
        [batch],
        [],
        [{ exists: false }],
        [{ total: 950n }],
        [],
        [],
      ],
      { DAILY_PAYOUT_LIMIT_PAISE: "1000" },
    );

    await service.executePayouts();

    expect(sqlText(tx.$executeRaw)).toContain("activ:daily-payout-limit");
    expect(
      tx.$executeRaw.mock.calls.flatMap((call) => call.slice(1)),
    ).toContain("DAILY_PAYOUT_LIMIT");
    expect(sqlText(tx.$executeRaw)).not.toContain(
      "INSERT INTO payout_attempts",
    );
  });

  it("revalidates GST evidence before creating a payout attempt", async () => {
    const { service, tx } = payoutTransaction([
      [batch],
      [{ booking_id: "00000000-0000-4000-8000-000000000004" }],
      [{
        booking_id: "00000000-0000-4000-8000-000000000004",
        capture_at: new Date("2026-12-20T00:00:00.000Z"),
        financial_snapshot: { schemaVersion: 2, tax: 0 },
      }],
      [],
    ]);

    await service.executePayouts();

    expect(
      tx.$executeRaw.mock.calls.flatMap((call: unknown[]) => call.slice(1)),
    ).toContain("GST_SNAPSHOT_REQUIRES_REVIEW");
    expect(sqlText(tx.$executeRaw)).not.toContain("INSERT INTO payout_attempts");
  });

  it("resumes a persistent CREATED fake attempt after a worker crash", async () => {
    const { service, prisma } = serviceWith(enabled);
    const tx = { $executeRaw: jest.fn().mockResolvedValue(1) };
    prisma.$queryRaw.mockResolvedValue([
      {
        id: "00000000-0000-4000-8000-000000000011",
        batch_id: batch.id,
        attempt_number: 1,
      },
    ]);
    prisma.$transaction.mockImplementation(
      (work: (client: unknown) => unknown) => work(tx),
    );

    await service.submitCreatedFakeAttempts();

    expect(sqlText(tx.$executeRaw)).toContain("status = 'UNKNOWN'");
    expect(sqlText(tx.$executeRaw)).toContain("status = 'PROCESSING'");
  });
});

describe("refund settlement safety", () => {
  it("holds ready batches and records phase-specific exceptions", async () => {
    const { service, prisma } = serviceWith({
      REFUND_ENTITLEMENT_POLICY: "MANUAL_REVIEW",
    });
    prisma.$executeRaw.mockResolvedValue(1);
    await service.monitorRefunds();
    expect(sqlText(prisma.$executeRaw)).toContain(
      "REFUND_ENTITLEMENT_RECONCILIATION_REQUIRED",
    );
    expect(sqlText(prisma.$executeRaw)).toContain(
      "refund.status = 'PROCESSED'",
    );
    expect(sqlText(prisma.$executeRaw)).toContain("REFUND_AFTER_ALLOCATION");
    expect(sqlText(prisma.$executeRaw)).toContain("REFUND_DURING_PAYOUT");
    expect(sqlText(prisma.$executeRaw)).toContain("REFUND_AFTER_PAYOUT");
    expect(sqlText(prisma.$executeRaw)).not.toContain(
      "details = EXCLUDED.details, status = 'OPEN', resolved_at = NULL",
    );
    expect(sqlText(prisma.$executeRaw)).toContain(
      "financial_exceptions.category IS DISTINCT FROM EXCLUDED.category",
    );
  });
});
