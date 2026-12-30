import {
  BadRequestException,
  Injectable,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  FinancialPolicyRevision,
  FinancialPolicyScope,
  FinancialPolicyType,
  Prisma,
} from "@prisma/client";
import { partnerPolicyScopeApproved } from "./financial-policy-config";
import {
  calculateGstComponents,
  DYNAMIC_GST_CONFIG_VERSION,
  fixedGstConfigFromEnvironment,
  GstConfig,
  resolveDynamicGst,
} from "./gst";
import { timePerfStage } from "../common/perf-timing";

export type AppliedFinancialPolicy = Pick<
  FinancialPolicyRevision,
  "id" | "policyType" | "scope" | "rateBps" | "version" | "effectiveFrom"
> & { activityId?: string | null };

export type FinancialQuote = {
  schemaVersion: 2 | 3;
  subtotal: number;
  discount: number;
  fees: number;
  tax: number;
  total: number;
  currency: "INR";
  financial: {
    slotAmountPaise: number;
    activityId?: string | null;
    netSlotAmountPaise: number;
    discountFunding:
      "NONE" | "UNCLASSIFIED" | "PLATFORM" | "PARTNER" | "SHARED";
    platformFundedDiscountPaise: number;
    partnerFundedDiscountPaise: number;
    partnerNetBasePaise: number;
    partnerCommission: PolicyCharge;
    customerPlatformFee: PolicyCharge;
    partnerEntitlementPaise: number;
    grossActivFeeRevenuePaise: number;
  };
  gst?: {
    enabled: true;
    configVersion: "fixed-18-v1" | "activ-gst-v1";
    rateBps: 1800;
    jurisdiction: string;
    partnerCommission: ReturnType<typeof calculateGstComponents>;
    customerPlatformFee: ReturnType<typeof calculateGstComponents>;
    totalGstPaise: number;
    finalCustomerPayablePaise: number;
    finalPartnerEntitlementPaise: number;
    supplierTaxProfileVersion?: string;
    recipientTaxClassification?: "B2B" | "B2C" | "UNRESOLVED";
    customerBillingStateCode?: string;
    partnerBillingStateCode?: string;
    partnerGstin?: string;
    partnerGstinVerified?: boolean;
    customerPlaceOfSupplyStateCode?: string;
    partnerPlaceOfSupplyStateCode?: string;
    customerRecipientClassification?: "B2B" | "B2C";
    partnerRecipientClassification?: "B2B" | "B2C";
  };
};

export type FinancialPolicyLocation = {
  countryCode: string;
  stateCode: string;
  cityCode: string;
};

export type PartnerTaxProfileSource = {
  state?: string | null;
  gstNumber?: string | null;
  kycStatus?: string | null;
  onboardingStatus?: string | null;
};

export function mergePartnerTaxProfile(
  businessProfile: PartnerTaxProfileSource | null | undefined,
  venueProfile: PartnerTaxProfileSource | null | undefined,
): PartnerTaxProfileSource {
  return {
    state:
      businessProfile?.state?.trim() || venueProfile?.state?.trim() || null,
    gstNumber: businessProfile?.gstNumber ?? null,
    kycStatus: businessProfile?.kycStatus ?? null,
    onboardingStatus: venueProfile?.onboardingStatus ?? null,
  };
}

type PolicyCharge = {
  policyId: string;
  activityId?: string | null;
  version: number;
  scope: FinancialPolicyScope;
  rateBps: number;
  baseAmountPaise: number;
  amountPaise: number;
};

type FinancialPolicyInput = Omit<AppliedFinancialPolicy, "id"> & {
  id?: string;
  policyId?: string;
};

export function roundBpsPaise(amountPaise: bigint, rateBps: number): bigint {
  if (
    amountPaise < 0n ||
    !Number.isInteger(rateBps) ||
    rateBps < 0 ||
    rateBps > 10_000
  )
    throw new RangeError("Invalid financial policy input");
  return (amountPaise * BigInt(rateBps) + 5_000n) / 10_000n;
}

function jsonNumber(value: bigint): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number))
    throw new RangeError("Amount exceeds the supported JSON integer range");
  return number;
}

function charge(policy: FinancialPolicyInput, base: bigint): PolicyCharge {
  const policyId = policy.id ?? policy.policyId;
  if (!policyId) throw new RangeError("Financial policy identity is required");
  return {
    policyId,
    activityId: policy.activityId,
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
  partnerCommission: FinancialPolicyInput,
  customerPlatformFee: FinancialPolicyInput,
  discountFunding:
    "UNCLASSIFIED" | "PLATFORM" | "PARTNER" | "SHARED" = "UNCLASSIFIED",
  partnerFundingBps: number | null = null,
  gst: GstConfig = { enabled: false, jurisdiction: "INTRA_STATE" },
): FinancialQuote {
  const discount =
    discountPaise > slotAmountPaise ? slotAmountPaise : discountPaise;
  const net = slotAmountPaise - discount;
  const funding = discount === 0n ? "NONE" : discountFunding;
  const partnerFunded =
    funding === "PARTNER"
      ? discount
      : funding === "PLATFORM"
        ? 0n
        : funding === "SHARED" && Number.isInteger(partnerFundingBps)
          ? roundBpsPaise(discount, partnerFundingBps!)
          : 0n;
  const platformFunded =
    funding === "PLATFORM" || funding === "SHARED"
      ? discount - partnerFunded
      : 0n;
  const partnerNetBase = slotAmountPaise - partnerFunded;
  const platformFee = roundBpsPaise(net, customerPlatformFee.rateBps);
  const commission = roundBpsPaise(partnerNetBase, partnerCommission.rateBps);
  const dynamicMode =
    gst.enabled && gst.supplierTaxProfileVersion === DYNAMIC_GST_CONFIG_VERSION;
  const dynamic = dynamicMode ? resolveDynamicGst(gst) : null;
  if (dynamicMode && !dynamic) {
    throw new Error(
      "Dynamic GST resolution is required for GST-enabled quotes",
    );
  }
  const commissionGst = gst.enabled
    ? calculateGstComponents(
        commission,
        dynamic ? dynamic.partner.jurisdiction : gst.jurisdiction,
      )
    : null;
  const platformFeeGst = gst.enabled
    ? calculateGstComponents(
        platformFee,
        dynamic ? dynamic.customer.jurisdiction : gst.jurisdiction,
      )
    : null;
  const gstTotal =
    BigInt(commissionGst?.totalPaise ?? 0) +
    BigInt(platformFeeGst?.totalPaise ?? 0);
  const entitlement =
    partnerNetBase - commission - BigInt(commissionGst?.totalPaise ?? 0);
  const customerPayable =
    net + platformFee + BigInt(platformFeeGst?.totalPaise ?? 0);
  const result: FinancialQuote = {
    schemaVersion: gst.enabled ? 3 : 2,
    subtotal: jsonNumber(slotAmountPaise),
    discount: jsonNumber(discount),
    fees: jsonNumber(platformFee),
    tax: jsonNumber(gstTotal),
    total: jsonNumber(customerPayable),
    currency: "INR",
    financial: {
      slotAmountPaise: jsonNumber(slotAmountPaise),
      activityId: partnerCommission.activityId ?? null,
      netSlotAmountPaise: jsonNumber(net),
      discountFunding: funding,
      platformFundedDiscountPaise: jsonNumber(platformFunded),
      partnerFundedDiscountPaise: jsonNumber(partnerFunded),
      partnerNetBasePaise: jsonNumber(partnerNetBase),
      partnerCommission: charge(partnerCommission, partnerNetBase),
      customerPlatformFee: charge(customerPlatformFee, net),
      partnerEntitlementPaise: jsonNumber(entitlement),
      grossActivFeeRevenuePaise: jsonNumber(commission + platformFee),
    },
  };
  if (gst.enabled && commissionGst && platformFeeGst)
    result.gst = {
      enabled: true,
      configVersion: dynamic ? DYNAMIC_GST_CONFIG_VERSION : "fixed-18-v1",
      rateBps: 1800,
      // A dynamic quote has independent customer and partner jurisdictions;
      // exposing a fixed INTRA_STATE value here is misleading. The component
      // objects remain the authoritative tax breakup.
      jurisdiction: dynamic ? "DYNAMIC" : gst.jurisdiction,
      partnerCommission: commissionGst,
      customerPlatformFee: platformFeeGst,
      totalGstPaise: jsonNumber(gstTotal),
      finalCustomerPayablePaise: jsonNumber(customerPayable),
      finalPartnerEntitlementPaise: jsonNumber(entitlement),
      supplierTaxProfileVersion: gst.supplierTaxProfileVersion,
      recipientTaxClassification: gst.recipientTaxClassification,
      customerBillingStateCode: gst.customerBillingStateCode,
      partnerBillingStateCode: gst.partnerBillingStateCode,
      partnerGstin: gst.partnerGstin,
      partnerGstinVerified: gst.partnerGstinVerified,
      customerPlaceOfSupplyStateCode: dynamic?.customer.stateCode,
      partnerPlaceOfSupplyStateCode: dynamic?.partner.stateCode,
      customerRecipientClassification: dynamic?.customer.classification,
      partnerRecipientClassification: dynamic?.partner.classification,
    };
  return result;
}

@Injectable()
export class FinancialPolicyService {
  constructor(@Optional() private readonly config?: ConfigService) {}

  gstConfig(): GstConfig {
    return fixedGstConfigFromEnvironment();
  }

  async gstConfigForTransaction(
    tx: Prisma.TransactionClient,
    userId: string,
    partnerProfile: PartnerTaxProfileSource | null | undefined,
  ): Promise<GstConfig> {
    const config = this.gstConfig();
    if (!config.enabled || !config.supplierTaxProfileVersion) return config;
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { preferences: true },
    });
    const preferences =
      user?.preferences &&
      typeof user.preferences === "object" &&
      !Array.isArray(user.preferences)
        ? (user.preferences as Record<string, unknown>)
        : {};
    const customerBillingStateCode =
      typeof preferences.billingStateCode === "string"
        ? preferences.billingStateCode
        : undefined;
    if (config.supplierTaxProfileVersion === DYNAMIC_GST_CONFIG_VERSION) {
      if (!customerBillingStateCode)
        throw new BadRequestException({
          code: "CUSTOMER_BILLING_STATE_REQUIRED",
          message:
            "Customer billing state is required for GST-enabled checkout",
        });
      if (!partnerProfile?.state)
        throw new BadRequestException({
          code: "PARTNER_TAX_PROFILE_INCOMPLETE",
          message: "Partner billing state is required for GST-enabled checkout",
        });
    }
    return {
      ...config,
      customerBillingStateCode,
      partnerBillingStateCode: partnerProfile?.state ?? undefined,
      partnerGstin: partnerProfile?.gstNumber ?? undefined,
      partnerGstinVerified:
        (partnerProfile?.kycStatus ?? partnerProfile?.onboardingStatus) ===
        "APPROVED",
    };
  }

  async resolveForVenue(
    tx: Prisma.TransactionClient,
    venueId: string,
    partnerId: string,
    location: FinancialPolicyLocation | null,
    activityId?: string,
    at = new Date(),
  ) {
    const [partnerCommission, customerPlatformFee] = await Promise.all([
      this.resolve(
        tx,
        FinancialPolicyType.PARTNER_COMMISSION,
        venueId,
        partnerId,
        location,
        at,
        activityId,
      ),
      this.resolve(
        tx,
        FinancialPolicyType.CUSTOMER_PLATFORM_FEE,
        venueId,
        partnerId,
        location,
        at,
      ),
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
    activityId?: string,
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
    if (activityId) {
      const activityLink = await tx.venueActivity.findFirst({
        where: { venueId, activityId, status: "APPROVED" },
        select: { activityId: true },
      });
      if (!activityLink)
        throw new ServiceUnavailableException(
          "Activity is not approved for this venue",
        );
    }
    const targets: Prisma.FinancialPolicyRevisionWhereInput[] = [
      ...(policyType === FinancialPolicyType.PARTNER_COMMISSION && activityId
        ? [{ scope: FinancialPolicyScope.ACTIVITY, venueId, activityId }]
        : []),
      { scope: FinancialPolicyScope.VENUE, venueId },
      ...(partnerScopeEnabled
        ? [{ scope: FinancialPolicyScope.PARTNER, partnerId }]
        : []),
      ...(location
        ? [
            {
              scope: FinancialPolicyScope.CITY,
              countryCode: normalizeLocationPart(location.countryCode),
              stateCode: normalizeLocationPart(location.stateCode),
              cityCode: normalizeLocationPart(location.cityCode),
            },
          ]
        : []),
      { scope: FinancialPolicyScope.GLOBAL },
    ];
    // Read all matching scopes in one transaction query, then apply the
    // precedence order in memory. This keeps policy resolution consistent
    // with the slot lock while avoiding up to five sequential round trips.
    const policies = await timePerfStage(
      `booking.financialPolicy.${policyType}.query`,
      () =>
        tx.financialPolicyRevision.findMany({
          where: { AND: [active, { OR: targets }] },
          orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }],
          select: {
            id: true,
            policyType: true,
            scope: true,
            rateBps: true,
            version: true,
            effectiveFrom: true,
            activityId: true,
            countryCode: true,
            stateCode: true,
            cityCode: true,
            venueId: true,
            partnerId: true,
          },
        }),
      { targetCount: targets.length },
    );

    for (const target of targets) {
      const policy = policies.find((candidate) =>
        Object.entries(target).every(
          ([key, value]) => candidate[key as keyof typeof candidate] === value,
        ),
      );
      if (policy) return policy;
    }
    throw new ServiceUnavailableException(`No active ${policyType} policy`);
  }
}

export function normalizeLocationPart(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}
