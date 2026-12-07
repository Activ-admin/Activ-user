import 'package:flutter/material.dart';
import 'package:activ_user_app/core/utils/venue_discount.dart';
import 'package:activ_user_app/core/widgets/cards/venue_card.dart';
import 'package:activ_user_app/routes/app_routes.dart';

class VenueResultsList extends StatelessWidget {
  final List<Map<String, dynamic>> venues;

  const VenueResultsList({super.key, required this.venues});

  @override
  Widget build(BuildContext context) {
    return ListView.separated(
      keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
      padding: const EdgeInsets.symmetric(horizontal: 16.0, vertical: 0.0),
      itemCount: venues.length,
      separatorBuilder: (_, _) => const SizedBox(height: 0),
      itemBuilder: (context, index) {
        final venue = venues[index];
        final images = (venue['imageUrls'] as List?) ?? const [];
        return VenueCard(
          title: venue['name']?.toString() ?? venue['title']?.toString() ?? '',
          imagePath: venueCardCoverImage(venue),
          imageUrls: images.map((image) => image.toString()).toList(),
          distance: venueCardDistanceText(venue),
          location: venueCardLocationText(venue),
          discount: venueDiscountText(venue),
          rating: (venue['rating'] ?? 0.0).toDouble(),
          reviews: (venue['reviewCount'] ?? venue['reviews'] ?? 0).toInt(),
          id: venue['id']?.toString(),
          activities: venueCardActivities(venue['activities']),
          fromPricePaise: venueCardLowestPricePaise(venue),
          onTap: () {
            Navigator.pushNamed(
              context,
              AppRoutes.venueDetails,
              arguments: {'venueId': venue['id']?.toString()},
            );
          },
        );
      },
    );
  }
}
