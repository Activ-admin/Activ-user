import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:activ_user_app/core/constants/app_colors.dart';
import 'package:activ_user_app/shared/widgets/app_text.dart';
import 'package:intl/intl.dart';
import 'package:activ_user_app/core/utils/india_time.dart';
import 'package:activ_user_app/shared/widgets/app_svg.dart';
import 'package:activ_user_app/core/constants/app_assets.dart';
import 'package:activ_user_app/features/calendar/presentation/widgets/activ_calendar_empty_state.dart';

class ActivCalendarWeekView extends StatelessWidget {
  final DateTime weekStart;
  final List<Map<String, dynamic>> activities;
  final Color Function(String) getSportColor;
  final Widget Function(String, Color) getSportIcon;
  final VoidCallback onShare;

  const ActivCalendarWeekView({
    super.key,
    required this.weekStart,
    required this.activities,
    required this.getSportColor,
    required this.getSportIcon,
    required this.onShare,
  });

  @override
  Widget build(BuildContext context) {
    final days =
        List.generate(7, (index) => weekStart.add(Duration(days: index)));

    final Map<String, List<Map<String, dynamic>>> activitiesByDate = {};
    for (var act in activities) {
      final startsAt = DateTime.tryParse('${act['startsAt']}');
      if (startsAt != null) {
        final dateKey = indiaDateKey(startsAt);
        activitiesByDate.putIfAbsent(dateKey, () => []).add(act);
      }
    }

    if (activities.isEmpty) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 16.0),
        child: Column(
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceEvenly,
              children: days.map((date) {
                return Expanded(
                  child: Column(
                    children: [
                      AppText.medium(
                        DateFormat('dd').format(date),
                        color: AppColors.textPrimary,
                        fontSize: 12,
                      ),
                      AppText.small(
                        DateFormat('E').format(date),
                        color: AppColors.grey99,
                        fontSize: 12,
                      ),
                      const SizedBox(height: 8),
                      Container(
                        width: 4,
                        height: 4,
                        decoration: const BoxDecoration(
                          color: AppColors.primary,
                          shape: BoxShape.circle,
                        ),
                      ),
                    ],
                  ),
                );
              }).toList(),
            ),
            const SizedBox(height: 16),
            ActivCalendarEmptyState(onShare: onShare),
          ],
        ),
      );
    }

    int maxCount = 1;
    for (final date in days) {
      final dateKey = DateFormat('yyyy-MM-dd').format(date);
      maxCount = math.max(maxCount, (activitiesByDate[dateKey] ?? []).length);
    }
    final timelineHeight = math.max(220.0, maxCount * 74.0 + 16.0);

    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 8.0, vertical: 12.0),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: days.asMap().entries.map((dayEntry) {
          final dayIdx = dayEntry.key;
          final date = dayEntry.value;
          final dateKey = DateFormat('yyyy-MM-dd').format(date);
          final dayActivities = activitiesByDate[dateKey] ?? [];

          return Expanded(
            child: Column(
              children: [
                AppText.medium(
                  DateFormat('dd').format(date),
                  color: AppColors.textPrimary,
                  fontSize: 13,
                ),
                const SizedBox(height: 2),
                AppText.small(
                  DateFormat('E').format(date),
                  color: AppColors.grey99,
                  fontSize: 12,
                ),
                const SizedBox(height: 12),
                SizedBox(
                  height: timelineHeight,
                  width: double.infinity,
                  child: Stack(
                    children: [
                      if (dayIdx < days.length - 1)
                        const Positioned(
                          top: 0,
                          bottom: 0,
                          right: 0,
                          width: 1,
                          child: CustomPaint(
                            painter: _VerticalDashedLinePainter(),
                          ),
                        ),
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 2.5),
                        child: Column(
                          children: dayActivities.isEmpty
                              ? [
                                  _buildActivityTile(
                                    label: 'Rest Day',
                                    accentColor: AppColors.errorRed,
                                    icon: const AppSvg(
                                      AppAssets.calendarRestDay,
                                      color: AppColors.errorRed,
                                      height: 22,
                                      width: 22,
                                    ),
                                  ),
                                ]
                              : dayActivities.map((act) {
                                  final slot =
                                      act['slot'] as Map<String, dynamic>? ??
                                          {};
                                  final facility =
                                      slot['facility'] as Map<String, dynamic>? ??
                                          {};
                                  final sportName =
                                      facility['name']?.toString() ??
                                          'Activity';
                                  final color = getSportColor(sportName);
                                  final icon = getSportIcon(sportName, color);
                                  return Padding(
                                    padding: const EdgeInsets.only(bottom: 10),
                                    child: _buildActivityTile(
                                      label: sportName,
                                      accentColor: color,
                                      icon: icon,
                                    ),
                                  );
                                }).toList(),
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          );
        }).toList(),
      ),
    );
  }

  Widget _buildActivityTile({
    required String label,
    required Color accentColor,
    required Widget icon,
  }) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 3, vertical: 8),
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: [
            accentColor.withValues(alpha: 0.06),
            accentColor.withValues(alpha: 0.18),
          ],
        ),
        border: Border(
          bottom: BorderSide(color: accentColor, width: 1.8),
        ),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          SizedBox(height: 22, width: 22, child: Center(child: icon)),
          const SizedBox(height: 6),
          AppText.medium(
            label,
            color: AppColors.white,
            fontSize: 9,
            maxLines: 2,
            textAlign: TextAlign.center,
            overflow: TextOverflow.ellipsis,
          ),
        ],
      ),
    );
  }
}

class _VerticalDashedLinePainter extends CustomPainter {
  const _VerticalDashedLinePainter();

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = AppColors.lightGreyBorder.withValues(alpha: 0.6)
      ..strokeWidth = 1
      ..style = PaintingStyle.stroke;

    double startY = 0;
    const dashHeight = 4.0;
    const dashSpace = 4.0;

    while (startY < size.height) {
      canvas.drawLine(
        Offset(0, startY),
        Offset(0, startY + dashHeight),
        paint,
      );
      startY += dashHeight + dashSpace;
    }
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}
