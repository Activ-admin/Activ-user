import { ConflictException } from "@nestjs/common";
import {
  cancellationEligibility,
  frozenRefundBreakdown,
} from "./cancellation-policy";

describe("cancellation policy", () => {
  const start = new Date("2030-01-01T10:00:00.000Z");

  it.each([
    ["31 minutes", new Date("2030-01-01T09:29:00.000Z"), true, true],
    ["exactly 30 minutes", new Date("2030-01-01T09:30:00.000Z"), true, true],
    [
      "29 minutes 59 seconds",
      new Date("2030-01-01T09:30:01.000Z"),
      true,
      false,
    ],
    ["one minute", new Date("2030-01-01T09:59:00.000Z"), true, false],
    ["at start", start, false, false],
    ["after start", new Date("2030-01-01T10:00:01.000Z"), false, false],
  ])(
    "applies the 30-minute boundary for %s",
    (_name, now, allowed, refundable) => {
      const result = cancellationEligibility(start, now as Date);
      expect(result.cancellationAllowed).toBe(allowed);
      expect(result.refundEligible).toBe(refundable);
    },
  );

  it("refunds only the net slot component from a GST-enabled frozen snapshot", () => {
    const result = frozenRefundBreakdown({
      snapshot: {
        schemaVersion: 3,
        subtotal: 100_000,
        discount: 0,
        total: 104_720,
        financial: {
          netSlotAmountPaise: 100_000,
          discountFunding: "NONE",
          customerPlatformFee: { amountPaise: 4_000 },
        },
        gst: { enabled: true, customerPlatformFee: { totalPaise: 720 } },
      },
      bookingSubtotalPaise: 100_000n,
      bookingDiscountPaise: 0n,
      capturedAmountPaise: 104_720n,
      previousRefundAmountPaise: 0n,
      refundEligible: true,
      paymentSource: "razorpay",
    });
    expect(result.refundableAmountPaise).toBe(100_000n);
    expect(result.retainedAmountPaise).toBe(4_720n);
  });

  it("returns zero for late cancellation without losing the retained breakdown", () => {
    const result = frozenRefundBreakdown({
      snapshot: {
        schemaVersion: 2,
        subtotal: 100_000,
        discount: 10_000,
        fees: 4_000,
        tax: 0,
        total: 94_000,
        financial: {
          netSlotAmountPaise: 90_000,
          discountFunding: "PLATFORM",
          customerPlatformFee: { amountPaise: 4_000 },
        },
      },
      bookingSubtotalPaise: 100_000n,
      bookingDiscountPaise: 10_000n,
      capturedAmountPaise: 94_000n,
      previousRefundAmountPaise: 0n,
      refundEligible: false,
      paymentSource: "razorpay",
    });
    expect(result.refundableAmountPaise).toBe(0n);
    expect(result.retainedAmountPaise).toBe(94_000n);
    expect(result.discountFunding).toBe("PLATFORM");
  });

  it("fails closed when the frozen snapshot cannot identify the slot amount", () => {
    expect(() =>
      frozenRefundBreakdown({
        snapshot: {
          schemaVersion: 2,
          financial: { customerPlatformFee: { amountPaise: 4_000 } },
        },
        bookingSubtotalPaise: 0n,
        bookingDiscountPaise: 0n,
        capturedAmountPaise: 4_000n,
        previousRefundAmountPaise: 0n,
        refundEligible: true,
        paymentSource: "razorpay",
      }),
    ).toThrow(ConflictException);
  });
});
