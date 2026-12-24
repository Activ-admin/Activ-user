import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:activ_user_app/features/saved_venues/presentation/state/saved_venues_provider.dart';
import 'package:activ_user_app/core/constants/app_colors.dart';
import 'package:activ_user_app/core/storage/shared_pref_service.dart';
import 'package:activ_user_app/core/widgets/image/app_network_image.dart';
import 'package:activ_user_app/core/widgets/cards/offer_badge.dart';
import 'package:activ_user_app/shared/widgets/widgets.dart';
import 'package:activ_user_app/shared/widgets/venue_rating_badge.dart';
import 'package:activ_user_app/core/widgets/buttons/animated_bookmark_button.dart';
import 'package:activ_user_app/core/network/activ_api_client.dart';
import 'package:activ_user_app/core/constants/sport_icons.dart';

int? venueCardPricePaise(Object? value) {
  if (value is int) return value;
  if (value is num) return value.round();
  return int.tryParse(value?.toString() ?? '');
}

String venueCardDistanceText(
  Map<String, dynamic> venue, {
  double? userLat,
  double? userLon,
}) {
  final vLat = double.tryParse(venue['latitude']?.toString() ?? '');
  final vLon = double.tryParse(venue['longitude']?.toString() ?? '');
  final selected = SharedPrefService.selectedLocation;
  final uLat = userLat ?? selected?.latitude;
  final uLon = userLon ?? selected?.longitude;
  if (vLat != null && vLon != null && uLat != null && uLon != null) {
    const earthRadiusKm = 6371.0;
    final dLat = (vLat - uLat) * math.pi / 180.0;
    final dLon = (vLon - uLon) * math.pi / 180.0;
    final a = math.sin(dLat / 2) * math.sin(dLat / 2) +
        math.cos(uLat * math.pi / 180.0) *
            math.cos(vLat * math.pi / 180.0) *
            math.sin(dLon / 2) *
            math.sin(dLon / 2);
    final km = earthRadiusKm * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a));
    final formatted = km
        .toStringAsFixed(1)
        .replaceFirst(RegExp(r'\.?0+$'), '');
    return '$formatted km';
  }
  final raw = venue['distanceKm'] ?? venue['distance'];
  if (raw != null && raw.toString().trim().isNotEmpty) {
    if (raw.toString().toLowerCase().contains('km')) return raw.toString();
    final distance = num.tryParse(raw.toString());
    if (distance == null) return raw.toString();
    final formatted = distance
        .toStringAsFixed(1)
        .replaceFirst(RegExp(r'\.?0+$'), '');
    return '$formatted km';
  }
  return '';
}

String venueCardLocationText(Map<String, dynamic> venue) {
  final city =
      (venue['location'] ?? venue['city'] ?? venue['cityCode'])
          ?.toString()
          .trim() ??
      '';
  final address =
      (venue['address'] ?? venue['addressLine1'])?.toString().trim() ?? '';
  final locality = address
      .split(',')
      .map((part) => part.trim())
      .firstWhere(
        (part) => part.isNotEmpty && part.toLowerCase() != city.toLowerCase(),
        orElse: () => '',
      );
  if (locality.isNotEmpty && city.isNotEmpty) return '$locality, $city';
  return city.isNotEmpty ? city : locality;
}

Map<String, dynamic> _venueActivityValue(Map<String, dynamic> activity) {
  return activity['activity'] is Map
      ? Map<String, dynamic>.from(activity['activity'] as Map)
      : activity;
}

int? venueCardLowestPricePaise(Map<String, dynamic> venue) {
  final direct = venueCardPricePaise(venue['fromPricePaise']);
  final prices = venueCardActivities(venue['activities'])
      .map(_venueActivityValue)
      .map((activity) => venueCardPricePaise(activity['fromPricePaise']))
      .whereType<int>()
      .where((price) => price > 0)
      .toList();
  if (prices.isEmpty) return direct;
  prices.sort();
  return prices.first;
}

String venueCardCoverImage(Map<String, dynamic> venue) {
  final activities =
      venueCardActivities(venue['activities']).map(_venueActivityValue).where((
        activity,
      ) {
        final price = venueCardPricePaise(activity['fromPricePaise']);
        return price != null && price > 0;
      }).toList()..sort((a, b) {
        return venueCardPricePaise(
          a['fromPricePaise'],
        )!.compareTo(venueCardPricePaise(b['fromPricePaise'])!);
      });
  for (final activity in activities) {
    final cover = activity['coverImageUrl']?.toString().trim() ?? '';
    if (cover.isNotEmpty) return cover;
  }
  final direct =
      (venue['imagePath'] ?? venue['image'])?.toString().trim() ?? '';
  if (direct.isNotEmpty) return direct;
  final images = venue['imageUrls'] as List? ?? const [];
  return images.isEmpty ? '' : images.first.toString();
}

List<Map<String, dynamic>> venueCardActivities(Object? value) {
  if (value is! List) return const [];
  return value
      .whereType<Map>()
      .map((activity) => Map<String, dynamic>.from(activity))
      .toList(growable: false);
}

class VenueCard extends ConsumerStatefulWidget {
  final String title;
  final String imagePath;
  final List<String>? imageUrls;
  final String distance;
  final String location;
  final String discount;
  final double rating;
  final int reviews;
  final String? id;
  final bool isAvailable;
  final List<Map<String, dynamic>> activities;
  final int? fromPricePaise;
  final Function(bool)? onBookmarkToggle;
  final VoidCallback? onTap;

  const VenueCard({
    super.key,
    required this.title,
    required this.imagePath,
    this.imageUrls,
    required this.distance,
    required this.location,
    required this.discount,
    this.rating = 0.0,
    this.reviews = 0,
    this.id,
    this.isAvailable = true,
    this.activities = const [],
    this.fromPricePaise,
    this.onBookmarkToggle,
    this.onTap,
  });

  @override
  ConsumerState<VenueCard> createState() => _VenueCardState();
}

class _VenueCardState extends ConsumerState<VenueCard> {
  final PageController _pageController = PageController();
  int _currentPage = 0;

  @override
  void dispose() {
    _pageController.dispose();
    super.dispose();
  }

  List<String> get _cardImages {
    final seen = <String>{};
    final result = <String>[];
    void addUrl(String? raw) {
      final url = raw?.trim() ?? '';
      if (url.isNotEmpty && seen.add(url)) {
        result.add(url);
      }
    }

    addUrl(widget.imagePath);
    if (widget.imageUrls != null) {
      for (final url in widget.imageUrls!) {
        addUrl(url);
      }
    }
    for (final raw in widget.activities) {
      final act = _venueActivityValue(raw);
      addUrl(act['coverImageUrl']?.toString());
    }
    if (result.isEmpty) return const [''];
    if (result.length < 3) {
      final base = List<String>.from(result);
      while (result.length < 3) {
        result.add(base[result.length % base.length]);
      }
    }
    return result.take(3).toList(growable: false);
  }

  // Custom Google Rating Badge in bottom right corner
  Widget _buildRatingBadge() {
    return VenueRatingBadge(
      rating: widget.rating,
      reviews: widget.reviews,
      compact: true,
    );
  }

  String _priceText() {
    final paise = widget.fromPricePaise;
    if (paise == null || paise <= 0) return '';
    final rupees = paise / 100;
    return rupees == rupees.roundToDouble()
        ? rupees.toInt().toString()
        : rupees.toStringAsFixed(2);
  }

  Widget _buildActivityChip(Map<String, dynamic> activity) {
    final value = _venueActivityValue(activity);
    return Container(
      height: 24,
      padding: const EdgeInsets.symmetric(horizontal: 9),
      decoration: BoxDecoration(
        color: AppColors.blackColor2.withValues(alpha: 0.9),
        borderRadius: BorderRadius.circular(14),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          AppSvg(
            iconForActivityChip(value['sportCode']?.toString()),
            width: 14,
            height: 14,
          ),
          const SizedBox(width: 5),
          AppText.small(
            value['name']?.toString() ?? '',
            color: AppColors.white,
            fontSize: 11.5,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
        ],
      ),
    );
  }

  // Custom slanted top-left offer ribbon tag
  Widget _buildTopLeftTag() {
    if (!widget.isAvailable) {
      return Positioned(
        top: 15,
        left: 12,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
          decoration: BoxDecoration(
            color: const Color(0xFFD50D0D),
            borderRadius: BorderRadius.circular(40),
          ),
          child: AppText.bold(
            'Currently Unavailable',
            color: const Color(0xFFF6F6F6),
            fontSize: 12,
            height: 1.0,
          ),
        ),
      );
    }
    if (widget.discount.isEmpty) return const SizedBox.shrink();
    return OfferBadge(discount: widget.discount);
  }

  @override
  Widget build(BuildContext context) {
    Widget cardContent = Container(
      width: double.infinity,
      height: 220,
      margin: const EdgeInsets.only(bottom: 16),
      decoration: BoxDecoration(
        color: AppColors.blackColor2,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: AppColors.lightGreyBorder, width: 1),
      ),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(8),
        child: Stack(
          children: [
            // Swipeable venue images (up to 3)
            Positioned.fill(
              child: Builder(
                builder: (context) {
                  final images = _cardImages;
                  if (images.length <= 1) {
                    return AppNetworkImage(
                      imagePath: images.first,
                      borderRadius: 0,
                    );
                  }
                  return PageView.builder(
                    controller: _pageController,
                    itemCount: images.length,
                    onPageChanged: (index) {
                      setState(() => _currentPage = index);
                    },
                    itemBuilder: (context, index) {
                      return AppNetworkImage(
                        imagePath: images[index],
                        borderRadius: 0,
                      );
                    },
                  );
                },
              ),
            ),

            // 2. Dark Gradient Overlay for text readability
            Positioned(
              left: 0,
              right: 0,
              bottom: 0,
              top: widget.isAvailable
                  ? null
                  : 0, // Fill if unavailable, otherwise bottom-aligned
              height: widget.isAvailable ? 155 : null,
              child: IgnorePointer(
                child: Container(
                  decoration: const BoxDecoration(
                    gradient: LinearGradient(
                      begin: Alignment.topCenter,
                      end: Alignment.bottomCenter,
                      colors: [Colors.transparent, Colors.black],
                    ),
                  ),
                ),
              ),
            ),

            // 3. Removed internal offer tag

            // 4. Bookmark (Save) Button
            Positioned(
              top: 12,
              right: 12,
              child: Consumer(
                builder: (context, ref, child) {
                  final venueId =
                      widget.id ?? widget.title; // fallback to title if no id
                  final isSaved = ref.watch(
                    savedVenuesProvider.select(
                      (venues) => venues.any((v) => v['id'] == venueId),
                    ),
                  );

                  return AnimatedBookmarkButton(
                    initialBookmarked: isSaved,
                    onTap: (currentBookmarked) async {
                      final venueData = {
                        'id': venueId,
                        'title': widget.title,
                        'imagePath': widget.imagePath,
                        'distance': widget.distance,
                        'location': widget.location,
                        'discount': widget.discount,
                        'rating': widget.rating,
                        'reviews': widget.reviews,
                        'isAvailable': widget.isAvailable,
                        'activities': widget.activities,
                        'fromPricePaise': widget.fromPricePaise,
                      };

                      final notifier = ref.read(savedVenuesProvider.notifier);
                      notifier.toggleBookmark(venueData);

                      try {
                        if (currentBookmarked) {
                          await ActivApiClient.instance.removeSavedVenue(
                            venueId,
                          );
                        } else {
                          await ActivApiClient.instance.saveVenue(venueId);
                        }
                      } catch (_) {
                        notifier.toggleBookmark(venueData);
                      }

                      if (widget.onBookmarkToggle != null) {
                        widget.onBookmarkToggle!(!currentBookmarked);
                      }

                      return !currentBookmarked;
                    },
                  );
                },
              ),
            ),

            // 5. Overlaid Title, Dots & Details at the bottom
            Positioned(
              left: 12,
              right: 12,
              bottom: 8,
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (_cardImages.length > 1) ...[
                    Row(
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: List.generate(_cardImages.length, (i) {
                        final active = i == _currentPage;
                        return AnimatedContainer(
                          duration: const Duration(milliseconds: 200),
                          margin: const EdgeInsets.symmetric(horizontal: 3),
                          width: active ? 7 : 5,
                          height: active ? 7 : 5,
                          decoration: BoxDecoration(
                            shape: BoxShape.circle,
                            color: active
                                ? AppColors.white
                                : AppColors.white.withValues(alpha: 0.45),
                          ),
                        );
                      }),
                    ),
                    const SizedBox(height: 8),
                  ],
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.end,
                    children: [
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            AppText.bold(
                              widget.title,
                              fontSize: 18,
                              color: AppColors.white,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                            ),
                            const SizedBox(height: 2),
                            Row(
                              children: [
                                if (widget.distance.isNotEmpty ||
                                    widget.location.isNotEmpty) ...[
                                  const Icon(
                                    Icons.location_on,
                                    color: AppColors.white,
                                    size: 15,
                                  ),
                                  const SizedBox(width: 3),
                                ],
                                Expanded(
                                  child: AppText.small(
                                    [
                                      if (widget.distance.isNotEmpty)
                                        widget.distance,
                                      if (widget.location.isNotEmpty)
                                        widget.location,
                                    ].join('  |  '),
                                    fontSize: 12.5,
                                    color: AppColors.white,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                  ),
                                ),
                              ],
                            ),
                            const SizedBox(height: 6),
                            SingleChildScrollView(
                              scrollDirection: Axis.horizontal,
                              physics: const BouncingScrollPhysics(),
                              child: Row(
                                children: [
                                  for (final activity in widget.activities) ...[
                                    _buildActivityChip(activity),
                                    const SizedBox(width: 6),
                                  ],
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(width: 8),
                      Column(
                        mainAxisSize: MainAxisSize.min,
                        crossAxisAlignment: CrossAxisAlignment.end,
                        children: [
                          _buildRatingBadge(),
                          if (_priceText().isNotEmpty) ...[
                            const SizedBox(height: 6),
                            Column(
                              mainAxisSize: MainAxisSize.min,
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                AppText.small(
                                  'From',
                                  color: AppColors.white,
                                  fontSize: 12,
                                ),
                                Row(
                                  mainAxisSize: MainAxisSize.min,
                                  crossAxisAlignment: CrossAxisAlignment.end,
                                  children: [
                                    AppText.bold(
                                      '₹${_priceText()}',
                                      color: AppColors.primary,
                                      fontSize: 23,
                                      height: 1,
                                    ),
                                    AppText.small(
                                      '/hr',
                                      color: AppColors.white,
                                      fontSize: 12,
                                    ),
                                  ],
                                ),
                              ],
                            ),
                          ],
                        ],
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );

    if (!widget.isAvailable) {
      cardContent = ColorFiltered(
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
        child: cardContent,
      );
    }

    return GestureDetector(
      onTap: widget.isAvailable ? widget.onTap : null,
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          cardContent,
          // 5. The Top Left Tag (Offer or Unavailable) placed outside ColorFiltered
          _buildTopLeftTag(),
        ],
      ),
    );
  }
}
