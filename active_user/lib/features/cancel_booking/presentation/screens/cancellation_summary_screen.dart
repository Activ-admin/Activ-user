import 'package:flutter/material.dart';
import 'package:activ_user_app/core/constants/app_colors.dart';
import 'package:activ_user_app/routes/app_routes.dart';
import 'package:activ_user_app/shared/widgets/app_header.dart';
import 'package:activ_user_app/shared/widgets/app_text.dart';
import 'package:activ_user_app/shared/widgets/app_divider.dart';
import 'package:activ_user_app/shared/widgets/app_card.dart';
import 'package:activ_user_app/shared/widgets/buttons/app_button.dart';
import 'package:activ_user_app/shared/widgets/success_bottom_sheet.dart';
import 'package:intl/intl.dart';

import 'package:activ_user_app/shared/widgets/app_background.dart';

class CancellationSummaryScreen extends StatelessWidget {
  const CancellationSummaryScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final args =
        ModalRoute.of(context)?.settings.arguments as Map<String, dynamic>?;
    final result = args?['result'] as Map<String, dynamic>? ?? {};
    final paid = int.tryParse('${args?['paidAmount']}') ?? 0;
    final refundMap = result['refund'];
    final refund = refundMap is Map<String, dynamic>
        ? (int.tryParse('${refundMap['amountPaise']}') ?? 0)
        : 0;
    final cancellation = result['cancellation'] is Map
        ? Map<String, dynamic>.from(result['cancellation'] as Map)
        : const <String, dynamic>{};
    final refundStatus = refundMap is Map
        ? refundMap['status']?.toString().toUpperCase() ?? 'PENDING'
        : 'NONE';
    final serviceFee = (paid - refund).clamp(0, paid).toInt();

    return AppBackground(
      child: Scaffold(
        backgroundColor: Colors.transparent,
        appBar: const AppHeader(title: 'Refund Summary'),
        body: SafeArea(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(16.0),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                _buildPriceBreakdownCard(
                  paid,
                  serviceFee,
                  refund,
                  cancellation['platformFeePaise'],
                  cancellation['platformFeeGstPaise'],
                ),
                const SizedBox(height: 16),
                _buildRefundableAmountBox(refund),
                const SizedBox(height: 40),
                AppButton(
                  title: 'Cancel My Booking',
                  onTap: () {
                    showSuccessBottomSheet(
                      context: context,
                      title: 'Booking Cancelled',
                      subtitle: _refundSubtitle(refundStatus, refund),
                      topPillText: _refundPill(refundStatus, refund),
                      primaryButtonText: 'Track Refund Amount',
                      onPrimaryButtonTap: () {
                        Navigator.of(context).pushNamedAndRemoveUntil(
                          AppRoutes.bookingDetails,
                          (route) => route.isFirst,
                          arguments: {
                            'status': 'CANCELLED',
                            'bookingId': args?['bookingId'],
                          },
                        );
                      },
                      secondaryButtonText: 'Back to Home',
                      onSecondaryButtonTap: () {
                        Navigator.of(
                          context,
                        ).popUntil((route) => route.isFirst);
                      },
                    );
                  },
                  backgroundColor: AppColors.blackColor2,
                  textColor: AppColors.primary,
                  showArrow: true,
                ),
                const SizedBox(height: 24),
              ],
            ),
          ),
        ),
      ),
    );
  }

  String _inr(dynamic paise) =>
      NumberFormat.currency(
        locale: 'en_IN',
        symbol: '₹',
        decimalDigits: 2,
      ).format((num.tryParse('$paise') ?? 0) / 100);

  String _refundPill(String status, int refund) {
    if (refund == 0) return 'No Refund';
    switch (status) {
      case 'PROCESSED':
        return 'Refund Processed';
      case 'PROCESSING':
        return 'Refund Processing';
      case 'FAILED':
        return 'Refund Failed';
      case 'EXCEPTION_REVIEW':
        return 'Refund Under Review';
      default:
        return 'Refund Queued';
    }
  }

  String _refundSubtitle(String status, int refund) {
    if (refund == 0) {
      return 'Your booking is cancelled. No refund is due for this late cancellation.';
    }
    switch (status) {
      case 'PROCESSED':
        return 'Your refund was processed by the provider. Bank credit may take additional time.';
      case 'FAILED':
        return 'Your refund could not be completed and requires review.';
      case 'EXCEPTION_REVIEW':
        return 'Your refund is under review. We will update you when it is resolved.';
      default:
        return 'Your refund is queued for your original payment source. Bank processing may take time.';
    }
  }

  Widget _buildPriceBreakdownCard(
    int paid,
    int serviceFee,
    int refund,
    dynamic platformFeePaise,
    dynamic platformFeeGstPaise,
  ) {
    final hasBreakdown =
        platformFeePaise != null || platformFeeGstPaise != null;
    return AppCard(
      padding: const EdgeInsets.all(16),
      borderRadius: 12,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          AppText.bold(
            'Price Breakdown',
            color: AppColors.greyBorder,
            fontSize: 18,
          ),
          const AppDivider(verticalPadding: 12),
          _buildRow('Amount Paid', _inr(paid), AppColors.greyBorder),
          if (hasBreakdown) ...[
            const SizedBox(height: 12),
            _buildRow(
              'Platform fee (non-refundable)',
              _inr(platformFeePaise),
              AppColors.errorRed2,
            ),
            const SizedBox(height: 12),
            _buildRow(
              'GST on platform fee (non-refundable)',
              _inr(platformFeeGstPaise),
              AppColors.errorRed2,
            ),
          ],
          if (serviceFee > 0 && !hasBreakdown) ...[
            const SizedBox(height: 12),
            _buildRow(
              'Service Fee',
              '-${_inr(serviceFee)}',
              AppColors.errorRed2,
            ),
          ],
          const AppDivider(verticalPadding: 12),
          _buildRow(
            'Cancelled Slot Price',
            _inr(refund),
            AppColors.textPrimary,
            isBold: true,
          ),
        ],
      ),
    );
  }

  Widget _buildRefundableAmountBox(int refund) {
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppColors.yellowDark,
        borderRadius: BorderRadius.circular(12),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Expanded(
            child: AppText.bold(
              'Refundable Amount',
              color: AppColors.primary,
              fontSize: 18,
              maxLines: 2,
            ),
          ),
          const SizedBox(width: 12),
          Flexible(
            child: AppText.bold(
              _inr(refund),
              color: AppColors.primary,
              fontSize: 18,
              textAlign: TextAlign.right,
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildRow(
    String label,
    String value,
    Color valueColor, {
    bool isBold = false,
  }) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisAlignment: MainAxisAlignment.spaceBetween,
      children: [
        Expanded(
          child: isBold
              ? AppText.medium(
                  label,
                  color: valueColor,
                  fontSize: 18,
                  maxLines: 2,
                )
              : AppText.small(
                  label,
                  color: AppColors.greyBorder,
                  fontSize: 18,
                  maxLines: 2,
                ),
        ),
        const SizedBox(width: 12),
        Flexible(
          child: AppText.medium(
            value,
            color: valueColor,
            fontSize: 18,
            textAlign: TextAlign.right,
          ),
        ),
      ],
    );
  }
}
