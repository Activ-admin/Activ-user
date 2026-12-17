import {
  ConflictException,
  Injectable,
  BadRequestException,
  NotFoundException,
} from "@nestjs/common";
import {
  AttemptStatus,
  BookingStatus,
  CouponStatus,
  Prisma,
} from "@prisma/client";
import { Cron } from "@nestjs/schedule";
import { PrismaService } from "../database/prisma.service";
import { ConfigService } from "@nestjs/config";
import { timePerfStage, timeSyncPerfStage } from "../common/perf-timing";
import {
  AppliedFinancialPolicy,
  buildFinancialQuote,
  FinancialPolicyService,
} from "./financial-policy.service";

// A live checkout reserves a use until capture, release or expiry.
// Exclude the current attempt so retrying the same coupon is idempotent.
function couponUsage(userId: string, attemptId?: string) {
  const held = {
    id: attemptId ? { not: attemptId } : undefined,
    status: { in: [AttemptStatus.HELD, AttemptStatus.PAYMENT_PROCESSING] },
    expiresAt: { gt: new Date() },
  };
  return {
    _count: { select: { redemptions: true, attempts: { where: held } } },
    redemptions: { where: { userId }, select: { id: true } },
    attempts: { where: { ...held, userId }, select: { id: true } },
  } as const;
}

function hasRemainingUses(c: {
  maxRedemptions: number | null;
  perUserLimit: number;
  _count: { redemptions: number; attempts: number };
  redemptions: { id: string }[];
  attempts: { id: string }[];
}) {
  const reserved = c._count.redemptions + c._count.attempts;
  return (c.maxRedemptions === null || reserved < c.maxRedemptions) &&
    c.redemptions.length + c.attempts.length < c.perUserLimit;
}

@Injectable()
export class BookingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config?: ConfigService,
    private readonly financialPolicies: FinancialPolicyService = new FinancialPolicyService(),
  ) {}

  async getAvailability(slotId: string) {
    const slot = await timePerfStage("booking.slotAvailability.slotDb", () =>
      this.prisma.slot.findUnique({
        where: { id: slotId },
        select: {
          id: true,
          capacity: true,
          bookedQuantity: true,
          startsAt: true,
          endsAt: true,
          facilityId: true,
          status: true,
          pricePaise: true,
          facility: {
            select: {
              venueId: true,
              venue: { select: { status: true, bookingAccept: true } },
              partnerServices: {
                where: { status: "APPROVED", isActive: true },
                select: { id: true },
              },
              activity: {
                select: {
                  status: true,
                  venueActivities: {
                    where: { status: "APPROVED" },
                    select: { venueId: true },
                  },
                },
              },
            },
          },
        },
      }),
    );
    if (
      !slot ||
      slot.status !== "AVAILABLE" ||
      slot.facility.venue.status !== "PUBLISHED" ||
      !slot.facility.venue.bookingAccept ||
      slot.facility.partnerServices.length === 0 ||
      slot.facility.activity.status !== "PUBLISHED" ||
      !slot.facility.activity.venueActivities.some(
        (link) => link.venueId === slot.facility.venueId,
      )
    )
      throw new BadRequestException("Slot is not bookable");
    const held = await timePerfStage("booking.slotAvailability.holdsDb", () =>
      this.prisma.bookingAttempt.aggregate({
        where: {
          slotId,
          status: {
            in: [AttemptStatus.HELD, AttemptStatus.PAYMENT_PROCESSING],
          },
          expiresAt: { gt: new Date() },
        },
        _sum: { quantity: true },
      }),
    );
    const [services, walkIns] = await Promise.all([
      this.resourceServices([slot.facilityId]),
      this.prisma.partnerWalkInReservation.findMany({
        where: {
          facilityId: slot.facilityId,
          status: "RESERVED",
          startsAt: { lt: slot.endsAt },
          endsAt: { gt: slot.startsAt },
        },
        select: { id: true },
      }),
    ]);
    return timeSyncPerfStage("booking.slotAvailability.serialize", () => {
      const availableQuantity =
        this.resourceCount(services[0]) -
        slot.bookedQuantity -
        (held._sum.quantity ?? 0) -
        walkIns.length;
      if (availableQuantity <= 0)
        throw new ConflictException("Selected slot is no longer available");
      return {
        slotId: slot.id,
        startsAt: slot.startsAt,
        endsAt: slot.endsAt,
        availableQuantity,
        pricePaise: slot.pricePaise.toString(),
        currency: "INR",
      };
    });
  }

  async getVenueAvailability(
    venueId: string,
    date?: string,
    facilityId?: string,
  ) {
    // The query date is a venue-local calendar date.  Slots are stored as UTC
    // timestamptz values, so UTC midnight would incorrectly split an Indian
    // operating day at 05:30 local time.
    const { day, nextDay } = timeSyncPerfStage(
      "booking.venueAvailability.prepare",
      () => {
        const parsedDay = this.istDateKeyToUtc(date);
        if (!parsedDay) throw new BadRequestException("Invalid date");
        const parsedNextDay = new Date(parsedDay.getTime() + 24 * 60 * 60_000);
        return { day: parsedDay, nextDay: parsedNextDay };
      },
    );

    const slots = await timePerfStage(
      "booking.venueAvailability.slotsDb",
      () =>
        this.prisma.slot.findMany({
          where: {
            status: "AVAILABLE",
            startsAt: { gte: day, lt: nextDay },
            ...(facilityId ? { facilityId } : {}),
            facility: {
              venueId,
              venue: { status: "PUBLISHED", bookingAccept: true },
              partnerServices: {
                some: { status: "APPROVED", isActive: true },
              },
              activity: {
                status: "PUBLISHED",
                venueActivities: {
                  some: { venueId, status: "APPROVED" },
                },
              },
            },
          },
          orderBy: { startsAt: "asc" },
          select: {
            id: true,
            startsAt: true,
            endsAt: true,
            capacity: true,
            bookedQuantity: true,
            pricePaise: true,
            facilityId: true,
          },
        }),
      { hasFacilityFilter: Boolean(facilityId) },
    );

    const activeHolds = await timePerfStage(
      "booking.venueAvailability.holdsDb",
      () =>
        this.prisma.bookingAttempt.groupBy({
          by: ["slotId"],
          where: {
            slotId: { in: slots.map((slot) => slot.id) },
            status: {
              in: [AttemptStatus.HELD, AttemptStatus.PAYMENT_PROCESSING],
            },
            expiresAt: { gt: new Date() },
          },
          _sum: { quantity: true },
        }),
      { slotCount: slots.length },
    );
    const facilityIds = [...new Set(slots.map((slot) => slot.facilityId))];
    const [resourceServices, walkIns] = await Promise.all([
      this.resourceServices(facilityIds),
      this.prisma.partnerWalkInReservation.findMany({
        where: {
          facilityId: { in: facilityIds },
          status: "RESERVED",
          startsAt: { lt: nextDay },
          endsAt: { gt: day },
        },
        select: { facilityId: true, startsAt: true, endsAt: true },
      }),
    ]);
    const configuredWindows = await this.partnerAvailabilityForFacilities(
      venueId,
      slots.map((slot) => slot.facilityId),
    );

    return timeSyncPerfStage("booking.venueAvailability.serialize", () => {
      const holds = new Map(
        activeHolds.map((hold) => [hold.slotId, hold._sum.quantity ?? 0]),
      );
      const resourceCounts = new Map(
        resourceServices.map((service) => [
          service.facilityId,
          this.resourceCount(service),
        ]),
      );
      const operational = new Set(
        this.operationalSlotIds(slots, configuredWindows),
      );
      const availableSlots = slots
        .map((slot) => ({
          slot,
          availableQuantity:
            (resourceCounts.get(slot.facilityId) ?? 1) -
            slot.bookedQuantity -
            (holds.get(slot.id) ?? 0) -
            walkIns.filter(
              (walkIn) =>
                walkIn.facilityId === slot.facilityId &&
                walkIn.startsAt < slot.endsAt &&
                walkIn.endsAt > slot.startsAt,
            ).length,
        }))
        // A previous generator could leave half-hour-shifted slots after the
        // schedule was corrected. Hide only unprotected stale slots; a slot
        // with a booking or active hold remains visible for safe handling.
        .filter(
          ({ slot }) =>
            operational.has(slot.id) ||
            slot.bookedQuantity > 0 ||
            (holds.get(slot.id) ?? 0) > 0,
        )
        .filter((item) => item.availableQuantity > 0);
      return {
        items: availableSlots.map(({ slot, availableQuantity }) => ({
          slotId: slot.id,
          facilityId: slot.facilityId,
          startsAt: slot.startsAt,
          endsAt: slot.endsAt,
          availableQuantity,
          pricePaise: slot.pricePaise.toString(),
          currency: "INR",
        })),
        pagination: { total: availableSlots.length },
      };
    });
  }

  private resourceServices(facilityIds: string[]) {
    if (!facilityIds.length) return Promise.resolve([]);
    return this.prisma.partnerVenueService.findMany({
      where: {
        facilityId: { in: facilityIds },
        status: "APPROVED",
        isActive: true,
      },
      select: {
        facilityId: true,
        onboardingData: true,
        answers: {
          select: {
            answer: true,
            question: { select: { question: true } },
          },
        },
      },
    });
  }

  private resourceCount(
    service:
      | {
          onboardingData: unknown;
          answers: Array<{
            answer: unknown;
            question: { question: string };
          }>;
        }
      | null
      | undefined,
  ) {
    if (!service) return 1;
    const data =
      service.onboardingData &&
      typeof service.onboardingData === "object" &&
      !Array.isArray(service.onboardingData)
        ? (service.onboardingData as Record<string, unknown>)
        : {};
    if (Array.isArray(data.courts) && data.courts.length) {
      return data.courts.length;
    }
    const savedCount = service.answers.reduce((count, item) => {
      const question = item.question.question.toLowerCase();
      const asksForTotal =
        question.includes("no.") ||
        question.includes("number") ||
        question.includes("total");
      const namesResource = ["court", "turf", "net", "table", "ground"].some(
        (name) => question.includes(name),
      );
      const answer = Number(item.answer);
      return asksForTotal &&
        namesResource &&
        Number.isFinite(answer) &&
        answer > 0
        ? answer
        : count;
    }, 0);
    return (
      Number(data.numberOfCourt ?? data.totalCourts ?? 0) || savedCount || 1
    );
  }

  private async partnerAvailabilityForFacilities(
    venueId: string,
    facilityIds: string[],
  ) {
    if (!facilityIds.length) return [];
    return this.prisma.$queryRaw<
      Array<{
        facility_id: string;
        day: string;
        open_time: string;
        close_time: string;
        duration_minutes: number | null;
      }>
    >`
      select pvs.facility_id, a.day, a.open_time, a.close_time,
             coalesce(pvs.min_duration_minutes, pvs.duration_minutes, 60) as duration_minutes
      from partner_venue_services pvs
      join partner_venue_availability a
        on a.venue_id = pvs.venue_id
       and a.service_category_id = pvs.service_category_id
      where pvs.venue_id = ${venueId}::uuid
        and pvs.facility_id in (${Prisma.join(facilityIds.map((id) => Prisma.sql`${id}::uuid`))})
        and pvs.status = 'APPROVED'
        and pvs.is_active = true
    `;
  }

  private operationalSlotIds(
    slots: Array<{
      id: string;
      facilityId: string;
      startsAt: Date;
      endsAt: Date;
    }>,
    windows: Array<{
      facility_id: string;
      day: string;
      open_time: string;
      close_time: string;
      duration_minutes: number | null;
    }>,
  ) {
    const ids: string[] = [];
    for (const slot of slots) {
      const localStart = new Date(slot.startsAt.getTime() + 330 * 60_000);
      const localEnd = new Date(slot.endsAt.getTime() + 330 * 60_000);
      const day = [
        "sunday",
        "monday",
        "tuesday",
        "wednesday",
        "thursday",
        "friday",
        "saturday",
      ][localStart.getUTCDay()];
      const start = localStart.getUTCHours() * 60 + localStart.getUTCMinutes();
      const end = localEnd.getUTCHours() * 60 + localEnd.getUTCMinutes();
      const duration = end - start;
      if (
        windows.some((window) => {
          const open = this.partnerTimeToMinutes(window.open_time);
          const close = this.partnerTimeToMinutes(window.close_time);
          const configured = Number(window.duration_minutes ?? 60);
          return (
            window.facility_id === slot.facilityId &&
            window.day.toLowerCase() === day &&
            open !== null &&
            close !== null &&
            start >= open &&
            end <= close &&
            duration === configured &&
            (start - open) % configured === 0
          );
        })
      )
        ids.push(slot.id);
    }
    return ids;
  }

  private partnerTimeToMinutes(value: string) {
    const match = value.trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$/i);
    if (!match) return null;
    let hour = Number(match[1]);
    const minute = Number(match[2] ?? 0);
    const meridiem = match[3]?.toUpperCase();
    if (minute > 59 || hour > 23) return null;
    if (meridiem) {
      if (hour < 1 || hour > 12) return null;
      if (meridiem === "AM" && hour === 12) hour = 0;
      if (meridiem === "PM" && hour !== 12) hour += 12;
    }
    return hour * 60 + minute;
  }

  /** Convert YYYY-MM-DD in the venue's configured (currently IST) timezone
   * into the UTC instant representing local midnight. */
  private istDateKeyToUtc(date?: string) {
    const key = date ?? this.istDateKey(new Date());
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const utc = new Date(Date.UTC(year, month - 1, day, -5, -30));
    const local = new Date(utc.getTime() + 330 * 60_000);
    if (
      local.getUTCFullYear() !== year ||
      local.getUTCMonth() !== month - 1 ||
      local.getUTCDate() !== day
    )
      return null;
    return utc;
  }

  private istDateKey(now: Date) {
    const ist = new Date(now.getTime() + 330 * 60_000);
    return `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, "0")}-${String(ist.getUTCDate()).padStart(2, "0")}`;
  }

  async createAttempt(
    userId: string,
    idempotencyKey: string | undefined,
    slotId: string,
    quantity: number,
  ) {
    if (!idempotencyKey)
      throw new BadRequestException("Idempotency-Key is required");
    if (quantity !== 1)
      throw new BadRequestException(
        "Exactly one court can be booked per attempt",
      );
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.bookingAttempt.findUnique({
        where: { userId_idempotencyKey: { userId, idempotencyKey } },
      });
      if (existing) return this.toAttemptResponse(existing);

      await tx.$queryRaw`SELECT id FROM slots WHERE id = ${slotId}::uuid FOR UPDATE`;
      const slot = await tx.slot.findUnique({
        where: { id: slotId },
        include: {
          facility: {
            include: {
              partnerServices: {
                where: { status: "APPROVED", isActive: true },
                select: { id: true },
              },
              venue: {
                include: {
                  partnerProfile: {
                    select: { id: true, city: true, state: true },
                  },
                },
              },
              activity: {
                select: {
                  status: true,
                  venueActivities: {
                    where: { status: "APPROVED" },
                    select: { venueId: true },
                  },
                },
              },
            },
          },
        },
      });
      if (
        !slot ||
        slot.status !== "AVAILABLE" ||
        slot.startsAt <= new Date() ||
        slot.facility.venue.status !== "PUBLISHED" ||
        !slot.facility.venue.bookingAccept ||
        slot.facility.partnerServices.length === 0 ||
        slot.facility.activity.status !== "PUBLISHED" ||
        !slot.facility.activity.venueActivities.some(
          (link) => link.venueId === slot.facility.venueId,
        )
      )
        throw new BadRequestException("Slot is not bookable");
      const active = await tx.bookingAttempt.aggregate({
        where: {
          slotId,
          status: {
            in: [AttemptStatus.HELD, AttemptStatus.PAYMENT_PROCESSING],
          },
          expiresAt: { gt: new Date() },
        },
        _sum: { quantity: true },
      });
      const [service, walkIns] = await Promise.all([
        tx.partnerVenueService.findFirst({
          where: {
            facilityId: slot.facilityId,
            status: "APPROVED",
            isActive: true,
          },
          select: {
            onboardingData: true,
            answers: {
              select: {
                answer: true,
                question: { select: { question: true } },
              },
            },
          },
        }),
        tx.partnerWalkInReservation.count({
          where: {
            facilityId: slot.facilityId,
            status: "RESERVED",
            startsAt: { lt: slot.endsAt },
            endsAt: { gt: slot.startsAt },
          },
        }),
      ]);
      const available =
        this.resourceCount(service) -
        slot.bookedQuantity -
        (active._sum.quantity ?? 0) -
        walkIns;
      if (available < quantity)
        throw new ConflictException("Selected slot is no longer available");

      const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
      const policies = await this.financialPolicies.resolveForVenue(
        tx,
        slot.facility.venue.id,
        slot.facility.venue.partnerId,
        slot.facility.venue.partnerProfile?.state
          ? {
              countryCode: "IN",
              stateCode: slot.facility.venue.partnerProfile.state,
              cityCode: slot.facility.venue.cityCode,
            }
          : null,
      );
      const attempt = await tx.bookingAttempt.create({
        data: {
          userId,
          slotId,
          quantity,
          expiresAt,
          idempotencyKey,
          quoteSnapshot: buildFinancialQuote(
            slot.pricePaise * BigInt(quantity),
            0n,
            policies.partnerCommission,
            policies.customerPlatformFee,
          ),
        },
      });
      return this.toAttemptResponse(attempt);
    });
  }

  async getBookings(userId: string, status?: string, page = 1, limit = 20) {
    const validStatus =
      status && Object.values(BookingStatus).includes(status as BookingStatus)
        ? (status as BookingStatus)
        : undefined;
    const safePage = Math.max(1, Math.floor(page));
    const safeLimit = Math.min(100, Math.max(1, Math.floor(limit)));
    const where = { userId, ...(validStatus ? { status: validStatus } : {}) };
    const bookings = await timePerfStage(
      "bookings.db",
      () =>
        this.prisma.booking.findMany({
          where,
          orderBy: { startsAt: "desc" },
          skip: (safePage - 1) * safeLimit,
          take: safeLimit,
          select: {
            id: true,
            publicCode: true,
            status: true,
            rescheduleCount: true,
            startsAt: true,
            totalPaise: true,
            slot: {
              select: {
                startsAt: true,
                endsAt: true,
                facility: {
                  select: {
                    name: true,
                    venue: { select: { id: true, name: true, cityCode: true } },
                  },
                },
              },
            },
          },
        }),
      { status: validStatus ?? "ALL", page: safePage, limit: safeLimit },
    );
    const total = await timePerfStage("bookings.count", () =>
      this.prisma.booking.count({ where }),
    );
    return timeSyncPerfStage("bookings.serialize", () => ({
      items: bookings.map((booking) => ({
        ...booking,
        totalPaise: booking.totalPaise.toString(),
      })),
      pagination: {
        page: safePage,
        limit: safeLimit,
        total,
        totalPages: Math.ceil(total / safeLimit),
      },
    }));
  }

  async getAttempt(userId: string, attemptId: string) {
    const attempt = await this.prisma.bookingAttempt.findFirst({
      where: { id: attemptId, userId },
      select: {
        id: true,
        status: true,
        expiresAt: true,
        quoteSnapshot: true,
        booking: { select: { id: true, publicCode: true, status: true } },
      },
    });
    if (!attempt) throw new NotFoundException("Booking attempt not found");
    return {
      attemptId: attempt.id,
      status: attempt.status,
      expiresAt: attempt.expiresAt,
      quote: attempt.quoteSnapshot,
      booking: attempt.booking,
    };
  }

  async getBooking(userId: string, bookingId: string) {
    const booking = await this.prisma.booking.findFirst({
      where: { id: bookingId, userId },
      include: {
        slot: {
          include: {
            facility: {
              include: {
                activity: true,
                venue: {
                  include: {
                    partnerProfile: true,
                    partner: {
                      include: {
                        businessProfile: true,
                        users: {
                          include: {
                            user: { select: { name: true, phoneE164: true } },
                            staffProfile: true,
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        payments: true,
        events: { orderBy: { createdAt: "desc" } },
        attempt: { select: { quantity: true } },
        refunds: true,
      },
    });
    if (!booking) throw new NotFoundException("Booking not found");
    return JSON.parse(
      JSON.stringify(booking, (_key, value: unknown) =>
        typeof value === "bigint" ? value.toString() : value,
      ),
    ) as unknown;
  }

  async getPartnerBookings(userId: string, status?: string) {
    const validStatus =
      status && Object.values(BookingStatus).includes(status as BookingStatus)
        ? (status as BookingStatus)
        : undefined;
    const bookings = await this.prisma.booking.findMany({
      where: {
        ...(validStatus ? { status: validStatus } : {}),
        slot: {
          facility: { venue: { partner: { users: { some: { userId } } } } },
        },
      },
      orderBy: { startsAt: "desc" },
      take: 100,
      select: {
        id: true,
        publicCode: true,
        status: true,
        startsAt: true,
        totalPaise: true,
        user: { select: { id: true, name: true, phoneE164: true } },
        slot: {
          select: {
            startsAt: true,
            endsAt: true,
            facility: {
              select: {
                name: true,
                venue: { select: { id: true, name: true } },
              },
            },
          },
        },
      },
    });
    return bookings.map((booking) => ({
      ...booking,
      totalPaise: booking.totalPaise.toString(),
    }));
  }

  async getPartnerBooking(userId: string, bookingId: string) {
    const booking = await this.prisma.booking.findFirst({
      where: {
        id: bookingId,
        slot: {
          facility: { venue: { partner: { users: { some: { userId } } } } },
        },
      },
      include: {
        user: { select: { id: true, name: true, phoneE164: true } },
        slot: {
          include: {
            facility: {
              include: {
                activity: true,
                venue: {
                  include: {
                    partnerProfile: true,
                    partner: {
                      include: {
                        businessProfile: true,
                        users: {
                          include: {
                            user: { select: { name: true, phoneE164: true } },
                            staffProfile: true,
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        payments: true,
        events: { orderBy: { createdAt: "desc" } },
      },
    });
    if (!booking) throw new NotFoundException("Booking not found");
    return JSON.parse(
      JSON.stringify(booking, (_key, value: unknown) =>
        typeof value === "bigint" ? value.toString() : value,
      ),
    ) as unknown;
  }

  async getEligibleCoupons(userId: string, attemptId?: string) {
    let subtotal: bigint | undefined;
    if (attemptId) {
      const attempt = await this.prisma.bookingAttempt.findFirst({
        where: {
          id: attemptId,
          userId,
          status: AttemptStatus.HELD,
          expiresAt: { gt: new Date() },
        },
        select: { quantity: true, slot: { select: { pricePaise: true } } },
      });
      if (!attempt) throw new NotFoundException("Booking attempt not found");
      subtotal = attempt.slot.pricePaise * BigInt(attempt.quantity);
    }
    const coupons = await this.prisma.coupon.findMany({
      where: {
        minBookingPaise: subtotal === undefined ? undefined : { lte: subtotal },
        status: CouponStatus.ACTIVE,
        startsAt: { lte: new Date() },
        endsAt: { gt: new Date() },
      },
      select: {
        code: true,
        percentOff: true,
        amountOffPaise: true,
        minBookingPaise: true,
        perUserLimit: true,
        maxRedemptions: true,
        ...couponUsage(userId, attemptId),
        endsAt: true,
      },
    });
    return coupons.filter(hasRemainingUses).map((coupon) => ({
      code: coupon.code,
      percentOff: coupon.percentOff,
      endsAt: coupon.endsAt,
      minBookingPaise: coupon.minBookingPaise.toString(),
      perUserLimit: coupon.perUserLimit,
      amountOffPaise: coupon.amountOffPaise?.toString() ?? null,
    }));
  }

  applyCoupon(
    userId: string,
    attemptId: string,
    key: string | undefined,
    code: string,
  ) {
    if (typeof code !== "string" || !code.trim())
      throw new BadRequestException("Coupon code is required");
    return this.updateCoupon(userId, attemptId, key, code);
  }

  removeCoupon(userId: string, attemptId: string, key: string | undefined) {
    return this.updateCoupon(userId, attemptId, key, null);
  }

  async reschedule(
    userId: string,
    bookingId: string,
    idempotencyKey: string | undefined,
    newSlotId: string,
  ) {
    if (!idempotencyKey)
      throw new BadRequestException("Idempotency-Key is required");

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${bookingId}::uuid FOR UPDATE`;
      const booking = await tx.booking.findFirst({
        where: { id: bookingId, userId },
        include: {
          slot: { include: { facility: { select: { venueId: true } } } },
          attempt: true,
        },
      });
      if (!booking) throw new NotFoundException("Booking not found");
      if (booking.status !== BookingStatus.CONFIRMED)
        throw new ConflictException(
          "Only confirmed bookings can be rescheduled",
        );
      if (booking.rescheduleCount >= 1)
        throw new ConflictException("A booking can be rescheduled only once");
      if (booking.slotId === newSlotId)
        throw new BadRequestException("Replacement slot must be different");
      if (new Date() >= new Date(booking.startsAt.getTime() - 30 * 60 * 1000))
        throw new ConflictException(
          "Rescheduling is closed 30 minutes before the slot",
        );

      await tx.$queryRaw`SELECT id FROM slots WHERE id IN (${booking.slotId}::uuid, ${newSlotId}::uuid) FOR UPDATE`;
      const replacement = await tx.slot.findUnique({
        where: { id: newSlotId },
        include: { facility: { include: { venue: true } } },
      });
      if (
        !replacement ||
        replacement.status !== "AVAILABLE" ||
        replacement.startsAt <= new Date()
      )
        throw new ConflictException("Replacement slot is not available");
      if (replacement.facility.venueId !== booking.slot.facility.venueId)
        throw new ConflictException("Replacement slot must be at same venue");
      if (replacement.pricePaise !== booking.slot.pricePaise)
        throw new ConflictException(
          "Replacement slot must have the same price",
        );

      const quantity = booking.attempt?.quantity ?? 1;
      const held = await tx.bookingAttempt.aggregate({
        where: {
          slotId: newSlotId,
          status: {
            in: [AttemptStatus.HELD, AttemptStatus.PAYMENT_PROCESSING],
          },
          expiresAt: { gt: new Date() },
        },
        _sum: { quantity: true },
      });
      const [replacementService, replacementWalkIns] = await Promise.all([
        tx.partnerVenueService.findFirst({
          where: { facilityId: replacement.facilityId },
          select: {
            onboardingData: true,
            answers: {
              select: {
                answer: true,
                question: { select: { question: true } },
              },
            },
          },
        }),
        tx.partnerWalkInReservation.count({
          where: {
            facilityId: replacement.facilityId,
            status: "RESERVED",
            startsAt: { lt: replacement.endsAt },
            endsAt: { gt: replacement.startsAt },
          },
        }),
      ]);
      if (
        this.resourceCount(replacementService) -
          replacement.bookedQuantity -
          (held._sum.quantity ?? 0) -
          replacementWalkIns <
        quantity
      )
        throw new ConflictException("Replacement slot is no longer available");

      await tx.slot.update({
        where: { id: booking.slotId },
        data: { bookedQuantity: { decrement: quantity } },
      });
      await tx.slot.update({
        where: { id: newSlotId },
        data: { bookedQuantity: { increment: quantity } },
      });
      const updated = await tx.booking.update({
        where: { id: booking.id },
        data: {
          slotId: newSlotId,
          startsAt: replacement.startsAt,
          status: BookingStatus.CONFIRMED,
          rescheduleCount: { increment: 1 },
          events: {
            create: {
              fromStatus: BookingStatus.CONFIRMED,
              toStatus: BookingStatus.RESCHEDULED,
              actorId: userId,
              metadata: {
                previousSlotId: booking.slotId,
                replacementSlotId: newSlotId,
                idempotencyKey,
              },
            },
          },
        },
        select: {
          id: true,
          publicCode: true,
          status: true,
          rescheduleCount: true,
          startsAt: true,
          totalPaise: true,
        },
      });
      await tx.outboxEvent.create({
        data: {
          type: "BOOKING_RESCHEDULED",
          aggregateId: booking.id,
          payload: { bookingId: booking.id, userId },
        },
      });
      return { ...updated, totalPaise: updated.totalPaise.toString() };
    });
  }

  async cancel(
    userId: string,
    bookingId: string,
    idempotencyKey: string | undefined,
    reason?: string,
  ) {
    if (!idempotencyKey)
      throw new BadRequestException("Idempotency-Key is required");
    const refundPercentValue = this.config?.get<string>(
      "CANCELLATION_REFUND_PERCENT",
    );
    const refundPercent =
      refundPercentValue === undefined || refundPercentValue.trim() === ""
        ? 100
        : Number(refundPercentValue);
    if (
      refundPercent !== undefined &&
      (!Number.isInteger(refundPercent) ||
        refundPercent < 0 ||
        refundPercent > 100)
    ) {
      throw new BadRequestException("Invalid cancellation refund policy");
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${bookingId}::uuid FOR UPDATE`;
      const booking = await tx.booking.findFirst({
        where: { id: bookingId, userId },
        include: { slot: true, payments: true, attempt: true },
      });
      if (!booking) throw new NotFoundException("Booking not found");
      if (booking.status === BookingStatus.CANCELLED)
        return { bookingId, status: booking.status };
      if (
        booking.status !== BookingStatus.CONFIRMED &&
        booking.status !== BookingStatus.PENDING_PAYMENT
      ) {
        throw new ConflictException(
          "Booking cannot be cancelled in its current state",
        );
      }
      if (booking.startsAt <= new Date())
        throw new ConflictException("Booking cancellation is closed");
      const payment = booking.payments.find(
        (item) => item.status === "CAPTURED",
      );
      await tx.$queryRaw`SELECT id FROM slots WHERE id = ${booking.slotId}::uuid FOR UPDATE`;
      const quantity = booking.attempt?.quantity ?? 1;
      if (booking.status === BookingStatus.CONFIRMED) {
        await tx.slot.update({
          where: { id: booking.slotId },
          data: { bookedQuantity: { decrement: quantity } },
        });
      }
      const updated = await tx.booking.update({
        where: { id: booking.id },
        data: {
          status: BookingStatus.CANCELLED,
          events: {
            create: {
              fromStatus: String(booking.status),
              toStatus: BookingStatus.CANCELLED,
              actorId: userId,
              metadata: { reason: reason ?? null, idempotencyKey },
            },
          },
          ...(booking.attempt && booking.attempt.status === AttemptStatus.HELD
            ? { attempt: { update: { status: AttemptStatus.RELEASED } } }
            : {}),
        },
        select: { id: true, publicCode: true, status: true },
      });
      let refund: { amountPaise: string; status: string } | null = null;
      if (payment) {
        const amount =
          (payment.amountPaise * BigInt(refundPercent)) / BigInt(100);
        const record = await tx.refund.create({
          data: {
            bookingId: booking.id,
            paymentId: payment.id,
            amountPaise: amount,
          },
        });
        await tx.payment.update({
          where: { id: payment.id },
          data: { status: "REFUND_PENDING" },
        });
        refund = { amountPaise: amount.toString(), status: record.status };
      }
      await tx.outboxEvent.create({
        data: {
          type: "BOOKING_CANCELLED",
          aggregateId: booking.id,
          payload: { bookingId: booking.id, userId },
        },
      });
      return { booking: updated, refund };
    });
  }

  private async updateCoupon(
    userId: string,
    attemptId: string,
    key: string | undefined,
    code: string | null,
  ) {
    if (!key) throw new BadRequestException("Idempotency-Key is required");
    return this.prisma.$transaction(async (tx) => {
      const attempt = await tx.bookingAttempt.findFirst({
        where: {
          id: attemptId,
          userId,
          status: AttemptStatus.HELD,
          expiresAt: { gt: new Date() },
        },
        include: { slot: true },
      });
      if (!attempt) throw new NotFoundException("Booking attempt not found");
      const base = attempt.slot.pricePaise * BigInt(attempt.quantity);
      let discount = 0n;
      let couponId: string | null = null;
      let discountFunding: "UNCLASSIFIED" | "PLATFORM" | "PARTNER" | "SHARED" =
        "UNCLASSIFIED";
      let partnerFundingBps: number | null = null;
      if (code) {
        // Serialize competing holds for the last available redemption.
        const normalized = code.trim().toUpperCase();
        await tx.$queryRaw`SELECT id FROM coupons WHERE code = ${normalized} FOR UPDATE`;
        const coupon = await tx.coupon.findFirst({
          where: {
            code: normalized,
            status: CouponStatus.ACTIVE,
            startsAt: { lte: new Date() },
            endsAt: { gt: new Date() },
          },
          include: couponUsage(userId, attempt.id),
        });
        if (
          !coupon ||
          base < coupon.minBookingPaise ||
          !hasRemainingUses(coupon) ||
          (coupon.percentOff !== null &&
            (coupon.percentOff <= 0 || coupon.percentOff > 100))
        )
          throw new BadRequestException("Coupon is not eligible");
        couponId = coupon.id;
        discountFunding = coupon.discountFunding as typeof discountFunding;
        partnerFundingBps = coupon.partnerFundingBps;
        discount = coupon.percentOff
          ? (base * BigInt(coupon.percentOff)) / 100n
          : base < (coupon.amountOffPaise ?? 0n)
            ? base
            : (coupon.amountOffPaise ?? 0n);
      }
      const frozen = attempt.quoteSnapshot as {
        schemaVersion?: number;
        financial?: {
          partnerCommission?: AppliedFinancialPolicy;
          customerPlatformFee?: AppliedFinancialPolicy;
        };
      };
      if (
        frozen.schemaVersion !== 2 ||
        !frozen.financial?.partnerCommission ||
        !frozen.financial.customerPlatformFee
      )
        throw new ConflictException("Booking attempt uses an obsolete quote");
      const quote = buildFinancialQuote(
        base,
        discount,
        frozen.financial.partnerCommission,
        frozen.financial.customerPlatformFee,
        discountFunding,
        partnerFundingBps,
      );
      const updated = await tx.bookingAttempt.update({
        where: { id: attempt.id },
        data: { couponId, quoteSnapshot: quote },
      });
      return this.toAttemptResponse(updated);
    });
  }

  @Cron("*/30 * * * * *")
  async expireBookingAttempts(): Promise<void> {
    try {
      const expired = await this.prisma.bookingAttempt.findMany({
        where: {
          status: {
            in: [AttemptStatus.HELD, AttemptStatus.PAYMENT_PROCESSING],
          },
          expiresAt: { lte: new Date() },
        },
        select: { id: true },
      });
      if (!expired.length) return;
      await this.prisma.$transaction([
        this.prisma.bookingAttempt.updateMany({
          where: { id: { in: expired.map((item) => item.id) } },
          data: { status: AttemptStatus.EXPIRED },
        }),
        this.prisma.booking.updateMany({
          where: {
            attemptId: { in: expired.map((item) => item.id) },
            status: BookingStatus.PENDING_PAYMENT,
          },
          data: { status: BookingStatus.CANCELLED },
        }),
      ]);
    } catch {
      // Ignored; retry on next tick
    }
  }

  /** Marks confirmed bookings whose session has ended as COMPLETED.
   *  Runs every 10 min so the user never sees a stale CONFIRMED after the
   *  slot passed (SOW transition gap: CONFIRMED → COMPLETED cron). */
  @Cron("*/10 * * * * *")
  async completeFinishedBookings(): Promise<void> {
    try {
      const ended = await this.prisma.booking.findMany({
        where: {
          status: BookingStatus.CONFIRMED,
          slot: { endsAt: { lte: new Date() } },
        },
        select: { id: true },
      });
      if (!ended.length) return;
      await this.prisma.booking.updateMany({
        where: { id: { in: ended.map((item) => item.id) } },
        data: { status: BookingStatus.COMPLETED },
      });
    } catch {
      // Ignored; retry on next tick
    }
  }

  private toAttemptResponse(attempt: {
    id: string;
    status: AttemptStatus;
    expiresAt: Date;
    quoteSnapshot: Prisma.JsonValue;
  }) {
    return {
      attemptId: attempt.id,
      status: attempt.status,
      expiresAt: attempt.expiresAt,
      quote: attempt.quoteSnapshot,
    };
  }
}
