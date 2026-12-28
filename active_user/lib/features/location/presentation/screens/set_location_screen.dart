import 'dart:async';

import 'package:activ_user_app/core/constants/app_colors.dart';
import 'package:activ_user_app/core/models/selected_location.dart';
import 'package:activ_user_app/core/network/activ_api_client.dart';
import 'package:activ_user_app/core/services/location_search_service.dart';
import 'package:activ_user_app/core/services/location_service.dart';
import 'package:activ_user_app/core/storage/shared_pref_service.dart';
import 'package:activ_user_app/core/widgets/fields/app_search_bar.dart';
import 'package:activ_user_app/features/home/presentation/widgets/location_permission_bottom_sheet.dart';
import 'package:activ_user_app/shared/widgets/widgets.dart';
import 'package:flutter/material.dart';
import 'package:geolocator/geolocator.dart';

import '../widgets/current_location_card.dart';
import '../widgets/location_list_item.dart';

class SetLocationScreen extends StatefulWidget {
  const SetLocationScreen({super.key});

  @override
  State<SetLocationScreen> createState() => _SetLocationScreenState();
}

class _SetLocationScreenState extends State<SetLocationScreen> {
  final TextEditingController _searchController = TextEditingController();
  bool _isFetchingLocation = false;
  List<Map<String, dynamic>> _operatingCities = const [];
  bool _isLoadingCities = true;
  String? _selectedCityName;
  List<PlaceSuggestion> _popularAreas = const [];
  bool _isLoadingAreas = false;
  bool _showAllAreas = false;

  @override
  void initState() {
    super.initState();
    unawaited(_loadOperatingCities());
  }

  Future<void> _loadPopularAreasForCity(Map<String, dynamic> city) async {
    final cityName = _operatingCityTitle(city);
    setState(() {
      _selectedCityName = cityName;
      _isLoadingAreas = true;
      _showAllAreas = false;
      _searchController.clear();
    });
    try {
      final cityCode = city['cityCode']?.toString();
      if (cityCode == null || cityCode.isEmpty) {
        throw StateError('City code is missing');
      }
      final venues = <Map<String, dynamic>>[];
      var page = 1;
      var total = 0;
      do {
        final result = await ActivApiClient.instance.getVenues(
          cityCode: cityCode,
          page: page,
          limit: 100,
        );
        final pageItems = (result['items'] as List? ?? const [])
            .whereType<Map>()
            .map((venue) => Map<String, dynamic>.from(venue))
            .toList();
        venues.addAll(pageItems);
        total = (result['pagination']?['total'] as num?)?.toInt() ?? venues.length;
        if (pageItems.isEmpty) break;
        page++;
      } while (venues.length < total);
      final byArea = <String, List<Map<String, dynamic>>>{};
      for (var start = 0; start < venues.length; start += 8) {
        final batch = venues.skip(start).take(8).toList();
        final resolvedAreas = await Future.wait(batch.map((venue) async {
          final latitude = double.tryParse(venue['latitude']?.toString() ?? '');
          final longitude = double.tryParse(venue['longitude']?.toString() ?? '');
          if (latitude != null && longitude != null) {
            try {
              final location = await LocationSearchService.instance
                  .reverseGeocode(latitude, longitude);
              final locality = location.locality?.trim() ?? '';
              if (locality.isNotEmpty &&
                  locality.toLowerCase() !=
                      (city['city']?.toString() ?? '').toLowerCase()) {
                return (venue: venue, area: locality);
              }
            } catch (_) {}
          }
          return (venue: venue, area: _venueAreaFromAddress(venue, city));
        }));
        for (final result in resolvedAreas) {
          if (result.area.isEmpty) continue;
          byArea.putIfAbsent(result.area, () => []).add(result.venue);
        }
      }
      final areas = byArea.entries.map((entry) {
        final venuesInArea = entry.value;
        final latitude = venuesInArea
            .map((venue) =>
                double.tryParse(venue['latitude']?.toString() ?? ''))
            .whereType<double>()
            .toList();
        final longitude = venuesInArea
            .map((venue) =>
                double.tryParse(venue['longitude']?.toString() ?? ''))
            .whereType<double>()
            .toList();
        return PlaceSuggestion(
          placeId: '${cityCode}_${entry.key}',
          mainText: entry.key,
          secondaryText: cityName,
          latitude: latitude.isEmpty
              ? double.tryParse(city['latitude']?.toString() ?? '')
              : latitude.reduce((a, b) => a + b) / latitude.length,
          longitude: longitude.isEmpty
              ? double.tryParse(city['longitude']?.toString() ?? '')
              : longitude.reduce((a, b) => a + b) / longitude.length,
          raw: {
            'city': city['city'],
            'state': city['state'],
            'cityCode': cityCode,
            'locality': entry.key,
            'displayName': '${entry.key}, $cityName',
          },
        );
      }).toList()
        ..sort((a, b) => a.mainText.compareTo(b.mainText));
      if (!mounted) return;
      setState(() {
        _popularAreas = areas;
        _isLoadingAreas = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _popularAreas = const [];
        _isLoadingAreas = false;
      });
    }
  }

  @override
  void dispose() {
    _searchController.dispose();
    super.dispose();
  }

  Future<void> _loadOperatingCities() async {
    try {
      final result = await ActivApiClient.instance.getOperatingCities();
      if (!mounted) return;
      setState(() {
        _operatingCities = (result['cities'] as List? ?? const [])
            .whereType<Map<String, dynamic>>()
            .toList();
        _isLoadingCities = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() => _isLoadingCities = false);
    }
  }

  void _onSearchChanged(String value) => setState(() {});

  Future<void> _selectLocation(SelectedLocation location) async {
    await SharedPrefService.setSelectedLocation(location);
    if (!mounted) return;
    Navigator.pop(context, location.toJson());
  }

  Future<void> _selectSuggestion(PlaceSuggestion suggestion) async {
    try {
      final location = await LocationSearchService.instance
          .detailsForSuggestion(suggestion);
      await _selectLocation(location);
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Unable to select this location')),
      );
    }
  }



  void _showPermissionPopup(LocationState state) {
    if (!mounted) return;
    showLocationPermissionBottomSheet(
      context: context,
      state: state,
      onAllowLocationAccess: () async {
        await _handleCurrentLocationTap();
      },
      onEnableGPS: () async {
        await LocationService.openLocationSettings();
      },
      onOpenSettings: () async {
        await LocationService.openAppSettings();
      },
      onSelectManualLocation: () {},
    );
  }

  Future<void> _handleCurrentLocationTap() async {
    setState(() => _isFetchingLocation = true);

    try {
      final isGpsEnabled = await LocationService.isLocationEnabled();
      if (!isGpsEnabled) {
        _showPermissionPopup(LocationState.gpsDisabled);
        return;
      }

      var permission = await LocationService.checkPermission();
      if (permission == LocationPermission.denied) {
        permission = await LocationService.requestPermission();
        if (permission == LocationPermission.denied) {
          _showPermissionPopup(LocationState.permissionDenied);
          return;
        }
      }

      if (permission == LocationPermission.deniedForever) {
        _showPermissionPopup(LocationState.permissionPermanentlyDenied);
        return;
      }

      final position = await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(
          accuracy: LocationAccuracy.high,
          timeLimit: Duration(seconds: 15),
        ),
      );
      final location = await LocationSearchService.instance.reverseGeocode(
        position.latitude,
        position.longitude,
      );
      await _selectLocation(location);
    } catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(error.toString())),
      );
    } finally {
      if (mounted) setState(() => _isFetchingLocation = false);
    }
  }

  bool get _isTyping => _searchController.text.trim().isNotEmpty;

  List<Map<String, dynamic>> get _filteredCities {
    final query = _searchController.text.trim().toLowerCase();
    if (query.isEmpty) return _operatingCities;
    return _operatingCities
        .where((city) => _operatingCityTitle(city).toLowerCase().contains(query))
        .toList();
  }

  String _operatingCityTitle(Map<String, dynamic> city) {
    final name = city['city']?.toString() ?? '';
    final state = city['state']?.toString() ?? '';
    return [
      if (name.isNotEmpty) name,
      if (state.isNotEmpty) state,
    ].join(', ');
  }

  String _venueAreaFromAddress(
    Map<String, dynamic> venue,
    Map<String, dynamic> city,
  ) {
    final addressLine2 = venue['addressLine2']?.toString().trim() ?? '';
    if (addressLine2.isNotEmpty) return addressLine2;
    final cityName = (city['city']?.toString() ?? '').toLowerCase();
    final stateName = (city['state']?.toString() ?? '').toLowerCase();
    final address = (venue['address'] ?? venue['addressLine1'])?.toString() ?? '';
    return address
            .split(',')
            .map((part) => part.trim())
            .firstWhere(
              (part) => part.isNotEmpty &&
                  part.toLowerCase() != cityName &&
                  part.toLowerCase() != stateName,
              orElse: () => '',
            );
  }

  @override
  Widget build(BuildContext context) {
    return AppBackground(child: Scaffold(
      backgroundColor: Colors.transparent,
      appBar: const AppHeader(title: 'Set Location'),
      body: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(16.0, 32.0, 16.0, 32.0),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            AppSearchBar(
              controller: _searchController,
              hintText: 'Search city, area or locality',
              onChanged: _onSearchChanged,
            ),
            const SizedBox(height: 16),
            if (!_isTyping) ...[
              CurrentLocationCard(
                isLoading: _isFetchingLocation,
                subtitle: _isFetchingLocation ? 'Locating you...' : null,
                onTap: _handleCurrentLocationTap,
              ),
              const SizedBox(height: 32),
              if (_selectedCityName != null) ...[
                TextButton.icon(
                  onPressed: () => setState(() {
                    _selectedCityName = null;
                    _popularAreas = const [];
                    _searchController.clear();
                  }),
                  icon: const Icon(Icons.arrow_back, color: AppColors.primary),
                  label: const Text('All cities'),
                ),
                AppText.medium(
                  'Active venue areas in $_selectedCityName',
                  fontSize: 16,
                  color: AppColors.grey99,
                ),
                const SizedBox(height: 16),
                if (_isLoadingAreas)
                  const Padding(
                    padding: EdgeInsets.symmetric(vertical: 16),
                    child: Center(
                      child: CircularProgressIndicator(color: AppColors.primary),
                    ),
                  )
                  else if (_popularAreas.isEmpty)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 16),
                    child: AppText(
                      'No active venue areas found.',
                      color: AppColors.grey99,
                    ),
                  )
                else ...[
                  ...(_showAllAreas
                          ? _popularAreas
                          : _popularAreas.take(5))
                      .map(
                    (area) => Padding(
                      padding: const EdgeInsets.only(bottom: 20.0),
                      child: LocationListItem(
                        title: area.mainText,
                        onTap: () => _selectSuggestion(area),
                      ),
                    ),
                  ),
                  if (_popularAreas.length > 5 && !_showAllAreas)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 16),
                      child: InkWell(
                        onTap: () => setState(() => _showAllAreas = true),
                        child: Row(
                          mainAxisAlignment: MainAxisAlignment.center,
                          children: [
                            AppText(
                              'See More',
                              color: AppColors.textPrimary,
                              fontSize: 14,
                            ),
                            const SizedBox(width: 6),
                            const Icon(
                              Icons.chevron_right,
                              color: AppColors.primary,
                              size: 18,
                            ),
                          ],
                        ),
                      ),
                    ),
                ],
                const Divider(color: AppColors.lightGreyBorder, height: 24),
              ],
              if (_selectedCityName == null) ...[
              AppText.medium(
                'Cities We Operate In',
                fontSize: 16,
                color: AppColors.grey99,
              ),
              const SizedBox(height: 16),
              if (_isLoadingCities)
                const Center(
                  child: CircularProgressIndicator(color: AppColors.primary),
                )
              else if (_operatingCities.isEmpty)
                AppText(
                  'No operating cities available right now.',
                  color: AppColors.grey99,
                )
              else
                ..._filteredCities.map(
                  (city) => Padding(
                    padding: const EdgeInsets.only(bottom: 20.0),
                    child: LocationListItem(
                      title: _operatingCityTitle(city),
                      onTap: () {
                        unawaited(_loadPopularAreasForCity(city));
                      },
                    ),
                  ),
                ),
              ],
            ] else if (_selectedCityName != null) ...[
              ..._popularAreas
                  .where((area) => area.mainText
                      .toLowerCase()
                      .contains(_searchController.text.trim().toLowerCase()))
                  .map((area) => Padding(
                        padding: const EdgeInsets.only(bottom: 20),
                        child: LocationListItem(
                          title: area.mainText,
                          onTap: () => _selectSuggestion(area),
                        ),
                      )),
              if (!_isLoadingAreas &&
                  !_popularAreas.any((area) => area.mainText
                      .toLowerCase()
                      .contains(_searchController.text.trim().toLowerCase())))
                Padding(
                  padding: const EdgeInsets.only(top: 40),
                  child: Center(
                    child: AppText.medium(
                      'No ACTIV venues found in this area.',
                      color: AppColors.grey99,
                      fontSize: 16,
                    ),
                  ),
                ),
            ] else if (_filteredCities.isEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: 40),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      SizedBox(
                        width: 170,
                        height: 170,
                        child: Stack(
                          alignment: Alignment.center,
                          children: [
                            Container(
                              width: 170,
                              height: 170,
                              decoration: BoxDecoration(
                                shape: BoxShape.circle,
                                border: Border.all(
                                  color: AppColors.primary.withValues(alpha: 0.2),
                                  width: 1,
                                ),
                              ),
                            ),
                            Container(
                              width: 120,
                              height: 120,
                              decoration: BoxDecoration(
                                shape: BoxShape.circle,
                                border: Border.all(
                                  color: AppColors.primary.withValues(alpha: 0.45),
                                  width: 1.2,
                                ),
                              ),
                            ),
                            Container(
                              width: 68,
                              height: 68,
                              decoration: const BoxDecoration(
                                color: AppColors.primary,
                                shape: BoxShape.circle,
                              ),
                              child: const Icon(
                                Icons.location_on,
                                color: AppColors.black,
                                size: 34,
                              ),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(height: 28),
                      AppText.medium(
                        'No ACTIV cities found',
                        color: AppColors.textPrimary,
                        fontSize: 16,
                      ),
                      const SizedBox(height: 8),
                      AppText.bold(
                        'Try another city',
                        color: AppColors.primary,
                        fontSize: 22,
                      ),
                      const SizedBox(height: 8),
                      AppText.small(
                        'We currently operate in the cities listed on this screen.',
                        color: AppColors.grey99,
                        fontSize: 13,
                      ),
                      const SizedBox(height: 28),
                      ElevatedButton(
                        onPressed: () {
                          _searchController.clear();
                          setState(() {});
                        },
                        style: ElevatedButton.styleFrom(
                          backgroundColor: AppColors.surface,
                          foregroundColor: AppColors.primary,
                          padding: const EdgeInsets.symmetric(
                            horizontal: 28,
                            vertical: 14,
                          ),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(28),
                          ),
                        ),
                        child: AppText.bold(
                          'Use another location',
                          color: AppColors.primary,
                          fontSize: 15,
                        ),
                      ),
                      const SizedBox(height: 16),
                    ],
                  ),
                )
              else
                ..._filteredCities.map(
                  (city) => Padding(
                    padding: const EdgeInsets.only(bottom: 20),
                    child: LocationListItem(
                      title: _operatingCityTitle(city),
                      onTap: () => unawaited(_loadPopularAreasForCity(city)),
                    ),
                  ),
                ),
          ],
        ),
      ),
    ));
  }
}
