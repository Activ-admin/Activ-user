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
import 'package:activ_user_app/core/services/customer_location_billing_service.dart';

import '../widgets/current_location_card.dart';
import '../widgets/location_list_item.dart';

class SetLocationScreen extends StatefulWidget {
  const SetLocationScreen({super.key});

  @override
  State<SetLocationScreen> createState() => _SetLocationScreenState();
}

class _SetLocationScreenState extends State<SetLocationScreen> {
  final TextEditingController _searchController = TextEditingController();
  Timer? _debounce;
  int _searchVersion = 0;
  bool _isFetchingLocation = false;
  bool _isSearching = false;
  String? _searchError;
  List<PlaceSuggestion> _suggestions = const [];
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
    unawaited(_loadSavedCityAreas());
  }

  Future<void> _loadSavedCityAreas() async {
    final saved = SharedPrefService.selectedLocation;
    if (!mounted || saved == null) return;
    final cityName = saved.city?.trim() ?? '';
    if (cityName.isNotEmpty) {
      await _loadPopularAreasForCity(cityName);
    }
  }

  Future<void> _loadPopularAreasForCity(String cityName) async {
    setState(() {
      _selectedCityName = cityName;
      _isLoadingAreas = true;
      _showAllAreas = false;
    });
    try {
      final areas = await LocationSearchService.instance.searchPlaces(cityName);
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
    _debounce?.cancel();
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

  void _onSearchChanged(String value) {
    _debounce?.cancel();
    final query = value.trim();
    if (query.length < 2) {
      setState(() {
        _suggestions = const [];
        _isSearching = false;
        _searchError = null;
      });
      return;
    }
    _debounce = Timer(const Duration(milliseconds: 400), () {
      unawaited(_searchPlaces(query));
    });
  }

  Future<void> _searchPlaces(String query) async {
    final version = ++_searchVersion;
    setState(() {
      _isSearching = true;
      _searchError = null;
    });
    try {
      final suggestions = await LocationSearchService.instance.searchPlaces(
        query,
      );
      if (!mounted || version != _searchVersion) return;
      setState(() {
        _suggestions = suggestions;
        _isSearching = false;
      });
    } catch (_) {
      if (!mounted || version != _searchVersion) return;
      setState(() {
        _suggestions = const [];
        _isSearching = false;
        _searchError = 'Unable to search locations';
      });
    }
  }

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

      final location = await CustomerLocationBillingService.instance
          .refreshLocation(requestPermission: true, force: true);
      if (location == null) {
        throw Exception('Unable to resolve your current state');
      }
      await _selectLocation(location);
    } catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(error.toString())));
    } finally {
      if (mounted) setState(() => _isFetchingLocation = false);
    }
  }

  bool get _isTyping => _searchController.text.trim().isNotEmpty;

  String _operatingCityTitle(Map<String, dynamic> city) {
    final name = city['city']?.toString() ?? '';
    final state = city['state']?.toString() ?? '';
    return [if (name.isNotEmpty) name, if (state.isNotEmpty) state].join(', ');
  }

  @override
  Widget build(BuildContext context) {
    return AppBackground(
      child: Scaffold(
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
                  AppText.medium(
                    'Popular areas in ${_selectedCityName!.toLowerCase()}',
                    fontSize: 16,
                    color: AppColors.grey99,
                  ),
                  const SizedBox(height: 16),
                  if (_isLoadingAreas)
                    const Padding(
                      padding: EdgeInsets.symmetric(vertical: 16),
                      child: Center(
                        child: CircularProgressIndicator(
                          color: AppColors.primary,
                        ),
                      ),
                    )
                  else if (_popularAreas.isEmpty)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 16),
                      child: AppText(
                        'No popular areas found.',
                        color: AppColors.grey99,
                      ),
                    )
                  else ...[
                    ...(_showAllAreas ? _popularAreas : _popularAreas.take(5))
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
                  ..._operatingCities.map(
                    (city) => Padding(
                      padding: const EdgeInsets.only(bottom: 20.0),
                      child: LocationListItem(
                        title: _operatingCityTitle(city),
                        onTap: () {
                          final cityName = _operatingCityTitle(city);
                          unawaited(_loadPopularAreasForCity(cityName));
                        },
                      ),
                    ),
                  ),
              ] else ...[
                if (_isSearching)
                  const Padding(
                    padding: EdgeInsets.only(top: 24),
                    child: Center(
                      child: CircularProgressIndicator(
                        color: AppColors.primary,
                      ),
                    ),
                  )
                else if (_searchError != null)
                  Padding(
                    padding: const EdgeInsets.only(top: 24),
                    child: AppText(_searchError!, color: AppColors.grey99),
                  )
                else if (_suggestions.isEmpty)
                  const Padding(
                    padding: EdgeInsets.only(top: 24),
                    child: AppText(
                      'No locations found',
                      color: AppColors.grey99,
                    ),
                  )
                else
                  ..._suggestions.map(
                    (suggestion) => Padding(
                      padding: const EdgeInsets.only(bottom: 20.0),
                      child: ListTile(
                        contentPadding: EdgeInsets.zero,
                        leading: const Icon(
                          Icons.location_on_outlined,
                          color: AppColors.yellowColorLight,
                        ),
                        title: AppText.small(
                          suggestion.mainText,
                          color: AppColors.textPrimary,
                          fontSize: 18,
                        ),
                        subtitle: suggestion.secondaryText.isNotEmpty
                            ? AppText(
                                suggestion.secondaryText,
                                color: AppColors.grey99,
                              )
                            : null,
                        trailing: const Icon(
                          Icons.chevron_right,
                          color: AppColors.white,
                        ),
                        onTap: () => _selectSuggestion(suggestion),
                      ),
                    ),
                  ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}
