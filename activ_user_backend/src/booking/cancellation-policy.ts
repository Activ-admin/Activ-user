import { ConflictException } from "@nestjs/common";

export const CANCELLATION_CUTOFF_MINUTES = 30;

export type CancellationEligibility = {
  cancellationAllowed: boolean;
  refundEligible: boolean;
  cutoffAt: Date;
  reasonCode:
    | "ELIGIBLE"
    | "LATE_NO_REFUND"
    | "SLOT_STARTED"
    | "COMPLETED"
    | "ALREADY_CANCELLED"
    | "UNPAID_BOOKING"
    | "NOT_CANCELLABLE";
};

export function cancellationEligibility(
  startsAt: Date,
  now = new Date(),
): CancellationEligibility {
  const cutoffAt = new Date(
    startsAt.getTime() - CANCELLATION_CUTOFF_MINUTES * 60_000,
  );
  if (now >= startsAt) {
    return {
      cancellationAllowed: false,
      refundEligible: false,
      cutoffAt,
      reasonCode: "SLOT_STARTED",
    };
  }
  return {
    cancellationAllowed: true,
    refundEligible: now <= cutoffAt,
    cutoffAt,
    reasonCode: now <= cutoffAt ? "ELIGIBLE" : "LATE_NO_REFUND",
  };
}

function integerPaise(value: unknown): bigint | null {
  if (typeof value === "bigint") return value >= 0n ? value : null;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
    return BigInt(value);
  if (typeof value === "string" && /^\d+$/.test(value)) return BigInt(value);
  return null;
}

function snapshotValue(snapshot: Record<string, any>, path: string[]) {
  let value: any = snapshot;
  for (const part of path) value = value?.[part];
  return value;
}

export type FrozenRefundBreakdown = {
  schemaVersion: 2 | 3;
  originalAmountPaidPaise: bigint;
  netSlotAmountPaise: bigint;
  platformFeePaise: bigint;
  platformFeeGstPaise: bigint;
  previousRefundAmountPaise: bigint;
  refundableAmountPaise: bigint;
  retainedAmountPaise: bigint;
  paymentSource: string;
  discountFunding: "NONE" | "UNCLASSIFIED" | "PLATFORM" | "PARTNER" | "SHARED";
};

export function frozenRefundBreakdown(input: {
  snapshot: unknown;
  bookingSubtotalPaise: bigint;
  bookingDiscountPaise: bigint;
  capturedAmountPaise: bigint;
  previousRefundAmountPaise: bigint;
  refundEligible: boolean;
  paymentSource: string;
}): FrozenRefundBreakdown {
  const snapshot =
    input.snapshot &&
    typeof input.snapshot === "object" &&
    !Array.isArray(input.snapshot)
      ? (input.snapshot as Record<string, any>)
      : null;
  if (!snapshot)
    throw new ConflictException("Historical financial snapshot is unavailable");
  const schemaVersion = snapshot.schemaVersion;
  if (schemaVersion !== 2 && schemaVersion !== 3)
    throw new ConflictException(
      "Historical financial snapshot version is unsupported",
    );

  const netFromSnapshot =
    integerPaise(
      snapshotValue(snapshot, ["financial", "netSlotAmountPaise"]),
    ) ??
    (() => {
      const subtotal = integerPaise(snapshot.subtotal);
      const discount = integerPaise(snapshot.discount);
      return subtotal !== null && discount !== null && subtotal >= discount
        ? subtotal - discount
        : null;
    })();
  const netSlotAmountPaise =
    netFromSnapshot ??
    (input.bookingSubtotalPaise > 0n &&
    input.bookingSubtotalPaise >= input.bookingDiscountPaise
      ? input.bookingSubtotalPaise - input.bookingDiscountPaise
      : null);
  const platformFeePaise =
    integerPaise(
      snapshotValue(snapshot, [
        "financial",
        "customerPlatformFee",
        "amountPaise",
      ]),
    ) ?? integerPaise(snapshot.platformFeePaise);
  const platformFeeGstPaise =
    integerPaise(
      snapshotValue(snapshot, ["gst", "customerPlatformFee", "totalPaise"]),
    ) ?? 0n;
  const discountFunding =
    snapshotValue(snapshot, ["financial", "discountFunding"]) ?? "UNCLASSIFIED";

  if (
    netSlotAmountPaise === null ||
    platformFeePaise === null ||
    !["NONE", "UNCLASSIFIED", "PLATFORM", "PARTNER", "SHARED"].includes(
      discountFunding,
    )
  )
    throw new ConflictException(
      "Historical financial snapshot lacks refund components",
    );
  if (input.capturedAmountPaise < 0n || input.previousRefundAmountPaise < 0n)
    throw new ConflictException("Invalid historical refund amounts");
  if (input.previousRefundAmountPaise > input.capturedAmountPaise)
    throw new ConflictException("Historical refunds exceed captured payment");
  if (
    netSlotAmountPaise + platformFeePaise + platformFeeGstPaise >
    input.capturedAmountPaise
  )
    throw new ConflictException(
      "Historical financial snapshot exceeds captured payment",
    );

  const remainingCaptured =
    input.capturedAmountPaise - input.previousRefundAmountPaise;
  const refundableAmountPaise = input.refundEligible
    ? [netSlotAmountPaise, remainingCaptured].reduce((a, b) => (a < b ? a : b))
    : 0n;
  return {
    schemaVersion,
    originalAmountPaidPaise: input.capturedAmountPaise,
    netSlotAmountPaise,
    platformFeePaise,
    platformFeeGstPaise,
    previousRefundAmountPaise: input.previousRefundAmountPaise,
    refundableAmountPaise,
    retainedAmountPaise: input.capturedAmountPaise - refundableAmountPaise,
    paymentSource: input.paymentSource,
    discountFunding,
  };
}
