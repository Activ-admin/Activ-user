import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:activ_user_app/core/constants/app_colors.dart';
import 'package:activ_user_app/shared/widgets/widgets.dart';
import 'package:activ_user_app/features/slot_booking/presentation/controllers/book_slot_controller.dart';
import 'package:activ_user_app/features/slot_booking/data/models/booking_models.dart';
import 'package:activ_user_app/features/venue/presentation/widgets/filters/date_filter_list.dart';
import 'package:activ_user_app/features/slot_booking/presentation/widgets/booking_activity_selector.dart';
import 'package:activ_user_app/features/slot_booking/presentation/widgets/venue_type_selector.dart';
import 'package:activ_user_app/features/slot_booking/presentation/widgets/slot_period_tabs.dart';
import 'package:activ_user_app/features/slot_booking/presentation/widgets/time_slot_grid.dart';
import 'package:activ_user_app/features/slot_booking/presentation/widgets/court_selection_list.dart';
import 'package:activ_user_app/features/slot_booking/presentation/widgets/booking_user_details_card.dart';
import 'package:activ_user_app/features/slot_booking/presentation/widgets/player_count_selector.dart';
import 'package:activ_user_app/features/review_booking/presentation/screens/review_booking_screen.dart';
import 'package:activ_user_app/features/slot_booking/presentation/widgets/confirm_reschedule_bottom_sheet.dart';
import 'package:activ_user_app/shared/widgets/success_bottom_sheet.dart';
import 'package:activ_user_app/routes/app_routes.dart';
import 'package:activ_user_app/core/network/activ_api_client.dart';
import 'package:activ_user_app/core/utils/india_time.dart';

class BookYourSlotScreen extends ConsumerStatefulWidget {
  final String? initialActivity;
  final String? venueId;
  final bool isRescheduling;
  final String? bookingId;
  final RescheduleSummary? currentReschedule;
  final int? requiredPricePaise;
  const BookYourSlotScreen({
    super.key,
    this.initialActivity,
    this.venueId,
    this.isRescheduling = false,
    this.bookingId,
    this.currentReschedule,
    this.requiredPricePaise,
  });

  @override
  ConsumerState<BookYourSlotScreen> createState() => _BookYourSlotScreenState();
}

class _BookYourSlotScreenState extends ConsumerState<BookYourSlotScreen> {
  String _selectedPeriod = 'Morning';
  String? _selectedVenueType;
  String? _selectedTurfType;
  bool _isContinuing = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      final controller = ref.read(bookSlotControllerProvider.notifier);
      if (widget.venueId != null) {
        await controller.loadAvailability(widget.venueId!, DateTime.now());
        if (!mounted) return;
      }
      if (widget.initialActivity != null) {
        controller.selectActivity(widget.initialActivity!);
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final state = ref.watch(bookSlotControllerProvider);
    final controller = ref.read(bookSlotControllerProvider.notifier);

    final requiredPricePaise = widget.isRescheduling
        ? widget.requiredPricePaise
        : null;
    final availableSlots = controller.getAvailableStartTimes(
      requiredPricePaise: requiredPricePaise,
    );
    final availableCourts = controller.getAvailableCourtsForSelectedTime(
      requiredPricePaise: requiredPricePaise,
    );
    final validSelection = controller.hasValidSelection(
      requiredPricePaise: requiredPricePaise,
    );
    final selectedSlotCount = validSelection ? 1 : 0;
    final selectedResourceCount = validSelection
        ? (widget.isRescheduling
              ? (widget.currentReschedule?.courtCount ?? state.resourceQuantity)
              : state.resourceQuantity)
        : 0;
    final venueTypes = controller.venueTypesForActivity(state.selectedActivity);
    final turfTypes = controller.turfTypesForActivity(state.selectedActivity);
    final selectedVenueType = venueTypes.contains(_selectedVenueType)
        ? _selectedVenueType
        : (venueTypes.isEmpty ? null : venueTypes.first);
    final selectedTurfType = turfTypes.contains(_selectedTurfType)
        ? _selectedTurfType
        : (turfTypes.isEmpty ? null : turfTypes.first);

    // Bottom bar time string
    String bottomTimeString = '';
    if (state.selectedStartTime != null) {
      final start = toIndiaTime(state.selectedStartTime!);
      final end = toIndiaTime(
        state.selectedStartTime!.add(
          Duration(minutes: state.selectedDurationMinutes),
        ),
      );
      bottomTimeString =
          '${DateFormat('h').format(start)} - ${DateFormat('h a').format(end)}';
      final preview = controller.selectedPreviewSubtotalPaise;
      if (!widget.isRescheduling && preview != null) {
        bottomTimeString += ' • Est. ₹${(preview / 100).toStringAsFixed(2)}';
      }
    }

    // Filter slots based on selected period
    int startHour = 4;
    int endHour = 11; // Morning: midnight - 11:59 AM
    if (_selectedPeriod == 'Noon') {
      startHour = 12;
      endHour = 15; // Noon: 12 PM - 3:59 PM
    } else if (_selectedPeriod == 'Evening') {
      startHour = 16;
      endHour = 19; // Evening: 4 PM - 7:59 PM
    } else if (_selectedPeriod == 'Night') {
      startHour = 20;
      endHour = 23; // Night: 8 PM - 11:59 PM
    }

    final List<DateTime> periodSlots = controller.getPartnerSlotTimesForPeriod(
      startHour: startHour,
      endHour: endHour,
      selectedDate: state.selectedDate,
      requiredPricePaise: requiredPricePaise,
    );
    final periodPhrase = switch (_selectedPeriod) {
      'Morning' => 'in the morning',
      'Noon' => 'at noon',
      'Evening' => 'in the evening',
      _ => 'at night',
    };
    final activityLabel = state.selectedActivity?.trim();
    final emptySlotsMessage = activityLabel == null || activityLabel.isEmpty
        ? 'No slots available $periodPhrase.'
        : 'No $activityLabel slots available $periodPhrase.';

    if (state.isLoading) {
      return AppBackground(
        child: const Scaffold(
          backgroundColor: Colors.transparent,
          body: Center(child: CircularProgressIndicator()),
        ),
      );
    }
    if (state.errorMessage != null) {
      return AppBackground(
        child: Scaffold(
          backgroundColor: Colors.transparent,
          appBar: const AppHeader(title: 'Book Your Slot'),
          body: Center(
            child: AppText(
              state.errorMessage!,
              color: Colors.redAccent,
              textAlign: TextAlign.center,
            ),
          ),
        ),
      );
    }
    return AppBackground(
      child: Scaffold(
        backgroundColor: Colors.transparent,
        appBar: AppHeader(
          title: widget.isRescheduling ? 'Select New Slot' : 'Book Your Slot',
        ),
        body: Column(
          children: [
            Expanded(
              child: SingleChildScrollView(
                padding: const EdgeInsets.symmetric(
                  horizontal: 16.0,
                  vertical: 32.0,
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    DateFilterList(
                      selectedDate: state.selectedDate,
                      onDateSelected: controller.selectDate,
                    ),

                    if (widget.isRescheduling) ...[
                      const SizedBox(height: 32),
                      AppText.bold(
                        '${widget.currentReschedule?.courtCount ?? state.resourceQuantity} ${(widget.currentReschedule?.courtCount ?? state.resourceQuantity) == 1 ? 'Court' : 'Courts'} | ${(widget.currentReschedule?.durationMinutes ?? state.selectedDurationMinutes) ~/ 60} Hour Booking',
                        color: AppColors.primary,
                        fontSize: 16,
                      ),
                      const SizedBox(height: 6),
                      AppText.small(
                        'Choose an available time slot for rescheduling.',
                        color: AppColors.grey99,
                        fontSize: 12,
                      ),
                      const SizedBox(height: 16),
                    ] else ...[
                      const SizedBox(height: 40),
                      BookingActivitySelector(
                        activities: controller.activityNames,
                        selectedActivity: state.selectedActivity,
                        onActivitySelected: (activity) {
                          controller.selectActivity(activity);
                          final activityVenueTypes =
                              controller.venueTypesForActivity(activity);
                          final activityTurfTypes =
                              controller.turfTypesForActivity(activity);
                          setState(() {
                            _selectedVenueType = activityVenueTypes.isEmpty
                                ? null
                                : activityVenueTypes.first;
                            _selectedTurfType = activityTurfTypes.isEmpty
                                ? null
                                : activityTurfTypes.first;
                          });
                        },
                      ),

                      const AppDivider(),

                      VenueTypeSelector(
                        venueTypes: venueTypes,
                        selectedVenueType: selectedVenueType,
                        onVenueSelected: (venueType) {
                          setState(() {
                            _selectedVenueType = venueType;
                          });
                          controller.clearSelection();
                        },
                        turfTypes: turfTypes,
                        selectedTurfType: selectedTurfType,
                        onTurfSelected: (turfType) {
                          setState(() {
                            _selectedTurfType = turfType;
                          });
                          controller.clearSelection();
                        },
                      ),

                      const AppDivider(),

                      const SizedBox(height: 16),
                    ],

                    AppText.bold(
                      'Book Slots',
                      color: AppColors.textPrimary,
                      fontSize: 18,
                    ),
                    const SizedBox(height: 12),
                    SlotPeriodTabs(
                      selectedPeriod: _selectedPeriod,
                      onPeriodSelected: (p) {
                        setState(() => _selectedPeriod = p);
                        final selected = controller.selectedStartTime;
                        if (selected != null &&
                            !controller.selectedStartTimeInPeriod(p)) {
                          controller.clearSelection();
                        }
                      },
                    ),

                    const SizedBox(height: 24),
                    TimeSlotGrid(
                      availableSlots: availableSlots,
                      allSlots: periodSlots,
                      selectedSlot: state.selectedStartTime,
                      durationMinutes: state.selectedDurationMinutes,
                      requiredPricePaise: requiredPricePaise,
                      emptyMessage: emptySlotsMessage,
                      onSlotSelected: (slot) {
                        controller.selectStartTime(slot);
                        if (widget.isRescheduling) {
                          final courts = controller
                              .getAvailableCourtsForSelectedTime(
                                requiredPricePaise: requiredPricePaise,
                              );
                          if (courts.isNotEmpty) {
                            controller.selectCourt(courts.first.id);
                          }
                        }
                      },
                    ),

                    if (!widget.isRescheduling) ...[
                      CourtSelectionList(
                        availableCourts: availableCourts,
                        selectedCourtIds: state.selectedCourtIds,
                        onCourtSelected: controller.selectCourt,
                        resourceLabelPlural: controller.resourceLabel,
                      ),
                      const AppDivider(),
                      const BookingUserDetailsCard(),
                      const SizedBox(height: 40),
                      PlayerCountSelector(
                        selectedCount: state.playerCount,
                        onCountSelected: controller.updatePlayerCount,
                        minCount: controller.minPlayerCount,
                        maxCount: controller.maxPlayerCount,
                      ),
                      if (controller.maxResourceQuantity > 1) ...[
                        const SizedBox(height: 24),
                        PlayerCountSelector(
                          selectedCount: state.resourceQuantity,
                          onCountSelected: controller.updateResourceQuantity,
                          minCount: controller.minResourceQuantity,
                          maxCount: controller.maxResourceQuantity,
                          title: 'How many ${controller.resourceLabel}?',
                        ),
                      ],
                      const SizedBox(height: 24),
                    ] else ...[
                      const SizedBox(
                        height: 24,
                      ), // Extra padding at bottom for reschedule
                    ],
                  ],
                ),
              ),
            ),

            // Bottom Summary Bar
            AppBottomActionRow(
              title:
                  '$selectedSlotCount ${selectedSlotCount == 1 ? 'Slot' : 'Slots'} Selected | '
                  '$selectedResourceCount ${selectedResourceCount == 1 ? controller.resourceLabelSingular : controller.resourceLabel} Selected',
              subtitle: bottomTimeString.isNotEmpty ? bottomTimeString : null,
              actionTitle: _isContinuing ? 'Please wait' : 'Continue',
              onActionTap:
                  !_isContinuing &&
                      (widget.isRescheduling
                          ? validSelection
                          : controller.hasValidSelection(
                              requiredPricePaise: requiredPricePaise,
                            ))
                  ? () async {
                      setState(() => _isContinuing = true);
                      try {
                        if (widget.isRescheduling) {
                          // Handle reschedule continuation
                          final selectedTime = state.selectedStartTime;
                          final slotId = controller.selectedSlotId;
                          if (widget.bookingId == null ||
                              selectedTime == null ||
                              slotId == null) {
                            if (context.mounted) {
                              ScaffoldMessenger.of(context).showSnackBar(
                                const SnackBar(
                                  content: Text(
                                    'Booking or slot information is missing.',
                                  ),
                                ),
                              );
                            }
                            return;
                          }
                          final courtName = _currentCourtName(
                            availableCourts,
                            slotId,
                          );
                          final displayStart = toIndiaTime(selectedTime);
                          final displayEnd = toIndiaTime(
                            selectedTime.add(
                              Duration(minutes: state.selectedDurationMinutes),
                            ),
                          );
                          final neu = RescheduleSummary(
                            venue: controller.venueName ?? 'ACTIV Venue',
                            date: formatIndiaDate(
                              selectedTime,
                              'EEEE, dd MMMM yyyy',
                            ),
                            court: courtName,
                            time:
                                '${DateFormat('h:mm a').format(displayStart)} - ${DateFormat('h:mm a').format(displayEnd)}',
                            courtCount:
                                widget.currentReschedule?.courtCount ??
                                state.resourceQuantity,
                          );
                          final confirmed =
                              await showConfirmRescheduleBottomSheet(
                                context,
                                current:
                                    widget.currentReschedule ??
                                    RescheduleSummary(
                                      venue:
                                          controller.venueName ?? 'ACTIV Venue',
                                      date: formatIndiaDate(
                                        selectedTime,
                                        'EEEE, dd MMMM yyyy',
                                      ),
                                      court: courtName,
                                      time: 'Currently booked slot',
                                      courtCount: state.resourceQuantity,
                                    ),
                                neu: neu,
                              );
                          if (confirmed == true) {
                            try {
                              await controller.rescheduleBooking(
                                widget.bookingId!,
                              );
                            } on ActivApiException catch (error) {
                              if (context.mounted) {
                                ScaffoldMessenger.of(context).showSnackBar(
                                  SnackBar(content: Text(error.message)),
                                );
                              }
                              return;
                            }
                            if (context.mounted) {
                              showSuccessBottomSheet(
                                context: context,
                                title: 'Reschedule Successful',
                                subtitle:
                                    'Your ${controller.resourceLabelSingular.toLowerCase()} is reserved. Get ready to\nplay your best game yet.',
                                topPillText: 'Successful',
                                primaryButtonText: 'View Booking Details',
                                onPrimaryButtonTap: () {
                                  Navigator.of(
                                    context,
                                  ).popUntil((route) => route.isFirst);
                                  Navigator.pushNamed(
                                    context,
                                    AppRoutes.bookingDetails,
                                    arguments: {
                                      'status': 'rescheduled',
                                      'bookingId': widget.bookingId,
                                    },
                                  );
                                },
                                secondaryButtonText: 'Back to Home',
                                onSecondaryButtonTap: () {
                                  Navigator.of(
                                    context,
                                  ).popUntil((route) => route.isFirst);
                                },
                              );
                            }
                          }
                        } else {
                          await Navigator.push(
                            context,
                            MaterialPageRoute(
                              builder: (context) => const ReviewBookingScreen(),
                            ),
                          );
                        }
                      } finally {
                        if (mounted) {
                          setState(() => _isContinuing = false);
                        }
                      }
                    }
                  : null,
            ),
          ],
        ),
      ),
    );
  }

  String _currentCourtName(List<CourtModel> courts, String slotId) {
    for (final court in courts) {
      if (court.slotId == slotId) return court.name;
    }
    return 'Court';
  }
}
