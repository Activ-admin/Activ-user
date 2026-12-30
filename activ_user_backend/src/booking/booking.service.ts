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
import { randomUUID } from "node:crypto";
import { PrismaService } from "../database/prisma.service";
import { ConfigService } from "@nestjs/config";
import {
  recordPerfStage,
  timePerfStage,
  timeSyncPerfStage,
} from "../common/perf-timing";
import {
  AppliedFinancialPolicy,
  buildFinancialQuote,
  FinancialPolicyService,
  mergePartnerTaxProfile,
} from "./financial-policy.service";
import { calculateDynamicSubtotal } from "./booking-pricing";
import {
  cancellationEligibility,
  frozenRefundBreakdown,
  FrozenRefundBreakdown,
} from "./cancellation-policy";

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
  return (
    (c.maxRedemptions === null || reserved < c.maxRedemptions) &&
    c.redemptions.length + c.attempts.length < c.perUserLimit
  );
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
      () => {
        const allocations = (this.prisma as any).bookingAttemptAllocation;
        return allocations?.groupBy
          ? allocations.groupBy({
              by: ["slotId"],
              where: {
                slotId: { in: slots.map((slot) => slot.id) },
                attempt: {
                  status: {
                    in: [AttemptStatus.HELD, AttemptStatus.PAYMENT_PROCESSING],
                  },
                  expiresAt: { gt: new Date() },
                },
              },
              _sum: { inventoryQuantity: true },
            })
          : this.prisma.bookingAttempt.groupBy({
              by: ["slotId"],
              where: {
                slotId: { in: slots.map((slot) => slot.id) },
                status: {
                  in: [AttemptStatus.HELD, AttemptStatus.PAYMENT_PROCESSING],
                },
                expiresAt: { gt: new Date() },
              },
              _sum: { quantity: true },
            });
      },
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
        select: {
          facilityId: true,
          startsAt: true,
          endsAt: true,
          participantCount: true,
          resourceQuantity: true,
        },
      }),
    ]);
    const configuredWindows = await this.partnerAvailabilityForFacilities(
      venueId,
      slots.map((slot) => slot.facilityId),
    );

    return timeSyncPerfStage("booking.venueAvailability.serialize", () => {
      const holds = new Map(
        (activeHolds as any[]).map((hold) => [
          hold.slotId,
          hold._sum.inventoryQuantity ?? hold._sum.quantity ?? 0,
        ]),
      );
      const resourceCounts = new Map(
        resourceServices.map((service) => [
          service.facilityId,
          service.bookingConfigEnabled && service.resourceCount
            ? service.resourceCount
            : this.resourceCount(service),
        ]),
      );
      const bookingConfigs = new Map(
        resourceServices
          .filter((service) => service.bookingConfigEnabled)
          .map((service) => [service.facilityId, service]),
      );
      const operational = new Set(
        this.operationalSlotIds(slots, configuredWindows),
      );
      const availableSlots = slots
        .map((slot) => ({
          slot,
          availableQuantity:
            (bookingConfigs.get(slot.facilityId)?.inventoryType ===
            "PARTICIPANT"
              ? slot.capacity
              : (resourceCounts.get(slot.facilityId) ?? 1)) -
            slot.bookedQuantity -
            (holds.get(slot.id) ?? 0) -
            walkIns
              .filter(
                (walkIn) =>
                  walkIn.facilityId === slot.facilityId &&
                  walkIn.startsAt < slot.endsAt &&
                  walkIn.endsAt > slot.startsAt,
              )
              .reduce(
                (sum, walkIn) =>
                  sum +
                  (bookingConfigs.get(slot.facilityId)?.inventoryType ===
                  "PARTICIPANT"
                    ? walkIn.participantCount
                    : walkIn.resourceQuantity),
                0,
              ),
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
        .filter((item) => {
          const config = bookingConfigs.get(item.slot.facilityId);
          const minimum =
            config?.inventoryType === "PARTICIPANT"
              ? (config.minParticipants ?? 1)
              : (config?.minResourceQuantity ?? 1);
          return item.availableQuantity >= minimum;
        });
      return {
        items: availableSlots.map(({ slot, availableQuantity }) => {
          const config = bookingConfigs.get(slot.facilityId);
          const validDurationMinutes: number[] = [];
          const consecutiveSlotIdsByDuration: Record<string, string[]> = {};
          const maxBookableQuantityByDuration: Record<string, number> = {};
          const previewSubtotalPaiseByDuration: Record<string, string> = {};
          if (config) {
            const facilitySlots = availableSlots
              .filter(
                (item) =>
                  item.slot.facilityId === slot.facilityId &&
                  item.slot.startsAt >= slot.startsAt,
              )
              .sort(
                (left, right) =>
                  left.slot.startsAt.getTime() - right.slot.startsAt.getTime(),
              );
            let end = slot.endsAt;
            for (let index = 0; index < facilitySlots.length; index++) {
              const next = facilitySlots[index].slot;
              if (index > 0 && next.startsAt.getTime() !== end.getTime()) break;
              end = next.endsAt;
              const duration = Math.round(
                (end.getTime() - slot.startsAt.getTime()) / 60_000,
              );
              const min =
                config.minDurationMinutes ?? config.baseSlotMinutes ?? duration;
              const max = config.maxDurationMinutes ?? min;
              const step =
                config.durationIncrementMinutes ??
                config.baseSlotMinutes ??
                duration;
              if (
                duration >= min &&
                duration <= max &&
                (duration - min) % step === 0
              ) {
                validDurationMinutes.push(duration);
                const selected = facilitySlots.slice(0, index + 1);
                consecutiveSlotIdsByDuration[String(duration)] = selected.map(
                  (item) => item.slot.id,
                );
                maxBookableQuantityByDuration[String(duration)] = Math.min(
                  ...selected.map((item) => item.availableQuantity),
                );
                try {
                  previewSubtotalPaiseByDuration[String(duration)] =
                    calculateDynamicSubtotal({
                      chargeModel: config.chargeModel!,
                      pricingBasis: config.pricingBasis!,
                      billingIntervalMinutes: config.billingIntervalMinutes!,
                      participantCount: config.minParticipants!,
                      resourceQuantity: config.minResourceQuantity!,
                      intervals: selected.map((item) => ({
                        pricePaise: item.slot.pricePaise,
                        durationMinutes: Math.round(
                          (item.slot.endsAt.getTime() -
                            item.slot.startsAt.getTime()) /
                            60_000,
                        ),
                      })),
                    }).toString();
                } catch {
                  // Invalid pricing is rejected at activation/hold time; omit a misleading preview.
                }
              }
              if (!["SLOT", "HOUR"].includes(config.pricingBasis ?? "")) break;
              if (duration >= max) break;
            }
          }
          return {
            slotId: slot.id,
            facilityId: slot.facilityId,
            startsAt: slot.startsAt,
            endsAt: slot.endsAt,
            // Preserve the venue partner's configured player capacity for the
            // client-side participant selector, alongside remaining inventory.
            capacity: slot.capacity,
            availableQuantity,
            pricePaise: slot.pricePaise.toString(),
            currency: "INR",
            ...(config
              ? {
                  serviceId: config.id,
                  validDurationMinutes,
                  consecutiveSlotIdsByDuration,
                  maxBookableQuantityByDuration,
                  previewSubtotalPaiseByDuration,
                  availableResourceQuantity:
                    config.inventoryType === "RESOURCE"
                      ? availableQuantity
                      : config.resourceCount,
                  availableParticipantQuantity:
                    config.inventoryType === "PARTICIPANT"
                      ? availableQuantity
                      : config.maxParticipants,
                  bookingConfig: {
                    version: config.bookingConfigVersion,
                    chargeModel: config.chargeModel,
                    bookingMode: config.bookingMode,
                    pricingBasis: config.pricingBasis,
                    inventoryType: config.inventoryType,
                    resourceCount: config.resourceCount,
                    resourceLabelSingular: config.resourceLabelSingular,
                    resourceLabelPlural: config.resourceLabelPlural,
                    minParticipants: config.minParticipants,
                    maxParticipants: config.maxParticipants,
                    maxParticipantsPerResource:
                      config.maxParticipantsPerResource,
                    minResourceQuantity: config.minResourceQuantity,
                    maxResourceQuantity: config.maxResourceQuantity,
                    baseSlotMinutes: config.baseSlotMinutes,
                    minDurationMinutes: config.minDurationMinutes,
                    maxDurationMinutes: config.maxDurationMinutes,
                    durationIncrementMinutes: config.durationIncrementMinutes,
                    billingIntervalMinutes: config.billingIntervalMinutes,
                  },
                }
              : {}),
          };
        }),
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
        id: true,
        facilityId: true,
        onboardingData: true,
        bookingConfigEnabled: true,
        bookingConfigVersion: true,
        inventoryType: true,
        chargeModel: true,
        bookingMode: true,
        pricingBasis: true,
        resourceLabelSingular: true,
        resourceLabelPlural: true,
        resourceCount: true,
        minParticipants: true,
        maxParticipants: true,
        maxParticipantsPerResource: true,
        minResourceQuantity: true,
        maxResourceQuantity: true,
        minDurationMinutes: true,
        maxDurationMinutes: true,
        baseSlotMinutes: true,
        durationIncrementMinutes: true,
        billingIntervalMinutes: true,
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
    return timePerfStage("booking.attempt.transaction", () =>
      this.prisma.$transaction(
        async (tx) => {
          const existing = await tx.bookingAttempt.findUnique({
            where: { userId_idempotencyKey: { userId, idempotencyKey } },
            include: {
              allocations: {
                include: { slot: true },
                orderBy: { sortOrder: "asc" },
              },
            },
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
                      partner: { include: { businessProfile: true } },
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
          const gstConfig = this.financialPolicies.gstConfigForTransaction
            ? await this.financialPolicies.gstConfigForTransaction(
                tx,
                userId,
                mergePartnerTaxProfile(
                  slot.facility.venue.partner?.businessProfile,
                  slot.facility.venue.partnerProfile,
                ),
              )
            : ((this.financialPolicies as any).gstConfig?.() ?? {
                enabled: false,
                jurisdiction: "INTRA_STATE",
              });
          const policies = await timePerfStage(
            "booking.financialPolicies.resolve",
            () =>
              this.financialPolicies.resolveForVenue(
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
                slot.facility.activityId,
              ),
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
                "UNCLASSIFIED",
                null,
                gstConfig,
              ),
              allocations: {
                create: {
                  slotId,
                  inventoryQuantity: quantity,
                  unitPricePaise: slot.pricePaise,
                  sortOrder: 0,
                },
              },
            },
            include: {
              allocations: {
                include: { slot: true },
                orderBy: { sortOrder: "asc" },
              },
            },
          });
          return this.toAttemptResponse(attempt);
        },
        { maxWait: 5_000, timeout: 15_000 },
      ),
    );
  }

  async createDynamicAttempt(
    userId: string,
    idempotencyKey: string | undefined,
    input: {
      serviceId: string;
      startSlotId: string;
      durationMinutes: number;
      participantCount: number;
      resourceQuantity: number;
      occurrenceQuantity?: number;
      configVersion: number;
    },
  ) {
    if (!idempotencyKey)
      throw new BadRequestException("Idempotency-Key is required");
    return timePerfStage("booking.dynamicAttempt.transaction", () =>
      this.prisma.$transaction(
        async (tx) => {
          const existing = await tx.bookingAttempt.findUnique({
            where: { userId_idempotencyKey: { userId, idempotencyKey } },
            include: {
              allocations: {
                include: { slot: true },
                orderBy: { sortOrder: "asc" },
              },
            },
          });
          if (existing) return this.toAttemptResponse(existing);

          await tx.$queryRaw`SELECT id FROM partner_venue_services WHERE id = ${input.serviceId}::uuid FOR SHARE`;
          const service = await tx.partnerVenueService.findFirst({
            where: {
              id: input.serviceId,
              bookingConfigEnabled: true,
              status: "APPROVED",
              isActive: true,
            },
            include: {
              facility: {
                include: {
                  venue: {
                    include: {
                      partnerProfile: true,
                      partner: { include: { businessProfile: true } },
                    },
                  },
                  activity: { include: { venueActivities: true } },
                },
              },
            },
          });
          if (!service?.facility)
            throw new BadRequestException(
              "Dynamic booking is not enabled for this activity",
            );
          const facility = service.facility;
          if (
            service.facility.venue.status !== "PUBLISHED" ||
            !service.facility.venue.bookingAccept ||
            service.facility.activity.status !== "PUBLISHED" ||
            !service.facility.activity.venueActivities.some(
              (link) =>
                link.venueId === service.facility!.venueId &&
                link.status === "APPROVED",
            )
          )
            throw new BadRequestException("Activity is not currently bookable");
          if (service.bookingConfigVersion !== input.configVersion)
            throw new ConflictException(
              "Booking configuration changed; refresh availability",
            );
          const required = [
            service.chargeModel,
            service.bookingMode,
            service.pricingBasis,
            service.inventoryType,
            service.resourceCount,
            service.minParticipants,
            service.maxParticipants,
            service.minResourceQuantity,
            service.maxResourceQuantity,
            service.baseSlotMinutes,
            service.durationIncrementMinutes,
            service.billingIntervalMinutes,
          ];
          if (required.some((value) => value == null))
            throw new BadRequestException(
              "Activity booking configuration is incomplete",
            );
          if (
            input.participantCount < service.minParticipants! ||
            input.participantCount > service.maxParticipants!
          )
            throw new BadRequestException(
              "Participant count is outside the configured range",
            );
          if (
            input.resourceQuantity < service.minResourceQuantity! ||
            input.resourceQuantity > service.maxResourceQuantity!
          )
            throw new BadRequestException(
              "Resource quantity is outside the configured range",
            );
          if (
            service.maxParticipantsPerResource &&
            input.participantCount >
              input.resourceQuantity * service.maxParticipantsPerResource
          )
            throw new BadRequestException(
              "Participant count exceeds the selected resource capacity",
            );
          const minDuration =
            service.minDurationMinutes ?? service.baseSlotMinutes!;
          const maxDuration = service.maxDurationMinutes ?? minDuration;
          if (
            input.durationMinutes < minDuration ||
            input.durationMinutes > maxDuration ||
            (input.durationMinutes - minDuration) %
              service.durationIncrementMinutes! !==
              0
          )
            throw new BadRequestException(
              "Duration is outside the configured range",
            );

          const start = await tx.slot.findFirst({
            where: { id: input.startSlotId, facilityId: service.facilityId! },
          });
          if (!start)
            throw new BadRequestException(
              "Start slot does not belong to this activity",
            );
          const desiredEnd = new Date(
            start.startsAt.getTime() + input.durationMinutes * 60_000,
          );
          const slots = await tx.slot.findMany({
            where: {
              facilityId: service.facilityId!,
              status: "AVAILABLE",
              startsAt: { gte: start.startsAt, lt: desiredEnd },
            },
            orderBy: { startsAt: "asc" },
          });
          if (
            !slots.length ||
            slots[0].id !== start.id ||
            slots[slots.length - 1].endsAt.getTime() !== desiredEnd.getTime()
          )
            throw new ConflictException(
              "A continuous interval is not available",
            );
          for (let index = 0; index < slots.length; index++) {
            if (
              slots[index].endsAt <= slots[index].startsAt ||
              (index > 0 &&
                slots[index - 1].endsAt.getTime() !==
                  slots[index].startsAt.getTime())
            )
              throw new ConflictException(
                "A continuous interval is not available",
              );
          }
          const lockIds = slots.map((slot) => slot.id).sort();
          await tx.$queryRaw`SELECT id FROM slots WHERE id IN (${Prisma.join(lockIds.map((id) => Prisma.sql`${id}::uuid`))}) ORDER BY id FOR UPDATE`;

          const inventoryQuantity =
            service.inventoryType === "PARTICIPANT"
              ? input.participantCount
              : input.resourceQuantity;
          const [holds, walkIns] = await Promise.all([
            tx.bookingAttemptAllocation.groupBy({
              by: ["slotId"],
              where: {
                slotId: { in: lockIds },
                attempt: {
                  status: {
                    in: [AttemptStatus.HELD, AttemptStatus.PAYMENT_PROCESSING],
                  },
                  expiresAt: { gt: new Date() },
                },
              },
              _sum: { inventoryQuantity: true },
            }),
            tx.partnerWalkInReservation.findMany({
              where: {
                facilityId: service.facilityId!,
                status: "RESERVED",
                startsAt: { lt: desiredEnd },
                endsAt: { gt: start.startsAt },
              },
              select: {
                startsAt: true,
                endsAt: true,
                participantCount: true,
                resourceQuantity: true,
              },
            }),
          ]);
          const heldBySlot = new Map(
            holds.map((hold) => [
              hold.slotId,
              hold._sum.inventoryQuantity ?? 0,
            ]),
          );
          for (const slot of slots) {
            const walkInQuantity = walkIns
              .filter(
                (item) =>
                  item.startsAt < slot.endsAt && item.endsAt > slot.startsAt,
              )
              .reduce(
                (sum, item) =>
                  sum +
                  (service.inventoryType === "PARTICIPANT"
                    ? item.participantCount
                    : item.resourceQuantity),
                0,
              );
            const capacity =
              service.inventoryType === "PARTICIPANT"
                ? slot.capacity
                : service.resourceCount!;
            if (
              capacity -
                slot.bookedQuantity -
                (heldBySlot.get(slot.id) ?? 0) -
                walkInQuantity <
              inventoryQuantity
            )
              throw new ConflictException(
                "Selected interval is no longer available",
              );
          }

          let subtotalPaise: bigint;
          try {
            subtotalPaise = calculateDynamicSubtotal({
              chargeModel: service.chargeModel!,
              pricingBasis: service.pricingBasis!,
              billingIntervalMinutes: service.billingIntervalMinutes!,
              participantCount: input.participantCount,
              resourceQuantity: input.resourceQuantity,
              occurrenceQuantity: input.occurrenceQuantity ?? 1,
              intervals: slots.map((slot) => ({
                pricePaise: slot.pricePaise,
                durationMinutes: Math.round(
                  (slot.endsAt.getTime() - slot.startsAt.getTime()) / 60_000,
                ),
              })),
            });
          } catch (error) {
            throw new BadRequestException(
              error instanceof Error
                ? error.message
                : "Invalid pricing configuration",
            );
          }
          const policies = await timePerfStage(
            "booking.financialPolicies.resolve",
            () =>
              this.financialPolicies.resolveForVenue(
                tx,
                facility.venue.id,
                facility.venue.partnerId,
                facility.venue.partnerProfile?.state
                  ? {
                      countryCode: "IN",
                      stateCode: facility.venue.partnerProfile.state,
                      cityCode: facility.venue.cityCode,
                    }
                  : null,
                facility.activityId,
              ),
          );
          const gstConfig = this.financialPolicies.gstConfigForTransaction
            ? await this.financialPolicies.gstConfigForTransaction(
                tx,
                userId,
                mergePartnerTaxProfile(
                  facility.venue.partner?.businessProfile,
                  facility.venue.partnerProfile,
                ),
              )
            : ((this.financialPolicies as any).gstConfig?.() ?? {
                enabled: false,
                jurisdiction: "INTRA_STATE",
              });
          const attempt = await tx.bookingAttempt.create({
            data: {
              userId,
              slotId: start.id,
              quantity: inventoryQuantity,
              participantCount: input.participantCount,
              resourceQuantity: input.resourceQuantity,
              occurrenceQuantity: input.occurrenceQuantity ?? 1,
              durationMinutes: input.durationMinutes,
              bookingConfigVersion: service.bookingConfigVersion,
              chargeModelSnapshot: service.chargeModel,
              pricingBasisSnapshot: service.pricingBasis,
              expiresAt: new Date(Date.now() + 10 * 60_000),
              idempotencyKey,
              quoteSnapshot: buildFinancialQuote(
                subtotalPaise,
                0n,
                policies.partnerCommission,
                policies.customerPlatformFee,
                "UNCLASSIFIED",
                null,
                gstConfig,
              ),
              allocations: {
                create: slots.map((slot, sortOrder) => ({
                  slotId: slot.id,
                  inventoryQuantity,
                  unitPricePaise: slot.pricePaise,
                  sortOrder,
                })),
              },
            },
            include: {
              allocations: {
                include: { slot: true },
                orderBy: { sortOrder: "asc" },
              },
            },
          });
          return this.toAttemptResponse(attempt);
        },
        { maxWait: 5_000, timeout: 15_000 },
      ),
    );
  }

  /**
   * Releases a checkout hold without deleting its audit trail or financial
   * snapshot. The attempt row is locked so this is serialized with payment
   * order creation; only a still-unpaid HELD attempt can transition here.
   */
  async releaseAttempt(userId: string, attemptId: string) {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM booking_attempts WHERE id = ${attemptId}::uuid FOR UPDATE`;
        const attempt = await tx.bookingAttempt.findFirst({
          where: { id: attemptId, userId },
          select: {
            id: true,
            slotId: true,
            status: true,
            expiresAt: true,
            booking: {
              select: { id: true, payments: { select: { id: true } } },
            },
          },
        });
        if (!attempt) throw new NotFoundException("Booking attempt not found");

        // Keep this lock aligned with attempt creation and payment order
        // creation so a release cannot race slot consumption.
        await tx.$queryRaw`SELECT id FROM slots WHERE id = ${attempt.slotId}::uuid FOR UPDATE`;

        if (
          attempt.status === AttemptStatus.RELEASED ||
          attempt.status === AttemptStatus.EXPIRED
        ) {
          return {
            attemptId: attempt.id,
            status: attempt.status,
            alreadyReleased: true,
          };
        }
        if (attempt.status !== AttemptStatus.HELD || attempt.booking) {
          throw new ConflictException(
            "Booking attempt is already being processed",
          );
        }
        await tx.bookingAttempt.update({
          where: { id: attempt.id },
          data: { status: AttemptStatus.RELEASED },
        });
        return {
          attemptId: attempt.id,
          status: AttemptStatus.RELEASED,
          released: true,
        };
      },
      { maxWait: 5_000, timeout: 15_000 },
    );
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
            participantCount: true,
            resourceQuantity: true,
            durationMinutes: true,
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
        participantCount: true,
        resourceQuantity: true,
        occurrenceQuantity: true,
        durationMinutes: true,
        bookingConfigVersion: true,
        allocations: { include: { slot: true }, orderBy: { sortOrder: "asc" } },
        booking: { select: { id: true, publicCode: true, status: true } },
      },
    });
    if (!attempt) throw new NotFoundException("Booking attempt not found");
    return {
      attemptId: attempt.id,
      status: attempt.status,
      expiresAt: attempt.expiresAt,
      quote: attempt.quoteSnapshot,
      participantCount: attempt.participantCount,
      resourceQuantity: attempt.resourceQuantity,
      occurrenceQuantity: attempt.occurrenceQuantity,
      durationMinutes: attempt.durationMinutes,
      configVersion: attempt.bookingConfigVersion,
      allocations: attempt.allocations.map((allocation) => ({
        slotId: allocation.slotId,
        inventoryQuantity: allocation.inventoryQuantity,
        unitPricePaise: allocation.unitPricePaise.toString(),
        startsAt: allocation.slot.startsAt,
        endsAt: allocation.slot.endsAt,
      })),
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
        allocations: { include: { slot: true }, orderBy: { sortOrder: "asc" } },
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
          allocations: true,
        },
      });
      if (!booking) throw new NotFoundException("Booking not found");
      if (booking.status !== BookingStatus.CONFIRMED)
        throw new ConflictException(
          "Only confirmed bookings can be rescheduled",
        );
      if (booking.rescheduleCount >= 1)
        throw new ConflictException("A booking can be rescheduled only once");
      if (booking.allocations.length > 1)
        throw new ConflictException(
          "Multi-slot bookings require the versioned reschedule endpoint",
        );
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

  async rescheduleDynamic(
    userId: string,
    bookingId: string,
    idempotencyKey: string | undefined,
    input: { serviceId: string; startSlotId: string; configVersion: number },
  ) {
    if (!idempotencyKey)
      throw new BadRequestException("Idempotency-Key is required");
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${bookingId}::uuid FOR UPDATE`;
      const booking = await tx.booking.findFirst({
        where: { id: bookingId, userId },
        include: {
          allocations: {
            include: { slot: true },
            orderBy: { sortOrder: "asc" },
          },
        },
      });
      if (!booking) throw new NotFoundException("Booking not found");
      if (booking.status !== BookingStatus.CONFIRMED)
        throw new ConflictException(
          "Only confirmed bookings can be rescheduled",
        );
      if (booking.rescheduleCount >= 1)
        throw new ConflictException("A booking can be rescheduled only once");
      if (
        !booking.durationMinutes ||
        !booking.participantCount ||
        !booking.resourceQuantity ||
        !booking.bookingConfigVersion
      )
        throw new ConflictException(
          "This booking uses the legacy reschedule contract",
        );
      if (new Date() >= new Date(booking.startsAt.getTime() - 30 * 60_000))
        throw new ConflictException(
          "Rescheduling is closed 30 minutes before the slot",
        );
      await tx.$queryRaw`SELECT id FROM partner_venue_services WHERE id = ${input.serviceId}::uuid FOR SHARE`;
      const service = await tx.partnerVenueService.findFirst({
        where: {
          id: input.serviceId,
          bookingConfigEnabled: true,
          status: "APPROVED",
          isActive: true,
        },
        include: { facility: { include: { venue: true } } },
      });
      if (
        !service?.facility ||
        service.bookingConfigVersion !== input.configVersion
      )
        throw new ConflictException(
          "Booking configuration changed; refresh availability",
        );
      if (
        service.bookingConfigVersion !== booking.bookingConfigVersion ||
        service.chargeModel !== booking.chargeModelSnapshot ||
        service.pricingBasis !== booking.pricingBasisSnapshot
      )
        throw new ConflictException(
          "The original booking configuration is no longer available",
        );
      const start = await tx.slot.findFirst({
        where: { id: input.startSlotId, facilityId: service.facilityId! },
      });
      if (!start || start.startsAt <= new Date())
        throw new ConflictException("Replacement start slot is not available");
      const desiredEnd = new Date(
        start.startsAt.getTime() + booking.durationMinutes * 60_000,
      );
      const replacements = await tx.slot.findMany({
        where: {
          facilityId: service.facilityId!,
          status: "AVAILABLE",
          startsAt: { gte: start.startsAt, lt: desiredEnd },
        },
        orderBy: { startsAt: "asc" },
      });
      if (
        !replacements.length ||
        replacements[0].id !== start.id ||
        replacements.at(-1)!.endsAt.getTime() !== desiredEnd.getTime()
      )
        throw new ConflictException(
          "A continuous replacement interval is not available",
        );
      for (let index = 1; index < replacements.length; index++)
        if (
          replacements[index - 1].endsAt.getTime() !==
          replacements[index].startsAt.getTime()
        )
          throw new ConflictException(
            "A continuous replacement interval is not available",
          );
      const oldAllocations = booking.allocations.length
        ? booking.allocations
        : [];
      if (!oldAllocations.length)
        throw new ConflictException("Booking allocation history is missing");
      const lockIds = [
        ...new Set([
          ...oldAllocations.map((item) => item.slotId),
          ...replacements.map((item) => item.id),
        ]),
      ].sort();
      await tx.$queryRaw`SELECT id FROM slots WHERE id IN (${Prisma.join(lockIds.map((id) => Prisma.sql`${id}::uuid`))}) ORDER BY id FOR UPDATE`;
      const inventoryQuantity =
        service.inventoryType === "PARTICIPANT"
          ? booking.participantCount
          : booking.resourceQuantity;
      const [holds, walkIns] = await Promise.all([
        tx.bookingAttemptAllocation.groupBy({
          by: ["slotId"],
          where: {
            slotId: { in: replacements.map((item) => item.id) },
            attempt: {
              status: {
                in: [AttemptStatus.HELD, AttemptStatus.PAYMENT_PROCESSING],
              },
              expiresAt: { gt: new Date() },
            },
          },
          _sum: { inventoryQuantity: true },
        }),
        tx.partnerWalkInReservation.findMany({
          where: {
            facilityId: service.facilityId!,
            status: "RESERVED",
            startsAt: { lt: desiredEnd },
            endsAt: { gt: start.startsAt },
          },
          select: {
            startsAt: true,
            endsAt: true,
            participantCount: true,
            resourceQuantity: true,
          },
        }),
      ]);
      const held = new Map(
        holds.map((item) => [item.slotId, item._sum.inventoryQuantity ?? 0]),
      );
      const current = new Map(
        oldAllocations.map((item) => [item.slotId, item.inventoryQuantity]),
      );
      for (const slot of replacements) {
        const walkInQuantity = walkIns
          .filter(
            (item) =>
              item.startsAt < slot.endsAt && item.endsAt > slot.startsAt,
          )
          .reduce(
            (sum, item) =>
              sum +
              (service.inventoryType === "PARTICIPANT"
                ? item.participantCount
                : item.resourceQuantity),
            0,
          );
        const capacity =
          service.inventoryType === "PARTICIPANT"
            ? slot.capacity
            : service.resourceCount!;
        if (
          slot.bookedQuantity -
            (current.get(slot.id) ?? 0) +
            (held.get(slot.id) ?? 0) +
            walkInQuantity +
            inventoryQuantity >
          capacity
        )
          throw new ConflictException(
            "Replacement interval is no longer available",
          );
      }
      let replacementSubtotal: bigint;
      try {
        replacementSubtotal = calculateDynamicSubtotal({
          chargeModel: service.chargeModel!,
          pricingBasis: service.pricingBasis!,
          billingIntervalMinutes: service.billingIntervalMinutes!,
          participantCount: booking.participantCount,
          resourceQuantity: booking.resourceQuantity,
          occurrenceQuantity: booking.occurrenceQuantity ?? 1,
          intervals: replacements.map((slot) => ({
            pricePaise: slot.pricePaise,
            durationMinutes: Math.round(
              (slot.endsAt.getTime() - slot.startsAt.getTime()) / 60_000,
            ),
          })),
        });
      } catch (error) {
        throw new BadRequestException(
          error instanceof Error
            ? error.message
            : "Invalid replacement pricing",
        );
      }
      if (replacementSubtotal !== booking.subtotalPaise)
        throw new ConflictException(
          "Replacement interval must have the same price",
        );
      for (const allocation of oldAllocations)
        await tx.slot.update({
          where: { id: allocation.slotId },
          data: { bookedQuantity: { decrement: allocation.inventoryQuantity } },
        });
      for (const slot of replacements)
        await tx.slot.update({
          where: { id: slot.id },
          data: { bookedQuantity: { increment: inventoryQuantity } },
        });
      await tx.bookingAllocation.deleteMany({ where: { bookingId } });
      await tx.bookingAllocation.createMany({
        data: replacements.map((slot, sortOrder) => ({
          bookingId,
          slotId: slot.id,
          inventoryQuantity,
          unitPricePaise: slot.pricePaise,
          sortOrder,
        })),
      });
      const updated = await tx.booking.update({
        where: { id: bookingId },
        data: {
          slotId: start.id,
          startsAt: start.startsAt,
          rescheduleCount: { increment: 1 },
          events: {
            create: {
              fromStatus: BookingStatus.CONFIRMED,
              toStatus: BookingStatus.RESCHEDULED,
              actorId: userId,
              metadata: {
                previousSlotIds: oldAllocations.map((item) => item.slotId),
                replacementSlotIds: replacements.map((item) => item.id),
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
          aggregateId: bookingId,
          payload: { bookingId, userId },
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
    options: {
      previewRefundEligible?: boolean;
      acceptChangedOutcome?: boolean;
    } = {},
  ): Promise<any> {
    if (!idempotencyKey)
      throw new BadRequestException("Idempotency-Key is required");
    return this.cancelInternal({
      bookingId,
      actorId: userId,
      ownerUserId: userId,
      idempotencyKey,
      reason,
      options,
    });
  }

  async cancelForAdmin(
    bookingId: string,
    actorId: string,
    reason?: string,
    options: {
      previewRefundEligible?: boolean;
      acceptChangedOutcome?: boolean;
    } = {},
  ): Promise<any> {
    return this.cancelInternal({
      bookingId,
      actorId,
      idempotencyKey: `admin-cancel:${bookingId}`,
      reason,
      options,
      adminCancellation: true,
    });
  }

  private async cancelInternal(input: {
    bookingId: string;
    actorId: string;
    ownerUserId?: string;
    idempotencyKey: string;
    reason?: string;
    options: {
      previewRefundEligible?: boolean;
      acceptChangedOutcome?: boolean;
    };
    adminCancellation?: boolean;
  }): Promise<any> {
    const { bookingId, actorId, ownerUserId, idempotencyKey, reason, options } =
      input;
    const transactionStartedAt = performance.now();
    const result = await this.prisma.$transaction(
      async (tx) => {
        recordPerfStage(
          "cancellation.transactionAcquisition",
          performance.now() - transactionStartedAt,
        );
        await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${bookingId}::uuid FOR UPDATE`;
        const booking = await tx.booking.findFirst({
          where: {
            id: bookingId,
            ...(ownerUserId ? { userId: ownerUserId } : {}),
          },
          include: {
            slot: true,
            payments: true,
            refunds: true,
            attempt: true,
            allocations: true,
          },
        });
        if (!booking) throw new NotFoundException("Booking not found");
        if (booking.status === BookingStatus.CANCELLED)
          return this.cancellationResult(booking, null, "ALREADY_CANCELLED");
        if (booking.status !== BookingStatus.CONFIRMED) {
          throw new ConflictException(
            booking.status === BookingStatus.PENDING_PAYMENT
              ? "Unpaid booking must use booking-attempt release"
              : "Booking cannot be cancelled in its current state",
          );
        }
        const now = new Date();
        const eligibility = timeSyncPerfStage(
          "cancellation.policyCalculation",
          () => cancellationEligibility(booking.startsAt, now),
        );
        if (!eligibility.cancellationAllowed)
          throw new ConflictException("Booking cancellation is closed");
        const payment = booking.payments.find(
          (item) => item.status === "CAPTURED",
        );
        if (!payment)
          throw new ConflictException(
            "Only confirmed paid bookings can be cancelled",
          );
        await timePerfStage(
          "cancellation.bookingFinanceAdvisoryLock",
          async () => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`booking-finance:${booking.id}`}))`;
          },
        );
        await timePerfStage("cancellation.paymentRefundLocks", async () => {
          await tx.$queryRaw`SELECT id FROM payments WHERE id = ${payment.id}::uuid FOR UPDATE`;
          await tx.$queryRaw`SELECT id FROM refunds WHERE payment_id = ${payment.id}::uuid FOR UPDATE`;
        });
        const previousRefundAmountPaise = booking.refunds
          .filter((refund) => refund.status !== "FAILED")
          .reduce((sum, refund) => sum + refund.amountPaise, 0n);
        if (previousRefundAmountPaise > 0n)
          throw new ConflictException(
            "A refund is already tracked for this booking",
          );
        const breakdown = timeSyncPerfStage(
          "cancellation.refundPolicyCalculation",
          () =>
            frozenRefundBreakdown({
              snapshot: booking.financialSnapshot,
              bookingSubtotalPaise: booking.subtotalPaise,
              bookingDiscountPaise: booking.discountPaise,
              capturedAmountPaise: payment.amountPaise,
              previousRefundAmountPaise,
              refundEligible: eligibility.refundEligible,
              paymentSource: payment.provider,
            }),
        );
        await tx.$queryRaw`
        SELECT id FROM financial_journal_entries
        WHERE booking_id = ${booking.id}::uuid
        ORDER BY created_at, id
        FOR UPDATE
      `;
        const settlementRows = await timePerfStage(
          "cancellation.settlementPayoutLocks",
          async () => {
            const rows = await tx.$queryRaw<
              Array<{
                allocation_id: string;
                batch_id: string;
                batch_status: string;
              }>
            >`
            SELECT allocation.id allocation_id, batch.id batch_id, batch.status batch_status
            FROM settlement_allocations allocation
            JOIN settlement_batches batch ON batch.id = allocation.batch_id
            WHERE allocation.booking_id = ${booking.id}::uuid
            FOR UPDATE OF allocation, batch
          `;
            if (rows.length && breakdown.refundableAmountPaise > 0n)
              throw new ConflictException(
                "Cancellation requires settlement review after partner allocation",
              );
            await tx.$queryRaw`
            SELECT attempt.id FROM payout_attempts attempt
            JOIN settlement_allocations allocation ON allocation.batch_id = attempt.batch_id
            WHERE allocation.booking_id = ${booking.id}::uuid
            FOR UPDATE OF attempt
          `;
            return rows;
          },
        );
        if (eligibility.refundEligible && breakdown.netSlotAmountPaise === 0n) {
          await tx.$executeRaw`
          INSERT INTO financial_exceptions
            (id, exception_key, category, severity, entity_type, entity_id, details)
          VALUES (
            ${randomUUID()}::uuid,
            ${`early-full-discount-cancellation:${booking.id}`},
            'FULL_DISCOUNT_CANCELLATION', 'WARNING', 'booking', ${booking.id},
            ${JSON.stringify({
              bookingId: booking.id,
              discountFunding: breakdown.discountFunding,
              reason:
                "Early cancellation has no customer-paid slot amount; entitlement requires approved review",
            })}::jsonb
          )
          ON CONFLICT (exception_key) DO UPDATE SET
            details = EXCLUDED.details, status = 'OPEN', resolved_at = NULL
        `;
        }
        if (
          options.previewRefundEligible === true &&
          !eligibility.refundEligible &&
          !options.acceptChangedOutcome
        )
          throw new ConflictException(
            "Cancellation outcome changed; acknowledge the no-refund outcome",
          );
        const capacityAllocations = booking.allocations.length
          ? booking.allocations
          : [
              {
                slotId: booking.slotId,
                inventoryQuantity: booking.attempt?.quantity ?? 1,
              },
            ];
        const lockIds = capacityAllocations.map((item) => item.slotId).sort();
        await tx.$queryRaw`SELECT id FROM slots WHERE id IN (${Prisma.join(lockIds.map((id) => Prisma.sql`${id}::uuid`))}) ORDER BY id FOR UPDATE`;
        if (booking.status === BookingStatus.CONFIRMED)
          await timePerfStage(
            "cancellation.slotCapacityRestoration",
            async () => {
              for (const allocation of capacityAllocations)
                await tx.slot.update({
                  where: { id: allocation.slotId },
                  data: {
                    bookedQuantity: { decrement: allocation.inventoryQuantity },
                  },
                });
            },
          );
        const updated = await tx.booking.update({
          where: { id: booking.id },
          data: {
            status: BookingStatus.CANCELLED,
            events: {
              create: {
                fromStatus: String(booking.status),
                toStatus: BookingStatus.CANCELLED,
                actorId,
                metadata: {
                  reason: reason ?? null,
                  idempotencyKey,
                  ...(input.adminCancellation ? { adminCancel: true } : {}),
                  cancellation: this.serializeRefundBreakdown(
                    breakdown,
                    eligibility,
                    booking.startsAt,
                  ),
                },
              },
            },
            ...(booking.attempt && booking.attempt.status === AttemptStatus.HELD
              ? { attempt: { update: { status: AttemptStatus.RELEASED } } }
              : {}),
          },
          select: { id: true, publicCode: true, status: true },
        });
        let refund: { amountPaise: string; status: string } | null = null;
        if (breakdown.refundableAmountPaise > 0n)
          await timePerfStage("cancellation.refundCreation", async () => {
            const record = await tx.refund.create({
              data: {
                bookingId: booking.id,
                paymentId: payment.id,
                amountPaise: breakdown.refundableAmountPaise,
              },
            });
            await tx.payment.update({
              where: { id: payment.id },
              data: { status: "REFUND_PENDING" },
            });
            refund = {
              amountPaise: breakdown.refundableAmountPaise.toString(),
              status: record.status,
            };
          });
        await timePerfStage(
          "cancellation.notificationOutboxCreation",
          async () => {
            await tx.outboxEvent.create({
              data: {
                type: "BOOKING_CANCELLED",
                aggregateId: booking.id,
                payload: {
                  bookingId: booking.id,
                  userId: booking.userId,
                  refundableAmountPaise:
                    breakdown.refundableAmountPaise.toString(),
                  refundStatus: refund?.status ?? "NOT_APPLICABLE",
                },
              },
            });
          },
        );
        if (eligibility.refundEligible) {
          await timePerfStage(
            "cancellation.adjustmentEventCreation",
            async () => {
              await tx.financialEvent.create({
                data: {
                  id: randomUUID(),
                  sourceEventKey: `cancellation-adjustment:${booking.id}`,
                  eventType: "CANCELLATION_ADJUSTMENT",
                  paymentId: payment.id,
                  bookingId: booking.id,
                  occurredAt: now,
                },
              });
            },
          );
        }
        await timePerfStage(
          "cancellation.financialWorkerScheduling",
          async () => {
            if (refund)
              await tx.$executeRaw`
            UPDATE financial_worker_jobs
            SET next_run_at = LEAST(next_run_at, now())
            WHERE job_key = 'refund-processing'
          `;
            if (eligibility.refundEligible)
              await tx.$executeRaw`
            UPDATE financial_worker_jobs
            SET next_run_at = LEAST(next_run_at, now())
            WHERE job_key = 'financial-ledger-posting'
          `;
          },
        );
        return {
          booking: updated,
          refund,
          cancellation: this.serializeRefundBreakdown(
            breakdown,
            eligibility,
            booking.startsAt,
          ),
        };
      },
      { maxWait: 5_000, timeout: 15_000 },
    );
    recordPerfStage(
      "cancellation.transactionCommit",
      performance.now() - transactionStartedAt,
    );
    return result;
  }

  async getCancellationPreview(userId: string, bookingId: string) {
    return this.getCancellationPreviewInternal(bookingId, userId);
  }

  async getAdminCancellationPreview(bookingId: string) {
    return this.getCancellationPreviewInternal(bookingId);
  }

  private async getCancellationPreviewInternal(
    bookingId: string,
    ownerUserId?: string,
  ) {
    const booking = await this.prisma.booking.findFirst({
      where: { id: bookingId, ...(ownerUserId ? { userId: ownerUserId } : {}) },
      include: { payments: true, refunds: true },
    });
    if (!booking) throw new NotFoundException("Booking not found");
    const now = new Date();
    const eligibility = cancellationEligibility(booking.startsAt, now);
    if (booking.status === BookingStatus.CANCELLED)
      return this.cancellationResult(booking, null, "ALREADY_CANCELLED", now);
    if (booking.status === BookingStatus.COMPLETED)
      return this.cancellationResult(booking, null, "COMPLETED", now);
    if (booking.status !== BookingStatus.CONFIRMED)
      return this.cancellationResult(booking, null, "UNPAID_BOOKING", now);
    const payment = booking.payments.find((item) => item.status === "CAPTURED");
    if (!payment)
      return this.cancellationResult(booking, null, "UNPAID_BOOKING", now);
    const previousRefundAmountPaise = booking.refunds
      .filter((refund) => refund.status !== "FAILED")
      .reduce((sum, refund) => sum + refund.amountPaise, 0n);
    const breakdown = frozenRefundBreakdown({
      snapshot: booking.financialSnapshot,
      bookingSubtotalPaise: booking.subtotalPaise,
      bookingDiscountPaise: booking.discountPaise,
      capturedAmountPaise: payment.amountPaise,
      previousRefundAmountPaise,
      refundEligible:
        eligibility.refundEligible && previousRefundAmountPaise === 0n,
      paymentSource: payment.provider,
    });
    return {
      ...this.serializeRefundBreakdown(breakdown, eligibility),
      cancellationAllowed: eligibility.cancellationAllowed,
      serverTime: now.toISOString(),
      reasonCode:
        previousRefundAmountPaise > 0n
          ? "REFUND_ALREADY_TRACKED"
          : eligibility.reasonCode,
    };
  }

  private serializeRefundBreakdown(
    breakdown: FrozenRefundBreakdown,
    eligibility: ReturnType<typeof cancellationEligibility>,
    bookingStartsAt?: Date,
  ) {
    return {
      cancellationAllowed: eligibility.cancellationAllowed,
      refundEligible: eligibility.refundEligible,
      bookingStartsAt: bookingStartsAt?.toISOString(),
      cutoffAt: eligibility.cutoffAt.toISOString(),
      originalAmountPaidPaise: breakdown.originalAmountPaidPaise.toString(),
      netSlotAmountPaise: breakdown.netSlotAmountPaise.toString(),
      platformFeePaise: breakdown.platformFeePaise.toString(),
      platformFeeGstPaise: breakdown.platformFeeGstPaise.toString(),
      previousRefundAmountPaise: breakdown.previousRefundAmountPaise.toString(),
      refundableAmountPaise: breakdown.refundableAmountPaise.toString(),
      retainedAmountPaise: breakdown.retainedAmountPaise.toString(),
      paymentSource: breakdown.paymentSource,
      discountFunding: breakdown.discountFunding,
      reasonCode: eligibility.reasonCode,
    };
  }

  private cancellationResult(
    booking: any,
    breakdown: FrozenRefundBreakdown | null,
    reasonCode: string,
    now = new Date(),
  ) {
    return {
      bookingId: booking.id,
      status: booking.status,
      cancellationAllowed: false,
      refundEligible: false,
      bookingStartsAt: booking.startsAt.toISOString(),
      serverTime: now.toISOString(),
      cutoffAt: new Date(
        booking.startsAt.getTime() - 30 * 60_000,
      ).toISOString(),
      reasonCode,
      ...(breakdown
        ? this.serializeRefundBreakdown(
            breakdown,
            cancellationEligibility(booking.startsAt, now),
            booking.startsAt,
          )
        : {}),
    };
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
        const normalized = code.trim().toUpperCase();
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
        (frozen.schemaVersion !== 2 && frozen.schemaVersion !== 3) ||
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
        (frozen as any).gst?.enabled
          ? {
              enabled: true,
              jurisdiction: (frozen as any).gst.jurisdiction,
              supplierTaxProfileVersion: (frozen as any).gst
                .supplierTaxProfileVersion,
              recipientTaxClassification: (frozen as any).gst
                .recipientTaxClassification,
              customerBillingStateCode: (frozen as any).gst
                .customerBillingStateCode,
              partnerBillingStateCode: (frozen as any).gst
                .partnerBillingStateCode,
              partnerGstin: (frozen as any).gst.partnerGstin,
              partnerGstinVerified: (frozen as any).gst.partnerGstinVerified,
            }
          : ((this.financialPolicies as any).gstConfig?.() ?? {
              enabled: false,
              jurisdiction: "INTRA_STATE",
            }),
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
          OR: [
            {
              allocations: {
                some: {},
                every: { slot: { endsAt: { lte: new Date() } } },
              },
            },
            {
              allocations: { none: {} },
              slot: { endsAt: { lte: new Date() } },
            },
          ],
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
    participantCount?: number | null;
    resourceQuantity?: number | null;
    occurrenceQuantity?: number | null;
    durationMinutes?: number | null;
    bookingConfigVersion?: number | null;
    allocations?: Array<{
      slotId: string;
      inventoryQuantity: number;
      unitPricePaise: bigint;
      sortOrder: number;
      slot?: { startsAt: Date; endsAt: Date };
    }>;
  }) {
    return {
      attemptId: attempt.id,
      status: attempt.status,
      expiresAt: attempt.expiresAt,
      quote: attempt.quoteSnapshot,
      participantCount: attempt.participantCount ?? null,
      resourceQuantity: attempt.resourceQuantity ?? null,
      occurrenceQuantity: attempt.occurrenceQuantity ?? null,
      durationMinutes: attempt.durationMinutes ?? null,
      configVersion: attempt.bookingConfigVersion ?? null,
      allocations:
        attempt.allocations?.map((allocation) => ({
          slotId: allocation.slotId,
          inventoryQuantity: allocation.inventoryQuantity,
          unitPricePaise: allocation.unitPricePaise.toString(),
          sortOrder: allocation.sortOrder,
          startsAt: allocation.slot?.startsAt ?? null,
          endsAt: allocation.slot?.endsAt ?? null,
        })) ?? [],
    };
  }
}
