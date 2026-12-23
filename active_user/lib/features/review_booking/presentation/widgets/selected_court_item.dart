import 'package:activ_user_app/shared/widgets/app_text.dart';
import 'package:flutter/material.dart';
import 'package:activ_user_app/core/constants/app_colors.dart';
import 'package:activ_user_app/core/utils/inr_formatter.dart';

class SelectedCourtItem extends StatelessWidget {
  final String courtName;
  final String type;
  final String format;
  final double price;

  const SelectedCourtItem({
    super.key,
    required this.courtName,
    required this.type,
    required this.format,
    required this.price,
  });

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 16.0),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              AppText.medium(courtName, color: AppColors.textPrimary),
              if ([type.trim(), format.trim()].any((s) => s.isNotEmpty)) ...[
                const SizedBox(height: 2),
                AppText(
                  [type.trim(), format.trim()]
                      .where((s) => s.isNotEmpty)
                      .join('  |  '),
                  color: AppColors.textGrey,
                ),
              ],
            ]),
          AppText.bold(
            formatInr(price),
            color: AppColors.textPrimary,
            fontSize: 16),
        ]));
  }
}
