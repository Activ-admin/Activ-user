import 'package:activ_user_app/core/utils/inr_formatter.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:activ_user_app/features/review_booking/coupons/presentation/models/coupon_ui_model.dart';

void main() {
  test('formats INR without dropping paise', () {
    expect(formatInr(199), '₹199.00');
    expect(formatInr(199.5), '₹199.50');
    expect(formatInr(199.99), '₹199.99');
  });

  test('coupon copy preserves discount and minimum-booking paise', () {
    final coupon = CouponUiModel(
      id: 'coupon', code: 'SAVE', description: '', minOrderValue: 0,
      discountAmount: 19.99, expiryDate: DateTime(2030),
    );
    expect(coupon.title, 'Get Flat ₹19.99 OFF');
    expect(coupon.subtitle, 'No minimum booking amount');

    final minimumBookingCoupon = CouponUiModel(
      id: 'minimum', code: 'MIN', description: '10% off', minOrderValue: 199.99,
      discountAmount: 0, expiryDate: DateTime(2030),
    );
    expect(minimumBookingCoupon.subtitle, 'Minimum booking ₹199.99 before fees');
  });
}
