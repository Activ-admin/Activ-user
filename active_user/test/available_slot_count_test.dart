import 'package:activ_user_app/features/slot_booking/data/models/booking_models.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('counts unique future times that still have a court', () {
    final now = DateTime.parse('2026-11-19T10:00:00Z');
    final items = [
      {'startsAt': '2026-11-19T09:30:00Z', 'availableQuantity': 1},
      {'startsAt': '2026-11-19T10:30:00Z', 'availableQuantity': 0},
      {'startsAt': '2026-11-19T11:30:00Z', 'availableQuantity': 2},
      {'startsAt': '2026-11-19T11:30:00Z', 'availableQuantity': 1},
    ];

    expect(countBookableSlotTimes(items, now), 1);
  });
}
