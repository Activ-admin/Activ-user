import 'package:activ_user_app/core/constants/indian_states.dart';
import 'package:activ_user_app/core/models/selected_location.dart';
import 'package:activ_user_app/core/network/activ_api_client.dart';
import 'package:activ_user_app/core/services/location_search_service.dart';
import 'package:activ_user_app/core/services/location_service.dart';
import 'package:activ_user_app/core/storage/shared_pref_service.dart';
import 'package:geolocator/geolocator.dart';

class BillingStateSuggestion {
  final String stateCode;
  final String stateName;
  final SelectedLocation location;
  final String? existingConfirmedStateCode;

  const BillingStateSuggestion({
    required this.stateCode,
    required this.stateName,
    required this.location,
    this.existingConfirmedStateCode,
  });

  bool get differsFromConfirmed =>
      existingConfirmedStateCode != null &&
      existingConfirmedStateCode != stateCode;
}

class CustomerLocationBillingService {
  CustomerLocationBillingService._();

  static final instance = CustomerLocationBillingService._();
  static const staleAfter = Duration(hours: 6);

  Future<SelectedLocation?> refreshLocation({
    bool requestPermission = false,
    bool force = false,
  }) async {
    final saved = SharedPrefService.selectedLocation;
    final detectedAt = saved?.detectedAt;
    if (!force &&
        saved?.stateCode != null &&
        detectedAt != null &&
        DateTime.now().toUtc().difference(detectedAt.toUtc()) < staleAfter) {
      return saved;
    }

    var permission = await LocationService.checkPermission();
    if (permission == LocationPermission.denied && requestPermission) {
      permission = await LocationService.requestPermission();
    }
    if (permission != LocationPermission.whileInUse &&
        permission != LocationPermission.always) {
      return null;
    }
    if (!await LocationService.isLocationEnabled()) return null;

    final position = await LocationService.getCurrentLocation();
    final reverse = await LocationSearchService.instance.reverseGeocode(
      position.latitude,
      position.longitude,
    );
    final stateCode =
        reverse.stateCode ?? indianStateCodeForName(reverse.state);
    if (stateCode == null) return null;
    final location = SelectedLocation(
      displayName: reverse.displayName,
      city: reverse.city,
      locality: reverse.locality,
      subLocality: reverse.subLocality,
      district: reverse.district,
      state: reverse.state ?? indianStateByCode(stateCode)?.name,
      stateCode: stateCode,
      country: reverse.country,
      countryCode: reverse.countryCode,
      postalCode: reverse.postalCode,
      latitude: position.latitude,
      longitude: position.longitude,
      placeId: reverse.placeId,
      cityCode: reverse.cityCode,
      detectedAt: DateTime.now().toUtc(),
    );
    await SharedPrefService.setSelectedLocation(location);
    return location;
  }

  Future<SelectedLocation?> refreshIfStale() async {
    try {
      return await refreshLocation();
    } catch (_) {
      return null;
    }
  }

  Future<BillingStateSuggestion?> suggestionForCheckout() async {
    final profile = await ActivApiClient.instance.getProfile();
    final preferences = profile['preferences'];
    final confirmed = preferences is Map
        ? preferences['billingStateCode']?.toString()
        : null;
    // Checkout is an explicit refresh point: detect interstate travel without
    // starting continuous tracking or refreshing on every screen rebuild.
    final location = await refreshLocation(force: true);
    final stateCode = location?.stateCode;
    if (stateCode == null || indianStateByCode(stateCode) == null) return null;
    if (confirmed != null &&
        RegExp(r'^(0[1-9]|[12][0-9]|3[0-8]|97|99)$').hasMatch(confirmed) &&
        confirmed == stateCode) {
      return null;
    }
    final resolvedLocation = location;
    if (resolvedLocation == null) return null;
    return BillingStateSuggestion(
      stateCode: stateCode,
      stateName: indianStateByCode(stateCode)!.name,
      location: resolvedLocation,
      existingConfirmedStateCode: confirmed,
    );
  }

  Future<Map<String, dynamic>> confirmSuggestion(
    BillingStateSuggestion suggestion,
  ) {
    return ActivApiClient.instance.updateBillingProfile(
      suggestion.stateCode,
      source: 'GPS_CONFIRMED',
      confirmationStatus: 'CONFIRMED',
      detectedAt: suggestion.location.detectedAt,
    );
  }
}
