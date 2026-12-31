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
  final int cgstRateBps;
  final int sgstRateBps;
  final int igstRateBps;
  final int utgstRateBps;
  final bool gstBreakdownValid;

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
    this.cgstRateBps = 0,
    this.sgstRateBps = 0,
    this.igstRateBps = 0,
    this.utgstRateBps = 0,
    this.gstBreakdownValid = true,
  });

  factory PriceBreakdownUiModel.fromQuote(Map<String, dynamic> quote) {
    num number(dynamic value) =>
        value is num ? value : num.tryParse('$value') ?? 0;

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
    final taxablePaise = number(
      platformFeeGst['taxableAmountPaise'] ?? platformFee['amountPaise'],
    );
    int componentRateBps(dynamic componentPaise) {
      final component = number(componentPaise);
      if (taxablePaise <= 0 || component <= 0) return 0;
      return (component * 10000 / taxablePaise).round();
    }

    final gstAvailable =
        gst['enabled'] == true && platformFeeGst['totalPaise'] != null;
    final componentKeys = const [
      'cgstPaise',
      'sgstPaise',
      'igstPaise',
      'utgstPaise',
    ];
    final componentsAreNumbers = componentKeys.every((key) {
      final value = platformFeeGst[key];
      return value is num || (value is String && num.tryParse(value) != null);
    });
    final cgstPaise = gstAvailable ? number(platformFeeGst['cgstPaise']) : 0;
    final sgstPaise = gstAvailable ? number(platformFeeGst['sgstPaise']) : 0;
    final igstPaise = gstAvailable ? number(platformFeeGst['igstPaise']) : 0;
    final utgstPaise = gstAvailable ? number(platformFeeGst['utgstPaise']) : 0;
    final totalPaise = number(quote['total']);
    final gstTotalPaise = number(platformFeeGst['totalPaise']);
    final gstBreakdownValid =
        !gstAvailable ||
        (componentsAreNumbers &&
            cgstPaise >= 0 &&
            sgstPaise >= 0 &&
            igstPaise >= 0 &&
            utgstPaise >= 0 &&
            cgstPaise + sgstPaise + igstPaise + utgstPaise == gstTotalPaise);
    return PriceBreakdownUiModel(
      slotPrice: number(quote['subtotal']) / 100,
      serviceFee: platformFee['amountPaise'] != null
          ? number(platformFee['amountPaise']) / 100
          : number(quote['fees']) / 100,
      discount: number(quote['discount']) / 100,
      gstPercentage: gstAvailable ? number(gst['rateBps']) / 100 : 0,
      gstAmount: gstAvailable ? gstTotalPaise / 100 : 0,
      cgst: gstBreakdownValid ? cgstPaise / 100 : 0,
      sgst: gstBreakdownValid ? sgstPaise / 100 : 0,
      igst: gstBreakdownValid ? igstPaise / 100 : 0,
      utgst: gstBreakdownValid ? utgstPaise / 100 : 0,
      cgstRateBps: componentRateBps(cgstPaise),
      sgstRateBps: componentRateBps(sgstPaise),
      igstRateBps: componentRateBps(igstPaise),
      utgstRateBps: componentRateBps(utgstPaise),
      gstBreakdownValid: gstBreakdownValid,
      totalAmount: totalPaise > 0
          ? totalPaise / 100
          : (number(quote['subtotal']) / 100 - number(quote['discount']) / 100),
      gstAvailable: gstAvailable,
    );
  }

  double get subtotal => slotPrice + serviceFee - discount.abs();
}
