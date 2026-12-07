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
      where: expect.objectContaining({ policyType: FinancialPolicyType.PARTNER_COMMISSION, scope: FinancialPolicyScope.CITY }),
    }));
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
});
