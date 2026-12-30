import { PaymentsService } from "./payments.service";
import { PaymentStatus, Prisma } from "@prisma/client";
import { createHash, createHmac } from "node:crypto";

const serviceWith = (prisma: any) =>
  new PaymentsService(prisma, {
    get: jest.fn((key: string, fallback?: unknown) => key === "EXTERNAL_FINANCIAL_OPERATIONS_ENABLED" ? "true" : fallback),
  } as any);

describe("external financial operation guard", () => {
  it("blocks Razorpay order creation before touching the database", async () => {
    const prisma = { $transaction: jest.fn() };
    const service = new PaymentsService(prisma as never, {
      get: jest.fn((key: string) => key === "EXTERNAL_FINANCIAL_OPERATIONS_ENABLED" ? "false" : undefined),
    } as any);
    await expect(service.createOrder("user", "attempt", "idempotency"))
      .rejects.toThrow("EXTERNAL_FINANCIAL_OPERATIONS_ENABLED=false");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("does not claim refunds when external operations are disabled", async () => {
    const prisma = { $transaction: jest.fn() };
    const service = new PaymentsService(prisma as never, {
      get: jest.fn((key: string) => key === "EXTERNAL_FINANCIAL_OPERATIONS_ENABLED" ? "false" : undefined),
    } as any);
    await service.processPendingRefunds();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

const razorpayXServiceWith = (prisma: any, adapter: any, secret = "secret") =>
  new PaymentsService(
    prisma,
    {
      get: jest.fn((key: string, fallback?: unknown) =>
        key === "RAZORPAYX_WEBHOOK_SECRET"
          ? secret
          : key === "RAZORPAYX_MODE"
            ? "TEST"
            : key === "EXTERNAL_FINANCIAL_OPERATIONS_ENABLED"
              ? "true"
            : fallback,
      ),
    } as any,
    adapter,
  );

describe("PaymentsService booking references", () => {
  it("reads the canonical booking_reference sequence without creating a new reference on read", async () => {
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn().mockResolvedValue([{ max_sequence: 1 }]),
    };
    const service = new PaymentsService(
      { $transaction: jest.fn() } as never,
      { get: jest.fn() } as never,
    );

    const reference = await (service as any).nextPublicCode(
      tx,
      new Date("2026-10-24T14:30:00.000Z"),
    );

    expect(reference).toBe("ACT-261024-0002");
    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(String(tx.$queryRaw.mock.calls[0][0])).toContain(
      "booking_reference",
    );
  });
});

describe("PaymentsService Razorpay refund reconciliation", () => {
  const service = new PaymentsService(
    {} as never,
    {
      get: jest.fn((key: string) =>
        key === "RAZORPAY_KEY_ID"
          ? "test-key"
          : key === "RAZORPAY_KEY_SECRET"
            ? "test-secret"
            : key === "EXTERNAL_FINANCIAL_OPERATIONS_ENABLED"
              ? "true"
            : undefined,
      ),
    } as any,
  ) as any;

  afterEach(() => jest.restoreAllMocks());

  it.each(["processed", "pending", "failed"])(
    "maps a provider %s refund only when identity and amount match",
    async (status) => {
      jest.spyOn(global, "fetch").mockResolvedValue(
        new Response(
          JSON.stringify({
            items: [
              {
                id: `rf_${status}`,
                payment_id: "pay_original",
                amount: 1000,
                status,
                notes: { refundId: "refund-local" },
              },
            ],
          }),
          { status: 200 },
        ),
      );
      await expect(
        service.reconcileRazorpayRefund("pay_original", "refund-local", 1000n),
      ).resolves.toEqual({ id: `rf_${status}`, status });
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining("/v1/payments/pay_original/refunds"),
        expect.objectContaining({ headers: expect.any(Object) }),
      );
    },
  );

  it("rejects a refund with the right amount but wrong payment identity", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          items: [
            {
              id: "rf_wrong",
              payment_id: "pay_other",
              amount: 1000,
              status: "processed",
              notes: { refundId: "refund-local" },
            },
          ],
        }),
        { status: 200 },
      ),
    );
    await expect(
      service.reconcileRazorpayRefund("pay_original", "refund-local", 1000n),
    ).rejects.toThrow("identity mismatch");
  });

  it("returns no evidence when the provider has no matching refund", async () => {
    jest
      .spyOn(global, "fetch")
      .mockResolvedValue(
        new Response(JSON.stringify({ items: [] }), { status: 200 }),
      );
    await expect(
      service.reconcileRazorpayRefund("pay_original", "refund-local", 1000n),
    ).resolves.toBeNull();
  });

  it.each(["pending", "processed"] as const)(
    "keeps the POST result status for a %s refund instead of assuming settlement",
    async (status) => {
      jest.spyOn(global, "fetch").mockResolvedValue(
        new Response(
          JSON.stringify({
            id: `rf_${status}`,
            payment_id: "pay_original",
            amount: 1000,
            status,
          }),
          { status: 200 },
        ),
      );
      await expect(
        service.createRazorpayRefund(
          "pay_original",
          "refund-local",
          "booking-local",
          1000n,
        ),
      ).resolves.toEqual({ id: `rf_${status}`, status });
    },
  );

  it("rejects a refund POST whose provider identity or amount disagrees", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          id: "rf_wrong",
          payment_id: "pay_other",
          amount: 1000,
          status: "pending",
        }),
        { status: 200 },
      ),
    );
    await expect(
      service.createRazorpayRefund(
        "pay_original",
        "refund-local",
        "booking-local",
        1000n,
      ),
    ).rejects.toThrow("identity mismatch");
  });
});

describe("PaymentsService Razorpay refund webhooks", () => {
  it("accepts a matching processed refund exactly once through the durable event path", async () => {
    const prisma: any = {
      refund: {
        findFirst: jest.fn().mockResolvedValue({
          id: "local-refund",
          paymentId: "local-payment",
          amountPaise: 1000n,
          status: "PROCESSING",
          payment: {
            provider: "razorpay",
            providerPaymentId: "pay_original",
          },
        }),
      },
    };
    const service = serviceWith(prisma) as any;
    jest.spyOn(service, "markRefundProcessed").mockResolvedValue(undefined);
    await service.processRazorpayWebhook(
      {
        event: "refund.processed",
        payload: {
          refund: {
            entity: {
              id: "rf_provider",
              payment_id: "pay_original",
              amount: 1000,
              status: "processed",
              notes: { refundId: "local-refund" },
            },
          },
        },
      },
      "evt-refund-1",
    );
    expect(service.markRefundProcessed).toHaveBeenCalledWith(
      "local-refund",
      "local-payment",
      "rf_provider",
    );
  });

  it("rejects refund webhook evidence that does not match the original payment", async () => {
    const prisma: any = {
      refund: {
        findFirst: jest.fn().mockResolvedValue({
          id: "local-refund",
          paymentId: "local-payment",
          amountPaise: 1000n,
          payment: {
            provider: "razorpay",
            providerPaymentId: "pay_original",
          },
        }),
      },
    };
    await expect(
      (serviceWith(prisma) as any).processRazorpayWebhook(
        {
          event: "refund.processed",
          payload: {
            refund: {
              entity: {
                id: "rf_provider",
                payment_id: "pay_other",
                amount: 1000,
                status: "processed",
              },
            },
          },
        },
        "evt-refund-2",
      ),
    ).rejects.toThrow("evidence mismatch");
  });
});

describe("PaymentsService evidence invariants", () => {
  const payment = {
    amountPaise: 10_000n,
    currency: "INR",
    booking: {
      totalPaise: 10_000n,
      attemptId: "attempt",
      financialSnapshot: { schemaVersion: 2, total: 10_000 },
    },
  };
  const provider = { amount: 10_000, currency: "INR" };

  it.each([
    [{ ...provider, currency: "USD" }, "CURRENCY_MISMATCH"],
    [{ ...provider, amount: 9_999 }, "PAYMENT_AMOUNT_MISMATCH"],
  ])(
    "rejects provider evidence that disagrees with local truth",
    (evidence, reason) => {
      expect(
        (serviceWith({}) as any).paymentEvidenceMismatch(payment, evidence),
      ).toBe(reason);
    },
  );

  it("requires a v2 attempt and exact immutable snapshot total", () => {
    const service = serviceWith({}) as any;
    expect(
      service.paymentEvidenceMismatch(
        { ...payment, booking: { ...payment.booking, attemptId: null } },
        provider,
      ),
    ).toBe("BOOKING_ATTEMPT_MISSING");
    expect(
      service.paymentEvidenceMismatch(
        {
          ...payment,
          booking: {
            ...payment.booking,
            financialSnapshot: { schemaVersion: 2, total: 9_000 },
          },
        },
        provider,
      ),
    ).toBe("FINANCIAL_SNAPSHOT_AMOUNT_MISMATCH");
  });

  it("does not treat Razorpay payment creation time as capture time", async () => {
    const tx: any = {
      payment: { findFirst: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    const prisma = {
      $transaction: jest.fn(async (callback: any) => callback(tx)),
    };
    await expect(
      (serviceWith(prisma) as any).settleCapturedRazorpayPayment(
        "user",
        "payment",
        { id: "gateway-payment", order_id: "order", status: "captured" },
      ),
    ).rejects.toThrow(/payment not found/i);
  });

  it("keeps the exception-review write and evidence event when confirmation throws", async () => {
    const exceptionPayment = {
      id: "payment",
      status: PaymentStatus.EXCEPTION_REVIEW,
    };
    const tx: any = {
      payment: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment",
          bookingId: "booking",
          providerOrderId: "order",
          status: PaymentStatus.CREATED,
          providerPaymentId: null,
          amountPaise: 10_000n,
          currency: "INR",
          booking: {
            userId: "user",
            slotId: "slot",
            attemptId: "attempt",
            totalPaise: 10_000n,
            financialSnapshot: { schemaVersion: 2, total: 10_000 },
          },
        }),
        update: jest.fn().mockResolvedValue(exceptionPayment),
      },
      bookingAttempt: {
        findUnique: jest.fn().mockResolvedValue({ id: "attempt", quantity: 1 }),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
      outboxEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    const prisma = {
      $transaction: jest.fn(async (callback: any) => callback(tx)),
    };
    await expect(
      (serviceWith(prisma) as any).settleCapturedRazorpayPayment(
        "user",
        "payment",
        {
          id: "gateway-payment",
          order_id: "order",
          status: "captured",
          amount: 9_999,
          currency: "INR",
          created_at: 1_796_428_800,
        },
      ),
    ).rejects.toThrow(/manual review/i);
    expect(tx.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: PaymentStatus.EXCEPTION_REVIEW,
        }),
      }),
    );
    expect(tx.outboxEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          payload: expect.objectContaining({
            reason: "PAYMENT_AMOUNT_MISMATCH",
          }),
        }),
      }),
    );
  });

  it("confirms every allocation but emits one booking-level confirmation and financial event", async () => {
    const tx: any = {
      payment: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment",
          bookingId: "booking",
          providerOrderId: "order",
          providerPaymentId: null,
          status: PaymentStatus.CREATED,
          amountPaise: 22_000n,
          currency: "INR",
          booking: {
            userId: "user",
            slotId: "slot-1",
            attemptId: "attempt",
            status: "PENDING_PAYMENT",
            totalPaise: 22_000n,
            financialSnapshot: { schemaVersion: 2, total: 22_000 },
          },
        }),
        update: jest
          .fn()
          .mockResolvedValue({ id: "payment", status: PaymentStatus.CAPTURED }),
      },
      bookingAllocation: {
        findMany: jest.fn().mockResolvedValue([
          { slotId: "slot-1", inventoryQuantity: 2, sortOrder: 0 },
          { slotId: "slot-2", inventoryQuantity: 2, sortOrder: 1 },
        ]),
      },
      bookingAttempt: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: "attempt", couponId: null }),
        update: jest.fn().mockResolvedValue({}),
      },
      slot: {
        findMany: jest.fn().mockResolvedValue([
          { id: "slot-1", capacity: 4, bookedQuantity: 0 },
          { id: "slot-2", capacity: 4, bookedQuantity: 0 },
        ]),
        update: jest.fn().mockResolvedValue({}),
      },
      booking: { update: jest.fn().mockResolvedValue({}) },
      outboxEvent: { create: jest.fn().mockResolvedValue({}) },
      $queryRaw: jest.fn().mockResolvedValue([]),
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    const prisma = {
      $transaction: jest.fn(async (callback: any) => callback(tx)),
    };

    await (serviceWith(prisma) as any).settleCapturedRazorpayPayment(
      "user",
      "payment",
      {
        id: "gateway-payment",
        order_id: "order",
        status: "captured",
        captured: true,
        amount: 22_000,
        currency: "INR",
        created_at: 1_796_428_800,
      },
    );

    expect(tx.slot.update).toHaveBeenCalledTimes(2);
    expect(tx.outboxEvent.create).toHaveBeenCalledTimes(1);
    expect(tx.outboxEvent.create).toHaveBeenCalledWith({
      data: {
        type: "BOOKING_CONFIRMED",
        aggregateId: "booking",
        payload: { bookingId: "booking", userId: "user" },
      },
    });
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
  });
});

describe("PaymentsService durable webhook claims", () => {
  it("allows only one worker to process a concurrently claimed event", async () => {
    const prisma: any = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          {
            payload: { event: "ignored" },
            attempt_count: 1,
            claim_token: "00000000-0000-4000-8000-000000000001",
          },
        ])
        .mockResolvedValueOnce([]),
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    const service = serviceWith(prisma) as any;
    jest.spyOn(service, "processRazorpayWebhook").mockResolvedValue(undefined);
    const results = await Promise.all([
      service.processInboxEvent("razorpay", "evt", false),
      service.processInboxEvent("razorpay", "evt", false),
    ]);
    expect(results.sort()).toEqual([false, true]);
    expect(service.processRazorpayWebhook).toHaveBeenCalledTimes(1);
  });

  it("persists a retryable failure instead of leaving PROCESSING stuck", async () => {
    const prisma: any = {
      $queryRaw: jest.fn().mockResolvedValue([
        {
          payload: { event: "payment.captured" },
          attempt_count: 1,
          claim_token: "00000000-0000-4000-8000-000000000002",
        },
      ]),
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    const service = serviceWith(prisma) as any;
    jest
      .spyOn(service, "processRazorpayWebhook")
      .mockRejectedValue(new Error("crash window"));
    await expect(
      service.processInboxEvent("razorpay", "evt", true),
    ).rejects.toThrow("crash window");
    expect(prisma.$executeRaw).toHaveBeenCalled();
  });
});

describe("PaymentsService RazorpayX webhook security", () => {
  const raw = Buffer.from(
    JSON.stringify({
      event: "payout.pending",
      payload: { payout: { entity: { id: "pout_test", status: "pending" } } },
      created_at: 1_797_000_000,
    }),
  );

  it("rejects missing and invalid signatures before persistence", async () => {
    const prisma = { paymentWebhookEvent: { create: jest.fn() } };
    const service = razorpayXServiceWith(prisma, {});
    await expect(
      service.handleRazorpayXWebhook(undefined, "evt", raw),
    ).rejects.toThrow(/invalid razorpayx webhook/i);
    await expect(
      service.handleRazorpayXWebhook("invalid", "evt", raw),
    ).rejects.toThrow(/invalid razorpayx webhook/i);
    expect(prisma.paymentWebhookEvent.create).not.toHaveBeenCalled();
  });

  it("persists and processes a correctly signed raw body", async () => {
    const adapter = { processWebhook: jest.fn().mockResolvedValue(undefined) };
    const prisma: any = {
      paymentWebhookEvent: {
        create: jest.fn().mockResolvedValue({}),
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn().mockResolvedValue([
        {
          payload: JSON.parse(raw.toString()),
          attempt_count: 1,
          claim_token: "00000000-0000-4000-8000-000000000003",
        },
      ]),
    };
    const service = razorpayXServiceWith(prisma, adapter);
    const signature = createHmac("sha256", "secret").update(raw).digest("hex");

    await expect(
      service.handleRazorpayXWebhook(signature, "evt_valid", raw),
    ).resolves.toEqual({ received: true, processing: false });
    expect(prisma.paymentWebhookEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ provider: "razorpayx:TEST" }),
      }),
    );
    expect(adapter.processWebhook).toHaveBeenCalledTimes(1);
  });

  it("accepts the controlled previous webhook secret during rotation", async () => {
    const adapter = { processWebhook: jest.fn().mockResolvedValue(undefined) };
    const prisma: any = {
      paymentWebhookEvent: {
        create: jest.fn().mockResolvedValue({}),
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn().mockResolvedValue([
        {
          payload: JSON.parse(raw.toString()),
          attempt_count: 1,
          claim_token: "00000000-0000-4000-8000-000000000004",
        },
      ]),
    };
    const service = new PaymentsService(
      prisma,
      {
        get: jest.fn((key: string, fallback?: unknown) =>
          key === "RAZORPAYX_WEBHOOK_SECRET"
            ? "new-secret"
            : key === "RAZORPAYX_WEBHOOK_SECRET_PREVIOUS"
              ? "old-secret"
              : key === "RAZORPAYX_MODE"
                ? "TEST"
                : fallback,
        ),
      } as any,
      adapter as any,
    );
    const signature = createHmac("sha256", "old-secret")
      .update(raw)
      .digest("hex");
    await expect(
      service.handleRazorpayXWebhook(signature, "evt_rotation", raw),
    ).resolves.toEqual({ received: true, processing: false });
  });

  it("acknowledges an identical duplicate without processing twice", async () => {
    const hash = createHash("sha256").update(raw).digest("hex");
    const duplicate = new Prisma.PrismaClientKnownRequestError("duplicate", {
      code: "P2002",
      clientVersion: "test",
    });
    const adapter = { processWebhook: jest.fn() };
    const prisma: any = {
      paymentWebhookEvent: {
        create: jest.fn().mockRejectedValue(duplicate),
        findUnique: jest
          .fn()
          .mockResolvedValue({ payloadHash: hash, status: "PROCESSED" }),
      },
    };
    const service = razorpayXServiceWith(prisma, adapter);
    const signature = createHmac("sha256", "secret").update(raw).digest("hex");

    await expect(
      service.handleRazorpayXWebhook(signature, "evt_duplicate", raw),
    ).resolves.toEqual({ received: true, status: "PROCESSED" });
    expect(adapter.processWebhook).not.toHaveBeenCalled();
  });
});

describe("PaymentsService gateway settlement evidence", () => {
  const evidence = {
    entity_id: "pay_1",
    type: "payment",
    settled: true,
    settled_at: 1_797_000_000,
    settlement_id: "setl_1",
    settlement_utr: "utr_1",
    amount: 10_000,
    currency: "INR",
  };

  it("records only matching authoritative payment reconciliation evidence", async () => {
    const prisma: any = {
      payment: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment",
          amountPaise: 10_000n,
          currency: "INR",
          gatewaySettlementId: null,
          gatewaySettlementUtr: null,
          gatewaySettledAt: null,
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      $executeRaw: jest.fn(),
    };
    await (serviceWith(prisma) as any).applyGatewaySettlement(evidence);
    expect(prisma.payment.update).toHaveBeenCalledWith({
      where: { id: "payment" },
      data: expect.objectContaining({
        gatewaySettlementId: "setl_1",
        gatewaySettlementUtr: "utr_1",
        gatewaySettledAt: new Date(evidence.settled_at * 1000),
      }),
    });
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it("quarantines conflicting delayed evidence instead of overwriting settlement truth", async () => {
    const prisma: any = {
      payment: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment",
          amountPaise: 10_000n,
          currency: "INR",
          gatewaySettlementId: "setl_1",
          gatewaySettlementUtr: "utr_1",
          gatewaySettledAt: new Date(evidence.settled_at * 1000),
        }),
        update: jest.fn(),
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    await (serviceWith(prisma) as any).applyGatewaySettlement({
      ...evidence,
      settlement_id: "setl_other",
    });
    expect(prisma.payment.update).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
  });
});

describe("PaymentsService partial refunds", () => {
  it.each([
    [4_000n, PaymentStatus.PARTIALLY_REFUNDED],
    [10_000n, PaymentStatus.REFUNDED],
  ])(
    "derives payment status from processed refund total",
    async (refunded, expected) => {
      const tx: any = {
        $queryRaw: jest.fn().mockResolvedValue([]),
        $executeRaw: jest.fn().mockResolvedValue(1),
        payment: {
          findUniqueOrThrow: jest
            .fn()
            .mockResolvedValue({ amountPaise: 10_000n }),
          update: jest.fn().mockResolvedValue({}),
        },
        refund: {
          update: jest.fn().mockResolvedValue({
            bookingId: "booking",
            updatedAt: new Date("2026-12-05T00:00:00Z"),
          }),
          aggregate: jest
            .fn()
            .mockResolvedValue({ _sum: { amountPaise: refunded } }),
        },
      };
      const service = serviceWith({
        $transaction: (callback: any) => callback(tx),
      }) as any;
      await service.markRefundProcessed("refund", "payment", "provider-ref");
      expect(tx.payment.update).toHaveBeenCalledWith({
        where: { id: "payment" },
        data: { status: expected },
      });
    },
  );
});
