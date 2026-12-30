import 'package:activ_user_app/shared/widgets/app_text.dart';
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:activ_user_app/core/constants/app_colors.dart';
import 'package:activ_user_app/features/slot_booking/presentation/controllers/book_slot_controller.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:activ_user_app/shared/widgets/app_gradient_container.dart';
import 'package:activ_user_app/core/utils/india_time.dart';

class TimeSlotGrid extends ConsumerWidget {
  final List<DateTime> availableSlots;
  final List<DateTime> allSlots;
  final DateTime? selectedSlot;
  final int durationMinutes;
  final int? requiredPricePaise;
  final String emptyMessage;
  final ValueChanged<DateTime> onSlotSelected;

  const TimeSlotGrid({
    super.key,
    required this.availableSlots,
    required this.allSlots,
    required this.selectedSlot,
    required this.durationMinutes,
    this.requiredPricePaise,
    this.emptyMessage = 'No slots available for this time.',
    required this.onSlotSelected,
  });

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final displaySlots = allSlots;
    if (displaySlots.isEmpty) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 20),
        child: Center(
          child: AppText(
            emptyMessage,
            color: AppColors.grey99,
            fontSize: 14,
            textAlign: TextAlign.center,
          ),
        ),
      );
    }

    return GridView.builder(
      shrinkWrap: true,
      physics: const NeverScrollableScrollPhysics(),
      gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
        crossAxisCount: 3,
        childAspectRatio: 2.2,
        crossAxisSpacing: 8,
        mainAxisSpacing: 12,
      ),
      itemCount: displaySlots.length,
      itemBuilder: (context, index) {
        final slot = displaySlots[index];
        final displaySlot = toIndiaTime(slot);
        final slotEnd = toIndiaTime(
          slot.add(Duration(minutes: durationMinutes)),
        );

        final isAvailable = availableSlots.contains(slot);
        final isSelected = selectedSlot == slot;
        final startHour = DateFormat('h').format(displaySlot);
        final endHour = DateFormat('h').format(slotEnd);
        final startPeriod = DateFormat('a').format(displaySlot);
        final endPeriod = DateFormat('a').format(slotEnd);
        final timeString = startPeriod == endPeriod
            ? '$startHour - $endHour $endPeriod'
            : '$startHour $startPeriod - $endHour $endPeriod';

        // Fetch real court availability for this slot
        final controller = ref.read(bookSlotControllerProvider.notifier);
        int courtsAvail = controller.getAvailableCourtsCountForSlot(
          slot,
          requiredPricePaise: requiredPricePaise,
        );
        String subText = '';

        if (courtsAvail > 0) {
          subText =
              '$courtsAvail ${courtsAvail == 1 ? controller.resourceLabelSingular : controller.resourceLabel}';
        } else {
          subText = controller.isSlotAlreadyBooked(
            slot,
            requiredPricePaise: requiredPricePaise,
          )
              ? 'Already Booked'
              : 'Not available';
        }

        Color borderColor = Colors.transparent;
        Color textColor = AppColors.textPrimary;
        Color subTextColor = AppColors.grey99.withValues(alpha: 0.72);

        if (isSelected) {
          borderColor = AppColors.primary;
          textColor = AppColors.textPrimary;
          subTextColor = AppColors.primary;
        } else if (isAvailable) {
          textColor = AppColors.textPrimary;
          subTextColor = AppColors.primary;
        }

        return GestureDetector(
          onTap: isAvailable ? () => onSlotSelected(slot) : null,
          child: Container(
            decoration: isSelected
                ? null
                : BoxDecoration(
                    color: AppColors.blackColor2,
                    borderRadius: BorderRadius.circular(12),
                    border: Border.all(color: borderColor),
                  ),
            child: AppGradientContainer(
              isSelected: isSelected,
              borderRadius: 12,
              backgroundColor: AppColors.background,
              child: Align(
                alignment: Alignment.center,
                child: FittedBox(
                  fit: BoxFit.scaleDown,
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      AppText.bold(
                        timeString,
                        fontSize: 16,
                        color: isSelected
                            ? AppColors.yellowColorLight
                            : textColor,
                      ),
                      const SizedBox(height: 1),

                      AppText.medium(
                        subText,
                        fontSize: 12,
                        color: isSelected
                            ? AppColors.yellowColorLight
                            : subTextColor,
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        );
      },
    );
  }
}
