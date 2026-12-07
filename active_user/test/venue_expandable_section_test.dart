import 'package:activ_user_app/features/venue_details/presentation/widgets/venue_expandable_section.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  testWidgets(
    'venue rules can start expanded while other sections stay closed',
    (tester) async {
      await tester.pumpWidget(
        const MaterialApp(
          home: Scaffold(
            body: Column(
              children: [
                VenueExpandableSection(
                  title: 'Venue Rules',
                  iconAsset: 'assets/Icons/svg/Venue Rules.svg',
                  initiallyExpanded: true,
                  child: Text('No outside food'),
                ),
                VenueExpandableSection(
                  title: 'FAQs',
                  iconAsset: 'assets/Icons/svg/FAQs.svg',
                  child: Text('FAQ answer'),
                ),
              ],
            ),
          ),
        ),
      );

      expect(find.text('No outside food'), findsOneWidget);
      expect(find.text('FAQ answer'), findsNothing);
    },
  );
}
