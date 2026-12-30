class PriceBreakdownUiModel {
  final double slotPrice;
  final double serviceFee;
  final double discount;
  final double gstPercentage;
  final double gstAmount;
  final double totalAmount;
  final bool gstAvailable;
  final double cgst;
  final double sgst;
  final double igst;
  final double utgst;

  const PriceBreakdownUiModel({
    required this.slotPrice,
    required this.serviceFee,
    required this.discount,
    required this.gstPercentage,
    required this.gstAmount,
    required this.totalAmount,
    required this.gstAvailable,
    this.cgst = 0,
    this.sgst = 0,
    this.igst = 0,
    this.utgst = 0,
  });

  factory PriceBreakdownUiModel.fromQuote(Map<String, dynamic> quote) {
    num number(dynamic value) => value is num ? value : num.tryParse('$value') ?? 0;

    final financial = quote['financial'] is Map
        ? Map<String, dynamic>.from(quote['financial'] as Map)
        : const <String, dynamic>{};
    final gst = quote['gst'] is Map
        ? Map<String, dynamic>.from(quote['gst'] as Map)
        : const <String, dynamic>{};
    final platformFee = financial['customerPlatformFee'] is Map
        ? Map<String, dynamic>.from(financial['customerPlatformFee'] as Map)
        : const <String, dynamic>{};
    final platformFeeGst = gst['customerPlatformFee'] is Map
        ? Map<String, dynamic>.from(gst['customerPlatformFee'] as Map)
        : const <String, dynamic>{};
    final gstAvailable = gst['enabled'] == true &&
        platformFeeGst['totalPaise'] != null;
    final totalPaise = number(quote['total']);
    return PriceBreakdownUiModel(
      slotPrice: number(quote['subtotal']) / 100,
      serviceFee: platformFee['amountPaise'] != null
          ? number(platformFee['amountPaise']) / 100
          : number(quote['fees']) / 100,
      discount: number(quote['discount']) / 100,
      gstPercentage: gstAvailable ? number(gst['rateBps']) / 100 : 0,
      gstAmount: gstAvailable ? number(platformFeeGst['totalPaise']) / 100 : 0,
      cgst: gstAvailable ? number(platformFeeGst['cgstPaise']) / 100 : 0,
      sgst: gstAvailable ? number(platformFeeGst['sgstPaise']) / 100 : 0,
      igst: gstAvailable ? number(platformFeeGst['igstPaise']) / 100 : 0,
      utgst: gstAvailable ? number(platformFeeGst['utgstPaise']) / 100 : 0,
      totalAmount: totalPaise > 0
          ? totalPaise / 100
          : (number(quote['subtotal']) / 100 - number(quote['discount']) / 100),
      gstAvailable: gstAvailable,
    );
  }

  double get subtotal => slotPrice + serviceFee - discount.abs();
}
