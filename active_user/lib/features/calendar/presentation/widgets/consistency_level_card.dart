import 'package:flutter/material.dart';
import 'package:activ_user_app/core/constants/app_assets.dart';
import 'package:activ_user_app/core/constants/app_colors.dart';
import 'package:activ_user_app/shared/widgets/app_text.dart';

class ConsistencyLevelCard extends StatelessWidget {
  final bool isWeekView;
  final int activeDaysCount;
  final int? dayActivityCount;
  final VoidCallback onShare;

  const ConsistencyLevelCard({
    super.key,
    required this.isWeekView,
    required this.activeDaysCount,
    this.dayActivityCount,
    required this.onShare,
  });

  String get _streakLabel {
    final count = isWeekView ? activeDaysCount : (dayActivityCount ?? 0);
    if (count >= 7) return 'Perfect Week';
    if (count >= 5) return 'On fire';
    if (count >= 3) return 'Good streak';
    if (count >= 1) return 'Getting started';
    return 'Resting';
  }

  @override
  Widget build(BuildContext context) {
    final filledCount =
        (isWeekView ? activeDaysCount : (dayActivityCount ?? 0)).clamp(0, 12);

    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Container(
            decoration: BoxDecoration(
              color: AppColors.blackColor2,
              borderRadius: BorderRadius.circular(16),
              border: Border.all(color: AppColors.border, width: 1),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            AppText.small(
                              'Consistency Level',
                              color: AppColors.grey99,
                              fontSize: 12,
                            ),
                            const SizedBox(height: 6),
                            if (isWeekView)
                              AppText.bold(
                                '$activeDaysCount Out of 7 Days',
                                color: AppColors.primary,
                                fontSize: 20,
                              )
                            else
                              CustomPaint(
                                painter: _DashedLinePainter(
                                  filledCount: filledCount,
                                ),
                                child: const SizedBox(
                                  height: 16,
                                  width: double.infinity,
                                ),
                              ),
                          ],
                        ),
                      ),
                      const SizedBox(width: 12),
                      Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 12,
                          vertical: 6,
                        ),
                        decoration: BoxDecoration(
                          color: AppColors.lightGreyBorder.withValues(alpha: 0.5),
                          borderRadius: BorderRadius.circular(20),
                        ),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            const Icon(
                              Icons.local_fire_department,
                              color: AppColors.errorRed,
                              size: 16,
                            ),
                            const SizedBox(width: 4),
                            AppText.medium(
                              _streakLabel,
                              color: AppColors.white,
                              fontSize: 12,
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
                ClipRRect(
                  borderRadius: const BorderRadius.vertical(
                    bottom: Radius.circular(15),
                  ),
                  child: Image.asset(
                    AppAssets.calendarBottom,
                    width: double.infinity,
                    fit: BoxFit.cover,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 16),
          InkWell(
            onTap: onShare,
            borderRadius: BorderRadius.circular(28),
            child: Container(
              padding: const EdgeInsets.symmetric(vertical: 14),
              decoration: BoxDecoration(
                color: AppColors.blackColor2,
                borderRadius: BorderRadius.circular(28),
                border: Border.all(color: AppColors.border, width: 1),
              ),
              alignment: Alignment.center,
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Icon(
                    Icons.ios_share,
                    color: AppColors.primary,
                    size: 20,
                  ),
                  const SizedBox(width: 8),
                  AppText.bold(
                    'Share Your Activity',
                    color: AppColors.white,
                    fontSize: 15,
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _DashedLinePainter extends CustomPainter {
  final int filledCount;

  const _DashedLinePainter({required this.filledCount});

  @override
  void paint(Canvas canvas, Size size) {
    const dashWidth = 10.0;
    const dashSpace = 4.0;
    const totalDashes = 12;
    final paint = Paint()
      ..strokeWidth = 3
      ..strokeCap = StrokeCap.round;

    double startX = 0;
    for (int i = 0; i < totalDashes; i++) {
      if (startX + dashWidth > size.width) break;
      paint.color = i < filledCount
          ? AppColors.primary
          : AppColors.grey85.withValues(alpha: 0.35);
      canvas.drawLine(
        Offset(startX, size.height / 2),
        Offset(startX + dashWidth, size.height / 2),
        paint,
      );
      startX += dashWidth + dashSpace;
    }
  }

  @override
  bool shouldRepaint(covariant _DashedLinePainter oldDelegate) =>
      oldDelegate.filledCount != filledCount;
}
