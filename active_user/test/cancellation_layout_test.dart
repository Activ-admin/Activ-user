import 'package:activ_user_app/features/booking_details/presentation/widgets/refund_status_bottom_sheet.dart';
import 'package:activ_user_app/features/cancel_booking/presentation/screens/cancellation_summary_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  const widths = <double>[320, 360, 390, 430];

  Future<void> pumpAtWidth(
    WidgetTester tester,
    double width,
    Widget child,
  ) async {
    tester.view
      ..physicalSize = Size(width, 800)
      ..devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(MaterialApp(home: child));
    await tester.pumpAndSettle();
  }

  testWidgets(
    'cancellation summary has no horizontal overflow on mobile widths',
    (tester) async {
      for (final width in widths) {
        await pumpAtWidth(
          tester,
          width,
          Navigator(
            onGenerateRoute: (settings) => MaterialPageRoute(
              settings: RouteSettings(
                arguments: {
                  'paidAmount': 111800,
                  'result': {
                    'refund': {'amountPaise': 100000, 'status': 'PENDING'},
                    'cancellation': {
                      'platformFeePaise': '10000',
                      'platformFeeGstPaise': '1800',
                    },
                  },
                },
              ),
              builder: (_) => const CancellationSummaryScreen(),
            ),
          ),
        );
        expect(tester.takeException(), isNull, reason: 'width $width');
      }
    },
  );

  testWidgets('refund timeline remains bounded on mobile widths', (
    tester,
  ) async {
    for (final width in widths) {
      await pumpAtWidth(
        tester,
        width,
        const RefundStatusBottomSheet(
          booking: {
            'publicCode': 'ACT-261221-0001',
            'slot': {
              'facility': {
                'venue': {'name': 'A very long venue name for layout coverage'},
              },
            },
          },
          refund: {
            'status': 'PROCESSED',
            'amountPaise': 100000,
            'createdAt': '2026-12-20T13:00:37.494Z',
            'updatedAt': '2026-12-20T13:00:43.725Z',
          },
        ),
      );
      expect(tester.takeException(), isNull, reason: 'width $width');
    }
  });
}
