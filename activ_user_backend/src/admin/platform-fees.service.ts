import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { FinancialPolicyScope, FinancialPolicyType, Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { PrismaService } from "../database/prisma.service";
import { partnerPolicyScopeApproved } from "../booking/financial-policy-config";
import { PlatformFeeListQuery, PublishPlatformFeeDto, ResetPlatformFeeDto } from "./platform-fees.dto";

@Injectable()
export class PlatformFeesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async list(query: PlatformFeeListQuery) {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const search = query.search?.trim();
    const where: Prisma.VenueWhereInput = {
      status: "PUBLISHED",
      bookingAccept: true,
      activities: {
        some: { status: "APPROVED", activity: { status: "PUBLISHED" } },
      },
    };
    if (search) {
      where.OR = [
        { name: { contains: search, mode: "insensitive" } },
        { publicReference: { contains: search, mode: "insensitive" } },
        { cityCode: { contains: search, mode: "insensitive" } },
        { partner: { legalName: { contains: search, mode: "insensitive" } } },
      ];
    }
    const [venues, total] = await Promise.all([
      this.prisma.venue.findMany({
        where,
        orderBy: { name: "asc" },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          publicReference: true,
          name: true,
          cityCode: true,
          partnerId: true,
          partner: { select: { legalName: true } },
          partnerProfile: { select: { state: true } },
        },
      }),
      this.prisma.venue.count({ where }),
    ]);
    const items = await Promise.all(venues.map(async (venue) => ({
      ...venue,
      current: await this.resolve(venue, new Date()),
    })));
    return { items, page, limit, total, totalPages: Math.ceil(total / limit) };
  }

  async history(venueId: string) {
    await this.requireVenue(venueId);
    return this.prisma.financialPolicyRevision.findMany({
      where: { policyType: FinancialPolicyType.CUSTOMER_PLATFORM_FEE, scope: FinancialPolicyScope.VENUE, venueId },
      orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }],
    });
  }

  async preview(venueId: string, at = new Date()) {
    const venue = await this.requireVenue(venueId);
    return { venue: this.displayVenue(venue), customerPlatformFee: await this.resolve(venue, at) };
  }

  async publish(venueId: string, dto: PublishPlatformFeeDto, actorId: string) {
    const venue = await this.requireVenue(venueId);
    this.validateRate(dto.rateBps);
    const effectiveFrom = dto.effectiveFrom ? new Date(dto.effectiveFrom) : new Date();
    if (Number.isNaN(effectiveFrom.getTime())) throw new BadRequestException("Invalid effectiveFrom");
    const reason = dto.reason.trim();
    if (!reason) throw new BadRequestException("Reason is required");
    return this.prisma.$transaction(async (tx) => {
      const lockKey = `CUSTOMER_PLATFORM_FEE:VENUE:${venueId}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
      const latest = await tx.financialPolicyRevision.findFirst({
        where: { policyType: FinancialPolicyType.CUSTOMER_PLATFORM_FEE, scope: FinancialPolicyScope.VENUE, venueId },
        orderBy: { version: "desc" },
      });
      if (latest && latest.effectiveFrom >= effectiveFrom)
        throw new ConflictException("effectiveFrom must be after the latest revision");
      if (latest && (!latest.effectiveTo || latest.effectiveTo > effectiveFrom)) {
        await tx.financialPolicyRevision.update({ where: { id: latest.id }, data: { effectiveTo: effectiveFrom } });
      }
      const revision = await tx.financialPolicyRevision.create({
        data: {
          id: randomUUID(), policyType: FinancialPolicyType.CUSTOMER_PLATFORM_FEE,
          scope: FinancialPolicyScope.VENUE, venueId, rateBps: dto.rateBps,
          version: (latest?.version ?? 0) + 1, effectiveFrom, createdBy: actorId, reason,
        },
      });
      await tx.auditEvent.create({
        data: { id: randomUUID(), actorId, action: "CUSTOMER_PLATFORM_FEE_CREATED", entityType: "financial_policy_revision", entityId: revision.id, beforeJson: latest ?? undefined, afterJson: revision },
      });
      return revision;
    });
  }

  async reset(venueId: string, dto: ResetPlatformFeeDto, actorId: string) {
    await this.requireVenue(venueId);
    if (dto.mode !== "current" && dto.mode !== "all")
      throw new BadRequestException("Invalid reset mode");
    if (!dto.reason.trim()) throw new BadRequestException("Reason is required");
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.financialPolicyRevision.findFirst({
        where: { policyType: FinancialPolicyType.CUSTOMER_PLATFORM_FEE, scope: FinancialPolicyScope.VENUE, venueId, cancelledAt: null, effectiveFrom: { lte: now }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] },
        orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }],
      });
      const future = dto.mode === "all" ? await tx.financialPolicyRevision.findMany({
        where: { policyType: FinancialPolicyType.CUSTOMER_PLATFORM_FEE, scope: FinancialPolicyScope.VENUE, venueId, cancelledAt: null, effectiveFrom: { gt: now } },
      }) : [];
      if (!current && !future.length) throw new NotFoundException("No venue platform-fee override to reset");
      const ended = current ? await tx.financialPolicyRevision.update({ where: { id: current.id }, data: { effectiveTo: now } }) : null;
      const cancelled = [];
      for (const revision of future) cancelled.push(await tx.financialPolicyRevision.update({ where: { id: revision.id }, data: { cancelledAt: now, cancelledBy: actorId, cancelReason: dto.reason.trim() } }));
      await tx.auditEvent.create({
        data: { id: randomUUID(), actorId, action: dto.mode === "all" ? "CUSTOMER_PLATFORM_FEE_RESET_ALL" : "CUSTOMER_PLATFORM_FEE_RESET_CURRENT", entityType: "financial_policy_revision", entityId: current?.id ?? future[0].id, beforeJson: { current, future }, afterJson: { current: ended, future: cancelled, reason: dto.reason.trim() } },
      });
      return { current: ended, cancelledFuture: cancelled };
    });
  }

  private async requireVenue(venueId: string) {
    const venue = await this.prisma.venue.findUnique({
      where: { id: venueId },
      select: { id: true, publicReference: true, name: true, cityCode: true, partnerId: true, partner: { select: { legalName: true } }, partnerProfile: { select: { state: true } } },
    });
    if (!venue) throw new NotFoundException("Venue not found");
    return venue;
  }

  private displayVenue(venue: { id: string; publicReference: string; name: string; cityCode: string; partnerId: string; partner: { legalName: string }; partnerProfile: { state: string | null } | null }) {
    return { id: venue.id, publicReference: venue.publicReference, name: venue.name, city: venue.cityCode, partnerId: venue.partnerId, partnerName: venue.partner.legalName, state: venue.partnerProfile?.state ?? null };
  }

  private validateRate(rateBps: number) {
    if (!Number.isInteger(rateBps) || rateBps < 0 || rateBps > 10_000)
      throw new BadRequestException("rateBps must be an integer between 0 and 10000");
  }

  private async resolve(venue: { id: string; cityCode: string; partnerId: string; partnerProfile: { state: string | null } | null }, at: Date) {
    const active = { policyType: FinancialPolicyType.CUSTOMER_PLATFORM_FEE, cancelledAt: null, effectiveFrom: { lte: at }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }] } satisfies Prisma.FinancialPolicyRevisionWhereInput;
    const location = venue.partnerProfile?.state ? { countryCode: "in", stateCode: normalize(venue.partnerProfile.state), cityCode: normalize(venue.cityCode) } : null;
    const targets = [
      { scope: FinancialPolicyScope.VENUE, venueId: venue.id },
      ...(partnerPolicyScopeApproved(this.config.get<string>("FINANCIAL_PARTNER_POLICY_SCOPE_APPROVED")) ? [{ scope: FinancialPolicyScope.PARTNER, partnerId: venue.partnerId }] : []),
      ...(location ? [{ scope: FinancialPolicyScope.CITY, ...location }] : []),
      { scope: FinancialPolicyScope.GLOBAL },
    ];
    for (const target of targets) {
      const revision = await this.prisma.financialPolicyRevision.findFirst({ where: { ...active, ...target }, orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }] });
      if (revision) return revision;
    }
    return null;
  }
}

function normalize(value: string) { return value.trim().toLowerCase().replace(/\s+/g, " "); }

