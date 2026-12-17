ALTER TABLE "coupons" ADD COLUMN "min_booking_paise" BIGINT NOT NULL DEFAULT 0
  CHECK ("min_booking_paise" >= 0);
