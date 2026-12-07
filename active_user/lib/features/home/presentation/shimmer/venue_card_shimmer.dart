import 'package:flutter/material.dart';
import 'package:activ_user_app/core/widgets/shimmer/app_shimmer.dart';
import 'package:activ_user_app/core/widgets/shimmer/shimmer_box.dart';

class VenueCardShimmer extends StatelessWidget {
  final double height;

  const VenueCardShimmer({super.key, this.height = 220});

  @override
  Widget build(BuildContext context) {
    return AppShimmer(
      child: SizedBox(
        width: 321,
        child: ShimmerBox(width: 321, height: height, borderRadius: 8),
      ),
    );
  }
}
