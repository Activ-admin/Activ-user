import { FinancialPolicyScope, FinancialPolicyType } from "@prisma/client";
import {
  buildFinancialQuote,
  FinancialPolicyService,
  mergePartnerTaxProfile,
  roundBpsPaise,
} from "./financial-policy.service";

const policy = (
  type: FinancialPolicyType,
  rateBps: number,
  scope: FinancialPolicyScope = FinancialPolicyScope.GLOBAL,
  target: Record<string, string | null> = {},
) => ({
  id: `${type}-${rateBps}`,
  policyType: type,
  scope,
  rateBps,
  version: 1,
  effectiveFrom: new Date("2026-01-01T00:00:00Z"),
  activityId: target.activityId ?? null,
  countryCode: target.countryCode ?? null,
  stateCode: target.stateCode ?? null,
  cityCode: target.cityCode ?? null,
  venueId: target.venueId ?? null,
  partnerId: target.partnerId ?? null,
});

const scopedPolicy = (
  type: FinancialPolicyType,
  scope: FinancialPolicyScope,
  rateBps: number,
) =>
  policy(type, rateBps, scope, {
    ...(scope === FinancialPolicyScope.ACTIVITY
      ? { venueId: "venue-id", activityId: "activity-a" }
      : {}),
    ...(scope === FinancialPolicyScope.VENUE ? { venueId: "venue-id" } : {}),
    ...(scope === FinancialPolicyScope.PARTNER
      ? { partnerId: "partner-id" }
      : {}),
    ...(scope === FinancialPolicyScope.CITY
      ? { countryCode: "in", stateCode: "rj", cityCode: "jaipur" }
      : {}),
  });

const policyForTarget = (
  type: FinancialPolicyType,
  target: Record<string, string>,
  rateBps: number,
) => policy(type, rateBps, target.scope as FinancialPolicyScope, target);

describe("financial policy inheritance", () => {
  it("uses a valid venue partner state when an older business tax row omitted it", () => {
    expect(
      mergePartnerTaxProfile(
        { state: null, gstNumber: "03AAACB2894G1ZX", kycStatus: "APPROVED" },
        { state: "Punjab", onboardingStatus: "APPROVED" },
      ),
    ).toMatchObject({
      state: "Punjab",
      gstNumber: "03AAACB2894G1ZX",
      kycStatus: "APPROVED",
      onboardingStatus: "APPROVED",
    });
  });

  it("fails checkout before quote creation when dynamic customer state is missing", async () => {
    const previous = { ...process.env };
    process.env.NODE_ENV = "test";
    process.env.FINANCIAL_GST_ENABLED = "true";
    process.env.GST_SUPPLIER_TAX_PROFILE_VERSION = "activ-gst-v1";
    process.env.DEMO_PAYMENT = "false";
    await expect(
      new FinancialPolicyService().gstConfigForTransaction(
        {
          user: {
            findUnique: jest.fn().mockResolvedValue({ preferences: {} }),
          },
        } as any,
        "user-id",
        { state: "Tamil Nadu", gstNumber: null, kycStatus: "PENDING" },
      ),
    ).rejects.toThrow("Customer billing state is required");
    process.env = previous;
  });

  it.each([
    [FinancialPolicyScope.VENUE, undefined, 0],
    [FinancialPolicyScope.PARTNER, "true", 500],
    [FinancialPolicyScope.CITY, undefined, 1_000],
    [FinancialPolicyScope.GLOBAL, undefined, 2_000],
  ] as const)(
    "resolves the configured %s scope",
    async (scope, flag, rateBps) => {
      const findMany = jest.fn(({ where }: any) =>
        Promise.resolve(
          where.AND[1].OR.filter((target: any) => target.scope === scope).map(
            () =>
              scopedPolicy(
                FinancialPolicyType.PARTNER_COMMISSION,
                scope,
                rateBps,
              ),
          ),
        ),
      );
      const service = new FinancialPolicyService({
        get: jest.fn().mockReturnValue(flag),
      } as any);
      const result = await service.resolveForVenue(
        { financialPolicyRevision: { findMany } } as any,
        "venue-id",
        "partner-id",
        { countryCode: "IN", stateCode: "RJ", cityCode: "Jaipur" },
      );
      expect(result.partnerCommission).toMatchObject({ scope, rateBps });
    },
  );

  it("applies venue, partner, city, global precedence and keeps venue 0% authoritative", async () => {
    const rates = new Map([
      [FinancialPolicyScope.VENUE, 0],
      [FinancialPolicyScope.PARTNER, 1_500],
      [FinancialPolicyScope.CITY, 1_000],
      [FinancialPolicyScope.GLOBAL, 2_000],
    ]);
    const findMany = jest.fn(({ where }: any) =>
      Promise.resolve(
        where.AND[1].OR.filter((target: any) => rates.has(target.scope)).map(
          (target: any) =>
            scopedPolicy(
              FinancialPolicyType.PARTNER_COMMISSION,
              target.scope,
              rates.get(target.scope)!,
            ),
        ),
      ),
    );
    const result = await new FinancialPolicyService({
      get: jest.fn().mockReturnValue("true"),
    } as any).resolveForVenue(
      { financialPolicyRevision: { findMany } } as any,
      "venue-id",
      "partner-id",
      { countryCode: "IN", stateCode: "RJ", cityCode: "Jaipur" },
    );
    expect(result.partnerCommission).toMatchObject({
      scope: FinancialPolicyScope.VENUE,
      rateBps: 0,
    });
  });

  it("resolves venue before city before global, including a zero venue rate", async () => {
    const findMany = jest.fn(({ where }: any) =>
      Promise.resolve(
        where.AND[1].OR.filter(
          (target: any) =>
            (where.AND[0].policyType ===
              FinancialPolicyType.PARTNER_COMMISSION &&
              target.scope === FinancialPolicyScope.VENUE) ||
            (where.AND[0].policyType ===
              FinancialPolicyType.CUSTOMER_PLATFORM_FEE &&
              target.scope === FinancialPolicyScope.CITY),
        ).map((target: any) =>
          policyForTarget(
            where.AND[0].policyType,
            target,
            where.AND[0].policyType === FinancialPolicyType.PARTNER_COMMISSION
              ? 0
              : 250,
          ),
        ),
      ),
    );
    const result = await new FinancialPolicyService().resolveForVenue(
      { financialPolicyRevision: { findMany } } as any,
      "venue-id",
      "partner-id",
      { countryCode: "IN", stateCode: "Madhya Pradesh", cityCode: " Indore " },
    );
    expect(result.partnerCommission.rateBps).toBe(0);
    expect(result.customerPlatformFee.scope).toBe(FinancialPolicyScope.CITY);
    expect(findMany).toHaveBeenCalledTimes(2);
    expect(findMany.mock.calls[0][0].where.AND[0]).toMatchObject({
      cancelledAt: null,
    });
    expect(findMany.mock.calls[0][0].where.AND[1].OR).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          countryCode: "in",
          stateCode: "madhya pradesh",
          cityCode: "indore",
        }),
      ]),
    );
    expect(findMany.mock.calls[0][0].where.AND[1].OR).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          policyType: FinancialPolicyType.PARTNER_COMMISSION,
          scope: FinancialPolicyScope.PARTNER,
        }),
      ]),
    );
  });

  it("resolves partner before city and global", async () => {
    const findMany = jest.fn(({ where }: any) =>
      Promise.resolve(
        where.AND[1].OR.some(
          (target: any) => target.scope === FinancialPolicyScope.PARTNER,
        )
          ? [
              scopedPolicy(
                where.AND[0].policyType,
                FinancialPolicyScope.PARTNER,
                350,
              ),
            ]
          : [],
      ),
    );
    const result = await new FinancialPolicyService({
      get: jest.fn().mockReturnValue("true"),
    } as any).resolveForVenue(
      { financialPolicyRevision: { findMany } } as any,
      "venue-id",
      "partner-id",
      { countryCode: "IN", stateCode: "RJ", cityCode: "Jaipur" },
    );
    expect(result.partnerCommission.scope).toBe(FinancialPolicyScope.PARTNER);
    expect(result.customerPlatformFee.scope).toBe(FinancialPolicyScope.PARTNER);
  });

  it("resolves an approved venue activity before venue, partner, city and global", async () => {
    const findMany = jest.fn(({ where }: any) =>
      Promise.resolve(
        where.AND[0].policyType === FinancialPolicyType.PARTNER_COMMISSION
          ? [
              scopedPolicy(
                FinancialPolicyType.PARTNER_COMMISSION,
                FinancialPolicyScope.ACTIVITY,
                0,
              ),
            ]
          : [
              scopedPolicy(
                FinancialPolicyType.CUSTOMER_PLATFORM_FEE,
                FinancialPolicyScope.GLOBAL,
                200,
              ),
            ],
      ),
    );
    const result = await new FinancialPolicyService({
      get: jest.fn().mockReturnValue("true"),
    } as any).resolveForVenue(
      {
        financialPolicyRevision: { findMany },
        venueActivity: {
          findFirst: jest.fn().mockResolvedValue({ activityId: "activity-a" }),
        },
      } as any,
      "venue-id",
      "partner-id",
      { countryCode: "IN", stateCode: "RJ", cityCode: "Jaipur" },
      "activity-a",
    );
    expect(result.partnerCommission).toMatchObject({
      scope: FinancialPolicyScope.ACTIVITY,
      rateBps: 0,
      activityId: "activity-a",
    });
    expect(result.customerPlatformFee).toMatchObject({
      scope: FinancialPolicyScope.GLOBAL,
      rateBps: 200,
    });
  });

  it.each([undefined, "", "false"])(
    "fails closed when partner scope approval is %p",
    async (configured) => {
      const findMany = jest.fn(({ where }: any) =>
        Promise.resolve([
          scopedPolicy(where.policyType, FinancialPolicyScope.GLOBAL, 200),
        ]),
      );
      const service = new FinancialPolicyService({
        get: jest.fn().mockReturnValue(configured),
      } as any);
      await service.resolveForVenue(
        { financialPolicyRevision: { findMany } } as any,
        "venue-id",
        "partner-id",
        null,
      );
      expect(
        findMany.mock.calls.flatMap(([args]: any[]) => args.where.AND[1].OR),
      ).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ scope: FinancialPolicyScope.PARTNER }),
        ]),
      );
    },
  );

  it("rejects malformed partner scope approval configuration", async () => {
    const service = new FinancialPolicyService({
      get: jest.fn().mockReturnValue("TRUE"),
    } as any);
    await expect(
      service.resolveForVenue({} as any, "venue", "partner", null),
    ).rejects.toThrow(
      "FINANCIAL_PARTNER_POLICY_SCOPE_APPROVED must be true or false",
    );
  });
});

describe("financial quote arithmetic", () => {
  it("keeps the approved ₹1,341.60 customer total and ₹987.60 entitlement exact", () => {
    const quote = buildFinancialQuote(
      120_000n,
      0n,
      policy(FinancialPolicyType.PARTNER_COMMISSION, 1_500),
      policy(FinancialPolicyType.CUSTOMER_PLATFORM_FEE, 1_000),
      "UNCLASSIFIED",
      null,
      {
        enabled: true,
        jurisdiction: "INTRA_STATE",
        supplierTaxProfileVersion: "activ-gst-v1",
        customerBillingStateCode: "33",
        partnerBillingStateCode: "33",
        partnerGstin: "33AAAPT0001A1Z5",
        partnerGstinVerified: true,
      },
    );

    expect(quote.total).toBe(134_160);
    expect(quote.gst?.customerPlatformFee.totalPaise).toBe(2_160);
    expect(quote.gst?.partnerCommission.totalPaise).toBe(3_240);
    expect(quote.financial.partnerEntitlementPaise).toBe(98_760);
  });

  it("freezes the approved mixed-state ₹1,000 example with independent tax", () => {
    const quote = buildFinancialQuote(
      100_000n,
      0n,
      policy(FinancialPolicyType.PARTNER_COMMISSION, 1_000),
      policy(FinancialPolicyType.CUSTOMER_PLATFORM_FEE, 1_000),
      "UNCLASSIFIED",
      null,
      {
        enabled: true,
        jurisdiction: "INTRA_STATE",
        supplierTaxProfileVersion: "activ-gst-v1",
        customerBillingStateCode: "33",
        partnerBillingStateCode: "03",
        partnerGstin: "03AAACB2894G1ZX",
        partnerGstinVerified: true,
      },
    );
    expect(quote.total).toBe(111_800);
    expect(quote.financial.partnerEntitlementPaise).toBe(88_200);
    expect(quote.financial.grossActivFeeRevenuePaise).toBe(20_000);
    expect(quote.gst?.customerPlatformFee).toMatchObject({
      cgstPaise: 900,
      sgstPaise: 900,
      igstPaise: 0,
    });
    expect(quote.gst?.partnerCommission).toMatchObject({
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 1_800,
    });
  });

  it.each([
    ["08", 0, 0, 1_800],
    ["33", 900, 900, 0],
  ] as const)(
    "uses the latest customer billing state for a fresh dynamic quote: %s",
    (customerState, cgstPaise, sgstPaise, igstPaise) => {
      const quote = buildFinancialQuote(
        100_000n,
        0n,
        policy(FinancialPolicyType.PARTNER_COMMISSION, 1_000),
        policy(FinancialPolicyType.CUSTOMER_PLATFORM_FEE, 1_000),
        "UNCLASSIFIED",
        null,
        {
          enabled: true,
          jurisdiction: "INTRA_STATE",
          supplierTaxProfileVersion: "activ-gst-v1",
          customerBillingStateCode: customerState,
          partnerBillingStateCode: "33",
          partnerGstin: "33AAAPT0001A1Z5",
          partnerGstinVerified: true,
        },
      );
      expect(quote.gst?.configVersion).toBe("activ-gst-v1");
      expect(quote.gst?.jurisdiction).toBe("DYNAMIC");
      expect(quote.gst?.customerPlatformFee).toMatchObject({
        cgstPaise,
        sgstPaise,
        igstPaise,
      });
    },
  );

  it("does not fall back to fixed intra-state GST when dynamic state data is missing", () => {
    expect(() =>
      buildFinancialQuote(
        100_000n,
        0n,
        policy(FinancialPolicyType.PARTNER_COMMISSION, 1_000),
        policy(FinancialPolicyType.CUSTOMER_PLATFORM_FEE, 1_000),
        "UNCLASSIFIED",
        null,
        {
          enabled: true,
          jurisdiction: "INTRA_STATE",
          supplierTaxProfileVersion: "activ-gst-v1",
          partnerBillingStateCode: "33",
        },
      ),
    ).toThrow("Customer billing state is required");
  });

  it.each([
    [2_000, 200, 102_000, 80_000, 22_000],
    [2_000, 500, 105_000, 80_000, 25_000],
    [1_000, 500, 105_000, 90_000, 15_000],
    [0, 500, 105_000, 100_000, 5_000],
    [2_000, 0, 100_000, 80_000, 20_000],
    [0, 0, 100_000, 100_000, 0],
  ] as const)(
    "keeps the six independent ₹1,000 scenarios exact: %s/%s bps",
    (commissionBps, feeBps, customerPays, entitlement, grossRevenue) => {
      const quote = buildFinancialQuote(
        100_000n,
        0n,
        policy(FinancialPolicyType.PARTNER_COMMISSION, commissionBps),
        policy(FinancialPolicyType.CUSTOMER_PLATFORM_FEE, feeBps),
      );
      expect(quote.total).toBe(customerPays);
      expect(
        quote.financial.partnerNetBasePaise -
          quote.financial.partnerCommission.amountPaise,
      ).toBe(entitlement);
      expect(
        quote.financial.partnerCommission.amountPaise +
          quote.financial.customerPlatformFee.amountPaise,
      ).toBe(grossRevenue);
    },
  );

  it.each([
    [2_000, 200, 102_000, 80_000],
    [2_000, 500, 105_000, 80_000],
    [1_000, 500, 105_000, 90_000],
    [0, 500, 105_000, 100_000],
    [2_000, 0, 100_000, 80_000],
    [0, 0, 100_000, 100_000],
  ] as const)(
    "keeps commission and platform fee independent: %s/%s bps",
    (commissionBps, feeBps, total, entitlement) => {
      const quote = buildFinancialQuote(
        100_000n,
        0n,
        policy(FinancialPolicyType.PARTNER_COMMISSION, commissionBps),
        policy(FinancialPolicyType.CUSTOMER_PLATFORM_FEE, feeBps),
      );
      expect(quote.total).toBe(total);
      expect(
        quote.financial.partnerNetBasePaise -
          quote.financial.partnerCommission.amountPaise,
      ).toBe(entitlement);
      expect(quote.financial.customerPlatformFee.amountPaise).toBe(
        feeBps === 200 ? 2_000 : feeBps === 500 ? 5_000 : 0,
      );
    },
  );

  it.each([
    [0, 0, 100_000],
    [500, 5_000, 95_000],
    [1_000, 10_000, 90_000],
    [2_000, 20_000, 80_000],
  ] as const)(
    "calculates the ₹1,000 entitlement for %s bps",
    (rateBps, commission, entitlement) => {
      const quote = buildFinancialQuote(
        100_000n,
        0n,
        policy(FinancialPolicyType.PARTNER_COMMISSION, rateBps),
        policy(FinancialPolicyType.CUSTOMER_PLATFORM_FEE, 0),
      );
      expect(quote.financial.partnerCommission.amountPaise).toBe(commission);
      expect(
        quote.financial.partnerNetBasePaise -
          quote.financial.partnerCommission.amountPaise,
      ).toBe(entitlement);
      expect(quote.total).toBe(100_000);
    },
  );

  it("rounds half up using integer paise", () => {
    expect(roundBpsPaise(25n, 200)).toBe(1n);
    expect(roundBpsPaise(24n, 200)).toBe(0n);
  });

  it("keeps the two policies independent and records unclassified discount funding", () => {
    const quote = buildFinancialQuote(
      10_000n,
      1_000n,
      policy(FinancialPolicyType.PARTNER_COMMISSION, 500),
      policy(FinancialPolicyType.CUSTOMER_PLATFORM_FEE, 200),
    );
    expect(quote.financial.partnerCommission.amountPaise).toBe(500);
    expect(quote.financial.customerPlatformFee.amountPaise).toBe(180);
    expect(quote.total).toBe(9_180);
    expect(quote.financial.discountFunding).toBe("UNCLASSIFIED");
  });

  it("treats an explicit zero rate as a valid policy", () => {
    const quote = buildFinancialQuote(
      10_000n,
      0n,
      policy(FinancialPolicyType.PARTNER_COMMISSION, 0),
      policy(FinancialPolicyType.CUSTOMER_PLATFORM_FEE, 0),
    );
    expect(quote.fees).toBe(0);
    expect(quote.financial.partnerCommission.amountPaise).toBe(0);
  });

  it.each([
    ["PLATFORM", null, 10_000, 1_000, 0, 10_000, 500],
    ["PARTNER", null, 10_000, 0, 1_000, 9_000, 450],
    ["SHARED", 4_000, 10_000, 600, 400, 9_600, 480],
  ] as const)(
    "records balanced %s coupon funding and commissions only the partner-funded base",
    (
      funding,
      partnerBps,
      slot,
      platformDiscount,
      partnerDiscount,
      partnerBase,
      commission,
    ) => {
      const quote = buildFinancialQuote(
        BigInt(slot),
        1_000n,
        policy(FinancialPolicyType.PARTNER_COMMISSION, 500),
        policy(FinancialPolicyType.CUSTOMER_PLATFORM_FEE, 200),
        funding,
        partnerBps,
      );
      expect(quote.financial).toMatchObject({
        discountFunding: funding,
        platformFundedDiscountPaise: platformDiscount,
        partnerFundedDiscountPaise: partnerDiscount,
        partnerNetBasePaise: partnerBase,
      });
      expect(quote.financial.partnerCommission).toMatchObject({
        baseAmountPaise: partnerBase,
        amountPaise: commission,
      });
    },
  );
});
