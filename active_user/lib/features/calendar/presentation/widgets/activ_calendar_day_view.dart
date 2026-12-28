import 'package:flutter/material.dart';
import 'package:activ_user_app/core/constants/app_assets.dart';
import 'package:activ_user_app/core/constants/app_colors.dart';
import 'package:activ_user_app/shared/widgets/app_svg.dart';
import 'package:activ_user_app/shared/widgets/app_text.dart';
import 'package:activ_user_app/core/utils/india_time.dart';
import 'package:activ_user_app/shared/widgets/app_divider.dart';

class ActivCalendarDayView extends StatelessWidget {
  final List<Map<String, dynamic>> activities;
  final Color Function(String) getSportColor;
  final Widget Function(String, Color) getSportIcon;

  const ActivCalendarDayView({
    super.key,
    required this.activities,
    required this.getSportColor,
    required this.getSportIcon,
  });

  @override
  Widget build(BuildContext context) {
    if (activities.isEmpty) {
      return Padding(
        padding: const EdgeInsets.symmetric(horizontal: 16.0, vertical: 24.0),
        child: Container(
          padding: const EdgeInsets.symmetric(vertical: 28, horizontal: 20),
          decoration: BoxDecoration(
            color: AppColors.blackColor2,
            borderRadius: BorderRadius.circular(16),
            border: Border.all(
              color: AppColors.errorRed.withValues(alpha: 0.35),
            ),
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const AppSvg(
                AppAssets.calendarRestDay,
                color: AppColors.errorRed,
                height: 32,
                width: 32,
              ),
              const SizedBox(height: 10),
              AppText.bold(
                'Rest Day',
                color: AppColors.errorRed,
                fontSize: 18,
              ),
              const SizedBox(height: 4),
              AppText.small(
                'No activities scheduled for this day.',
                color: AppColors.grey99,
                textAlign: TextAlign.center,
              ),
            ],
          ),
        ),
      );
    }

    final countLabel = activities.length == 1
        ? '1 Activity Completed'
        : '${activities.length} Activities Completed';

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16.0, vertical: 8.0),
          child: AppText.bold(
            countLabel,
            color: AppColors.textPrimary,
            fontSize: 16,
          ),
        ),
        const SizedBox(height: 8),
        ...activities.asMap().entries.map((entry) {
          final index = entry.key;
          final item = entry.value;

          final slot = item['slot'] as Map<String, dynamic>? ?? {};
          final facility = slot['facility'] as Map<String, dynamic>? ?? {};
          final venue = facility['venue'] as Map<String, dynamic>? ?? {};

          final sportName = facility['name']?.toString() ?? 'Activity';
          final venueName = venue['name']?.toString() ?? 'ACTIV Venue';

          final startsAt = DateTime.tryParse('${item['startsAt']}');
          final endsAt = DateTime.tryParse('${slot['endsAt']}');
          final timeStr = startsAt != null && endsAt != null
              ? '${formatIndiaTime(startsAt, 'h')} - ${formatIndiaTime(endsAt, 'h a')}'
                  .toLowerCase()
              : '';

          final sportColor = getSportColor(sportName);

          return Column(
            children: [
              Padding(
                padding: const EdgeInsets.symmetric(
                  horizontal: 16.0,
                  vertical: 12.0,
                ),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.center,
                  children: [
                    getSportIcon(sportName, sportColor),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          AppText.bold(
                            sportName,
                            color: AppColors.textPrimary,
                            fontSize: 16,
                          ),
                          const SizedBox(height: 2),
                          AppText.small(
                            venueName,
                            color: AppColors.grey99,
                            fontSize: 12,
                          ),
                        ],
                      ),
                    ),
                    AppText.bold(
                      timeStr,
                      color: AppColors.textPrimary,
                      fontSize: 14,
                    ),
                  ],
                ),
              ),
              if (index < activities.length - 1)
                const Padding(
                  padding: EdgeInsets.symmetric(horizontal: 16.0),
                  child: AppDivider(verticalPadding: 0),
                ),
            ],
          );
        }),
      ],
    );
  }
}
