import 'package:flutter/material.dart';
import 'package:activ_user_app/core/constants/app_colors.dart';

class AppBackground extends StatelessWidget {
  final Widget child;
  final bool showGradient;

  const AppBackground({
    super.key,
    required this.child,
    this.showGradient = true,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      color: AppColors.background,
      child: Stack(
        children: [
          // Recreate the supplied SVG's blurred top-center glow with a native
          // gradient. This avoids the hard clipped circle produced by SVG
          // filter rendering on some platforms.
          if (showGradient)
            Positioned(
              top: 0,
              left: 0,
              right: 0,
              height: 288,
              child: IgnorePointer(
                child: DecoratedBox(
                  decoration: BoxDecoration(
                    gradient: RadialGradient(
                      // BG color.svg places its blurred circle center 114 px
                      // above a 288 px canvas. Keep that same offset so the
                      // light fades from the status/search area downward.
                      center: const Alignment(0, -1.79),
                      radius: 0.99,
                      colors: [
                        AppColors.primary.withValues(alpha: 0.48),
                        AppColors.primary.withValues(alpha: 0.34),
                        AppColors.primary.withValues(alpha: 0.12),
                        Colors.transparent,
                      ],
                      stops: const [0, 0.40, 0.70, 1],
                    ),
                  ),
                ),
              ),
            ),
          // Main Screen Content
          child,
        ],
      ),
    );
  }
}
