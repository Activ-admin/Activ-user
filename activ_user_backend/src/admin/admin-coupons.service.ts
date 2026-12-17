import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Coupon, CouponStatus } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";

type CouponInput = {
  code: string;
  percentOff?: number | null;
  amountOffPaise?: number | null;
  minBookingPaise?: number;
  startsAt: string;
  endsAt: string;
  maxRedemptions?: number | null;
  perUserLimit?: number;
  discountFunding: "PLATFORM" | "PARTNER" | "SHARED";
  partnerFundingBps?: number | null;
};

function serialize(c: Coupon) {
  return {
    ...c,
    startsAt: c.startsAt.toISOString(),
    endsAt: c.endsAt.toISOString(),
    amountOffPaise: c.amountOffPaise?.toString() ?? null,
    minBookingPaise: c.minBookingPaise.toString(),
  };
}

@Injectable()
export class AdminCouponsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(params: { status?: CouponStatus; page?: number; limit?: number }) {
    const page = Math.max(1, params.page ?? 1);
    const limit = Math.min(100, Math.max(1, params.limit ?? 20));
    const where: Record<string, unknown> = {};
    if (params.status) where.status = params.status;
    const [items, total] = await Promise.all([
      this.prisma.coupon.findMany({
        where,
        orderBy: { id: "desc" },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          code: true,
          status: true,
          percentOff: true,
          amountOffPaise: true,
          minBookingPaise: true,
          startsAt: true,
          endsAt: true,
          maxRedemptions: true,
          perUserLimit: true,
          discountFunding: true,
          partnerFundingBps: true,
          _count: { select: { redemptions: true } },
        },
      }),
      this.prisma.coupon.count({ where }),
    ]);
    return {
      items: items.map((c) => ({
        ...c,
        minBookingPaise: c.minBookingPaise.toString(),
        amountOffPaise: c.amountOffPaise?.toString() ?? null,
      })),
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    };
  }

  async history(
    couponId: string,
    { page = 1, limit = 10 }: { page?: number; limit?: number },
  ) {
    const [items, total] = await Promise.all([
      this.prisma.couponRedemption.findMany({
        where: { couponId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * limit,
        take: limit,
        select: { id: true, userId: true, bookingId: true, createdAt: true },
      }),
      this.prisma.couponRedemption.count({ where: { couponId } }),
    ]);
    const [users, bookings] = await Promise.all([
      this.prisma.user.findMany({
        where: { id: { in: items.map((r) => r.userId) } },
        select: { id: true, name: true },
      }),
      this.prisma.booking.findMany({
        where: {
          id: { in: items.flatMap((r) => (r.bookingId ? [r.bookingId] : [])) },
        },
        select: {
          id: true,
          publicCode: true,
          discountPaise: true,
          status: true,
        },
      }),
    ]);
    return {
      total,
      items: items.map((r) => {
        const booking = bookings.find((b) => b.id === r.bookingId);
        return {
          ...r,
          userName: users.find((u) => u.id === r.userId)?.name,
          bookingCode: booking?.publicCode,
          status: booking?.status,
          discountPaise: booking?.discountPaise.toString(),
        };
      }),
    };
  }

  private async values(input: Partial<CouponInput>, old?: Coupon) {
    const code = (input.code === undefined ? old?.code : input.code)
      ?.trim()
      .toUpperCase();
    if (!code || /\s/.test(code))
      throw new BadRequestException("Enter a code without spaces");
    if (
      code !== old?.code &&
      (await this.prisma.coupon.findUnique({ where: { code } }))
    )
      throw new BadRequestException("Coupon code already exists");
    const startsAt = new Date(
      input.startsAt === undefined
        ? (old?.startsAt ?? "")
        : input.startsAt || "",
    );
    const endsAt = new Date(
      input.endsAt === undefined ? (old?.endsAt ?? "") : input.endsAt || "",
    );
    if (!(startsAt < endsAt))
      throw new BadRequestException("End must be after start");
    const percentOff =
      input.percentOff === undefined
        ? (old?.percentOff ?? null)
        : input.percentOff;
    const amount =
      input.amountOffPaise === undefined
        ? (old?.amountOffPaise ?? null)
        : input.amountOffPaise;
    if (
      (percentOff == null) === (amount == null) ||
      (percentOff != null &&
        (!Number.isInteger(percentOff) ||
          percentOff < 1 ||
          percentOff > 100)) ||
      (amount != null && (!Number.isSafeInteger(Number(amount)) || amount <= 0))
    )
      throw new BadRequestException(
        "Choose a percentage from 1 to 100 or a positive flat amount",
      );
    const minimum =
      input.minBookingPaise === undefined
        ? (old?.minBookingPaise ?? 0)
        : input.minBookingPaise;
    if (
      minimum == null ||
      !Number.isSafeInteger(Number(minimum)) ||
      minimum < 0
    )
      throw new BadRequestException("Invalid minimum booking amount");
    const maxRedemptions =
      input.maxRedemptions === undefined
        ? (old?.maxRedemptions ?? null)
        : input.maxRedemptions;
    const perUserLimit =
      input.perUserLimit === undefined
        ? (old?.perUserLimit ?? 1)
        : input.perUserLimit;
    const validLimit = (v: number) =>
      Number.isInteger(v) && v > 0 && v <= 2147483647;
    if (
      !validLimit(perUserLimit) ||
      (maxRedemptions !== null && !validLimit(maxRedemptions))
    )
      throw new BadRequestException(
        "Usage limits must be positive whole numbers",
      );
    const discountFunding = input.discountFunding ?? old?.discountFunding ?? "";
    const share =
      input.partnerFundingBps === undefined && discountFunding === "SHARED"
        ? old?.partnerFundingBps
        : input.partnerFundingBps;
    if (
      discountFunding !== "UNCLASSIFIED" ||
      old?.discountFunding !== "UNCLASSIFIED"
    )
      this.validateFunding(discountFunding, share ?? undefined);
    return {
      code,
      startsAt,
      endsAt,
      percentOff,
      amountOffPaise: amount === null ? null : BigInt(amount),
      minBookingPaise: BigInt(minimum),
      maxRedemptions,
      perUserLimit,
      discountFunding,
      partnerFundingBps: discountFunding === "SHARED" ? share : null,
    };
  }

  async create(input: CouponInput, actorId: string) {
    const data = await this.values(input);
    return this.prisma.$transaction(async (tx) => {
      const result = await tx.coupon.create({ data });
      await tx.auditEvent.create({
        data: {
          actorId,
          action: "ADMIN_COUPON_CREATED",
          entityType: "COUPON",
          entityId: result.id,
          afterJson: serialize(result),
        },
      });
      return serialize(result);
    });
  }

  async update(couponId: string, input: Partial<CouponInput>, actorId: string) {
    const old = await this.prisma.coupon.findUnique({
      where: { id: couponId },
    });
    if (!old) throw new NotFoundException("Coupon not found");
    const data = await this.values(input, old);
    return this.prisma.$transaction(async (tx) => {
      const result = await tx.coupon.update({ where: { id: couponId }, data });
      await tx.auditEvent.create({
        data: {
          actorId,
          action: "ADMIN_COUPON_UPDATED",
          entityType: "COUPON",
          entityId: couponId,
          beforeJson: serialize(old),
          afterJson: serialize(result),
        },
      });
      return serialize(result);
    });
  }

  async setStatus(couponId: string, status: CouponStatus, actorId: string) {
    const existing = await this.prisma.coupon.findUnique({
      where: { id: couponId },
      select: { id: true, status: true },
    });
    if (!existing) throw new NotFoundException("Coupon not found");
    if (existing.status === status) return { id: couponId, status };
    const updated = await this.prisma.$transaction(async (tx) => {
      const result = await tx.coupon.update({
        where: { id: couponId },
        data: { status },
        select: { id: true, status: true },
      });
      await tx.auditEvent.create({
        data: {
          actorId,
          action: "ADMIN_COUPON_STATUS_CHANGED",
          entityType: "COUPON",
          entityId: couponId,
          beforeJson: { status: existing.status },
          afterJson: { status },
        },
      });
      return result;
    });
    return updated;
  }

  private validateFunding(funding: string, partnerFundingBps?: number) {
    if (!["PLATFORM", "PARTNER", "SHARED"].includes(funding))
      throw new BadRequestException(
        "Coupon discount funding must be explicitly approved",
      );
    if (
      funding === "SHARED" &&
      (!Number.isInteger(partnerFundingBps) ||
        partnerFundingBps! <= 0 ||
        partnerFundingBps! >= 10_000)
    )
      throw new BadRequestException(
        "Shared funding requires partnerFundingBps between 1 and 9999",
      );
    if (
      funding !== "SHARED" &&
      partnerFundingBps !== undefined &&
      partnerFundingBps !== null
    )
      throw new BadRequestException(
        "partnerFundingBps is only valid for shared funding",
      );
  }
}
