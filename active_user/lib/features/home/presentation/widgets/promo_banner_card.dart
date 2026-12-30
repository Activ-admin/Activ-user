import 'package:flutter/material.dart';
import 'dart:math' as math;
import 'package:activ_user_app/core/constants/app_colors.dart';
import 'package:activ_user_app/core/constants/app_assets.dart';
import 'package:activ_user_app/shared/widgets/app_text.dart';
import 'package:activ_user_app/shared/widgets/app_svg.dart';

class PromoBannerCard extends StatefulWidget {
  final String title;
  final String? image;
  final List<Color>? gradientColors;
  final VoidCallback? onTap;
  final double? width;

  const PromoBannerCard({
    super.key,
    required this.title,
    this.image,
    this.gradientColors,
    this.onTap,
    this.width,
  });

  @override
  State<PromoBannerCard> createState() => _PromoBannerCardState();
}

class _PromoBannerCardState extends State<PromoBannerCard> {
  bool _pressed = false;

  @override
  Widget build(BuildContext context) {
    final colors =
        widget.gradientColors ??
        const [AppColors.deepBlueGradient, AppColors.purpleGradient];

    return AnimatedContainer(
      duration: const Duration(milliseconds: 140),
      width: widget.width ?? math.min(341.0, MediaQuery.of(context).size.width - 32),
      height: 74,
      margin: const EdgeInsets.only(right: 12),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(12),
        gradient: LinearGradient(
          begin: Alignment.centerLeft,
          end: Alignment.centerRight,
          colors: colors,
        ),
        boxShadow: [
          BoxShadow(
            color: _pressed
                ? AppColors.primary.withValues(alpha: 0.42)
                : Colors.black.withValues(alpha: 0.45),
            blurRadius: _pressed ? 18 : 12,
            offset: const Offset(0, 6),
          ),
        ],
      ),
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          onTap: widget.onTap,
          onHighlightChanged: (value) => setState(() => _pressed = value),
          borderRadius: BorderRadius.circular(12),
          splashColor: Colors.black26,
          highlightColor: Colors.black12,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 9),
            child: Row(
          children: [
            // Left Graphic Illustration (56x56)
            if (widget.image != null)
              Image.asset(widget.image!, width: 56, height: 56, fit: BoxFit.contain)
            else
              AppSvg(
                AppAssets.radioButton,
                width: 56,
                height: 56,
                color: const Color(0xFF64B5F6),
              ),
            const SizedBox(width: 12),
            // Middle Text
            Expanded(
              child: AppText.bold(
                widget.title,
                color: AppColors.textPrimary,
                fontSize: 18,
                height: 1.16, // 21px line height for 18px size
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
              ),
            ),
            // Right Arrow (24x24)
            SizedBox(
              width: 24,
              height: 24,
              child: Center(
                child: AppSvg(
                  AppAssets.thickArrowRight,
                  width: 24,
                  height: 24,
                  color: AppColors.textPrimary,
                ),
              ),
            ),
          ],
        ),
      ),
    ),
    ),
    );
  }
}
