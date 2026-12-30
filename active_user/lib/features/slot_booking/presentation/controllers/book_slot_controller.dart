import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter/foundation.dart';
import 'package:activ_user_app/features/slot_booking/data/models/booking_models.dart';
import 'package:activ_user_app/features/slot_booking/presentation/state/book_slot_state.dart';
import 'package:activ_user_app/core/network/activ_api_client.dart';
import 'package:activ_user_app/core/utils/city_label.dart';
import 'package:activ_user_app/core/utils/india_time.dart';

class BookSlotController extends Notifier<BookSlotState> {
  int _loadVersion = 0;
  Future<Map<String, dynamic>>? _attemptInFlight;
  final Map<String, List<String>> _activityVariations = {};
  final Map<String, String> _facilityTypes = {};

  @override
  BookSlotState build() {
    return BookSlotState(selectedDate: nowInIndia());
  }

  String? get venueId => state.venueId;
  String? get venueName => state.venueName;
  String? get venueCity => state.venueCity;
  List<String> get activityNames => state.activityNames;

  List<String> venueTypesForActivity(String? activity) {
    if (activity == null) return const [];
    final activityId = state.activityIds[activity];
    final facilityTypes = state.facilityActivityIds.entries
        .where((entry) => entry.value == activityId)
        .map((entry) => _facilityTypes[entry.key]?.toLowerCase() ?? '')
        .toList();
    if (facilityTypes.any((type) => type.contains('turf'))) {
      return const ['Out-door'];
    }
    final variations = _activityVariations[activity] ?? const [];
    final normalized = variations.map((item) => item.toLowerCase()).toList();
    final options = <String>[];
    if (normalized.any((item) => item.contains('indoor') || item.contains('in-door')) ||
        activity.toLowerCase().contains('gym')) {
      options.add('In-door');
    }
    if (normalized.any((item) => item.contains('outdoor') || item.contains('out-door') || item.contains('turf')) ||
        facilityTypes.any((type) => type.contains('outdoor') || type.contains('out-door'))) {
      options.add('Out-door');
    }
    return options.isEmpty ? const ['In-door', 'Out-door'] : options;
  }

  List<String> turfTypesForActivity(String? activity) {
    if (activity == null) return const [];
    return (_activityVariations[activity] ?? const [])
        .where((item) => item.toLowerCase().contains('turf'))
        .toList();
  }
  DateTime? get selectedDate => state.selectedDate;
  DateTime? get selectedStartTime => state.selectedStartTime;
  Future<Map<String, dynamic>>? get attemptInFlight => _attemptInFlight;
  int get selectedDurationMinutes => state.selectedDurationMinutes;
  List<String> get selectedCourtIds => state.selectedCourtIds;
  int get playerCount => state.playerCount;
  int get resourceQuantity => state.resourceQuantity;

  Map<String, dynamic>? get selectedBookingConfig {
    final slotId = selectedSlotId;
    Map<String, dynamic>? slot;
    for (final item in state.availability) {
      final starts = DateTime.tryParse('${item['startsAt']}');
      final matchesSelectedTime =
          state.selectedStartTime == null ||
          (starts != null &&
              starts.toUtc() == state.selectedStartTime?.toUtc());
      if ((slotId != null && item['slotId']?.toString() == slotId) ||
          (slotId == null &&
              matchesSelectedTime &&
              _matchesActivity(item) &&
              item['bookingConfig'] is Map<String, dynamic> &&
              (starts == null || starts.isAfter(DateTime.now().toUtc())))) {
        slot = item;
        break;
      }
    }
    return slot?['bookingConfig'] is Map<String, dynamic>
        ? slot!['bookingConfig'] as Map<String, dynamic>
        : null;
  }

  Map<String, dynamic>? get _selectedAvailabilityItem {
    final slotId = selectedSlotId;
    if (slotId == null) return null;
    for (final item in state.availability) {
      if (item['slotId']?.toString() == slotId) return item;
    }
    return null;
  }

  int get minPlayerCount => selectedBookingConfig == null
      ? 1
      : _toInt(selectedBookingConfig?['minParticipants'])
            .clamp(1, 1000000)
            .toInt();
  int get maxPlayerCount {
    final config = selectedBookingConfig;
    if (config == null) return minPlayerCount;
    var maximum = _toInt(
      config['maxParticipants'],
    );
    final perResource = _toInt(config['maxParticipantsPerResource']);
    if (maximum <= 0) {
      maximum = perResource > 0
          ? (perResource * state.resourceQuantity).clamp(
              minPlayerCount,
              1000000,
            ).toInt()
          : minPlayerCount;
    }
    maximum = maximum.clamp(minPlayerCount, 1000000).toInt();
    final perResourceLimit = perResource * state.resourceQuantity;
    if (perResourceLimit >= minPlayerCount) {
      maximum = maximum.clamp(minPlayerCount, perResourceLimit).toInt();
    }
    if (config['inventoryType'] == 'PARTICIPANT') {
      final byDuration =
          _selectedAvailabilityItem?['maxBookableQuantityByDuration'];
      final available = byDuration is Map
          ? _toInt(byDuration['${state.selectedDurationMinutes}'])
          : _toInt(_selectedAvailabilityItem?['availableParticipantQuantity']);
      if (available >= minPlayerCount) {
        maximum = maximum.clamp(minPlayerCount, available).toInt();
      }
    }
    return maximum;
  }

  int get minResourceQuantity => selectedBookingConfig == null
      ? 1
      : _toInt(selectedBookingConfig?['minResourceQuantity'])
            .clamp(1, 1000000)
            .toInt();
  int get maxResourceQuantity {
    final config = selectedBookingConfig;
    if (config == null) return 1;
    var maximum = _toInt(
      config['maxResourceQuantity'],
    ).clamp(minResourceQuantity, 1000000).toInt();
    if (config['inventoryType'] == 'RESOURCE') {
      final byDuration =
          _selectedAvailabilityItem?['maxBookableQuantityByDuration'];
      final available = byDuration is Map
          ? _toInt(byDuration['${state.selectedDurationMinutes}'])
          : _toInt(_selectedAvailabilityItem?['availableResourceQuantity']);
      if (available > 0) {
        maximum = maximum.clamp(minResourceQuantity, available).toInt();
      }
    }
    return maximum;
  }

  String get resourceLabel =>
      selectedBookingConfig?['resourceLabelPlural']?.toString() ?? 'Courts';
  String get resourceLabelSingular =>
      selectedBookingConfig?['resourceLabelSingular']?.toString() ?? 'Court';

  int? get selectedPreviewSubtotalPaise {
    final item = _selectedAvailabilityItem;
    final config = selectedBookingConfig;
    final previews = item?['previewSubtotalPaiseByDuration'];
    if (config == null || previews is! Map) return null;
    final minimumPreview = _toInt(previews['${state.selectedDurationMinutes}']);
    if (minimumPreview <= 0) return null;
    if (config['chargeModel'] == 'PER_PERSON') {
      return minimumPreview ~/ minPlayerCount * state.playerCount;
    }
    return minimumPreview ~/ minResourceQuantity * state.resourceQuantity;
  }

  Future<void> loadAvailability(String venueId, DateTime date) async {
    final loadVersion = ++_loadVersion;
    final isNewVenue = state.venueId != venueId;
    debugPrint('BOOK SLOT LOAD VENUE: $venueId');
    debugPrint('BOOK SLOT REQUESTED DATE: ${_dateKey(date)}');
    state = state.copyWith(
      venueId: venueId,
      selectedDate: date,
      isLoading: true,
      availability: isNewVenue ? const [] : null,
      facilities: isNewVenue ? const {} : null,
      facilityActivityIds: isNewVenue ? const {} : null,
      activityIds: isNewVenue ? const {} : null,
      activityNames: isNewVenue ? const [] : null,
      clearVenueName: isNewVenue,
      clearVenueCity: isNewVenue,
      clearSelectedActivity: isNewVenue,
      clearStartTime: true,
      clearCourtIds: true,
      clearError: true,
    );
    try {
      final venueFuture = _loadVenue(venueId);
      // If today's partner schedule has no future entries, look ahead for the
      // nearest date with real bookable availability.
      var target = date;
      var foundFutureSlot = false;
      List<Map<String, dynamic>> parsed = const [];
      for (var attempt = 0; attempt <= 7; attempt++) {
        debugPrint('BOOK SLOT AVAILABILITY DATE: ${_dateKey(target)}');
        final result = await ActivApiClient.instance.getAvailability(
          venueId,
          date: _dateKey(target),
        );
        debugPrint('BOOK SLOT RAW AVAILABILITY: $result');
        parsed = _availabilityRows(result).map(_normalizeSlot).toList();
        debugPrint('BOOK SLOT ITEM COUNT: ${parsed.length}');
        final hasFutureSlot = parsed.any((item) {
          final startsAt = DateTime.tryParse('${item['startsAt']}');
          return startsAt != null && startsAt.isAfter(DateTime.now().toUtc());
        });
        if (hasFutureSlot) {
          foundFutureSlot = true;
          break;
        }
        target = target.add(const Duration(days: 1));
      }
      await venueFuture;
      if (loadVersion != _loadVersion) return;
      final duration = _slotDurationMinutes(parsed);
      final slotActivityNames = _activityNamesForSlots(parsed);
      final effectiveActivityNames = {
        ...state.activityNames,
        ...slotActivityNames,
      }.toList();
      final selectedActivity =
          effectiveActivityNames.contains(state.selectedActivity)
          ? state.selectedActivity
          : effectiveActivityNames.isNotEmpty
          ? effectiveActivityNames.first
          : null;
      debugPrint('BOOK SLOT FACILITIES: ${state.facilities}');
      debugPrint('BOOK SLOT FACILITY ACTIVITIES: ${state.facilityActivityIds}');
      debugPrint('BOOK SLOT ACTIVITIES: $effectiveActivityNames');
      debugPrint('BOOK SLOT SELECTED ACTIVITY: $selectedActivity');
      state = state.copyWith(
        availability: parsed,
        activityNames: effectiveActivityNames,
        selectedActivity: selectedActivity,
        clearSelectedActivity: selectedActivity == null,
        selectedDurationMinutes: duration ?? state.selectedDurationMinutes,
        selectedDate: foundFutureSlot ? target : date,
        isLoading: false,
        clearError: true,
      );
    } on ActivApiException catch (error) {
      debugPrint('BOOK SLOT API ERROR: ${error.message}');
      if (loadVersion != _loadVersion) return;
      state = state.copyWith(isLoading: false, errorMessage: error.message);
    } catch (error, stackTrace) {
      debugPrint('BOOK SLOT ERROR: $error');
      debugPrint('BOOK SLOT STACK: $stackTrace');
      if (loadVersion != _loadVersion) return;
      state = state.copyWith(
        isLoading: false,
        errorMessage: 'Unable to load available slots.',
      );
    }
  }

  static String _dateKey(DateTime date) => indiaDateKey(date);

  static List<Map<String, dynamic>> _availabilityRows(dynamic value) {
    final rows = <Map<String, dynamic>>[];
    void collect(dynamic current, {DateTime? inheritedDate}) {
      if (current is List) {
        for (final item in current) {
          collect(item, inheritedDate: inheritedDate);
        }
        return;
      }
      if (current is! Map) return;
      final map = Map<String, dynamic>.from(current);
      final currentDate = DateTime.tryParse(
            '${map['date'] ?? map['slotDate'] ?? map['bookingDate'] ?? ''}',
          ) ??
          inheritedDate;
      final nestedSlot = map['slot'];
      if (nestedSlot is Map &&
          (nestedSlot['startsAt'] != null ||
              nestedSlot['startAt'] != null ||
              nestedSlot['startTime'] != null)) {
        rows.add({...Map<String, dynamic>.from(nestedSlot), ...map});
        return;
      }
      if (map['startsAt'] != null ||
          map['starts_at'] != null ||
          map['startAt'] != null ||
          map['start_at'] != null ||
          map['startTime'] != null ||
          map['start_time'] != null ||
          map['start'] != null) {
        if (currentDate != null) {
          map['slotDate'] ??= currentDate.toIso8601String();
        }
        rows.add(map);
        return;
      }
      for (final entry in map.entries) {
        final entryDate = DateTime.tryParse(entry.key);
        collect(entry.value, inheritedDate: entryDate ?? currentDate);
      }
    }

    collect(value);
    return rows;
  }

  static DateTime? _availabilityTime(dynamic raw, dynamic rawDate) {
    if (raw == null) return null;
    final direct = DateTime.tryParse(raw.toString().trim());
    if (direct != null) return direct.toUtc();
    final date = DateTime.tryParse(rawDate?.toString() ?? '');
    final text = raw.toString().trim();
    final match = RegExp(
      r'^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$',
      caseSensitive: false,
    ).firstMatch(text);
    if (date == null || match == null) return null;
    var hour = int.parse(match.group(1)!);
    final minute = int.parse(match.group(2)!);
    final second = int.tryParse(match.group(3) ?? '0') ?? 0;
    final meridiem = match.group(4)?.toUpperCase();
    if (meridiem == 'PM' && hour < 12) hour += 12;
    if (meridiem == 'AM' && hour == 12) hour = 0;
    return DateTime.utc(
      date.year,
      date.month,
      date.day,
      hour,
      minute,
      second,
    ).subtract(indiaUtcOffset);
  }

  Future<void> _loadVenue(String venueId) async {
    try {
      final venue = await ActivApiClient.instance.getVenue(venueId);
      debugPrint('BOOK SLOT VENUE RAW: $venue');
      final facilities = <String, String>{};
      final facilityActivityIds = <String, String>{};
      final facilityTypes = <String, String>{};
      for (final raw
          in (venue['facilities'] as List? ?? [])
              .whereType<Map<String, dynamic>>()) {
        final id = raw['id']?.toString();
        final activityId = raw['activityId']?.toString();
        if (id != null && activityId != null) {
          facilities[id] = raw['name']?.toString() ?? 'Court';
          facilityActivityIds[id] = activityId;
          facilityTypes[id] = raw['type']?.toString() ?? '';
        }
      }
      final activityIds = <String, String>{};
      final activityNames = <String>[];
      final activityVariations = <String, List<String>>{};
      for (final raw in (venue['activities'] as List? ?? [])) {
        final activity =
            raw is Map<String, dynamic> &&
                raw['activity'] is Map<String, dynamic>
            ? raw['activity'] as Map<String, dynamic>
            : raw as Map<String, dynamic>;
        final id = activity['id']?.toString();
        final name = activity['name']?.toString();
        if (id != null && name != null) {
          activityIds[name] = id;
          activityNames.add(name);
          final variations = activity['variations'] ?? activity['venueTypes'];
          if (variations is List) {
            activityVariations[name] = variations
                .map((value) => value.toString())
                .toList();
          }
        }
      }
      state = state.copyWith(
        venueName: venue['name']?.toString(),
        venueCity: venueLocationLabel(venue),
        facilities: facilities,
        facilityActivityIds: facilityActivityIds,
        activityIds: activityIds,
        activityNames: activityNames,
      );
      _facilityTypes
        ..clear()
        ..addAll(facilityTypes);
      _activityVariations
        ..clear()
        ..addAll(activityVariations);
      debugPrint('BOOK SLOT VENUE FACILITIES LOADED: $facilities');
      debugPrint('BOOK SLOT VENUE FACILITY ACTIVITY IDS: $facilityActivityIds');
      debugPrint('BOOK SLOT VENUE ACTIVITIES LOADED: $activityNames');
    } on ActivApiException {
      // Venue enrichment is best-effort; availability still renders.
      debugPrint('BOOK SLOT VENUE LOAD FAILED');
    }
  }

  void selectDate(DateTime date) {
    state = state.copyWith(
      selectedDate: date,
      clearStartTime: true,
      clearCourtIds: true,
    );
    final venueId = state.venueId;
    if (venueId != null) loadAvailability(venueId, date);
  }

  void selectActivity(String activity) {
    if (!state.activityNames.contains(activity)) return;
    state = state.copyWith(
      selectedActivity: activity,
      clearStartTime: true,
      clearCourtIds: true,
    );
    final durations = availableDurations;
    if (durations.isNotEmpty &&
        !durations.contains(state.selectedDurationMinutes)) {
      state = state.copyWith(selectedDurationMinutes: durations.first);
    }
  }

  void selectDuration(int minutes) {
    assert(availableDurationsForSelection.contains(minutes));
    state = state.copyWith(selectedDurationMinutes: minutes);
    if (selectedSlotId != null) {
      state = state.copyWith(
        playerCount: state.playerCount
            .clamp(minPlayerCount, maxPlayerCount)
            .toInt(),
        resourceQuantity: state.resourceQuantity.clamp(
          minResourceQuantity,
          maxResourceQuantity,
        ).toInt(),
      );
      if (!hasValidSelection()) clearSelection();
    }
  }

  void selectStartTime(DateTime startTime) {
    state = state.copyWith(
      selectedStartTime: startTime.toUtc(),
      clearCourtIds: true,
    );
    final courts = getAvailableCourtsForSelectedTime();
    if (courts.length == 1) {
      selectCourt(courts.first.id);
    }
  }

  String? get selectedSlotId {
    return state.selectedCourtIds.isNotEmpty
        ? state.selectedCourtIds.first
        : null;
  }

  void selectCourt(String courtId) {
    state = state.copyWith(selectedCourtIds: [courtId]);
    state = state.copyWith(
      playerCount: state.playerCount
          .clamp(minPlayerCount, maxPlayerCount)
          .toInt(),
      resourceQuantity: state.resourceQuantity.clamp(
        minResourceQuantity,
        maxResourceQuantity,
      ).toInt(),
    );
  }

  void clearSelection() {
    state = state.copyWith(clearStartTime: true, clearCourtIds: true);
  }

  bool hasValidSelection({int? requiredPricePaise}) {
    final selected = state.selectedStartTime;
    final slotId = selectedSlotId;
    if (selected == null || slotId == null) return false;
    final courts = getAvailableCourtsForSelectedTime(
      requiredPricePaise: requiredPricePaise,
    );
    for (final court in courts) {
      if (court.id == slotId &&
          court.availableQuantity >= state.resourceQuantity) {
        return true;
      }
    }
    return false;
  }

  bool selectedStartTimeInPeriod(String period) {
    final selected = state.selectedStartTime;
    if (selected == null) return false;
    final hour = toIndiaTime(selected).hour;
    switch (period) {
      case 'Noon':
        return hour >= 12 && hour <= 15;
      case 'Evening':
        return hour >= 16 && hour <= 19;
      case 'Night':
        return hour >= 20 && hour <= 23;
      default:
        return hour >= 0 && hour <= 11;
    }
  }

  void updatePlayerCount(int count) {
    if (count >= minPlayerCount && count <= maxPlayerCount) {
      state = state.copyWith(playerCount: count);
    }
  }

  void updateResourceQuantity(int count) {
    if (count >= minResourceQuantity && count <= maxResourceQuantity) {
      state = state.copyWith(resourceQuantity: count);
      if (state.playerCount > maxPlayerCount) {
        state = state.copyWith(playerCount: maxPlayerCount);
      }
    }
  }

  Future<Map<String, dynamic>> createBookingAttempt() async {
    final pending = _attemptInFlight;
    if (pending != null) return pending;
    final slotId = selectedSlotId;
    if (slotId == null) throw StateError('No slot selected');
    // The backend is the final authority. This client-side check prevents a
    // missing billing state from reaching a GST-enabled quote flow.
    final profile = await ActivApiClient.instance.getProfile();
    final preferences = profile['preferences'];
    final billingState = preferences is Map
        ? preferences['billingStateCode']?.toString()
        : null;
    if (!RegExp(
      r'^(0[1-9]|[12][0-9]|3[0-8]|97|99)$',
    ).hasMatch(billingState ?? '')) {
      throw const ActivApiException(
        'Select your billing state in Edit Profile before checkout.',
        422,
      );
    }
    final selected = state.availability.firstWhere(
      (item) => item['slotId']?.toString() == slotId,
    );
    final config = selected['bookingConfig'];
    final serviceId = selected['serviceId']?.toString();
    final request = config is Map<String, dynamic> && serviceId != null
        ? ActivApiClient.instance.createDynamicBookingAttempt(
            serviceId: serviceId,
            startSlotId: slotId,
            durationMinutes: state.selectedDurationMinutes,
            participantCount: state.playerCount,
            resourceQuantity: state.resourceQuantity,
            configVersion: _toInt(config['version']),
          )
        : ActivApiClient.instance.createBookingAttempt(slotId, 1);
    _attemptInFlight = request;
    try {
      return await request;
    } finally {
      if (identical(_attemptInFlight, request)) _attemptInFlight = null;
    }
  }

  Future<Map<String, dynamic>> rescheduleBooking(String bookingId) {
    final slotId = selectedSlotId;
    if (slotId == null) throw StateError('No slot selected');
    final selected = state.availability.firstWhere(
      (item) => item['slotId']?.toString() == slotId,
    );
    final config = selected['bookingConfig'];
    final serviceId = selected['serviceId']?.toString();
    if (config is Map<String, dynamic> && serviceId != null) {
      return ActivApiClient.instance.rescheduleDynamicBooking(
        bookingId: bookingId,
        serviceId: serviceId,
        startSlotId: slotId,
        configVersion: _toInt(config['version']),
      );
    }
    return ActivApiClient.instance.rescheduleBooking(bookingId, slotId);
  }

  List<DateTime> getAvailableStartTimes({int? requiredPricePaise}) {
    final times = <DateTime>{};
    for (final item in state.availability) {
      final rawStarts = DateTime.tryParse('${item['startsAt']}');
      final starts = rawStarts?.toUtc();
      if (starts != null &&
          _isBookable(item) &&
          _matchesActivity(item) &&
          _matchesDuration(item) &&
          _matchesPrice(item, requiredPricePaise)) {
        times.add(starts);
      }
    }
    final list = times.toList()..sort();
    return list;
  }

  List<DateTime> getSlotTimesForPeriod({
    required int startHour,
    required int endHour,
    DateTime? selectedDate,
    int? requiredPricePaise,
  }) {
    final times = <DateTime>{};
    final nowUtc = DateTime.now().toUtc();
    for (final item in state.availability) {
      final startsUtc = DateTime.tryParse('${item['startsAt']}');
      if (startsUtc == null) continue;
      final starts = toIndiaTime(startsUtc);
      if (selectedDate != null) {
        final istSelected = toIndiaTime(selectedDate);
        if (starts.year != istSelected.year ||
            starts.month != istSelected.month ||
            starts.day != istSelected.day) {
          continue;
        }
      }
      if (!startsUtc.toUtc().isAfter(nowUtc)) continue;
      if (!_isBookable(item)) continue;
      if (!_matchesActivity(item)) continue;
      if (!_matchesDuration(item)) continue;
      if (!_matchesPrice(item, requiredPricePaise)) continue;
      final hour = starts.hour;
      if (hour >= startHour && hour <= endHour) times.add(startsUtc.toUtc());
    }
    final list = times.toList()..sort();
    return list;
  }

  /// Returns partner-configured starts for display, including sold-out starts.
  /// [getAvailableStartTimes] remains the source for selectable slots.
  List<DateTime> getPartnerSlotTimesForPeriod({
    required int startHour,
    required int endHour,
    DateTime? selectedDate,
    int? requiredPricePaise,
  }) {
    final times = <DateTime>{};
    final nowUtc = DateTime.now().toUtc();
    for (final item in state.availability) {
      final startsUtc = DateTime.tryParse('${item['startsAt']}');
      if (startsUtc == null || !startsUtc.toUtc().isAfter(nowUtc)) continue;
      final starts = toIndiaTime(startsUtc);
      if (selectedDate != null) {
        final selected = toIndiaTime(selectedDate);
        if (starts.year != selected.year ||
            starts.month != selected.month ||
            starts.day != selected.day) {
          continue;
        }
      }
      if (!_matchesActivity(item) || !_matchesPrice(item, requiredPricePaise)) {
        continue;
      }
      if (starts.hour >= startHour && starts.hour <= endHour) {
        times.add(startsUtc.toUtc());
      }
    }

    return times.toList()..sort();
  }

  bool isSlotAlreadyBooked(DateTime slotStart, {int? requiredPricePaise}) {
    for (final item in state.availability) {
      final starts = DateTime.tryParse('${item['startsAt']}')?.toUtc();
      if (starts != slotStart.toUtc() ||
          !_matchesActivity(item) ||
          !_matchesDuration(item) ||
          !_matchesPrice(item, requiredPricePaise)) {
        continue;
      }
      final status = item['status']?.toString().toUpperCase().replaceAll('-', '_');
      if (status == 'BOOKED' ||
          status == 'ALREADY_BOOKED' ||
          status == 'FULLY_BOOKED' ||
          status == 'SOLD_OUT') {
        return true;
      }
    }
    return false;
  }

  List<CourtModel> getAvailableCourtsForSelectedTime({
    int? requiredPricePaise,
  }) {
    final selectedStartTime = state.selectedStartTime;
    if (selectedStartTime == null) return [];
    final courts = <CourtModel>[];
    for (final item in state.availability) {
      final rawStarts = DateTime.tryParse('${item['startsAt']}');
      final starts = rawStarts?.toUtc();
      if (starts == null ||
          starts != selectedStartTime.toUtc() ||
          !_isBookable(item)) {
        continue;
      }
      if (!_matchesDuration(item)) continue;
      if (!_matchesActivity(item)) continue;
      if (!_matchesPrice(item, requiredPricePaise)) continue;
      courts.add(_toCourtModel(item));
    }
    return courts;
  }

  int getAvailableCourtsCountForSlot(
    DateTime slotStart, {
    int? requiredPricePaise,
  }) {
    int count = 0;
    for (final item in state.availability) {
      final rawStarts = DateTime.tryParse('${item['startsAt']}');
      final starts = rawStarts?.toUtc();
      if (starts == null || starts != slotStart.toUtc() || !_isBookable(item)) {
        continue;
      }
      if (!_matchesDuration(item)) continue;
      if (!_matchesActivity(item)) continue;
      if (!_matchesPrice(item, requiredPricePaise)) continue;
      count += _toInt(item['availableQuantity']);
    }
    return count;
  }

  int getDurationForSlot(DateTime slotStart) {
    for (final item in state.availability) {
      final starts = DateTime.tryParse('${item['startsAt']}')?.toUtc();
      if (starts == null || starts != slotStart.toUtc()) continue;
      final ends = DateTime.tryParse('${item['endsAt']}')?.toUtc();
      if (ends != null) return ends.difference(starts).inMinutes;
    }
    return state.selectedDurationMinutes;
  }

  List<int> get availableDurations {
    final durations = <int>{};
    for (final item in state.availability) {
      if (!_isBookable(item)) continue;
      if (!_matchesActivity(item)) continue;
      final configured = item['validDurationMinutes'];
      if (configured is List) {
        durations.addAll(configured.map(_toInt).where((value) => value > 0));
        continue;
      }
      final starts = DateTime.tryParse('${item['startsAt']}');
      final ends = DateTime.tryParse('${item['endsAt']}');
      if (starts != null && ends != null) {
        durations.add(ends.difference(starts).inMinutes);
      }
    }
    return durations.toList()..sort();
  }

  List<int> get availableDurationsForSelection {
    final selected = state.selectedStartTime;
    if (selected == null) return availableDurations;

    final durations = <int>{};
    for (final item in state.availability) {
      final starts = DateTime.tryParse('${item['startsAt']}');
      if (starts == null ||
          starts.toUtc() != selected.toUtc() ||
          !_isBookable(item) ||
          !_matchesActivity(item)) {
        continue;
      }
      if (selectedSlotId != null &&
          item['slotId']?.toString() != selectedSlotId) {
        continue;
      }
      final configured = item['validDurationMinutes'];
      if (configured is List) {
        durations.addAll(configured.map(_toInt).where((value) => value > 0));
      }
    }
    return durations.isEmpty
        ? availableDurations
        : (durations.toList()..sort());
  }

  bool _matchesActivity(Map<String, dynamic> slot) {
    final selectedActivity = state.selectedActivity;
    if (selectedActivity == null) return true;
    final activityId = state.activityIds[selectedActivity];
    if (activityId == null) return true;
    final directId = slot['activityId']?.toString();
    if (directId != null && directId.isNotEmpty) return directId == activityId;
    final facilityId = slot['facilityId']?.toString() ??
        (slot['facility'] is Map
            ? (slot['facility'] as Map)['id']?.toString()
            : null);
    final facilityActivityId = state.facilityActivityIds[facilityId];
    if (facilityActivityId == null) return true;
    return facilityActivityId == activityId;
  }

  List<String> _activityNamesForSlots(List<Map<String, dynamic>> slots) {
    final activityIdsWithSlots = <String>{};
    for (final slot in slots) {
      if (!_isFutureAvailableSlot(slot)) continue;
      final facilityId = slot['facilityId']?.toString();
      final activityId = state.facilityActivityIds[facilityId];
      if (activityId != null) activityIdsWithSlots.add(activityId);
    }
    if (activityIdsWithSlots.isEmpty) return const [];
    return state.activityIds.entries
        .where((entry) => activityIdsWithSlots.contains(entry.value))
        .map((entry) => entry.key)
        .toList();
  }

  bool _matchesDuration(Map<String, dynamic> slot) {
    final configured = slot['validDurationMinutes'];
    if (configured is List) {
      return configured.map(_toInt).contains(state.selectedDurationMinutes);
    }
    final starts = DateTime.tryParse('${slot['startsAt']}');
    final ends = DateTime.tryParse('${slot['endsAt']}');
    if (starts == null || ends == null) return true;
    return ends.difference(starts).inMinutes == state.selectedDurationMinutes;
  }

  bool _isBookable(Map<String, dynamic> slot) {
    return _isFutureAvailableSlot(slot);
  }

  bool _matchesPrice(Map<String, dynamic> slot, int? requiredPricePaise) {
    if (requiredPricePaise == null) return true;
    return _toInt(slot['pricePaise']) == requiredPricePaise;
  }

  CourtModel _toCourtModel(Map<String, dynamic> slot) {
    final slotId = slot['slotId']?.toString() ?? '';
    final facilityId = slot['facilityId']?.toString() ?? '';
    final starts =
        DateTime.tryParse('${slot['startsAt']}')?.toUtc() ??
        DateTime.now().toUtc();
    final ends = DateTime.tryParse('${slot['endsAt']}')?.toUtc() ?? starts;
    return CourtModel(
      id: slotId,
      name: state.facilities[facilityId] ?? 'Court',
      price: _toRupees(slot['pricePaise']),
      features: const [],
      activity: state.selectedActivity ?? '',
      venueType: '',
      turfType: '',
      slotId: slotId,
      availableQuantity: _toInt(slot['availableQuantity']),
      startsAt: starts,
      endsAt: ends,
    );
  }

  static int? _slotDurationMinutes(List<Map<String, dynamic>> slots) {
    final configured =
        slots
            .expand(
              (item) => item['validDurationMinutes'] is List
                  ? (item['validDurationMinutes'] as List).map(_toInt)
                  : const <int>[],
            )
            .where((value) => value > 0)
            .toList()
          ..sort();
    if (configured.isNotEmpty) return configured.first;
    for (final item in slots) {
      final starts = DateTime.tryParse('${item['startsAt']}');
      final ends = DateTime.tryParse('${item['endsAt']}');
      if (starts != null && ends != null) {
        return ends.difference(starts).inMinutes;
      }
    }
    return null;
  }

  static Map<String, dynamic> _normalizeSlot(Map<String, dynamic> slot) {
    final normalized = Map<String, dynamic>.from(slot);
    final facility = normalized['facility'] is Map
        ? Map<String, dynamic>.from(normalized['facility'] as Map)
        : const <String, dynamic>{};
    final activity = normalized['activity'] is Map
        ? Map<String, dynamic>.from(normalized['activity'] as Map)
        : const <String, dynamic>{};
    final nestedConfig = normalized['bookingConfig'] ??
        normalized['bookingConfiguration'] ??
        normalized['slotConfig'] ??
        normalized['pricingConfig'] ??
        normalized['bookingSettings'] ??
        normalized['config'] ??
        facility['bookingConfig'] ??
        facility['bookingConfiguration'] ??
        facility['slotConfig'] ??
        facility['pricingConfig'] ??
        (normalized['service'] is Map
            ? (normalized['service'] as Map)['bookingConfig']
            : null);
    final date = normalized['date'] ??
        normalized['slotDate'] ??
        normalized['bookingDate'];
    final starts = _availabilityTime(
      normalized['startsAt'] ??
          normalized['starts_at'] ??
          normalized['startAt'] ??
          normalized['start_at'] ??
          normalized['startTime'] ??
          normalized['start_time'] ??
          normalized['start'],
      date,
    );
    var ends = _availabilityTime(
      normalized['endsAt'] ??
          normalized['ends_at'] ??
          normalized['endAt'] ??
          normalized['end_at'] ??
          normalized['endTime'] ??
          normalized['end_time'] ??
          normalized['end'],
      date,
    );
    final duration = _toInt(
      normalized['durationMinutes'] ?? normalized['duration'],
    );
    if (ends == null && starts != null && duration > 0) {
      ends = starts.add(Duration(minutes: duration));
    }
    final available = normalized['availableQuantity'] ??
        normalized['available_quantity'] ??
        normalized['availableResourceQuantity'] ??
        normalized['available_resource_quantity'] ??
        normalized['availableParticipantQuantity'] ??
        normalized['available_participant_quantity'] ??
        normalized['availableCourts'] ??
        (normalized['available'] is bool ? null : normalized['available']) ??
        normalized['remainingQuantity'] ??
        normalized['remainingCapacity'] ??
        normalized['capacityRemaining'];
    final capacity = _toInt(normalized['capacity']);
    final booked = _toInt(
      normalized['bookedQuantity'] ?? normalized['bookedCount'],
    );
    final status = normalized['status']?.toString().toUpperCase();
    final availableFlag = normalized['isAvailable'] == true ||
        normalized['available'] == true ||
        status == 'AVAILABLE';

    normalized['slotId'] ??= normalized['slot_id'] ??
        normalized['id'] ??
        normalized['availabilityId'];
    if (starts != null) normalized['startsAt'] = starts.toIso8601String();
    if (ends != null) normalized['endsAt'] = ends.toIso8601String();
    normalized['facilityId'] ??= normalized['facility_id'] ??
        facility['id'] ??
        normalized['resourceId'];
    normalized['activityId'] ??= normalized['activity_id'] ??
        activity['id'] ??
        facility['activityId'];
    normalized['availableQuantity'] = available != null
        ? _toInt(available)
        : capacity > 0
        ? (capacity - booked).clamp(0, capacity).toInt()
        : availableFlag
        ? 1
        : 0;
    if (nestedConfig is Map) {
      normalized['bookingConfig'] = Map<String, dynamic>.from(nestedConfig);
    }
    if (normalized['pricePaise'] == null && normalized['price'] != null) {
      final price = num.tryParse('${normalized['price']}');
      if (price != null) normalized['pricePaise'] = (price * 100).round();
    }
    final existingConfig = normalized['bookingConfig'];
    final config = existingConfig is Map
        ? Map<String, dynamic>.from(existingConfig)
        : <String, dynamic>{};
    final participantConfig = normalized['participantConfig'] is Map
        ? Map<String, dynamic>.from(normalized['participantConfig'] as Map)
        : const <String, dynamic>{};
    config['minParticipants'] ??= config['minPlayers'] ??
        normalized['minParticipants'] ??
        participantConfig['minParticipants'] ??
        1;
    config['maxParticipants'] ??= config['maxPlayers'] ??
        config['playerLimit'] ??
        config['maxUsersPerSlot'] ??
        config['maxUsersAllowedPerSlot'] ??
        config['maxUsers'] ??
        normalized['maxParticipants'] ??
        normalized['maxPlayers'] ??
        normalized['playerLimit'] ??
        normalized['maxUsersPerSlot'] ??
        normalized['maxUsersAllowedPerSlot'] ??
        normalized['maxUsers'] ??
        normalized['playerCapacity'] ??
        participantConfig['maxParticipants'] ??
        participantConfig['maxPlayers'] ??
        participantConfig['maxUsersPerSlot'] ??
        participantConfig['maxUsers'] ??
        normalized['capacity'] ??
        facility['maxParticipants'] ??
        facility['maxPlayers'] ??
        facility['maxUsersPerSlot'] ??
        facility['maxUsersAllowedPerSlot'] ??
        facility['maxUsers'] ??
        facility['capacity'];
    config['maxParticipantsPerResource'] ??=
        normalized['maxParticipantsPerResource'] ??
        normalized['maxPlayersPerCourt'] ??
        normalized['maxPlayersPerResource'] ??
        config['maxPlayersPerResource'] ??
        participantConfig['maxParticipantsPerResource'];
    config['inventoryType'] ??=
        normalized['inventoryType'] ?? 'PARTICIPANT';
    if (config['maxParticipants'] != null ||
        config['maxParticipantsPerResource'] != null) {
      normalized['bookingConfig'] = config;
    }
    return normalized;
  }

  static bool _isFutureAvailableSlot(Map<String, dynamic> slot) {
    final availableQuantity = _toInt(slot['availableQuantity']);
    if (availableQuantity <= 0) return false;
    final startsAt = DateTime.tryParse('${slot['startsAt']}');
    if (startsAt == null) return true;
    return startsAt.isAfter(DateTime.now().toUtc());
  }

  static int _toInt(dynamic value) {
    if (value is num) return value.toInt();
    return int.tryParse('$value') ?? 0;
  }

  static double _toRupees(dynamic paise) {
    final value = paise is num ? paise : double.tryParse('$paise') ?? 0;
    return value / 100;
  }
}

final bookSlotControllerProvider =
    NotifierProvider<BookSlotController, BookSlotState>(BookSlotController.new);
