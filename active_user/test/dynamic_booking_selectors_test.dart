import 'package:activ_user_app/features/slot_booking/presentation/widgets/booking_duration_selector.dart';
import 'package:activ_user_app/features/slot_booking/presentation/widgets/player_count_selector.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

Widget _host(Widget child) => MaterialApp(home: Scaffold(body: child));

void main() {
  testWidgets('duration selector only advances through available durations', (
    tester,
  ) async {
    int? selected;
    await tester.pumpWidget(
      _host(
        BookingDurationSelector(
          durations: const [60, 120],
          selectedDuration: 60,
          onDurationSelected: (value) => selected = value,
        ),
      ),
    );

    await tester.tap(find.byIcon(Icons.add));
    expect(selected, 120);

    selected = null;
    await tester.pumpWidget(
      _host(
        BookingDurationSelector(
          durations: const [60, 120],
          selectedDuration: 120,
          onDurationSelected: (value) => selected = value,
        ),
      ),
    );
    await tester.tap(find.byIcon(Icons.add));
    expect(selected, isNull);
  });

  testWidgets('participant selector renders the configured range', (
    tester,
  ) async {
    await tester.pumpWidget(
      _host(
        PlayerCountSelector(
          selectedCount: 2,
          minCount: 2,
          maxCount: 4,
          onCountSelected: (_) {},
        ),
      ),
    );

    expect(find.text('01'), findsNothing);
    expect(find.text('02'), findsOneWidget);
    expect(find.text('03'), findsOneWidget);
    expect(find.text('04'), findsOneWidget);
    expect(find.text('05'), findsNothing);
  });
}
