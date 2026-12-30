import 'package:flutter_test/flutter_test.dart';
import 'package:activ_user_app/core/constants/indian_states.dart';

void main() {
  test('maps common detected Indian states to canonical GST codes', () {
    expect(indianStateCodeForName('Rajasthan'), '08');
    expect(indianStateCodeForName('Tamil Nadu'), '33');
    expect(indianStateCodeForName('Madhya Pradesh'), '23');
    expect(indianStateCodeForName('Maharashtra'), '27');
    expect(indianStateCodeForName('Karnataka'), '29');
    expect(indianStateCodeForName('Punjab'), '03');
  });

  test('supports union territories and rejects unsupported values', () {
    expect(indianStateCodeForName('Delhi'), '07');
    expect(indianStateCodeForName('Puducherry'), '34');
    expect(indianStateCodeForName('Unknown State'), isNull);
    expect(indianStateCodeForName('28'), isNull);
  });
}
