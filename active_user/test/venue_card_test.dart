import 'package:activ_user_app/core/utils/venue_discount.dart';
import 'package:activ_user_app/core/widgets/cards/venue_card.dart';
import 'package:activ_user_app/features/home/presentation/widgets/swipe_venue_card.dart';
import 'package:activ_user_app/features/venue_details/data/models/venue_details_model.dart';
import 'package:activ_user_app/features/venue_details/presentation/widgets/venue_activity_chip.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('preserves the up-to label for a maximum venue discount', () {
    expect(venueDiscountText({'discount': 'UP TO 30% OFF'}), 'UP TO 30% OFF');
  });

  test('uses the lowest-price activity price and its cover image', () {
    final venue = <String, dynamic>{
      'imagePath': 'wrong-venue-image.jpg',
      'fromPricePaise': 30000,
      'activities': [
        {
          'activity': {
            'name': 'Football',
            'fromPricePaise': 30000,
            'coverImageUrl': 'football.jpg',
          },
        },
        {
          'activity': {
            'name': 'Badminton',
            'fromPricePaise': 25000,
            'coverImageUrl': 'badminton.jpg',
          },
        },
      ],
    };

    expect(venueCardLowestPricePaise(venue), 25000);
    expect(venueCardCoverImage(venue), 'badminton.jpg');
  });

  test('formats card distance and short locality with city', () {
    final venue = <String, dynamic>{
      'distanceKm': 3.43,
      'location': 'Ajmer',
      'address': 'Subhash Nagar, Ajmer, Rajasthan, India',
    };

    expect(venueCardDistanceText(venue), '3.43 km');
    expect(venueCardLocationText(venue), 'Subhash Nagar, Ajmer');
  });

  testWidgets('shows the effective from price and registered activities', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(390, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await tester.pumpWidget(
      const ProviderScope(
        child: MaterialApp(
          home: Scaffold(
            body: VenueCard(
              title: 'Dugout',
              imagePath: '',
              distance: '0.5 km',
              location: 'Indoor',
              discount: 'UP TO 30% OFF',
              rating: 4.3,
              reviews: 22,
              fromPricePaise: 25000,
              activities: [
                {
                  'activity': {'name': 'Badminton', 'sportCode': 'badminton'},
                },
                {
                  'activity': {'name': 'Football', 'sportCode': 'football'},
                },
              ],
            ),
          ),
        ),
      ),
    );

    expect(find.text('UP TO'), findsOneWidget);
    expect(find.text('30% OFF'), findsOneWidget);
    expect(find.text('₹250'), findsOneWidget);
    expect(find.text('4.3'), findsOneWidget);
    expect(find.text('22 ratings'), findsOneWidget);
    expect(find.text('0.5 km  |  Indoor'), findsOneWidget);
    expect(find.text('Badminton'), findsOneWidget);
    expect(find.text('Football'), findsOneWidget);
  });

  testWidgets('keeps the Venues Around You card tall', (tester) async {
    await tester.pumpWidget(
      const ProviderScope(
        child: MaterialApp(
          home: Scaffold(
            body: SwipeVenueCard(
              venue: {
                'id': 'venue-1',
                'title': 'Power House Club',
                'distance': '0.5 km',
                'location': 'Robot Square, indoor',
                'discount': 'FLAT 10% OFF',
              },
            ),
          ),
        ),
      ),
    );

    expect(tester.getSize(find.byType(SwipeVenueCard)).height, 344);
    expect(find.text('Pay Per Session'), findsOneWidget);
    expect(find.text('Flat 10% OFF'), findsOneWidget);
  });

  testWidgets('shows the activity-specific discount on its chip', (
    tester,
  ) async {
    final activity = VenueActivity.fromJson({
      'id': 'badminton',
      'name': 'Badminton',
      'sportCode': 'badminton',
      'maxDiscountPercent': 30,
    });

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: VenueActivityChip(
            activity: activity,
            isSelected: true,
            onTap: () {},
          ),
        ),
      ),
    );

    expect(find.text('Badminton'), findsOneWidget);
    expect(find.text('30% OFF'), findsOneWidget);
    final badge = find.byKey(const ValueKey('activity-discount-badminton'));
    expect(
      tester.getTopLeft(badge).dy,
      lessThan(tester.getTopLeft(find.text('Badminton')).dy),
    );
  });
}
