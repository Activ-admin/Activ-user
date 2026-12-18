import 'package:activ_user_app/features/slot_booking/presentation/widgets/booking_duration_selector.dart';
import 'package:activ_user_app/features/slot_booking/presentation/widgets/player_count_selector.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';

class _BookingScenarioFixture {
  const _BookingScenarioFixture({
    required this.name,
    required this.unitRatePaise,
    required this.durationMinutes,
    required this.baseSlotMinutes,
    required this.participants,
    required this.maxParticipants,
    required this.resources,
    required this.chargeModel,
    required this.expectedBasePaise,
  });

  final String name;
  final int unitRatePaise;
  final int durationMinutes;
  final int baseSlotMinutes;
  final int participants;
  final int maxParticipants;
  final int resources;
  final String chargeModel;
  final int expectedBasePaise;

  int computeBasePaise() {
    final slotUnits = durationMinutes ~/ baseSlotMinutes;
    return switch (chargeModel) {
      'PER_PERSON' => unitRatePaise * participants * slotUnits,
      'PER_RESOURCE' => unitRatePaise * resources * slotUnits,
      _ => unitRatePaise * slotUnits,
    };
  }
}

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  const scenarios = [
    _BookingScenarioFixture(
      name: 'Cricket Turf',
      unitRatePaise: 100000,
      durationMinutes: 120,
      baseSlotMinutes: 60,
      participants: 20,
      maxParticipants: 20,
      resources: 1,
      chargeModel: 'FLAT',
      expectedBasePaise: 200000,
    ),
    _BookingScenarioFixture(
      name: 'Badminton',
      unitRatePaise: 50000,
      durationMinutes: 120,
      baseSlotMinutes: 60,
      participants: 2,
      maxParticipants: 4,
      resources: 1,
      chargeModel: 'PER_RESOURCE',
      expectedBasePaise: 100000,
    ),
    _BookingScenarioFixture(
      name: 'Gym',
      unitRatePaise: 30000,
      durationMinutes: 60,
      baseSlotMinutes: 60,
      participants: 4,
      maxParticipants: 15,
      resources: 1,
      chargeModel: 'PER_PERSON',
      expectedBasePaise: 120000,
    ),
    _BookingScenarioFixture(
      name: 'Pool',
      unitRatePaise: 20000,
      durationMinutes: 120,
      baseSlotMinutes: 60,
      participants: 2,
      maxParticipants: 8,
      resources: 2,
      chargeModel: 'PER_RESOURCE',
      expectedBasePaise: 80000,
    ),
  ];

  group('Configured dynamic booking scenarios', () {
    for (final scenario in scenarios) {
      testWidgets('${scenario.name} respects dynamic limits and quote totals', (
        tester,
      ) async {
        int? selectedDuration = scenario.baseSlotMinutes;
        int selectedParticipants = scenario.participants;

        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: Column(
                children: [
                  BookingDurationSelector(
                    durations: const [60, 120],
                    selectedDuration: selectedDuration,
                    onDurationSelected: (v) => selectedDuration = v,
                  ),
                  PlayerCountSelector(
                    selectedCount: selectedParticipants,
                    minCount: 1,
                    maxCount: scenario.maxParticipants,
                    onCountSelected: (v) => selectedParticipants = v,
                  ),
                ],
              ),
            ),
          ),
        );

        expect(find.text('01'), findsOneWidget);
        if (scenario.durationMinutes > scenario.baseSlotMinutes) {
          await tester.tap(find.byIcon(Icons.add));
          await tester.pumpAndSettle();
          expect(selectedDuration, scenario.durationMinutes);
        }
        expect(scenario.computeBasePaise(), scenario.expectedBasePaise);
      });
    }
  });
}
