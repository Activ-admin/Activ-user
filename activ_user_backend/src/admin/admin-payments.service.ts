import { Injectable, NotFoundException } from "@nestjs/common";
import { PaymentsService } from "../payments/payments.service";
import { PaymentStatus } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";

@Injectable()
export class AdminPaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: PaymentsService,
  ) {}

  async paymentDetail(id: string) {
    const payment = await this.prisma.payment.findUnique({
      where: { id },
      select: {
        id: true,
        provider: true,
        providerOrderId: true,
        providerPaymentId: true,
        status: true,
        orderStatus: true,
        amountPaise: true,
        currency: true,
        createdAt: true,
        capturedAt: true,
        updatedAt: true,
        gatewaySettledAt: true,
        gatewaySettlementId: true,
        gatewaySettlementUtr: true,
        refunds: {
          orderBy: { createdAt: "desc" },
          select: {
            id: true,
            providerRef: true,
            status: true,
            amountPaise: true,
            createdAt: true,
            updatedAt: true,
          },
        },
        booking: {
          select: {
            financialSnapshot: true,
            id: true,
            publicCode: true,
            status: true,
            startsAt: true,
            user: { select: { name: true, email: true, phoneE164: true } },
            slot: {
              select: {
                facility: {
                  select: {
                    name: true,
                    activity: { select: { name: true } },
                    venue: {
                      select: {
                        name: true,
                        partnerProfile: { select: { displayName: true } },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!payment) throw new NotFoundException("Payment not found");
    const [method, allocations] = await Promise.all([
      payment.provider.toLowerCase() === "razorpay" &&
      payment.providerPaymentId &&
      payment.providerOrderId
        ? this.gateway.lookupPaymentMethod(
            payment.providerPaymentId,
            payment.providerOrderId,
          )
        : null,
      this.prisma.$queryRaw`
        SELECT a.id, a.amount_paise::text AS "amountPaise", a.recovered_at AS "recoveredAt",
               b.status, b.currency, b.id AS "batchId", bank.account_holder_name AS recipient
        FROM settlement_allocations a
        JOIN settlement_batches b ON b.id = a.batch_id
        LEFT JOIN partner_bank_accounts bank ON bank.id = b.bank_account_id
          AND bank.version = b.bank_account_version AND bank.partner_id = b.partner_id
        WHERE a.booking_id = ${payment.booking.id}::uuid
        ORDER BY a.created_at DESC`,
    ]);
    return {
      ...payment,
      method,
      allocations,
      amountPaise: payment.amountPaise.toString(),
      refunds: payment.refunds.map((r) => ({
        ...r,
        amountPaise: r.amountPaise.toString(),
      })),
    };
  }

  async listPayments(params: {
    status?: PaymentStatus;
    from?: string;
    to?: string;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, params.page ?? 1);
    const limit = Math.min(100, Math.max(1, params.limit ?? 20));
    const where: Record<string, unknown> = {};
    if (params.status) where.status = params.status;
    if (params.from || params.to) {
      where.createdAt = {};
      if (params.from)
        (where.createdAt as Record<string, unknown>).gte = new Date(
          params.from,
        );
      if (params.to)
        (where.createdAt as Record<string, unknown>).lte = new Date(params.to);
    }
    const [items, total] = await Promise.all([
      this.prisma.payment.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          provider: true,
          status: true,
          amountPaise: true,
          providerOrderId: true,
          providerPaymentId: true,
          createdAt: true,
          booking: {
            select: {
              id: true,
              publicCode: true,
              user: { select: { name: true, phoneE164: true } },
            },
          },
        },
      }),
      this.prisma.payment.count({ where }),
    ]);
    return {
      items: items.map((p) => ({
        ...p,
        amountPaise: p.amountPaise.toString(),
      })),
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    };
  }

  async listRefunds(params: {
    status?: string;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, params.page ?? 1);
    const limit = Math.min(100, Math.max(1, params.limit ?? 20));
    const where: Record<string, unknown> = {};
    if (params.status) where.status = params.status;
    const [items, total] = await Promise.all([
      this.prisma.refund.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          amountPaise: true,
          status: true,
          providerRef: true,
          createdAt: true,
          booking: {
            select: {
              id: true,
              publicCode: true,
              user: { select: { name: true, phoneE164: true } },
            },
          },
          payment: {
            select: { id: true, provider: true, providerPaymentId: true },
          },
        },
      }),
      this.prisma.refund.count({ where }),
    ]);
    return {
      items: items.map((r) => ({
        ...r,
        amountPaise: r.amountPaise.toString(),
      })),
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    };
  }
}
