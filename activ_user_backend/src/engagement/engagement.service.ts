import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  BookingStatus,
  Prisma,
  PublishStatus,
  ReviewStatus,
} from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { timePerfStage, timeSyncPerfStage } from "../common/perf-timing";

@Injectable()
export class EngagementService {
  constructor(private readonly prisma: PrismaService) {}

  async getSavedVenues(userId: string) {
    const rows = await timePerfStage("engagement.savedVenues.db", () =>
      this.prisma.savedVenue.findMany({
        where: {
          userId,
          venue: {
            status: PublishStatus.PUBLISHED,
            bookingAccept: true,
          },
        },
        orderBy: { createdAt: "desc" },
        select: {
          createdAt: true,
          venue: {
            select: {
              id: true,
              name: true,
              cityCode: true,
              latitude: true,
              longitude: true,
              metadata: true,
            },
          },
        },
      }),
    );
    const venueIds = rows.map((r) => r.venue.id);
    const discountsByVenue = new Map<string, string>();
    if (venueIds.length > 0) {
      try {
        const availabilityDiscounts = await this.prisma.$queryRaw<
          Array<{
            venue_id: string;
            price_paise: bigint;
            discounted_price_paise: bigint;
          }>
        >`
          select a.venue_id::text, a.price_paise, a.discounted_price_paise
          from partner_venue_availability a
          join partner_venue_services pvs
            on pvs.venue_id = a.venue_id
            and pvs.service_category_id::text = a.service_category_id::text
          where a.venue_id in (${Prisma.join(venueIds.map((id) => Prisma.sql`${id}::uuid`))})
            and pvs.status = 'APPROVED'
            and pvs.is_active = true
            and a.price_paise > 0
            and a.discounted_price_paise > 0
            and a.discounted_price_paise < a.price_paise
        `;
        for (const row of availabilityDiscounts) {
          const price = Number(row.price_paise);
          const disc = Number(row.discounted_price_paise);
          if (price > 0 && disc > 0 && disc < price) {
            const pct = Math.round(((price - disc) / price) * 100);
            if (pct > 0) {
              const current = discountsByVenue.get(row.venue_id);
              const currentPct = current ? parseInt(current, 10) : 0;
              if (pct > currentPct) {
                discountsByVenue.set(row.venue_id, `${pct}% OFF`);
              }
            }
          }
        }
      } catch {
        // Fallback
      }
    }

    return timeSyncPerfStage("engagement.savedVenues.serialize", () =>
      rows.map(({ venue, createdAt }) => {
        const meta = venue.metadata
          ? (venue.metadata as Record<string, unknown>)
          : {};
        const discount =
          discountsByVenue.get(venue.id) ||
          (meta.discount as string | undefined);
        return {
          createdAt,
          venue: {
            ...venue,
            ...meta,
            ...(discount ? { discount } : {}),
          },
        };
      }),
    );
  }

  async saveVenue(userId: string, venueId: string) {
    const venue = await this.prisma.venue.findFirst({
      where: {
        id: venueId,
        status: PublishStatus.PUBLISHED,
        bookingAccept: true,
      },
      select: { id: true },
    });
    if (!venue) throw new NotFoundException("Venue not found");
    return this.prisma.savedVenue.upsert({
      where: { userId_venueId: { userId, venueId } },
      create: { userId, venueId },
      update: {},
    });
  }

  async removeSavedVenue(userId: string, venueId: string) {
    await this.prisma.savedVenue.deleteMany({ where: { userId, venueId } });
    return { removed: true };
  }

  async getMyReviews(userId: string) {
    const items = await this.prisma.review.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      include: {
        booking: {
          select: {
            slot: {
              select: {
                venue: {
                  select: { id: true, name: true, city: true },
                },
              },
            },
          },
        },
      },
    });
    return {
      items: items.map((r) => {
        const venue = r.booking?.slot?.venue;
        return {
          id: r.id,
          rating: r.rating,
          body: r.body ?? "",
          comment: r.body ?? "",
          createdAt: r.createdAt,
          venueId: venue?.id ?? null,
          venueName: venue?.name ?? "ACTIV Venue",
          venue,
        };
      }),
    };
  }

  async createReview(
    userId: string,
    bookingId: string,
    rating: number,
    body: string,
  ) {
    const booking = await this.prisma.booking.findFirst({
      where: { id: bookingId, userId },
      select: { id: true, status: true },
    });
    if (!booking) throw new NotFoundException("Booking not found");
    if (booking.status !== BookingStatus.COMPLETED)
      throw new ForbiddenException(
        "Review is available after activity completion",
      );
    const existing = await this.prisma.review.findUnique({
      where: { bookingId },
    });
    if (existing)
      throw new ConflictException("Booking has already been reviewed");
    return this.prisma.review.create({
      data: {
        bookingId,
        userId,
        rating,
        body,
        status: ReviewStatus.PUBLISHED,
      },
      select: {
        id: true,
        bookingId: true,
        rating: true,
        body: true,
        status: true,
        createdAt: true,
      },
    });
  }

  async editReview(
    userId: string,
    reviewId: string,
    rating: number,
    body: string,
  ) {
    const review = await this.prisma.review.findFirst({
      where: { id: reviewId, userId },
      select: { id: true },
    });
    if (!review) throw new NotFoundException("Review not found");
    return this.prisma.review.update({
      where: { id: reviewId },
      data: { rating, body },
      select: {
        id: true,
        bookingId: true,
        rating: true,
        body: true,
        status: true,
        updatedAt: true,
      },
    });
  }

  async getCalendar(userId: string, from: string, to: string) {
    const start = new Date(from);
    const end = new Date(to);
    if (
      Number.isNaN(start.valueOf()) ||
      Number.isNaN(end.valueOf()) ||
      end <= start
    )
      throw new BadRequestException("Invalid calendar range");
    return this.prisma.booking.findMany({
      where: {
        userId,
        status: { in: [BookingStatus.CONFIRMED, BookingStatus.RESCHEDULED] },
        startsAt: { gte: start, lt: end },
      },
      orderBy: { startsAt: "asc" },
      select: {
        id: true,
        publicCode: true,
        startsAt: true,
        slot: {
          select: {
            endsAt: true,
            facility: {
              select: {
                name: true,
                venue: { select: { name: true, cityCode: true } },
              },
            },
          },
        },
      },
    });
  }

  async createShareCard(userId: string, from: string, to: string) {
    const activities = await this.getCalendar(userId, from, to);
    return {
      from,
      to,
      activities: activities.map((activity) => ({
        startsAt: activity.startsAt,
        endsAt: activity.slot.endsAt,
        venue: activity.slot.facility.venue.name,
        cityCode: activity.slot.facility.venue.cityCode,
        facility: activity.slot.facility.name,
      })),
    };
  }
}
