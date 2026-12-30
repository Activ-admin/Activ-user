import 'package:flutter_test/flutter_test.dart';
import 'package:activ_user_app/features/review_booking/presentation/models/price_breakdown_ui_model.dart';

void main() {
  test('renders authoritative interstate customer GST components', () {
    final model = PriceBreakdownUiModel.fromQuote({
      'subtotal': 120000,
      'fees': 12000,
      'discount': 0,
      'total': 134160,
      'gst': {
        'enabled': true,
        'rateBps': 1800,
        'configVersion': 'activ-gst-v1',
        'customerPlatformFee': {
          'totalPaise': 2160,
          'cgstPaise': 0,
          'sgstPaise': 0,
          'igstPaise': 2160,
          'utgstPaise': 0,
        },
      },
      'financial': {
        'customerPlatformFee': {'amountPaise': 12000},
      },
    });

    expect(model.cgst, 0);
    expect(model.sgst, 0);
    expect(model.igst, 21.6);
    expect(model.gstAmount, 21.6);
    expect(model.totalAmount, 1341.6);
  });

  test('renders authoritative intra-state customer GST components', () {
    final model = PriceBreakdownUiModel.fromQuote({
      'subtotal': 120000,
      'fees': 12000,
      'discount': 0,
      'total': 134160,
      'gst': {
        'enabled': true,
        'rateBps': 1800,
        'configVersion': 'activ-gst-v1',
        'customerPlatformFee': {
          'totalPaise': 2160,
          'cgstPaise': 1080,
          'sgstPaise': 1080,
          'igstPaise': 0,
          'utgstPaise': 0,
        },
      },
      'financial': {
        'customerPlatformFee': {'amountPaise': 12000},
      },
    });

    expect(model.cgst, 10.8);
    expect(model.sgst, 10.8);
    expect(model.igst, 0);
  });
}
