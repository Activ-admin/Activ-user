import { Injectable } from "@nestjs/common";
import { PrismaService } from "../database/prisma.service";
import { indiaDayBounds } from "../common/india-time";

@Injectable()
export class AdminDashboardService {
  constructor(private readonly prisma: PrismaService) {}

  async overview() {
    const [
      totalUsers,
      activeUsers,
      totalVenues,
      totalActivities,
      totalBookings,
      financialTotals,
      totalRefunds,
      openTickets,
      recentBookings,
    ] = await Promise.all([
      this.prisma.user.count({ where: { status: { not: "DELETED" } } }),
      this.prisma.user.count({ where: { status: "ACTIVE" } }),
      this.prisma.venue.count(),
      this.prisma.activity.count(),
      this.prisma.booking.count(),
      this.prisma.$queryRaw<Array<{ collections: bigint; gross_platform_fees: bigint; processed_refunds: bigint }>>`
        SELECT
          COALESCE(SUM(p.amount_paise - refunds.amount_paise), 0)::bigint AS collections,
          COALESCE(SUM((b.financial_snapshot->'financial'->'customerPlatformFee'->>'amountPaise')::bigint), 0)::bigint AS gross_platform_fees,
          COALESCE(SUM(refunds.amount_paise), 0)::bigint AS processed_refunds
        FROM payments p
        JOIN bookings b ON b.id = p.booking_id
        LEFT JOIN LATERAL (
          SELECT COALESCE(SUM(r.amount_paise), 0)::bigint AS amount_paise
          FROM refunds r WHERE r.payment_id = p.id AND r.status = 'PROCESSED'::"RefundStatus"
        ) refunds ON TRUE
        WHERE p.status IN ('CAPTURED', 'REFUND_PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED')
      `,
      this.prisma.refund.aggregate({
        _sum: { amountPaise: true },
        where: { status: "PROCESSED" },
      }),
      this.prisma.supportTicket.count({
        where: { status: { in: ["OPEN", "IN_PROGRESS"] } },
      }),
      this.prisma.booking.findMany({
        orderBy: { createdAt: "desc" },
        take: 10,
        select: {
          id: true,
          publicCode: true,
          status: true,
          totalPaise: true,
          createdAt: true,
          user: { select: { name: true, phoneE164: true } },
          slot: {
            select: {
              facility: {
                select: { name: true, venue: { select: { name: true } } },
              },
              startsAt: true,
            },
          },
        },
      }),
    ]);

    return {
      totals: {
        users: totalUsers,
        activeUsers,
        venues: totalVenues,
        activities: totalActivities,
        bookings: totalBookings,
        customerCollectionsPaise: (financialTotals[0]?.collections ?? 0n).toString(),
        grossPlatformFeesPaise: (financialTotals[0]?.gross_platform_fees ?? 0n).toString(),
        unclassifiedRefundAdjustmentsPaise: (financialTotals[0]?.processed_refunds ?? 0n).toString(),
        refundsPaise: (totalRefunds._sum.amountPaise ?? BigInt(0)).toString(),
        openTickets,
      },
      recentBookings: recentBookings.map((b) => ({
        ...b,
        totalPaise: b.totalPaise.toString(),
        venue: b.slot.facility.venue.name,
        facility: b.slot.facility.name,
        startsAt: b.slot.startsAt,
        userName: b.user.name ?? b.user.phoneE164,
      })),
    };
  }

  async revenueByDay(days: number = 30) {
    const start = new Date(indiaDayBounds().start.getTime() - days * 86_400_000);

    const rows = await this.prisma.$queryRawUnsafe<
      Array<{ day: string; collections: string; gross_platform_fees: string; processed_refunds: string; count: bigint }>
    >(
      `SELECT DATE((p.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata') AS day,
              SUM(p.amount_paise - refunds.amount_paise) AS collections,
              COALESCE(SUM((b.financial_snapshot->'financial'->'customerPlatformFee'->>'amountPaise')::bigint), 0) AS gross_platform_fees,
              COALESCE(SUM(refunds.amount_paise), 0) AS processed_refunds,
              COUNT(*)::int AS count
       FROM payments p JOIN bookings b ON b.id = p.booking_id
       LEFT JOIN LATERAL (
         SELECT COALESCE(SUM(r.amount_paise), 0)::bigint AS amount_paise
         FROM refunds r WHERE r.payment_id = p.id AND r.status = 'PROCESSED'::"RefundStatus"
       ) refunds ON TRUE
       WHERE p.status IN ('CAPTURED', 'REFUND_PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED') AND p.created_at >= $1
       GROUP BY DATE((p.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')
       ORDER BY day`,
      start,
    );
    return rows.map((r) => ({
      day: r.day,
      customerCollectionsPaise: (r.collections ? BigInt(r.collections) : 0n).toString(),
      grossPlatformFeesPaise: (r.gross_platform_fees ? BigInt(r.gross_platform_fees) : 0n).toString(),
      unclassifiedRefundAdjustmentsPaise: (r.processed_refunds ? BigInt(r.processed_refunds) : 0n).toString(),
      count: Number(r.count),
    }));
  }

  async bookingsByDay(days: number = 30) {
    const start = new Date(indiaDayBounds().start.getTime() - days * 86_400_000);

    const rows = await this.prisma.$queryRawUnsafe<
      Array<{ day: string; status: string; count: bigint }>
    >(
      `SELECT DATE((created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata') AS day, status, COUNT(*)::int AS count
       FROM bookings
       WHERE created_at >= $1
       GROUP BY DATE((created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata'), status
       ORDER BY day`,
      start,
    );
    return rows.map((r) => ({
      day: r.day,
      status: r.status,
      count: Number(r.count),
    }));
  }
}
