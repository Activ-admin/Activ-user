import { randomUUID } from "node:crypto";
import { FinancialPolicyScope, FinancialPolicyType } from "@prisma/client";
import { PrismaService } from "../../src/database/prisma.service";
import { FinancialPolicyService, buildFinancialQuote } from "../../src/booking/financial-policy.service";

const describePostgres = process.env.ACTIV_PG_TEST_MARKER ? describe : describe.skip;

describePostgres("Batch A activity policy acceptance A-I", () => {
  let prisma: PrismaService;
  const partnerRoot = "/Users/lalitjangid/Projects/ACTIV/activ-partner-client/activ-backend";

  beforeAll(async () => {
    const url = new URL(process.env.ACTIV_PG_TEST_URL ?? "");
    if (url.hostname !== "127.0.0.1" || url.pathname !== `/${process.env.ACTIV_PG_EXPECTED_DATABASE ?? "activ_integration_test"}`) throw new Error("Isolated test database required");
    prisma = new PrismaService({ datasources: { db: { url: url.toString() } } });
    await prisma.$connect();
  });
  afterAll(async () => prisma?.$disconnect());

  async function partnerService() {
    const { FinancialPoliciesService } = require(`${partnerRoot}/src/modules/financial-policies/financial-policies.service.ts`);
    const { PrismaService: PartnerPrismaService } = require(`${partnerRoot}/src/prisma/prisma.service.ts`);
    const config = { get: jest.fn((key: string, fallback?: unknown) => ({
      DATABASE_URL: process.env.ACTIV_PG_TEST_URL, DIRECT_URL: process.env.ACTIV_PG_TEST_URL,
      FINANCIAL_PARTNER_POLICY_SCOPE_APPROVED: "true", FINANCIAL_POLICY_MAX_RATE_BPS: "10000",
    }[key] ?? fallback)) };
    const db = new PartnerPrismaService(config as any);
    await db.$connect();
    return { service: new FinancialPoliciesService(db, config as any), db };
  }

  async function fixture() {
    const suffix = randomUUID();
    const partner = await prisma.partner.create({ data: { legalName: `Batch A partner ${suffix}`, status: "ACTIVE" } });
    const venueA = await prisma.venue.create({ data: { partnerId: partner.id, name: `Batch A venue ${suffix}`, cityCode: `batch-a-${suffix}`, latitude: 1, longitude: 1, status: "PUBLISHED", policyVersion: "batch-a" } });
    const venueB = await prisma.venue.create({ data: { partnerId: partner.id, name: `Batch A venue B ${suffix}`, cityCode: `batch-b-${suffix}`, latitude: 1, longitude: 1, status: "PUBLISHED", policyVersion: "batch-a" } });
    const activity = await prisma.activity.create({ data: { sportCode: `BA-${suffix}`, name: `Batch A activity ${suffix}`, status: "PUBLISHED" } });
    await prisma.venueActivity.createMany({ data: [{ venueId: venueA.id, activityId: activity.id, status: "APPROVED" }, { venueId: venueB.id, activityId: activity.id, status: "APPROVED" }] });
    const actor = await prisma.user.create({ data: { phoneE164: `+919${suffix.replace(/\D/g, "").slice(0, 9).padEnd(9, "9")}`, preferences: { billingStateCode: "33" } } });
    const fees = new (require("../../src/admin/platform-fees.service").PlatformFeesService)(prisma, { get: jest.fn((_key: string, fallback?: unknown) => fallback) });
    const fee = await fees.publish(venueA.id, { rateBps: 200, effectiveFrom: new Date(Date.now() - 86_400_000).toISOString(), reason: "Batch A fee" }, actor.id);
    await fees.publish(venueB.id, { rateBps: 200, effectiveFrom: new Date(Date.now() - 86_400_000).toISOString(), reason: "Batch A venue B fee" }, actor.id);
    return { suffix, partner, venueA, venueB, activity, actor, fee };
  }

  async function publish(target: any, type: FinancialPolicyType, scope: FinancialPolicyScope, rateBps: number, reason: string) {
    const { service, db } = await partnerService();
    try {
      return await service.create({ policyType: type, scope, ...target, rateBps, effectiveFrom: new Date(Date.now() - 86_400_000).toISOString(), reason }, undefined);
    } finally { await db.$disconnect(); }
  }

  async function quote(venueId: string, partnerId: string, activityId: string, approved = true) {
    const resolver = new FinancialPolicyService({ get: jest.fn((key: string) => key === "FINANCIAL_PARTNER_POLICY_SCOPE_APPROVED" ? String(approved) : undefined) } as any);
    const resolved = await resolver.resolveForVenue(prisma as any, venueId, partnerId, { countryCode: "IN", stateCode: "batch-state", cityCode: (await prisma.venue.findUniqueOrThrow({ where: { id: venueId } })).cityCode }, activityId, new Date());
    const result = buildFinancialQuote(100_000n, 0n, resolved.partnerCommission, resolved.customerPlatformFee);
    return { resolved, result };
  }

  it("A explicit zero activity override wins over venue inheritance", async () => {
    const f = await fixture();
    await publish({ venueId: f.venueA.id }, FinancialPolicyType.PARTNER_COMMISSION, FinancialPolicyScope.VENUE, 1000, "A venue");
    const revision = await publish({ venueId: f.venueA.id, activityId: f.activity.id }, FinancialPolicyType.PARTNER_COMMISSION, FinancialPolicyScope.ACTIVITY, 0, "A zero");
    const q = await quote(f.venueA.id, f.partner.id, f.activity.id);
    expect(q.resolved.partnerCommission).toMatchObject({ id: revision.id, scope: "ACTIVITY", rateBps: 0 });
    expect(q.result.total).toBe(102000); expect(q.result.financial.partnerCommission.amountPaise).toBe(0); expect(q.result.financial.partnerNetBasePaise).toBe(100000);
  });

  it("C activity commission 10% is consumed by the quote", async () => {
    const f = await fixture();
    const revision = await publish({ venueId: f.venueA.id, activityId: f.activity.id }, FinancialPolicyType.PARTNER_COMMISSION, FinancialPolicyScope.ACTIVITY, 1000, "C activity");
    const q = await quote(f.venueA.id, f.partner.id, f.activity.id);
    expect(q.resolved.partnerCommission.id).toBe(revision.id); expect(q.result.financial.partnerCommission.amountPaise).toBe(10000); expect(q.result.financial.partnerNetBasePaise - q.result.financial.partnerCommission.amountPaise).toBe(90000);
  });

  it("D keeps same activity policies independent by venue", async () => {
    const f = await fixture();
    const a = await publish({ venueId: f.venueA.id, activityId: f.activity.id }, FinancialPolicyType.PARTNER_COMMISSION, FinancialPolicyScope.ACTIVITY, 0, "D A");
    const b = await publish({ venueId: f.venueB.id, activityId: f.activity.id }, FinancialPolicyType.PARTNER_COMMISSION, FinancialPolicyScope.ACTIVITY, 200, "D B");
    const qa = await quote(f.venueA.id, f.partner.id, f.activity.id); const qb = await quote(f.venueB.id, f.partner.id, f.activity.id);
    expect(qa.resolved.partnerCommission.id).toBe(a.id); expect(qa.result.financial.partnerCommission.amountPaise).toBe(0);
    expect(qb.resolved.partnerCommission.id).toBe(b.id); expect(qb.result.financial.partnerCommission.amountPaise).toBe(2000); expect(qb.result.financial.partnerNetBasePaise - qb.result.financial.partnerCommission.amountPaise).toBe(98000);
  });

  it.each([
    ["E", FinancialPolicyScope.VENUE, 1000, "VENUE", 10000],
    ["F", FinancialPolicyScope.PARTNER, 1500, "PARTNER", 15000],
    ["G", FinancialPolicyScope.CITY, 1000, "CITY", 10000],
  ])("%s resolves inherited commission at the declared scope", async (_name, scope, rate, expectedScope, commission) => {
    const f = await fixture();
    const target = scope === FinancialPolicyScope.VENUE ? { venueId: f.venueA.id } : scope === FinancialPolicyScope.PARTNER ? { partnerId: f.partner.id } : { countryCode: "IN", stateCode: "batch-state", cityCode: f.venueA.cityCode };
    const revision = await publish(target, FinancialPolicyType.PARTNER_COMMISSION, scope, rate, `${_name} inheritance`);
    const q = await quote(f.venueA.id, f.partner.id, f.activity.id);
    expect(q.resolved.partnerCommission).toMatchObject({ id: revision.id, scope: expectedScope, rateBps: rate }); expect(q.result.financial.partnerCommission.amountPaise).toBe(commission); expect(q.result.financial.partnerNetBasePaise - q.result.financial.partnerCommission.amountPaise).toBe(100000 - commission);
  });

  it("H resolves the isolated global commission when no narrower policy exists", async () => {
    const f = await fixture();
    const existing = await prisma.financialPolicyRevision.findMany({ where: { policyType: "PARTNER_COMMISSION" } });
    await prisma.financialPolicyRevision.deleteMany({ where: { policyType: "PARTNER_COMMISSION" } });
    const globalId = randomUUID();
    await prisma.$executeRawUnsafe(`INSERT INTO financial_policy_revisions
      (id, policy_type, scope, rate_bps, version, effective_from, reason)
      VALUES ($1::uuid, 'PARTNER_COMMISSION', 'GLOBAL', 2000, 1, now() - interval '1 day', 'Batch A global')`, globalId);
    const q = await quote(f.venueA.id, f.partner.id, f.activity.id);
    expect(q.resolved.partnerCommission).toMatchObject({ id: globalId, scope: "GLOBAL", rateBps: 2000 });
    expect(q.result.financial.partnerCommission.amountPaise).toBe(20000);
    expect(q.result.financial.partnerNetBasePaise - q.result.financial.partnerCommission.amountPaise).toBe(80000);
    await prisma.financialPolicyRevision.deleteMany({ where: { policyType: "PARTNER_COMMISSION" } });
    await prisma.financialPolicyRevision.createMany({ data: existing });
  });

  it("I rejects a genuinely missing canonical policy in an isolated process-local resolver", async () => {
    const f = await fixture();
    const commissionPolicies = await prisma.financialPolicyRevision.findMany({ where: { policyType: "PARTNER_COMMISSION" } });
    await prisma.financialPolicyRevision.deleteMany({ where: { policyType: "PARTNER_COMMISSION" } });
    const resolver = new FinancialPolicyService({ get: jest.fn(() => "false") } as any);
    await expect(resolver.resolveForVenue(prisma as any, f.venueA.id, f.partner.id, { countryCode: "IN", stateCode: "missing", cityCode: "missing" }, f.activity.id, new Date())).rejects.toThrow(/No active PARTNER_COMMISSION policy/);
    await prisma.financialPolicyRevision.createMany({ data: commissionPolicies });
    const customerPolicies = await prisma.financialPolicyRevision.findMany({ where: { policyType: "CUSTOMER_PLATFORM_FEE" } });
    await prisma.financialPolicyRevision.deleteMany({ where: { policyType: "CUSTOMER_PLATFORM_FEE" } });
    await expect(resolver.resolveForVenue(prisma as any, f.venueA.id, f.partner.id, { countryCode: "IN", stateCode: "missing", cityCode: "missing" }, f.activity.id, new Date())).rejects.toThrow(/No active CUSTOMER_PLATFORM_FEE policy/);
    await prisma.financialPolicyRevision.createMany({ data: customerPolicies });
  });
});
