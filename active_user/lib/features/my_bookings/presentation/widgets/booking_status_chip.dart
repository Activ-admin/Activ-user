import 'package:flutter/material.dart';
import 'package:activ_user_app/core/constants/app_colors.dart';
import 'package:activ_user_app/shared/widgets/app_text.dart';

class BookingStatusChip extends StatelessWidget {
  final String status;

  const BookingStatusChip({super.key, required this.status});

  @override
  Widget build(BuildContext context) {
    final normalized = status.toLowerCase().replaceAll('_', ' ').trim();
    final bool isCancelled = normalized == 'cancelled' || normalized == 'canceled';
    final bool isNoShow = normalized == 'no show';
    final bool isCompleted = normalized == 'completed';
    final bool isOngoing = normalized == 'ongoing';

    final background = isCancelled
        ? Colors.black
        : isNoShow
            ? const Color(0xFFFFE8E8)
            : isCompleted
                ? const Color(0xFFF0E5FF)
                : isOngoing
                    ? const Color(0xFFE8F8ED)
                    : AppColors.yellowDark;
    final foreground = isCancelled
        ? AppColors.errorRed
        : isNoShow
            ? AppColors.errorRed
            : isCompleted
                ? const Color(0xFF9C35E8)
                : isOngoing
                    ? const Color(0xFF18A84B)
                    : AppColors.primary;

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 2),
      decoration: BoxDecoration(
        color: background,
        borderRadius: const BorderRadius.only(
          topLeft: Radius.circular(12),
          topRight: Radius.circular(12),
        ),
      ),
      child: AppText.bold(
        status,
        color: foreground,
        fontSize: 12,
      ),
    );
  }
}
