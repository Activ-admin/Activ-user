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
          // Top radial glow matching assets/BG color.svg (#DAFF50 blurred at top center)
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
                      radius: 1.15,
                      colors: [
                        AppColors.primary.withValues(alpha: 0.24),
                        AppColors.primary.withValues(alpha: 0.10),
                        Colors.transparent,
                      ],
                      stops: const [0.0, 0.45, 1.0],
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
