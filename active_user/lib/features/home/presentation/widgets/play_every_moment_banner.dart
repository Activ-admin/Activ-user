import 'package:activ_user_app/core/constants/app_colors.dart';
import 'package:activ_user_app/shared/widgets/app_text.dart';
import 'package:flutter/material.dart';

class PlayEveryMomentBanner extends StatelessWidget {
  const PlayEveryMomentBanner({super.key});

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: double.infinity,
      child: FittedBox(
        fit: BoxFit.scaleDown,
        alignment: Alignment.centerLeft,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            _buildTextLine('STAY'),
            _buildTextLine('ACTIV'),
          ],
        ),
      ),
    );
  }

  Widget _buildTextLine(String text) {
    return AppText.bold(
      text,
      fontWeight: FontWeight.w900,
      fontSize: 70,
      color: AppColors.lightGrey,
      height: 69.87 / 70.43,
      letterSpacing: 0,
    );
  }
}
