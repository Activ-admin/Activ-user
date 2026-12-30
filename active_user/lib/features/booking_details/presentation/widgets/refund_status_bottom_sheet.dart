import 'package:activ_user_app/core/constants/app_colors.dart';
import 'package:activ_user_app/shared/widgets/app_bottom_sheet.dart';
import 'package:activ_user_app/shared/widgets/app_text.dart';
import 'package:activ_user_app/shared/widgets/app_divider.dart';
import 'package:activ_user_app/shared/widgets/buttons/app_button.dart';
import 'package:flutter/material.dart';
import 'package:activ_user_app/core/utils/india_time.dart';

class RefundStatusBottomSheet extends StatelessWidget {
  final Map<String, dynamic> booking;
  final Map<String, dynamic> refund;

  const RefundStatusBottomSheet({
    super.key,
    required this.booking,
    required this.refund,
  });

  static Future<void> show(
    BuildContext context, {
    required Map<String, dynamic> booking,
    required Map<String, dynamic> refund,
  }) {
    return showAppBottomSheet(
      context: context,
      title: 'My Refund',
      child: RefundStatusBottomSheet(booking: booking, refund: refund),
    );
  }

  @override
  Widget build(BuildContext context) {
    final status = refund['status']?.toString().toUpperCase() ?? 'PENDING';
    final amountPaise = num.tryParse('${refund['amountPaise']}') ?? 0;
    final amount = (amountPaise / 100).toStringAsFixed(2);
    final bookingId =
        booking['publicCode']?.toString() ??
        booking['id']?.toString() ??
        'ACTIV00001';

    final slot = (booking['slot'] as Map<String, dynamic>?) ?? {};
    final facility = (slot['facility'] as Map<String, dynamic>?) ?? {};
    final venue = (facility['venue'] as Map<String, dynamic>?) ?? {};
    final venueName = venue['name']?.toString() ?? 'ACTIV Venue';
    final address = venue['cityCode']?.toString() ?? 'Indore';

    final bool isProviderProcessed =
        status == 'APPROVED' ||
        status == 'CREDITED' ||
        status == 'COMPLETED' ||
        status == 'SUCCEEDED' ||
        status == 'CAPTURED' ||
        status == 'PROCESSED' ||
        status == 'REFUNDED';

    final bool isInitiated =
        status == 'INITIATED' || status == 'PROCESSING' || isProviderProcessed;
    final bool isFailed = status == 'FAILED';
    final bool isUnderReview = status == 'EXCEPTION_REVIEW';

    final String statusLabel;
    final Color statusColor;
    if (isFailed) {
      statusLabel = 'Failed';
      statusColor = AppColors.errorRed;
    } else if (isProviderProcessed) {
      statusLabel = 'Completed';
      statusColor = AppColors.primary;
    } else if (isUnderReview) {
      statusLabel = 'Under review';
      statusColor = Colors.orange;
    } else if (status == 'PENDING') {
      statusLabel = 'Queued';
      statusColor = Colors.orange;
    } else {
      statusLabel = 'Processing';
      statusColor = Colors.orange;
    }

    final String dateStr = refund['createdAt']?.toString() ?? '';
    final DateTime? createdAt = DateTime.tryParse(dateStr);
    final DateTime? processedAt = DateTime.tryParse(
      refund['updatedAt']?.toString() ?? '',
    );
    final String formattedDate = createdAt != null
        ? formatIndiaDate(createdAt, 'd MMM yyyy')
        : formatIndiaDate(DateTime.now(), 'd MMM yyyy');

    return Padding(
      padding: const EdgeInsets.symmetric(
        horizontal: 16,
      ).copyWith(bottom: MediaQuery.of(context).padding.bottom + 24),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // Header Card
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: AppColors.blackColor2,
              borderRadius: BorderRadius.circular(12),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          AppText.bold(
                            venueName,
                            color: AppColors.textPrimary,
                            fontSize: 18,
                            maxLines: 2,
                          ),
                          const SizedBox(height: 2),
                          AppText.small(
                            address,
                            color: AppColors.grey99,
                            fontSize: 14,
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(width: 8),
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 12,
                        vertical: 4,
                      ),
                      decoration: BoxDecoration(
                        color: statusColor,
                        borderRadius: BorderRadius.circular(16),
                      ),
                      child: AppText.bold(
                        statusLabel,
                        color: isFailed ? AppColors.white : AppColors.black,
                        fontSize: 12,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 16),
                const AppDivider(verticalPadding: 0),
                const SizedBox(height: 16),
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Expanded(
                      child: AppText.small(
                        'Booking ID',
                        color: AppColors.grey99,
                        fontSize: 14,
                      ),
                    ),
                    const SizedBox(width: 12),
                    Flexible(
                      child: AppText.medium(
                        bookingId,
                        color: AppColors.greyBorder,
                        fontSize: 14,
                        textAlign: TextAlign.right,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Expanded(
                      child: AppText.bold(
                        'Amount',
                        color: AppColors.textPrimary,
                        fontSize: 16,
                      ),
                    ),
                    const SizedBox(width: 12),
                    Flexible(
                      child: AppText.bold(
                        '₹$amount',
                        color: AppColors.textPrimary,
                        fontSize: 16,
                        textAlign: TextAlign.right,
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
          const SizedBox(height: 24),

          // Timeline
          _buildTimelineStep(
            title: 'Activ has initiated your refund',
            subtitle: null,
            statusText: isFailed
                ? 'Failed'
                : isUnderReview
                ? 'Under review'
                : isInitiated
                ? 'Completed'
                : 'Queued',
            dateText: isInitiated ? formattedDate : null,
            isCompleted: isInitiated,
            isLast: false,
          ),
          _buildTimelineStep(
            title: 'Refund provider processed your refund',
            subtitle: null,
            statusText: isFailed
                ? 'Failed'
                : isUnderReview
                ? 'Under review'
                : isProviderProcessed
                ? 'Completed'
                : status == 'PROCESSING'
                ? 'Processing'
                : 'Pending',
            dateText: isProviderProcessed
                ? formatIndiaDate(
                    processedAt ?? createdAt ?? DateTime.now(),
                    'd MMM yyyy',
                  )
                : null,
            isCompleted: isProviderProcessed,
            isLast: false,
          ),
          _buildTimelineStep(
            title: 'Refund credit to your account',
            subtitle:
                'We are working on your refund. It may take some hours to credit the refund amount to your account.',
            statusText: isProviderProcessed ? 'Pending bank credit' : 'Pending',
            dateText: null,
            isCompleted: false,
            isLast: true,
          ),

          const SizedBox(height: 40),
          AppButton(
            title: 'Done',
            onTap: () => Navigator.pop(context),
            backgroundColor: Colors.transparent,
            textColor: AppColors.primary,
          ),
        ],
      ),
    );
  }

  Widget _buildTimelineStep({
    required String title,
    String? subtitle,
    required String statusText,
    String? dateText,
    required bool isCompleted,
    required bool isLast,
  }) {
    final dotColor = isCompleted ? AppColors.primary : AppColors.grey85;
    final statusColor = statusText == 'Pending'
        ? Colors.orange
        : AppColors.primary;

    return IntrinsicHeight(
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          // Left side: Line and Dot
          Column(
            children: [
              Container(
                width: 12,
                height: 12,
                decoration: BoxDecoration(
                  color: dotColor,
                  shape: BoxShape.circle,
                ),
              ),
              if (!isLast)
                Expanded(
                  child: Container(
                    width: 1,
                    color: AppColors.lightGreyBorder,
                    margin: const EdgeInsets.symmetric(vertical: 4),
                  ),
                ),
            ],
          ),
          const SizedBox(width: 16),
          // Right side: Content
          Expanded(
            child: Padding(
              padding: const EdgeInsets.only(bottom: 24),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  AppText.medium(
                    title,
                    color: AppColors.textPrimary,
                    fontSize: 14,
                    maxLines: 2,
                  ),
                  if (subtitle != null) ...[
                    const SizedBox(height: 4),
                    AppText.small(
                      subtitle,
                      color: AppColors.grey85,
                      fontSize: 12,
                      maxLines: 3,
                    ),
                  ],
                  const SizedBox(height: 4),
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Expanded(
                        child: AppText.medium(
                          statusText,
                          color: statusColor,
                          fontSize: 12,
                        ),
                      ),
                      if (dateText != null) ...[
                        const SizedBox(width: 12),
                        Flexible(
                          child: AppText.small(
                            dateText,
                            color: AppColors.grey85,
                            fontSize: 12,
                            textAlign: TextAlign.right,
                          ),
                        ),
                      ],
                    ],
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
