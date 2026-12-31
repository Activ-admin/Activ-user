import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  AttemptStatus,
  BookingStatus,
  PaymentStatus,
  Prisma,
  RefundStatus,
} from "@prisma/client";
import Razorpay from "razorpay";
import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { PrismaService } from "../database/prisma.service";
import { timePerfStage, timeSyncPerfStage } from "../common/perf-timing";
import { RazorpayXService } from "./razorpayx.service";
import {
  assertExternalFinancialOperationEnabled,
  EXTERNAL_FINANCIAL_OPERATIONS_ENABLED,
} from "../common/external-financial-operations";

type Quote = {
  subtotal: number;
  discount: number;
  fees: number;
  total: number;
  snapshot: Prisma.JsonObject;
  policyVersion: string;
};
type RazorpayPaymentEntity = {
  id?: string;
  order_id?: string;
  status?: string;
  captured?: boolean;
  amount?: number;
  currency?: string;
  created_at?: number;
};
type RazorpaySettlementRow = {
  entity_id?: string;
  type?: string;
  amount?: number;
  currency?: string;
  settled?: boolean;
  settled_at?: number;
  settlement_id?: string;
  settlement_utr?: string;
};
type RazorpayRefundEntity = {
  id?: string;
  payment_id?: string;
  amount?: number;
  status?: string;
  notes?: Record<string, unknown>;
};

@Injectable()
export class PaymentsService {
  private readonly razorpay?: Razorpay;
  private readonly razorpayKeyId?: string;
  private readonly razorpayKeySecret?: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Optional() private readonly razorpayX?: RazorpayXService,
  ) {
    const keyId = config.get<string>("RAZORPAY_KEY_ID");
    const keySecret = config.get<string>("RAZORPAY_KEY_SECRET");
    this.razorpayKeyId = keyId;
    this.razorpayKeySecret = keySecret;
    if (keyId && keySecret)
      this.razorpay = new Razorpay({ key_id: keyId, key_secret: keySecret });
  }

  async lookupPaymentMethod(
    id: string,
    orderId: string,
  ): Promise<string | null> {
    if (!this.razorpay || !/^pay_[a-zA-Z0-9]+$/.test(id)) return null;
    let timer: NodeJS.Timeout | undefined;
    try {
      const payment = await Promise.race([
        this.razorpay.payments.fetch(id),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), 3000);
        }),
      ]);
      return payment?.id === id && payment.order_id === orderId
        ? payment.method || null
        : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async createOrder(
    userId: string,
    attemptId: string,
    idempotencyKey: string | undefined,
  ) {
    return timePerfStage("payment.total", async () => {
      timeSyncPerfStage("payment.validation", () => {
        if (!idempotencyKey)
          throw new BadRequestException("Idempotency-Key is required");
        if (process.env.DEMO_PAYMENT !== "true")
          try {
            assertExternalFinancialOperationEnabled(
              this.config.get<string>(EXTERNAL_FINANCIAL_OPERATIONS_ENABLED),
              "Razorpay order creation",
            );
          } catch (error) {
            throw new ServiceUnavailableException(
              error instanceof Error ? error.message : "External payment operations are disabled",
            );
          }
        if (!this.razorpay && process.env.DEMO_PAYMENT !== "true")
          throw new ServiceUnavailableException(
            "Payment gateway is not configured",
          );
      });

      if (process.env.DEMO_PAYMENT === "true")
        return this.confirmInDemoMode(userId, attemptId, idempotencyKey!);

      const result = await timePerfStage("payment.transaction", () =>
        this.prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM booking_attempts WHERE id = ${attemptId}::uuid FOR UPDATE`;
          const attempt = await timePerfStage("payment.bookingDb", () =>
            tx.bookingAttempt.findFirst({
              where: {
                id: attemptId,
                userId,
                status: {
                  in: [AttemptStatus.HELD, AttemptStatus.PAYMENT_PROCESSING],
                },
                expiresAt: { gt: new Date() },
              },
              include: {
                slot: true,
                allocations: true,
                booking: { include: { payments: true } },
              },
            }),
          );
          if (!attempt)
            throw new ConflictException("Booking attempt is no longer valid");
          const existingPayment = attempt.booking?.payments.find(
            (payment) =>
              payment.provider === "razorpay" && payment.providerOrderId,
          );
          const quote = timeSyncPerfStage("payment.validation", () =>
            this.readQuote(attempt.quoteSnapshot),
          );
          if (existingPayment?.providerOrderId)
            return {
              booking: attempt.booking!,
              payment: existingPayment,
              quote,
              existingOrder: true,
            };
          const booking = attempt.booking
            ? await tx.booking.update({
                where: { id: attempt.booking.id },
                data: { status: BookingStatus.PENDING_PAYMENT },
              })
            : await tx.booking.create({
                data: {
                  publicCode: await this.nextPublicCode(
                    tx,
                    attempt.slot.startsAt,
                  ),
                  legacyPublicCode: await this.nextLegacyPublicCode(),
                  userId,
                  slotId: attempt.slotId,
                  attemptId: attempt.id,
                  status: BookingStatus.PENDING_PAYMENT,
                  policyVersion: quote.policyVersion,
                  subtotalPaise: quote.subtotal,
                  discountPaise: quote.discount,
                  totalPaise: quote.total,
                  financialSnapshot: quote.snapshot,
                  startsAt: attempt.slot.startsAt,
                  participantCount: attempt.participantCount,
                  resourceQuantity: attempt.resourceQuantity,
                  occurrenceQuantity: attempt.occurrenceQuantity,
                  durationMinutes: attempt.durationMinutes,
                  bookingConfigVersion: attempt.bookingConfigVersion,
                  chargeModelSnapshot: attempt.chargeModelSnapshot,
                  pricingBasisSnapshot: attempt.pricingBasisSnapshot,
                  allocations: {
                    create: (attempt.allocations ?? []).map((allocation) => ({
                      slotId: allocation.slotId,
                      inventoryQuantity: allocation.inventoryQuantity,
                      unitPricePaise: allocation.unitPricePaise,
                      sortOrder: allocation.sortOrder,
                    })),
                  },
                },
              });
          const payment =
            attempt.booking?.payments.find(
              (item) => item.provider === "razorpay",
            ) ??
            (await tx.payment.create({
              data: {
                bookingId: booking.id,
                provider: "razorpay",
                amountPaise: quote.total,
              },
            }));
          if (payment.status === PaymentStatus.FAILED)
            await tx.payment.update({
              where: { id: payment.id },
              data: {
                status: PaymentStatus.CREATED,
                providerPaymentId: null,
                providerEventId: null,
              },
            });
          return { booking, payment, quote };
        }),
      );

      try {
        if (result.existingOrder)
          return {
            paymentId: result.payment.id,
            bookingId: result.booking.id,
            orderId: result.payment.providerOrderId,
            amount: result.quote.total,
            currency: "INR",
          };
        const order = await timePerfStage("payment.razorpay", () =>
          this.razorpay!.orders.create({
            amount: result.quote.total,
            currency: "INR",
            receipt: result.booking.publicCode,
            payment_capture: true,
            notes: {
              bookingId: result.booking.id,
              paymentId: result.payment.id,
            },
          }),
        );
        await timePerfStage("payment.dbUpdate", async () => {
          await this.prisma.payment.update({
            where: { id: result.payment.id },
            data: { providerOrderId: order.id },
          });
          await this.prisma.bookingAttempt.update({
            where: { id: attemptId },
            data: { status: AttemptStatus.PAYMENT_PROCESSING },
          });
        });
        return {
          paymentId: result.payment.id,
          bookingId: result.booking.id,
          orderId: order.id,
          amount: result.quote.total,
          currency: "INR",
        };
      } catch (error) {
        Logger.error(
          `Razorpay orders.create failed for booking ${result.booking.id}: ${error instanceof Error ? error.message : JSON.stringify(error)}`,
          error instanceof Error ? error.stack : undefined,
          "PaymentsService",
        );
        await timePerfStage("payment.dbUpdate", () =>
          this.prisma.booking.update({
            where: { id: result.booking.id },
            data: { status: BookingStatus.CANCELLED },
          }),
        );
        throw new ServiceUnavailableException(
          "Payment order could not be created",
        );
      }
    });
  }

  async getStatus(userId: string, paymentId: string) {
    let payment = await this.prisma.payment.findFirst({
      where: { id: paymentId, booking: { userId } },
      select: {
        id: true,
        provider: true,
        status: true,
        providerOrderId: true,
        providerPaymentId: true,
        amountPaise: true,
        bookingId: true,
        updatedAt: true,
      },
    });
    if (!payment) throw new NotFoundException("Payment not found");
    if (
      payment.provider === "razorpay" &&
      payment.status !== PaymentStatus.CAPTURED &&
      payment.providerOrderId &&
      this.razorpay
    ) {
      const synced = await this.syncCapturedRazorpayOrderPayment(
        userId,
        payment.id,
        payment.providerOrderId,
      );
      if (synced) payment = synced;
    }
    return { ...payment, amountPaise: payment.amountPaise.toString() };
  }

  async confirmClientPayment(
    userId: string,
    paymentId: string,
    razorpayPaymentId: string,
    razorpayOrderId: string,
    razorpaySignature: string,
  ) {
    if (!this.razorpay || !this.razorpayKeySecret) {
      throw new ServiceUnavailableException(
        "Payment gateway is not configured",
      );
    }

    const expected = createHmac("sha256", this.razorpayKeySecret)
      .update(`${razorpayOrderId}|${razorpayPaymentId}`)
      .digest("hex");
    if (
      expected.length !== razorpaySignature.length ||
      !timingSafeEqual(Buffer.from(expected), Buffer.from(razorpaySignature))
    ) {
      throw new UnauthorizedException("Invalid payment signature");
    }

    const existingPayment = await this.prisma.payment.findFirst({
      where: { id: paymentId, booking: { userId } },
      include: { booking: true },
    });
    if (!existingPayment) throw new NotFoundException("Payment not found");
    if (existingPayment.providerOrderId !== razorpayOrderId) {
      throw new BadRequestException("Payment order does not match");
    }

    const gatewayPayment = (await this.razorpay.payments.fetch(
      razorpayPaymentId,
    )) as RazorpayPaymentEntity;
    if (
      gatewayPayment.order_id !== razorpayOrderId ||
      gatewayPayment.id !== razorpayPaymentId
    ) {
      throw new BadRequestException("Payment gateway response does not match");
    }
    if (
      gatewayPayment.status !== "captured" &&
      gatewayPayment.captured !== true
    ) {
      throw new ConflictException("Payment is not captured yet");
    }
    const updated = await this.settleCapturedRazorpayPayment(
      userId,
      paymentId,
      gatewayPayment,
    );

    return {
      id: updated.id,
      status: updated.status,
      providerOrderId: updated.providerOrderId,
      providerPaymentId: updated.providerPaymentId,
      amountPaise: updated.amountPaise.toString(),
      bookingId: updated.bookingId,
      updatedAt: updated.updatedAt,
    };
  }

  private async syncCapturedRazorpayOrderPayment(
    userId: string,
    paymentId: string,
    razorpayOrderId: string,
  ) {
    try {
      const response = (await this.razorpay?.orders.fetchPayments(
        razorpayOrderId,
      )) as { items?: RazorpayPaymentEntity[] } | undefined;
      const captured = response?.items?.find(
        (item) => item.status === "captured" || item.captured === true,
      );
      if (!captured?.id) return null;
      return await this.settleCapturedRazorpayPayment(
        userId,
        paymentId,
        captured,
      );
    } catch {
      return null;
    }
  }

  private async settleCapturedRazorpayPayment(
    userId: string,
    paymentId: string,
    gatewayPayment: RazorpayPaymentEntity,
    providerEventId?: string,
  ) {
    if (!gatewayPayment.id || !gatewayPayment.order_id) {
      throw new BadRequestException("Payment gateway response is incomplete");
    }
    if (
      gatewayPayment.status !== "captured" &&
      gatewayPayment.captured !== true
    ) {
      throw new ConflictException("Payment is not captured yet");
    }
    // Razorpay's created_at is the payment-record creation time, not the
    // capture time. Capture was verified above from status/captured evidence;
    // use the local verified processing instant for the immutable capture
    // timestamp rather than misclassifying provider creation time as capture.
    const capturedAt = new Date();

    const result = await this.prisma.$transaction(async (tx) => {
      // Serialize every capture entry point (client confirmation, webhook and
      // reconciliation) before reading any mutable payment/booking state.
      // This prevents a second caller from acting on the first caller's stale
      // pre-capture snapshot.
      const paymentLock = await tx.$queryRaw<Array<{ booking_id: string }>>`
        SELECT booking_id FROM payments WHERE id = ${paymentId}::uuid FOR UPDATE`;
      if (paymentLock[0])
        await tx.$queryRaw`
          SELECT id FROM bookings WHERE id = ${paymentLock[0].booking_id}::uuid FOR UPDATE`;
      const payment = await tx.payment.findFirst({
        where: { id: paymentId, booking: { userId } },
        include: { booking: true },
      });
      if (!payment) throw new NotFoundException("Payment not found");
      if (this.isCapturedLineage(payment.status)) {
        if (payment.providerPaymentId === gatewayPayment.id) return { payment };
        const exceptionPayment = await tx.payment.update({
          where: { id: payment.id },
          data: {
            status: PaymentStatus.EXCEPTION_REVIEW,
            ...(providerEventId ? { providerEventId } : {}),
          },
        });
        await tx.outboxEvent.create({
          data: {
            type: "PAYMENT_EXCEPTION_REVIEW",
            aggregateId: payment.bookingId,
            payload: {
              bookingId: payment.bookingId,
              paymentId: payment.id,
              reason: "MULTIPLE_CAPTURED_PROVIDER_PAYMENTS",
              priorProviderPaymentId: payment.providerPaymentId,
              providerPaymentId: gatewayPayment.id,
              providerOrderId: gatewayPayment.order_id,
            },
          },
        });
        return {
          payment: exceptionPayment,
          mismatch: "MULTIPLE_CAPTURED_PROVIDER_PAYMENTS",
        };
      }
      if (payment.providerOrderId !== gatewayPayment.order_id) {
        throw new BadRequestException("Payment order does not match");
      }

      const allocations = await (tx.bookingAllocation?.findMany({
        where: { bookingId: payment.bookingId },
        orderBy: { sortOrder: "asc" },
      }) ?? Promise.resolve([]));
      const capacityAllocations = allocations.length
        ? allocations
        : [
            {
              slotId: payment.booking.slotId,
              inventoryQuantity: 1,
            },
          ];
      const lockIds = capacityAllocations.map((item) => item.slotId).sort();
      await tx.$queryRaw`SELECT id FROM slots WHERE id IN (${Prisma.join(lockIds.map((id) => Prisma.sql`${id}::uuid`))}) ORDER BY id FOR UPDATE`;
      const attempt = payment.booking.attemptId
        ? await tx.bookingAttempt.findUnique({
            where: { id: payment.booking.attemptId },
          })
        : null;
      if (attempt) {
        await tx.$queryRaw`
          SELECT id FROM booking_attempts WHERE id = ${attempt.id}::uuid FOR UPDATE`;
        if (attempt.couponId)
          await tx.$queryRaw`
            SELECT id FROM coupons WHERE id = ${attempt.couponId}::uuid FOR UPDATE`;
      }
      const mismatch = this.paymentEvidenceMismatch(payment, gatewayPayment);
      if (mismatch) {
        const exceptionPayment = await tx.payment.update({
          where: { id: payment.id },
          data: {
            providerPaymentId: gatewayPayment.id,
            ...(providerEventId ? { providerEventId } : {}),
            status: PaymentStatus.EXCEPTION_REVIEW,
          },
        });
        if (
          payment.status !== PaymentStatus.EXCEPTION_REVIEW ||
          payment.providerPaymentId !== gatewayPayment.id
        ) {
          await tx.outboxEvent.create({
            data: {
              type: "PAYMENT_EXCEPTION_REVIEW",
              aggregateId: payment.bookingId,
              payload: {
                bookingId: payment.bookingId,
                paymentId: payment.id,
                reason: mismatch,
                providerPaymentId: gatewayPayment.id,
                providerOrderId: gatewayPayment.order_id,
                providerAmountPaise: gatewayPayment.amount ?? null,
                providerCurrency: gatewayPayment.currency ?? null,
              },
            },
          });
        }
        return { payment: exceptionPayment, mismatch };
      }

      const slotStates = await tx.slot.findMany({
        where: { id: { in: lockIds } },
        select: { id: true, capacity: true, bookedQuantity: true },
      });
      const shouldReserveSlot =
        payment.booking.status !== BookingStatus.CONFIRMED &&
        payment.booking.status !== BookingStatus.COMPLETED;
      if (
        shouldReserveSlot &&
        (slotStates.length !== lockIds.length ||
          capacityAllocations.some((allocation) => {
            const state = slotStates.find(
              (item: any) => item.id === allocation.slotId,
            );
            return (
              !state ||
              state.bookedQuantity + allocation.inventoryQuantity >
                state.capacity
            );
          }))
      ) {
        throw new ConflictException(
          "Slot capacity changed during payment confirmation",
        );
      }

      const confirmedPayment = await tx.payment.update({
        where: { id: payment.id },
        data: {
          providerPaymentId: gatewayPayment.id,
          ...(providerEventId ? { providerEventId } : {}),
          status: PaymentStatus.CAPTURED,
          capturedAt,
        },
      });
      await tx.booking.update({
        where: { id: payment.bookingId },
        data: { status: BookingStatus.CONFIRMED },
      });
      if (attempt) {
        await tx.bookingAttempt.update({
          where: { id: attempt.id },
          data: { status: AttemptStatus.CONSUMED },
        });
      }
      if (shouldReserveSlot) {
        for (const allocation of capacityAllocations)
          await tx.slot.update({
            where: { id: allocation.slotId },
            data: {
              bookedQuantity: { increment: allocation.inventoryQuantity },
            },
          });
      }
      if (attempt?.couponId) {
        await tx.couponRedemption.create({
          data: {
            couponId: attempt.couponId,
            userId,
            bookingId: payment.bookingId,
          },
        });
      }
      await tx.outboxEvent.create({
        data: {
          type: "BOOKING_CONFIRMED",
          aggregateId: payment.bookingId,
          payload: { bookingId: payment.bookingId, userId },
        },
      });
      await tx.$executeRaw`
        INSERT INTO financial_events
          (id, source_event_key, event_type, payment_id, booking_id, occurred_at)
        VALUES
          (${randomUUID()}::uuid, ${`payment-captured:${payment.id}`}, 'PAYMENT_CAPTURED',
           ${payment.id}::uuid, ${payment.bookingId}::uuid, ${capturedAt})
        ON CONFLICT (source_event_key) DO NOTHING
      `;
      return { payment: confirmedPayment };
    });
    if (result.mismatch)
      throw new ConflictException(
        "Provider payment evidence requires manual review",
      );
    return result.payment;
  }

  private paymentEvidenceMismatch(
    payment: any,
    provider: RazorpayPaymentEntity,
  ): string | null {
    const currency = payment.currency ?? "INR";
    if (provider.currency !== currency) return "CURRENCY_MISMATCH";
    if (provider.amount !== Number(payment.amountPaise))
      return "PAYMENT_AMOUNT_MISMATCH";
    if (payment.booking.totalPaise !== payment.amountPaise)
      return "BOOKING_AMOUNT_MISMATCH";
    const snapshot = payment.booking.financialSnapshot as {
      schemaVersion?: number;
      total?: number;
    } | null;
    if (snapshot?.schemaVersion === 2) {
      if (!payment.booking.attemptId) return "BOOKING_ATTEMPT_MISSING";
      if (
        !Number.isSafeInteger(snapshot.total) ||
        snapshot.total !== Number(payment.amountPaise)
      )
        return "FINANCIAL_SNAPSHOT_AMOUNT_MISMATCH";
    }
    // Historical bookings have no version-2 snapshot; booking.totalPaise remains authoritative.
    return null;
  }

  async handleWebhook(
    signature: string | undefined,
    eventId: string | undefined,
    rawBody: Buffer,
  ) {
    if (
      !this.verifyWebhookSignature(
        signature,
        rawBody,
        "RAZORPAY_WEBHOOK_SECRET",
        "RAZORPAY_WEBHOOK_SECRET_PREVIOUS",
      )
    )
      throw new UnauthorizedException("Invalid webhook");
    if (!eventId) throw new BadRequestException("Missing webhook event id");
    let event: {
      event?: string;
      payload?: {
        payment?: {
          entity?: {
            id?: string;
            order_id?: string;
            amount?: number;
            currency?: string;
          };
        };
        refund?: {
          entity?: {
            id?: string;
            payment_id?: string;
            amount?: number;
            status?: string;
            notes?: Record<string, unknown>;
          };
        };
      };
    };
    try {
      event = JSON.parse(rawBody.toString()) as typeof event;
    } catch {
      throw new BadRequestException("Invalid webhook payload");
    }
    const entity = event.payload?.payment?.entity;
    const refundEvent = event.event?.startsWith("refund.") === true;
    const settlementEvent = event.event === "settlement.processed";
    if (!settlementEvent && !refundEvent && !entity?.order_id)
      return { received: true };
    if (
      !settlementEvent &&
      !refundEvent &&
      event.event !== "payment.captured" &&
      event.event !== "payment.failed"
    )
      return { received: true };
    if (
      refundEvent &&
      !["refund.created", "refund.processed", "refund.failed"].includes(
        event.event ?? "",
      )
    )
      return { received: true };

    const payloadHash = createHash("sha256").update(rawBody).digest("hex");
    try {
      await this.prisma.paymentWebhookEvent.create({
        data: {
          provider: "razorpay",
          eventId,
          payloadHash,
          payload: event as Prisma.InputJsonValue,
          status: "RECEIVED",
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        const prior = await this.prisma.paymentWebhookEvent.findUnique({
          where: { provider_eventId: { provider: "razorpay", eventId } },
        });
        if (!prior || prior.payloadHash !== payloadHash)
          throw new ConflictException(
            "Webhook event identity was reused with different payload",
          );
        if (
          prior.status === "PROCESSED" ||
          prior.status === "RECONCILIATION_REQUIRED"
        )
          return { received: true, status: prior.status };
      } else {
        throw error;
      }
    }
    const processed = await this.processInboxEvent("razorpay", eventId, true);
    return { received: true, processing: !processed };
  }

  async handleRazorpayXWebhook(
    signature: string | undefined,
    eventId: string | undefined,
    rawBody: Buffer,
  ) {
    if (
      !this.verifyWebhookSignature(
        signature,
        rawBody,
        "RAZORPAYX_WEBHOOK_SECRET",
        "RAZORPAYX_WEBHOOK_SECRET_PREVIOUS",
      )
    )
      throw new UnauthorizedException("Invalid RazorpayX webhook");
    if (!eventId) throw new BadRequestException("Missing webhook event id");
    let event: {
      event?: string;
      created_at?: number;
      payload?: Record<string, { entity?: unknown }>;
    };
    try {
      event = JSON.parse(rawBody.toString()) as typeof event;
    } catch {
      throw new BadRequestException("Invalid webhook payload");
    }
    const supported = new Set([
      "payout.reversed",
      "payout.processed",
      "payout.pending",
      "payout.updated",
      "payout.queued",
      "payout.initiated",
      "payout.rejected",
      "fund_account.validation.completed",
      "fund_account.validation.failed",
    ]);
    if (!event.event || !supported.has(event.event)) return { received: true };

    const provider = this.razorpayXWebhookProvider();
    const payloadHash = createHash("sha256").update(rawBody).digest("hex");
    try {
      await this.prisma.paymentWebhookEvent.create({
        data: {
          provider,
          eventId,
          payloadHash,
          payload: event as Prisma.InputJsonValue,
          status: "RECEIVED",
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        const prior = await this.prisma.paymentWebhookEvent.findUnique({
          where: { provider_eventId: { provider, eventId } },
        });
        if (!prior || prior.payloadHash !== payloadHash)
          throw new ConflictException(
            "Webhook event identity was reused with different payload",
          );
        if (
          prior.status === "PROCESSED" ||
          prior.status === "RECONCILIATION_REQUIRED"
        )
          return { received: true, status: prior.status };
      } else {
        throw error;
      }
    }
    const processed = await this.processInboxEvent(provider, eventId, true);
    return { received: true, processing: !processed };
  }

  private async processInboxEvent(
    provider: string,
    eventId: string,
    rethrow: boolean,
  ) {
    const maxAttempts = this.webhookMaxAttempts();
    const leaseSeconds = this.webhookLeaseSeconds();
    const claimed = await this.prisma.$queryRaw<
      Array<{
        payload: Prisma.JsonValue;
        attempt_count: number;
        claim_token: string;
      }>
    >`
      UPDATE payment_webhook_events
      SET status = 'PROCESSING', processing_started_at = clock_timestamp(),
          lease_expires_at = clock_timestamp() + (${leaseSeconds} * INTERVAL '1 second'),
          claim_token = ${randomUUID()}::uuid,
          attempt_count = attempt_count + 1, error = NULL
      WHERE provider = ${provider} AND event_id = ${eventId}
        AND attempt_count < ${maxAttempts}
        AND (
          (status IN ('RECEIVED', 'FAILED') AND next_attempt_at <= NOW()) OR
          (status = 'PROCESSING' AND lease_expires_at <= NOW())
        )
      RETURNING payload, attempt_count, claim_token
    `;
    if (!claimed[0]) return false;
    try {
      if (provider === "razorpay")
        await this.processRazorpayWebhook(claimed[0].payload as any, eventId);
      else {
        if (!this.razorpayX)
          throw new ServiceUnavailableException("RazorpayX is not configured");
        await this.razorpayX.processWebhook(claimed[0].payload as any);
      }
      await this.finishWebhook(
        provider,
        eventId,
        claimed[0].claim_token,
      );
      return true;
    } catch (error) {
      const permanent = claimed[0].attempt_count >= maxAttempts;
      const delaySeconds = Math.min(
        3600,
        30 * 2 ** Math.max(0, claimed[0].attempt_count - 1),
      );
      await this.prisma.$executeRaw`
        UPDATE payment_webhook_events
        SET status = ${permanent ? "RECONCILIATION_REQUIRED" : "FAILED"},
            lease_expires_at = NULL,
            next_attempt_at = ${new Date(Date.now() + delaySeconds * 1000)},
            error = ${error instanceof Error ? error.message.slice(0, 500) : "Webhook processing failed"}
        WHERE provider = ${provider} AND event_id = ${eventId}
          AND status = 'PROCESSING'
          AND claim_token = ${claimed[0].claim_token}::uuid`;
      if (permanent)
        await this.prisma.$executeRaw`
          INSERT INTO financial_exceptions
            (id, exception_key, category, severity, entity_type, entity_id, details)
          VALUES (${randomUUID()}::uuid, ${`webhook-exhausted:${provider}:${eventId}`},
            'PAYMENT_WEBHOOK_RECONCILIATION_REQUIRED', 'CRITICAL', 'payment_webhook_event',
            ${eventId}, ${JSON.stringify({ provider, eventId })}::jsonb)
          ON CONFLICT (exception_key) DO UPDATE SET
            status = 'OPEN', resolved_at = NULL, details = EXCLUDED.details`;
      if (rethrow) throw error;
      return false;
    }
  }

  async recoverWebhookEvents(): Promise<void> {
    const now = new Date();
    const events = await this.prisma.paymentWebhookEvent.findMany({
      where: {
        provider: { in: ["razorpay", this.razorpayXWebhookProvider()] },
        attemptCount: { lt: this.webhookMaxAttempts() },
        OR: [
          {
            status: { in: ["RECEIVED", "FAILED"] },
            nextAttemptAt: { lte: now },
          },
          { status: "PROCESSING", leaseExpiresAt: { lte: now } },
        ],
      },
      select: { eventId: true, provider: true },
      orderBy: { receivedAt: "asc" },
      take: 20,
    });
    for (const event of events)
      await this.processInboxEvent(event.provider, event.eventId, false);
  }

  private webhookMaxAttempts() {
    const value = Number(
      this.config.get<string>("PAYMENT_WEBHOOK_MAX_ATTEMPTS", "10"),
    );
    return Number.isInteger(value) && value > 0 ? value : 10;
  }

  private webhookLeaseSeconds() {
    const value = Number(
      this.config.get<string>("PAYMENT_WEBHOOK_LEASE_SECONDS", "60"),
    );
    return Number.isFinite(value) && value >= 10 ? value : 60;
  }

  private async processRazorpayWebhook(
    event: {
      event?: string;
      payload?: {
        payment?: {
          entity?: {
            id?: string;
            order_id?: string;
            amount?: number;
            currency?: string;
            created_at?: number;
          };
        };
        refund?: {
          entity?: {
            id?: string;
            payment_id?: string;
            amount?: number;
            status?: string;
            notes?: Record<string, unknown>;
          };
        };
      };
    },
    eventId: string,
  ) {
    if (event.event?.startsWith("refund.")) {
      const refund = event.payload?.refund?.entity;
      if (
        !refund?.id ||
        !refund.payment_id ||
        !Number.isSafeInteger(refund.amount)
      )
        throw new BadRequestException("Refund webhook evidence is incomplete");
      const local = await this.prisma.refund.findFirst({
        where: {
          OR: [
            { providerRef: refund.id },
            { id: refund.notes?.refundId as string | undefined },
          ],
        },
        include: { payment: true },
      });
      if (!local) throw new NotFoundException("Local refund record not found");
      const refundAmount = refund.amount;
      if (
        local.payment.provider !== "razorpay" ||
        local.payment.providerPaymentId !== refund.payment_id ||
        refundAmount === undefined ||
        local.amountPaise !== BigInt(refundAmount)
      )
        throw new ConflictException("Refund webhook evidence mismatch");
      const status = String(refund.status ?? "").toLowerCase();
      if (status === "processed") {
        await this.markRefundProcessed(local.id, local.paymentId, refund.id);
      } else if (status === "failed") {
        await this.markRefundFailed(local, refund.id);
      } else if (status === "created" || status === "pending") {
        await this.prisma.refund.updateMany({
          where: {
            id: local.id,
            status: { in: [RefundStatus.PENDING, RefundStatus.PROCESSING] },
          },
          data: { status: RefundStatus.PROCESSING, providerRef: refund.id },
        });
      } else {
        throw new ConflictException("Unknown Razorpay refund webhook status");
      }
      return;
    }
    if (event.event === "settlement.processed") {
      await this.prisma.$executeRaw`UPDATE financial_worker_jobs
        SET next_run_at = LEAST(next_run_at, now()) WHERE job_key = 'payment-reconciliation'`;
      return;
    }
    const entity = event.payload?.payment?.entity;
    if (!entity?.order_id) return;
    if (event.event === "payment.captured") {
      const payment = await this.prisma.payment.findFirst({
        where: { provider: "razorpay", providerOrderId: entity.order_id },
        include: { booking: true },
      });
      if (!payment || this.isCapturedLineage(payment.status)) {
        return;
      }
      await this.settleCapturedRazorpayPayment(
        payment.booking.userId,
        payment.id,
        {
          id: entity.id,
          order_id: entity.order_id,
          amount: entity.amount,
          currency: entity.currency,
          created_at: entity.created_at,
          status: "captured",
          captured: true,
        },
        eventId,
      );
      return;
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT id FROM payments
        WHERE provider = 'razorpay' AND provider_order_id = ${entity.order_id}
        FOR UPDATE`;
      const payment = await tx.payment.findFirst({
        where: { provider: "razorpay", providerOrderId: entity.order_id },
        include: { booking: true },
      });
      if (!payment || this.isCapturedLineage(payment.status)) return;
      await tx.payment.update({
        where: { id: payment.id },
        data: {
          providerPaymentId: entity.id,
          providerEventId: eventId,
          status: PaymentStatus.FAILED,
        },
      });
      await tx.booking.update({
        where: { id: payment.bookingId },
        data: { status: BookingStatus.CANCELLED },
      });
      await tx.outboxEvent.create({
        data: {
          type: "PAYMENT_FAILED",
          aggregateId: payment.bookingId,
          payload: {
            bookingId: payment.bookingId,
            userId: payment.booking.userId,
          },
        },
      });
    });
  }

  private async finishWebhook(
    provider: string,
    eventId: string,
    claimToken: string,
  ) {
    const updated = await this.prisma.$executeRaw`
      UPDATE payment_webhook_events
      SET status = 'PROCESSED', processed_at = now(),
          lease_expires_at = NULL, error = NULL
      WHERE provider = ${provider} AND event_id = ${eventId}
        AND status = 'PROCESSING'
        AND claim_token = ${claimToken}::uuid`;
    if (updated !== 1)
      throw new Error("Payment webhook claim ownership was lost");
  }

  private razorpayXWebhookProvider(): string {
    return `razorpayx:${this.config.get<string>("RAZORPAYX_MODE") ?? "TEST"}`;
  }

  private isCapturedLineage(status: PaymentStatus): boolean {
    return (
      status === PaymentStatus.CAPTURED ||
      status === PaymentStatus.REFUND_PENDING ||
      status === PaymentStatus.PARTIALLY_REFUNDED ||
      status === PaymentStatus.REFUNDED
    );
  }

  async syncPendingRazorpayPayments(): Promise<void> {
    if (!this.razorpay) return;
    const payments = await this.prisma.payment.findMany({
      where: {
        provider: "razorpay",
        status: {
          in: [
            PaymentStatus.CREATED,
            PaymentStatus.AUTHORIZED,
            PaymentStatus.EXCEPTION_REVIEW,
          ],
        },
        providerOrderId: { not: null },
      },
      include: { booking: { select: { userId: true } } },
      orderBy: { updatedAt: "asc" },
      take: 20,
    });
    for (const payment of payments) {
      if (!payment.providerOrderId) continue;
      try {
        await this.syncCapturedRazorpayOrderPayment(
          payment.booking.userId,
          payment.id,
          payment.providerOrderId,
        );
      } catch {
        // Keep the payment pending; the next run or webhook can reconcile it.
      }
    }
    await this.reconcileRazorpaySettlements();
  }

  private async reconcileRazorpaySettlements(): Promise<void> {
    if (!this.razorpayKeyId || !this.razorpayKeySecret) return;
    const lookback = Math.min(3650, Math.max(1, Number(this.config.get<string>("GATEWAY_SETTLEMENT_LOOKBACK_DAYS", "3")) || 3));
    const namespace = this.gatewaySettlementNamespace();
    const checkpoint = await this.prisma.$queryRaw<Array<{ reconcile_date: Date; skip: number }>>`
      INSERT INTO gateway_settlement_reconciliation_checkpoints
        (provider_namespace, reconcile_date, skip)
      VALUES (
        ${namespace},
        COALESCE(
          NULLIF(${this.config.get<string>("GATEWAY_SETTLEMENT_BACKFILL_FROM", "")}, '')::date,
          ((now() AT TIME ZONE 'Asia/Kolkata')::date - ${lookback - 1}::integer)
        ), 0
      )
      ON CONFLICT (provider_namespace) DO NOTHING
      RETURNING reconcile_date, skip`;
    const existingCheckpoint = await this.prisma.$queryRaw<Array<{ reconcile_date: Date; skip: number }>>`
      SELECT reconcile_date, skip FROM gateway_settlement_reconciliation_checkpoints
      WHERE provider_namespace = ${namespace}`;
    const current = checkpoint[0] ?? existingCheckpoint[0];
    if (!current) throw new Error("Gateway settlement checkpoint was not initialized");
    const leaseToken = randomUUID();
    const claimedLease = await this.prisma.$executeRaw`UPDATE gateway_settlement_reconciliation_checkpoints
      SET lease_token = ${leaseToken}::uuid, lease_expires_at = now() + interval '10 minutes', updated_at = now()
      WHERE provider_namespace = ${namespace}
        AND (lease_expires_at IS NULL OR lease_expires_at <= now())`;
    if (claimedLease !== 1) return;
    let date = new Date(current.reconcile_date);
    let skip = current.skip;
    const today = new Date(Date.now() + 330 * 60_000);
    const todayKey = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
    try {
      while (date.getTime() <= todayKey) {
      const at = new Date(date);
      for (;;) {
        const query = new URLSearchParams({
          year: String(at.getUTCFullYear()),
          month: String(at.getUTCMonth() + 1),
          day: String(at.getUTCDate()),
          count: "1000",
          skip: String(skip),
        });
        const response = await fetch(
          `https://api.razorpay.com/v1/settlements/recon/combined?${query}`,
          {
            headers: {
              Authorization: `Basic ${Buffer.from(`${this.razorpayKeyId}:${this.razorpayKeySecret}`).toString("base64")}`,
            },
            signal: AbortSignal.timeout(15_000),
          },
        );
        if (!response.ok)
          throw new ServiceUnavailableException(
            "Razorpay settlement reconciliation failed",
          );
        const body = (await response.json()) as {
          items?: RazorpaySettlementRow[];
        };
        const items = body.items ?? [];
        for (const row of items) await this.applyGatewaySettlement(row);
        if (items.length === 1000) {
          skip += 1000;
          await this.prisma.$executeRaw`UPDATE gateway_settlement_reconciliation_checkpoints
            SET skip = ${skip}, updated_at = now()
            WHERE provider_namespace = ${namespace} AND lease_token = ${leaseToken}::uuid`;
          continue;
        }
        date = new Date(date.getTime() + 86_400_000);
        skip = 0;
        await this.prisma.$executeRaw`UPDATE gateway_settlement_reconciliation_checkpoints
          SET reconcile_date = ${date}::date, skip = 0, last_success_at = now(), updated_at = now()
          WHERE provider_namespace = ${namespace} AND lease_token = ${leaseToken}::uuid`;
        break;
      }
      }
    } finally {
      await this.prisma.$executeRaw`UPDATE gateway_settlement_reconciliation_checkpoints
        SET lease_token = NULL, lease_expires_at = NULL, updated_at = now()
        WHERE provider_namespace = ${namespace} AND lease_token = ${leaseToken}::uuid`;
    }
  }

  private gatewaySettlementNamespace(): string {
    return `razorpay:${this.razorpayKeyId?.startsWith("rzp_test_") ? "TEST" : "LIVE"}`;
  }

  private async applyGatewaySettlement(
    row: RazorpaySettlementRow,
  ): Promise<void> {
    if (
      row.type !== "payment" ||
      row.settled !== true ||
      !row.entity_id ||
      !row.settlement_id ||
      !Number.isInteger(row.settled_at) ||
      Number(row.settled_at) <= 0
    )
      return;
    const payment = await this.prisma.payment.findFirst({
      where: { provider: "razorpay", providerPaymentId: row.entity_id },
      select: {
        id: true,
        amountPaise: true,
        currency: true,
        gatewaySettlementId: true,
        gatewaySettlementUtr: true,
        gatewaySettledAt: true,
      },
    });
    if (!payment) return;
    const settledAt = new Date(Number(row.settled_at) * 1000);
    const conflicts =
      row.amount !== Number(payment.amountPaise) ||
      row.currency !== (payment.currency ?? "INR") ||
      (payment.gatewaySettlementId &&
        payment.gatewaySettlementId !== row.settlement_id) ||
      (payment.gatewaySettledAt &&
        payment.gatewaySettledAt.getTime() !== settledAt.getTime()) ||
      (payment.gatewaySettlementUtr &&
        row.settlement_utr &&
        payment.gatewaySettlementUtr !== row.settlement_utr);
    if (conflicts) {
      await this.prisma.$executeRaw`INSERT INTO financial_exceptions
        (id, exception_key, category, severity, entity_type, entity_id, details)
        VALUES (${randomUUID()}::uuid, ${`gateway-settlement:${payment.id}`},
          'GATEWAY_SETTLEMENT_EVIDENCE_MISMATCH', 'CRITICAL', 'payment', ${payment.id},
          ${JSON.stringify(row)}::jsonb) ON CONFLICT (exception_key) DO UPDATE
          SET details = EXCLUDED.details, status = 'OPEN', resolved_at = NULL`;
      return;
    }
    await this.prisma.payment.update({
      where: { id: payment.id },
      data: {
        gatewaySettledAt: settledAt,
        gatewaySettlementId: row.settlement_id,
        gatewaySettlementUtr:
          row.settlement_utr ?? payment.gatewaySettlementUtr,
        gatewaySettlementEvidence: row as Prisma.InputJsonValue,
      },
    });
  }

  private verifyWebhookSignature(
    signature: string | undefined,
    rawBody: Buffer,
    currentKey: string,
    previousKey: string,
  ): boolean {
    if (!signature) return false;
    return [
      this.config.get<string>(currentKey),
      this.config.get<string>(previousKey),
    ]
      .filter((secret): secret is string => Boolean(secret))
      .some((secret) => {
        const expected = createHmac("sha256", secret)
          .update(rawBody)
          .digest("hex");
        return (
          expected.length === signature.length &&
          timingSafeEqual(Buffer.from(expected), Buffer.from(signature))
        );
      });
  }

  private async confirmInDemoMode(
    userId: string,
    attemptId: string,
    idempotencyKey: string,
  ) {
    const result = await this.prisma.$transaction(async (tx) => {
      const attempt = await tx.bookingAttempt.findFirst({
        where: {
          id: attemptId,
          userId,
          status: AttemptStatus.HELD,
          expiresAt: { gt: new Date() },
        },
        include: {
          slot: true,
          allocations: true,
          booking: { include: { payments: true } },
        },
      });
      if (!attempt)
        throw new ConflictException("Booking attempt is no longer valid");

      const captured = attempt.booking?.payments.find(
        (payment) =>
          payment.provider === "demo" &&
          payment.status === PaymentStatus.CAPTURED,
      );
      if (captured)
        return {
          booking: attempt.booking!,
          payment: captured,
          quote: this.readQuote(attempt.quoteSnapshot),
        };

      const quote = this.readQuote(attempt.quoteSnapshot);
      const booking = attempt.booking
        ? await tx.booking.update({
            where: { id: attempt.booking.id },
            data: { status: BookingStatus.PENDING_PAYMENT },
          })
        : await tx.booking.create({
            data: {
              publicCode: await this.nextPublicCode(tx, attempt.slot.startsAt),
              legacyPublicCode: await this.nextLegacyPublicCode(),
              userId,
              slotId: attempt.slotId,
              attemptId: attempt.id,
              status: BookingStatus.PENDING_PAYMENT,
              policyVersion: quote.policyVersion,
              subtotalPaise: quote.subtotal,
              discountPaise: quote.discount,
              totalPaise: quote.total,
              financialSnapshot: quote.snapshot,
              startsAt: attempt.slot.startsAt,
              participantCount: attempt.participantCount,
              resourceQuantity: attempt.resourceQuantity,
              occurrenceQuantity: attempt.occurrenceQuantity,
              durationMinutes: attempt.durationMinutes,
              bookingConfigVersion: attempt.bookingConfigVersion,
              chargeModelSnapshot: attempt.chargeModelSnapshot,
              pricingBasisSnapshot: attempt.pricingBasisSnapshot,
              allocations: {
                create: (attempt.allocations ?? []).map((allocation) => ({
                  slotId: allocation.slotId,
                  inventoryQuantity: allocation.inventoryQuantity,
                  unitPricePaise: allocation.unitPricePaise,
                  sortOrder: allocation.sortOrder,
                })),
              },
            },
          });

      const orderId = `demo_${idempotencyKey || randomUUID().slice(0, 12)}`;
      const existing = attempt.booking?.payments.find(
        (payment) => payment.provider === "demo",
      );
      const payment = existing
        ? await tx.payment.update({
            where: { id: existing.id },
            data: {
              status: PaymentStatus.CAPTURED,
              providerOrderId: orderId,
              capturedAt: new Date(),
              gatewaySettledAt: new Date(),
            },
          })
        : await tx.payment.create({
            data: {
              bookingId: booking.id,
              provider: "demo",
              amountPaise: quote.total,
              status: PaymentStatus.CAPTURED,
              providerOrderId: orderId,
              capturedAt: new Date(),
              gatewaySettledAt: new Date(),
            },
          });

      await tx.booking.update({
        where: { id: booking.id },
        data: { status: BookingStatus.CONFIRMED },
      });
      await tx.bookingAttempt.update({
        where: { id: attempt.id },
        data: { status: AttemptStatus.CONSUMED },
      });
      const capacityAllocations = attempt.allocations?.length
        ? attempt.allocations
        : [
            {
              slotId: attempt.slotId,
              inventoryQuantity: attempt.quantity,
            },
          ];
      const lockIds = capacityAllocations.map((item) => item.slotId).sort();
      await tx.$queryRaw`SELECT id FROM slots WHERE id IN (${Prisma.join(lockIds.map((id) => Prisma.sql`${id}::uuid`))}) ORDER BY id FOR UPDATE`;
      const slotStates = await tx.slot.findMany({
        where: { id: { in: lockIds } },
        select: { id: true, capacity: true, bookedQuantity: true },
      });
      if (
        slotStates.length !== lockIds.length ||
        capacityAllocations.some((allocation) => {
          const state = slotStates.find(
            (item) => item.id === allocation.slotId,
          );
          return (
            !state ||
            state.bookedQuantity + allocation.inventoryQuantity > state.capacity
          );
        })
      )
        throw new ConflictException(
          "Slot capacity changed during payment confirmation",
        );
      for (const allocation of capacityAllocations)
        await tx.slot.update({
          where: { id: allocation.slotId },
          data: { bookedQuantity: { increment: allocation.inventoryQuantity } },
        });
      if (attempt.couponId)
        await tx.couponRedemption.create({
          data: {
            couponId: attempt.couponId,
            userId,
            bookingId: booking.id,
          },
        });
      await tx.outboxEvent.create({
        data: {
          type: "BOOKING_CONFIRMED",
          aggregateId: booking.id,
          payload: { bookingId: booking.id, userId },
        },
      });
      await tx.$executeRaw`
        INSERT INTO financial_events
          (id, source_event_key, event_type, payment_id, booking_id, occurred_at)
        VALUES
          (${randomUUID()}::uuid, ${`payment-captured:${payment.id}`}, 'PAYMENT_CAPTURED',
           ${payment.id}::uuid, ${booking.id}::uuid, ${payment.capturedAt ?? new Date()})
        ON CONFLICT (source_event_key) DO NOTHING
      `;
      return { booking, payment, quote };
    });

    return {
      paymentId: result.payment.id,
      bookingId: result.booking.id,
      orderId: result.payment.providerOrderId,
      amount: result.quote.total,
      currency: "INR",
      demo: true,
    };
  }

  /**
   * Human-readable booking reference: ACT-YYMMDD-NNNN.
   * The transaction lock keeps concurrent checkouts on the same local day
   * from receiving the same sequence number without requiring a migration.
   */
  private async nextPublicCode(
    tx: Prisma.TransactionClient,
    startsAt: Date,
  ): Promise<string> {
    const local = new Date(startsAt.getTime() + 330 * 60_000);
    const dateKey = `${String(local.getUTCFullYear()).slice(-2)}${String(local.getUTCMonth() + 1).padStart(2, "0")}${String(local.getUTCDate()).padStart(2, "0")}`;
    await tx.$executeRaw`select pg_advisory_xact_lock(hashtext(${`booking-reference:${dateKey}`}))`;
    const rows = await tx.$queryRaw<Array<{ max_sequence: number | null }>>`
      select max((substring(booking_reference from 12))::int) as max_sequence
      from bookings
      where booking_reference like ${`ACT-${dateKey}-%`}
    `;
    const sequence = Number(rows[0]?.max_sequence ?? 0) + 1;
    return `ACT-${dateKey}-${String(sequence).padStart(4, "0")}`;
  }

  private async nextLegacyPublicCode() {
    return `ACT-${randomUUID().slice(0, 8).toUpperCase()}`;
  }

  async processPendingRefunds(): Promise<void> {
    if (
      process.env.DEMO_PAYMENT !== "true" &&
      this.config.get<string>(EXTERNAL_FINANCIAL_OPERATIONS_ENABLED) !== "true"
    )
      return;
    for (let index = 0; index < 20; index += 1) {
      const refund = await this.prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM refunds
            WHERE status = 'PENDING'::"RefundStatus"
               OR (status = 'PROCESSING'::"RefundStatus" AND updated_at < NOW() - INTERVAL '5 minutes')
            ORDER BY created_at
            FOR UPDATE SKIP LOCKED
            LIMIT 1
          `;
        if (!rows[0]) return null;
        const claimed = await tx.refund.update({
          where: { id: rows[0].id },
          data: { status: RefundStatus.PROCESSING },
          include: {
            payment: { include: { booking: { select: { userId: true } } } },
          },
        });
        await this.recordRefundOutbox(
          tx,
          claimed.id,
          "REFUND_PROCESSING",
          claimed.bookingId,
          claimed.payment.booking.userId,
          { amountPaise: claimed.amountPaise.toString() },
        );
        return claimed;
      });
      if (!refund) break;
      const payoutConflict = await this.prisma.$queryRaw<
        Array<{ status: string }>
      >`
        SELECT batch.status
        FROM settlement_allocations allocation
        JOIN settlement_batches batch ON batch.id = allocation.batch_id
        WHERE allocation.booking_id = ${refund.bookingId}::uuid
          AND batch.status IN ('PROCESSING', 'UNKNOWN', 'COMPLETED')
        ORDER BY batch.updated_at DESC
        LIMIT 1
      `;
      if (payoutConflict[0]) {
        await this.markRefundException(
          refund,
          `Refund blocked by ${payoutConflict[0].status} payout`,
        );
        continue;
      }
      if (
        this.razorpayKeyId &&
        this.razorpayKeySecret &&
        refund.payment.provider === "razorpay" &&
        refund.payment.providerPaymentId
      ) {
        try {
          const reconciled = await this.reconcileRazorpayRefund(
            refund.payment.providerPaymentId,
            refund.id,
            refund.amountPaise,
          );
          if (reconciled?.status === "processed") {
            await this.markRefundProcessed(
              refund.id,
              refund.paymentId,
              reconciled.id,
            );
            continue;
          }
          if (reconciled?.status === "pending") {
            await this.prisma.refund.update({
              where: { id: refund.id },
              data: {
                status: RefundStatus.PROCESSING,
                providerRef: reconciled.id,
              },
            });
            continue;
          }
          if (reconciled?.status === "failed") {
            await this.markRefundFailed(refund, reconciled.id);
            continue;
          }
          const result = await this.createRazorpayRefund(
            refund.payment.providerPaymentId,
            refund.id,
            refund.bookingId,
            refund.amountPaise,
          );
          if (result.status === "processed") {
            await this.markRefundProcessed(
              refund.id,
              refund.paymentId,
              result.id,
            );
          } else {
            // A successful POST acknowledges creation, not settlement. Keep
            // the refund in the durable processing state until a webhook or
            // reconciliation proves the terminal provider status.
            await this.prisma.refund.update({
              where: { id: refund.id },
              data: { status: RefundStatus.PROCESSING, providerRef: result.id },
            });
          }
        } catch (error) {
          const definitive =
            typeof error === "object" &&
            error !== null &&
            "status" in error &&
            Number(error.status) >= 400 &&
            Number(error.status) < 500;
          const message =
            error instanceof Error
              ? error.message.slice(0, 255)
              : "Refund outcome requires provider reconciliation";
          if (definitive) await this.markRefundFailed(refund, message);
          else await this.markRefundException(refund, message);
        }
      } else if (refund.payment.provider === "demo") {
        await this.markRefundProcessed(refund.id, refund.paymentId, "demo");
      } else {
        await this.markRefundException(
          refund,
          "Missing Razorpay payment evidence",
        );
      }
    }
  }

  private async markRefundProcessed(
    refundId: string,
    paymentId: string,
    providerRef: string,
  ) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM payments WHERE id = ${paymentId}::uuid FOR UPDATE`;
      const payment = await tx.payment.findUniqueOrThrow({
        where: { id: paymentId },
        select: { amountPaise: true },
      });
      const refund = await tx.refund.update({
        where: { id: refundId },
        data: { status: RefundStatus.PROCESSED, providerRef },
        select: { bookingId: true, updatedAt: true },
      });
      const processed = await tx.refund.aggregate({
        where: { paymentId, status: RefundStatus.PROCESSED },
        _sum: { amountPaise: true },
      });
      const refunded = processed._sum.amountPaise ?? 0n;
      if (refunded > payment.amountPaise)
        throw new ConflictException(
          "Processed refunds exceed the captured payment",
        );
      await tx.payment.update({
        where: { id: paymentId },
        data: {
          status:
            refunded === payment.amountPaise
              ? PaymentStatus.REFUNDED
              : PaymentStatus.PARTIALLY_REFUNDED,
        },
      });
      await tx.$executeRaw`
        INSERT INTO financial_events
          (id, source_event_key, event_type, payment_id, refund_id, booking_id, occurred_at)
        VALUES
          (${randomUUID()}::uuid, ${`refund-processed:${refundId}`}, 'REFUND_PROCESSED',
           ${paymentId}::uuid, ${refundId}::uuid, ${refund.bookingId}::uuid, ${refund.updatedAt})
        ON CONFLICT (source_event_key) DO NOTHING
      `;
      const bookingModel = (tx as any).booking;
      if (bookingModel?.findUniqueOrThrow) {
        const booking = await bookingModel.findUniqueOrThrow({
          where: { id: refund.bookingId },
          select: { userId: true },
        });
        await this.recordRefundOutbox(
          tx,
          refundId,
          "REFUND_PROVIDER_CONFIRMED",
          refund.bookingId,
          booking.userId,
          { providerRef },
        );
      }
    });
  }

  private async markRefundFailed(
    refund: { id: string; bookingId: string },
    providerRef: string,
  ) {
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.refund.update({
        where: { id: refund.id },
        data: {
          status: RefundStatus.FAILED,
          providerRef: providerRef.slice(0, 255),
        },
      });
      const booking = await tx.booking.findUniqueOrThrow({
        where: { id: refund.bookingId },
        select: { userId: true },
      });
      await this.recordRefundOutbox(
        tx,
        refund.id,
        "REFUND_FAILED",
        refund.bookingId,
        booking.userId,
        { providerRef: updated.providerRef },
      );
    });
  }

  private async markRefundException(
    refund: { id: string; bookingId: string },
    providerRef: string,
  ) {
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.refund.update({
        where: { id: refund.id },
        data: {
          status: RefundStatus.EXCEPTION_REVIEW,
          providerRef: providerRef.slice(0, 255),
        },
      });
      const booking = await tx.booking.findUniqueOrThrow({
        where: { id: refund.bookingId },
        select: { userId: true },
      });
      await this.recordRefundOutbox(
        tx,
        refund.id,
        "REFUND_EXCEPTION_REVIEW",
        refund.bookingId,
        booking.userId,
        { providerRef: updated.providerRef },
      );
    });
  }

  private async recordRefundOutbox(
    tx: Prisma.TransactionClient,
    refundId: string,
    type: string,
    bookingId: string,
    userId: string,
    extra: Record<string, unknown> = {},
  ) {
    const existing = await tx.outboxEvent.findFirst({
      where: { aggregateId: refundId, type },
      select: { id: true },
    });
    if (existing) return;
    await tx.outboxEvent.create({
      data: {
        type,
        aggregateId: refundId,
        payload: { refundId, bookingId, userId, ...extra },
      },
    });
  }

  private async reconcileRazorpayRefund(
    providerPaymentId: string,
    refundId: string,
    amountPaise: bigint,
  ): Promise<{
    id: string;
    status: "pending" | "processed" | "failed";
  } | null> {
    const credentials = Buffer.from(
      `${this.razorpayKeyId}:${this.razorpayKeySecret}`,
    ).toString("base64");
    const response = await fetch(
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(providerPaymentId)}/refunds?count=100`,
      {
        headers: { Authorization: `Basic ${credentials}` },
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!response.ok) {
      if (response.status === 404) return null;
      throw Object.assign(new Error("Razorpay refund reconciliation failed"), {
        status: response.status,
      });
    }
    const body = (await response.json()) as { items?: RazorpayRefundEntity[] };
    const match = (body.items ?? []).find(
      (item) => item.notes?.refundId === refundId,
    );
    if (!match) return null;
    if (!match.id || match.payment_id !== providerPaymentId)
      throw new Error("Razorpay refund identity mismatch");
    if (Number(match.amount) !== Number(amountPaise))
      throw new Error("Razorpay refund amount mismatch");
    const status = String(match.status ?? "").toLowerCase();
    if (status === "processed") return { id: match.id, status: "processed" };
    if (status === "pending") return { id: match.id, status: "pending" };
    if (status === "failed") return { id: match.id, status: "failed" };
    throw new Error("Razorpay refund has an unknown status");
  }

  private async createRazorpayRefund(
    providerPaymentId: string,
    refundId: string,
    bookingId: string,
    amountPaise: bigint,
  ): Promise<{ id: string; status: "pending" | "processed" }> {
    assertExternalFinancialOperationEnabled(
      this.config.get<string>(EXTERNAL_FINANCIAL_OPERATIONS_ENABLED),
      "Razorpay refund creation",
    );
    const credentials = Buffer.from(
      `${this.razorpayKeyId}:${this.razorpayKeySecret}`,
    ).toString("base64");
    const response = await fetch(
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(providerPaymentId)}/refund`,
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${credentials}`,
          "Content-Type": "application/json",
          "X-Razorpay-Idempotency-Key": refundId,
        },
        body: JSON.stringify({
          amount: Number(amountPaise),
          notes: { bookingId, refundId },
        }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    const body = (await response.json()) as RazorpayRefundEntity & {
      error?: unknown;
    };
    if (!response.ok || !body.id)
      throw Object.assign(new Error("Razorpay refund was rejected"), {
        status: response.status,
      });
    if (body.payment_id && body.payment_id !== providerPaymentId)
      throw new Error("Razorpay refund identity mismatch");
    if (body.amount !== undefined && body.amount !== Number(amountPaise))
      throw new Error("Razorpay refund amount mismatch");
    const status = String(body.status ?? "").toLowerCase();
    if (status !== "processed" && status !== "pending")
      throw new Error("Razorpay refund has an unknown status");
    return { id: body.id, status };
  }

  private readQuote(value: unknown): Quote {
    if (
      !value ||
      typeof value !== "object" ||
      !("total" in value) ||
      typeof value.total !== "number" ||
      !Number.isSafeInteger(value.total) ||
      value.total <= 0 ||
      !("schemaVersion" in value) ||
      (value.schemaVersion !== 2 && value.schemaVersion !== 3) ||
      !("financial" in value) ||
      !value.financial ||
      typeof value.financial !== "object"
    )
      throw new BadRequestException("Invalid booking quote");
    const quote = value as unknown as {
      subtotal: number;
      discount: number;
      fees: number;
      total: number;
      financial: {
        partnerCommission?: { policyId?: string; version?: number };
        customerPlatformFee?: { policyId?: string; version?: number };
      };
    };
    const partner = quote.financial.partnerCommission;
    const customer = quote.financial.customerPlatformFee;
    if (
      !Number.isSafeInteger(quote.subtotal) ||
      !Number.isSafeInteger(quote.discount) ||
      !Number.isSafeInteger(quote.fees) ||
      !partner?.policyId ||
      !customer?.policyId
    )
      throw new BadRequestException("Invalid booking quote");
    return {
      subtotal: quote.subtotal,
      discount: quote.discount,
      fees: quote.fees,
      total: quote.total,
      snapshot: value as Prisma.JsonObject,
      policyVersion: `${partner.policyId}:${partner.version ?? 1}|${customer.policyId}:${customer.version ?? 1}`,
    };
  }
}
