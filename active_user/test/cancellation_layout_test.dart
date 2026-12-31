import 'package:activ_user_app/features/booking_details/presentation/widgets/refund_status_bottom_sheet.dart';
import 'package:activ_user_app/features/cancel_booking/presentation/screens/cancellation_summary_screen.dart';
import 'package:activ_user_app/features/reschedule_booking/presentation/models/cancellation_policy_ui.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('builds cancellation policy from the authoritative preview cutoff', () {
    final rules = CancellationPolicyUi.rules(
      preview: {
        'cutoffAt': '2030-01-01T09:30:00.000Z',
        'cancellationAllowed': true,
        'refundEligible': false,
        'platformFeePaise': '12000',
        'platformFeeGstPaise': '2160',
      },
      bookingStartsAt: DateTime.parse('2030-01-01T10:00:00.000Z'),
    );

    expect(rules, contains(contains('30 minutes')));
    expect(rules, contains(contains('remain allowed')));
    expect(
      rules,
      contains(contains('GST on platform fees are non-refundable')),
    );
  });

  test(
    'uses the backend boundary wording at exactly the configured cutoff',
    () {
      final message = CancellationPolicyUi.lateCancellationMessage(
        preview: {'cutoffAt': '2030-01-01T09:30:00.000Z'},
        bookingStartsAt: DateTime.parse('2030-01-01T10:00:00.000Z'),
      );

      expect(message, contains('30-minute refund cutoff'));
    },
  );

  test('does not return legacy rules when preview data is unavailable', () {
    expect(
      CancellationPolicyUi.rules(preview: null, bookingStartsAt: null),
      isEmpty,
    );
  });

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
