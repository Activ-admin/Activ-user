import { FinancialPolicyScope, FinancialPolicyType } from "@prisma/client";
import { buildFinancialQuote, FinancialPolicyService, roundBpsPaise } from "./financial-policy.service";

const policy = (type: FinancialPolicyType, rateBps: number) => ({
  id: `${type}-${rateBps}`,
  policyType: type,
  scope: FinancialPolicyScope.GLOBAL,
  rateBps,
  version: 1,
  effectiveFrom: new Date("2026-01-01T00:00:00Z"),
});

describe("financial policy inheritance", () => {
  it("resolves venue before city before global, including a zero venue rate", async () => {
    const findFirst = jest.fn(({ where }: any) => {
      if (where.policyType === FinancialPolicyType.PARTNER_COMMISSION && where.scope === FinancialPolicyScope.VENUE)
        return Promise.resolve(policy(FinancialPolicyType.PARTNER_COMMISSION, 0));
      if (where.policyType === FinancialPolicyType.CUSTOMER_PLATFORM_FEE && where.scope === FinancialPolicyScope.CITY)
        return Promise.resolve({ ...policy(FinancialPolicyType.CUSTOMER_PLATFORM_FEE, 250), scope: FinancialPolicyScope.CITY });
      return Promise.resolve(null);
    });
    const result = await new FinancialPolicyService().resolveForVenue(
      { financialPolicyRevision: { findFirst } } as any,
      "venue-id",
      "partner-id",
      { countryCode: "IN", stateCode: "Madhya Pradesh", cityCode: " Indore " },
    );
    expect(result.partnerCommission.rateBps).toBe(0);
    expect(result.customerPlatformFee.scope).toBe(FinancialPolicyScope.CITY);
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        countryCode: "in",
        stateCode: "madhya pradesh",
        cityCode: "indore",
        cancelledAt: null,
      }),
    }));
    expect(findFirst).not.toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ policyType: FinancialPolicyType.PARTNER_COMMISSION, scope: FinancialPolicyScope.PARTNER }),
    }));
  });

  it("resolves partner before city and global", async () => {
    const findFirst = jest.fn(({ where }: any) => Promise.resolve(
      where.scope === FinancialPolicyScope.PARTNER
        ? { ...policy(where.policyType, 350), scope: FinancialPolicyScope.PARTNER }
        : null,
    ));
    const result = await new FinancialPolicyService({
      get: jest.fn().mockReturnValue("true"),
    } as any).resolveForVenue(
      { financialPolicyRevision: { findFirst } } as any,
      "venue-id", "partner-id",
      { countryCode: "IN", stateCode: "RJ", cityCode: "Jaipur" },
    );
    expect(result.partnerCommission.scope).toBe(FinancialPolicyScope.PARTNER);
    expect(result.customerPlatformFee.scope).toBe(FinancialPolicyScope.PARTNER);
  });

  it.each([undefined, "", "false"])(
    "fails closed when partner scope approval is %p",
    async (configured) => {
      const findFirst = jest.fn(({ where }: any) =>
        Promise.resolve(
          where.scope === FinancialPolicyScope.GLOBAL
            ? policy(where.policyType, 200)
            : null,
        ),
      );
      const service = new FinancialPolicyService({
        get: jest.fn().mockReturnValue(configured),
      } as any);
      await service.resolveForVenue(
        { financialPolicyRevision: { findFirst } } as any,
        "venue-id",
        "partner-id",
        null,
      );
      expect(findFirst).not.toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ scope: FinancialPolicyScope.PARTNER }),
        }),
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
    (funding, partnerBps, slot, platformDiscount, partnerDiscount, partnerBase, commission) => {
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
