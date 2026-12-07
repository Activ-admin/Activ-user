import 'package:activ_user_app/core/constants/app_colors.dart';
import 'package:activ_user_app/core/network/activ_api_client.dart';
import 'package:activ_user_app/core/utils/venue_discount.dart';
import 'package:activ_user_app/core/widgets/buttons/animated_bookmark_button.dart';
import 'package:activ_user_app/core/widgets/cards/venue_card.dart';
import 'package:activ_user_app/core/widgets/image/app_network_image.dart';
import 'package:activ_user_app/features/saved_venues/presentation/state/saved_venues_provider.dart';
import 'package:activ_user_app/shared/widgets/app_text.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

class SwipeVenueCard extends ConsumerWidget {
  final Map<String, dynamic> venue;
  final VoidCallback? onTap;
  final bool showButton;
  final double width;

  const SwipeVenueCard({
    super.key,
    required this.venue,
    this.onTap,
    this.showButton = true,
    this.width = 321,
  });

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final isAvailable = venue['isAvailable'] as bool? ?? true;
    final discount = venueDiscountText(venue);
    final venueId = venue['id']?.toString() ?? venue['title']?.toString() ?? '';
    final location = [
      venue['distance']?.toString() ?? '',
      venue['location']?.toString() ?? '',
    ].where((value) => value.isNotEmpty).join('  |  ');

    Widget content = Stack(
      clipBehavior: Clip.none,
      children: [
        Positioned.fill(
          child: AppNetworkImage(
            imagePath: venueCardCoverImage(venue),
            borderRadius: 12,
          ),
        ),
        Positioned(
          left: 0,
          right: 0,
          bottom: 0,
          top: isAvailable ? null : 0,
          height: isAvailable ? 240 : null,
          child: Container(
            decoration: BoxDecoration(
              borderRadius: const BorderRadius.only(
                bottomLeft: Radius.circular(12),
                bottomRight: Radius.circular(12),
              ),
              gradient: LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: const [Colors.transparent, Colors.black],
                stops: isAvailable ? const [0, 0.98] : const [0, 1],
              ),
            ),
          ),
        ),
        Positioned(
          top: 12,
          right: 12,
          child: AnimatedBookmarkButton(
            initialBookmarked: ref.watch(
              savedVenuesProvider.select(
                (venues) => venues.any((saved) => saved['id'] == venueId),
              ),
            ),
            onTap: (currentBookmarked) async {
              final venueData = Map<String, dynamic>.from(venue)
                ..['id'] = venueId;
              final notifier = ref.read(savedVenuesProvider.notifier);
              notifier.toggleBookmark(venueData);
              try {
                if (currentBookmarked) {
                  await ActivApiClient.instance.removeSavedVenue(venueId);
                } else {
                  await ActivApiClient.instance.saveVenue(venueId);
                }
              } catch (_) {
                notifier.toggleBookmark(venueData);
              }
              return !currentBookmarked;
            },
          ),
        ),
        Positioned(
          left: 16,
          right: 16,
          bottom: 40,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (discount.isNotEmpty && isAvailable) ...[
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 12,
                    vertical: 3,
                  ),
                  decoration: BoxDecoration(
                    color: AppColors.blackColor1,
                    borderRadius: BorderRadius.circular(20),
                  ),
                  child: AppText.bold(
                    discount,
                    color: AppColors.primary,
                    fontSize: 13,
                  ),
                ),
                const SizedBox(height: 6),
              ],
              AppText.bold(
                venue['title']?.toString() ?? '',
                color: AppColors.textPrimary,
                fontSize: 16,
                textAlign: TextAlign.center,
                maxLines: 2,
                height: 1,
                overflow: TextOverflow.ellipsis,
              ),
              const SizedBox(height: 8),
              AppText.small(
                location,
                color: AppColors.textPrimary,
                textAlign: TextAlign.center,
                maxLines: 1,
                height: 1,
                overflow: TextOverflow.ellipsis,
              ),
            ],
          ),
        ),
        if (showButton)
          Positioned(
            bottom: -20,
            left: 0,
            right: 0,
            child: Center(
              child: Container(
                height: 40,
                padding: const EdgeInsets.fromLTRB(4, 2, 12, 2),
                decoration: BoxDecoration(
                  color: AppColors.primary,
                  borderRadius: BorderRadius.circular(56),
                  boxShadow: [
                    BoxShadow(
                      color: Colors.black.withValues(alpha: 0.4),
                      blurRadius: 8,
                      offset: const Offset(0, 4),
                    ),
                  ],
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Container(
                      width: 32,
                      height: 32,
                      alignment: Alignment.center,
                      decoration: const BoxDecoration(
                        color: AppColors.blackColor1,
                        shape: BoxShape.circle,
                      ),
                      child: AppText.small('₹', fontSize: 16),
                    ),
                    const SizedBox(width: 8),
                    AppText.bold(
                      'Pay Per Session',
                      fontSize: 16,
                      color: AppColors.black,
                    ),
                  ],
                ),
              ),
            ),
          ),
      ],
    );

    if (!isAvailable) {
      content = ColorFiltered(
        colorFilter: const ColorFilter.matrix(<double>[
          0.2126,
          0.7152,
          0.0722,
          0,
          0,
          0.2126,
          0.7152,
          0.0722,
          0,
          0,
          0.2126,
          0.7152,
          0.0722,
          0,
          0,
          0,
          0,
          0,
          1,
          0,
        ]),
        child: content,
      );
    }

    return GestureDetector(
      onTap: isAvailable ? onTap : null,
      child: SizedBox(
        width: width,
        height: 344,
        child: Stack(
          clipBehavior: Clip.none,
          children: [
            Positioned.fill(child: content),
            if (!isAvailable)
              Positioned(
                top: 15,
                left: 12,
                child: Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 12,
                    vertical: 6,
                  ),
                  decoration: BoxDecoration(
                    color: const Color(0xFFD50D0D),
                    borderRadius: BorderRadius.circular(40),
                  ),
                  child: AppText.bold(
                    'Currently Unavailable',
                    color: const Color(0xFFF6F6F6),
                    fontSize: 12,
                    height: 1,
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
