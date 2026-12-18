import { Injectable, Optional, ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  FinancialPolicyRevision,
  FinancialPolicyScope,
  FinancialPolicyType,
  Prisma,
} from "@prisma/client";
import { partnerPolicyScopeApproved } from "./financial-policy-config";

export type AppliedFinancialPolicy = Pick<
  FinancialPolicyRevision,
  "id" | "policyType" | "scope" | "rateBps" | "version" | "effectiveFrom"
>;

export type FinancialQuote = {
  schemaVersion: 2;
  subtotal: number;
  discount: number;
  fees: number;
  tax: 0;
  total: number;
  currency: "INR";
  financial: {
    slotAmountPaise: number;
    netSlotAmountPaise: number;
    discountFunding: "NONE" | "UNCLASSIFIED" | "PLATFORM" | "PARTNER" | "SHARED";
    platformFundedDiscountPaise: number;
    partnerFundedDiscountPaise: number;
    partnerNetBasePaise: number;
    partnerCommission: PolicyCharge;
    customerPlatformFee: PolicyCharge;
  };
};

export type FinancialPolicyLocation = {
  countryCode: string;
  stateCode: string;
  cityCode: string;
};

type PolicyCharge = {
  policyId: string;
  version: number;
  scope: FinancialPolicyScope;
  rateBps: number;
  baseAmountPaise: number;
  amountPaise: number;
};

export function roundBpsPaise(amountPaise: bigint, rateBps: number): bigint {
  if (amountPaise < 0n || !Number.isInteger(rateBps) || rateBps < 0 || rateBps > 10_000)
    throw new RangeError("Invalid financial policy input");
  return (amountPaise * BigInt(rateBps) + 5_000n) / 10_000n;
}

function jsonNumber(value: bigint): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number))
    throw new RangeError("Amount exceeds the supported JSON integer range");
  return number;
}

function charge(policy: AppliedFinancialPolicy, base: bigint): PolicyCharge {
  return {
    policyId: policy.id,
    version: policy.version,
    scope: policy.scope,
    rateBps: policy.rateBps,
    baseAmountPaise: jsonNumber(base),
    amountPaise: jsonNumber(roundBpsPaise(base, policy.rateBps)),
  };
}

export function buildFinancialQuote(
  slotAmountPaise: bigint,
  discountPaise: bigint,
  partnerCommission: AppliedFinancialPolicy,
  customerPlatformFee: AppliedFinancialPolicy,
  discountFunding: "UNCLASSIFIED" | "PLATFORM" | "PARTNER" | "SHARED" = "UNCLASSIFIED",
  partnerFundingBps: number | null = null,
): FinancialQuote {
  const discount = discountPaise > slotAmountPaise ? slotAmountPaise : discountPaise;
  const net = slotAmountPaise - discount;
  const funding = discount === 0n ? "NONE" : discountFunding;
  const partnerFunded = funding === "PARTNER" ? discount
    : funding === "PLATFORM" ? 0n
      : funding === "SHARED" && Number.isInteger(partnerFundingBps)
        ? roundBpsPaise(discount, partnerFundingBps!) : 0n;
  const platformFunded = funding === "PLATFORM" || funding === "SHARED"
    ? discount - partnerFunded : 0n;
  const partnerNetBase = slotAmountPaise - partnerFunded;
  const platformFee = roundBpsPaise(net, customerPlatformFee.rateBps);
  return {
    schemaVersion: 2,
    subtotal: jsonNumber(slotAmountPaise),
    discount: jsonNumber(discount),
    fees: jsonNumber(platformFee),
    tax: 0,
    total: jsonNumber(net + platformFee),
    currency: "INR",
    financial: {
      slotAmountPaise: jsonNumber(slotAmountPaise),
      netSlotAmountPaise: jsonNumber(net),
      discountFunding: funding,
      platformFundedDiscountPaise: jsonNumber(platformFunded),
      partnerFundedDiscountPaise: jsonNumber(partnerFunded),
      partnerNetBasePaise: jsonNumber(partnerNetBase),
      partnerCommission: charge(partnerCommission, partnerNetBase),
      customerPlatformFee: charge(customerPlatformFee, net),
    },
  };
}

@Injectable()
export class FinancialPolicyService {
  constructor(@Optional() private readonly config?: ConfigService) {}

  async resolveForVenue(
    tx: Prisma.TransactionClient,
    venueId: string,
    partnerId: string,
    location: FinancialPolicyLocation | null,
    at = new Date(),
  ) {
    const [partnerCommission, customerPlatformFee] = await Promise.all([
      this.resolve(tx, FinancialPolicyType.PARTNER_COMMISSION, venueId, partnerId, location, at),
      this.resolve(tx, FinancialPolicyType.CUSTOMER_PLATFORM_FEE, venueId, partnerId, location, at),
    ]);
    return { partnerCommission, customerPlatformFee };
  }

  private async resolve(
    tx: Prisma.TransactionClient,
    policyType: FinancialPolicyType,
    venueId: string,
    partnerId: string,
    location: FinancialPolicyLocation | null,
    at: Date,
  ): Promise<AppliedFinancialPolicy> {
    const active = {
      policyType,
      cancelledAt: null,
      effectiveFrom: { lte: at },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }],
    } satisfies Prisma.FinancialPolicyRevisionWhereInput;
    const partnerScopeEnabled = partnerPolicyScopeApproved(
      this.config?.get<string>("FINANCIAL_PARTNER_POLICY_SCOPE_APPROVED"),
    );
    const targets = [
      { scope: FinancialPolicyScope.VENUE, venueId },
      ...(partnerScopeEnabled
        ? [{ scope: FinancialPolicyScope.PARTNER, partnerId }]
        : []),
      ...(location ? [{
        scope: FinancialPolicyScope.CITY,
        countryCode: normalizeLocationPart(location.countryCode),
        stateCode: normalizeLocationPart(location.stateCode),
        cityCode: normalizeLocationPart(location.cityCode),
      }] : []),
      { scope: FinancialPolicyScope.GLOBAL },
    ];
    for (const target of targets) {
      const policy = await tx.financialPolicyRevision.findFirst({
        where: { ...active, ...target },
        orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }],
        select: {
          id: true,
          policyType: true,
          scope: true,
          rateBps: true,
          version: true,
          effectiveFrom: true,
        },
      });
      if (policy) return policy;
    }
    throw new ServiceUnavailableException(`No active ${policyType} policy`);
  }
}

export function normalizeLocationPart(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}
