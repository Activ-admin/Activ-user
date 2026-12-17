import 'package:activ_user_app/core/utils/inr_formatter.dart';

class CouponUiModel {
  final String id;
  final String code;
  final String description;
  final double minOrderValue;
  final double discountAmount;
  final DateTime expiryDate;
  final int? perUserLimit;

  const CouponUiModel({
    required this.id,
    required this.code,
    required this.description,
    required this.minOrderValue,
    required this.discountAmount,
    required this.expiryDate,
    this.perUserLimit,
  });

  factory CouponUiModel.fromApi(Map<String, dynamic> item) {
    final code = item['code']?.toString() ?? '';
    final flat = (int.tryParse('${item['amountOffPaise']}') ?? 0) / 100;
    return CouponUiModel(
      id: code,
      code: code,
      description: flat > 0 ? 'Flat ${formatInr(flat)} off' : '${item['percentOff']}% off',
      minOrderValue: (int.tryParse('${item['minBookingPaise']}') ?? 0) / 100,
      discountAmount: flat,
      perUserLimit: int.tryParse('${item['perUserLimit']}'),
      expiryDate: DateTime.tryParse('${item['endsAt']}')?.toLocal() ?? DateTime.now(),
    );
  }

  bool get isFlatDiscount => discountAmount > 0;

  String get title {
    if (isFlatDiscount) {
      return 'Get Flat ${formatInr(discountAmount)} OFF';
    }
    if (description.trim().isEmpty) return 'Get a discount';
    return 'Get ${description.trim()}';
  }

  String get subtitle {
    return minOrderValue > 0
        ? 'Minimum booking ${formatInr(minOrderValue)} before fees'
        : 'No minimum booking amount';
  }
}
