import { PATH_METADATA } from "@nestjs/common/constants";
import { PaymentsController } from "./payments.controller";

describe("PaymentsController RazorpayX route", () => {
  it("registers the unauthenticated payment webhook naming convention", () => {
    const path = Reflect.getMetadata(
      PATH_METADATA,
      PaymentsController.prototype.handleRazorpayXWebhook,
    );
    expect(path).toBe("payments/webhook/razorpayx");
  });
});
