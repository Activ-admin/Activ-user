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
                      center: const Alignment(0, -1.15),
                      radius: 1.45,
                      colors: [
                        AppColors.primary.withValues(alpha: 0.20),
                        AppColors.primary.withValues(alpha: 0.09),
                        AppColors.primary.withValues(alpha: 0.025),
                        Colors.transparent,
                      ],
                      stops: const [0, 0.38, 0.68, 1],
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
