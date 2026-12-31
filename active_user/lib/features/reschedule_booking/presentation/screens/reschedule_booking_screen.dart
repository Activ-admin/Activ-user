import 'package:activ_user_app/core/widgets/common/sub_section_header.dart';
import 'package:flutter/material.dart';
import 'package:activ_user_app/core/constants/app_colors.dart';
import 'package:activ_user_app/core/constants/app_assets.dart';
import 'package:activ_user_app/shared/widgets/app_header.dart';
import 'package:activ_user_app/shared/widgets/app_text.dart';
import 'package:activ_user_app/shared/widgets/buttons/app_button.dart';
import 'package:activ_user_app/shared/widgets/app_svg.dart';
import 'package:activ_user_app/shared/widgets/app_divider.dart';
import 'package:activ_user_app/shared/widgets/venue_summary_card.dart';
import 'package:activ_user_app/shared/widgets/app_card.dart';
import 'package:activ_user_app/features/venue_details/presentation/widgets/venue_expandable_section.dart';
import 'package:activ_user_app/features/venue_details/presentation/widgets/venue_rules_section.dart';
import 'package:activ_user_app/shared/widgets/inputs/app_selection_bottom_sheet.dart';
import 'package:activ_user_app/features/slot_booking/presentation/screens/book_your_slot_screen.dart';
import 'package:activ_user_app/features/slot_booking/presentation/widgets/confirm_reschedule_bottom_sheet.dart';
import 'package:activ_user_app/routes/app_routes.dart';
import 'package:activ_user_app/core/network/activ_api_client.dart';
import 'package:intl/intl.dart';
import 'package:activ_user_app/core/utils/india_time.dart';
import 'package:activ_user_app/features/reschedule_booking/presentation/models/cancellation_policy_ui.dart';

import 'package:activ_user_app/shared/widgets/app_background.dart';

class RescheduleBookingScreen extends StatefulWidget {
  final bool isCancelMode;
  final String? bookingId;
  const RescheduleBookingScreen({
    super.key,
    this.isCancelMode = false,
    this.bookingId,
  });

  @override
  State<RescheduleBookingScreen> createState() =>
      _RescheduleBookingScreenState();
}

class _RescheduleBookingScreenState extends State<RescheduleBookingScreen> {
  String? _selectedReason;
  bool _isConfirmed = false;
  bool _isLoading = true;
  bool _isSubmitting = false;
  bool _acceptChangedOutcome = false;
  String? _error;
  Map<String, dynamic>? _booking;
  Map<String, dynamic>? _cancellationPreview;
  List<String>? _policyRules;
  bool _policyLoading = true;

  final List<String> _reasons = [
    'Personal Reason',
    'Weather Conditions',
    'Health Issues',
    'Others',
  ];

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _loadBooking();
      _loadPolicy();
    });
  }

  Future<void> _loadPolicy() async {
    if (widget.isCancelMode) return;
    const type = 'booking-policy';
    try {
      final policy = await ActivApiClient.instance.getPolicy(type);
      final body = policy['body']?.toString() ?? '';
      final rules = body
          .split(RegExp(r'(?<=[.!?])\s+'))
          .map((sentence) => sentence.trim())
          .where((sentence) => sentence.isNotEmpty)
          .toList();
      if (!mounted) return;
      setState(() {
        _policyRules = rules.isEmpty ? null : rules;
        _policyLoading = false;
      });
    } catch (_) {
      if (mounted) {
        setState(() {
          _policyRules = null;
          _policyLoading = false;
        });
      }
    }
  }

  Future<void> _loadBooking() async {
    final bookingId = widget.bookingId;
    if (bookingId == null) {
      setState(() {
        _isLoading = false;
        _error = 'Booking ID is missing.';
      });
      return;
    }
    setState(() {
      _isLoading = true;
      _error = null;
    });
    try {
      final booking = await ActivApiClient.instance.getBooking(bookingId);
      if (!mounted) return;
      Map<String, dynamic>? preview;
      if (widget.isCancelMode) {
        preview = await ActivApiClient.instance.getCancellationPreview(
          bookingId,
        );
      }
      if (!mounted) return;
      setState(() {
        _booking = booking;
        _cancellationPreview = preview;
        if (widget.isCancelMode) {
          _policyRules = CancellationPolicyUi.rules(
            preview: preview,
            bookingStartsAt: DateTime.tryParse(
              '${booking['startsAt'] ?? ''}',
            ),
          );
          _policyLoading = false;
        }
      });
    } on ActivApiException catch (error) {
      if (mounted) {
        setState(() {
          _error = error.message;
          if (widget.isCancelMode) {
            _policyRules = null;
            _policyLoading = false;
          }
        });
      }
    } finally {
      if (mounted) setState(() => _isLoading = false);
    }
  }

  Map<String, dynamic> get _slot =>
      (_booking?['slot'] as Map<String, dynamic>?) ?? {};
  Map<String, dynamic> get _facility =>
      (_slot['facility'] as Map<String, dynamic>?) ?? {};
  Map<String, dynamic> get _venue =>
      (_facility['venue'] as Map<String, dynamic>?) ?? {};

  String _formatTime(String? iso) {
    final time = DateTime.tryParse(iso ?? '');
    return time == null ? '' : DateFormat('h:mm a').format(toIndiaTime(time));
  }

  int? _toInt(dynamic value) {
    if (value is num) return value.toInt();
    return int.tryParse('$value');
  }

  int get _bookingResourceCount {
    final attempt = _booking?['attempt'];
    final value = _booking?['resourceQuantity'] ??
        _booking?['quantity'] ??
        (attempt is Map ? attempt['quantity'] : null);
    return (_toInt(value) ?? 1).clamp(1, 20).toInt();
  }

  Future<void> _handleContinue() async {
    if (widget.isCancelMode) {
      await _submitCancellation();
    } else {
      final venueId = _venue['id']?.toString();
      final facilityName = _facility['name']?.toString() ?? 'Activity';
      final start = DateTime.tryParse(_booking?['startsAt']?.toString() ?? '');
      final end = DateTime.tryParse(_slot['endsAt']?.toString() ?? '');
      final current = RescheduleSummary(
        venue: _venue['name']?.toString() ?? 'ACTIV Venue',
        date: start == null
            ? ''
            : DateFormat('EEEE, dd MMMM yyyy').format(toIndiaTime(start)),
        court: facilityName,
        time: start == null
            ? ''
            : '${DateFormat('h:mm a').format(toIndiaTime(start))} - '
                  '${end == null ? '' : DateFormat('h:mm a').format(toIndiaTime(end))}',
        courtCount: _bookingResourceCount,
        durationMinutes: start != null && end != null
            ? end.difference(start).inMinutes
            : 60,
      );
      Navigator.push(
        context,
        MaterialPageRoute(
          builder: (context) => BookYourSlotScreen(
            isRescheduling: true,
            bookingId: widget.bookingId,
            venueId: venueId,
            currentReschedule: current,
            requiredPricePaise:
                _toInt(_slot['pricePaise']) ?? _toInt(_booking?['totalPaise']),
          ),
        ),
      );
    }
  }

  Future<void> _submitCancellation() async {
    final bookingId = widget.bookingId;
    if (bookingId == null || _isSubmitting) return;
    setState(() => _isSubmitting = true);
    try {
      final result = await ActivApiClient.instance.cancelBooking(
        bookingId,
        reason: _selectedReason,
        previewRefundEligible: _cancellationPreview?['refundEligible'] == true,
        acceptChangedOutcome: _acceptChangedOutcome,
      );
      if (!mounted) return;
      Navigator.pushNamed(
        context,
        AppRoutes.cancellationSummary,
        arguments: {
          'bookingId': bookingId,
          'result': result,
          'paidAmount': _booking?['totalPaise'],
          'startsAt': _booking?['startsAt'],
        },
      );
    } on ActivApiException catch (error) {
      if (mounted) {
        if (error.message.toLowerCase().contains('outcome changed')) {
          final accepted = await showDialog<bool>(
            context: context,
            builder: (dialogContext) => AlertDialog(
              title: const Text('Refund outcome changed'),
              content: Text(
                CancellationPolicyUi.lateCancellationMessage(
                  preview: _cancellationPreview ?? const {},
                  bookingStartsAt: DateTime.tryParse(
                    '${_booking?['startsAt'] ?? ''}',
                  ),
                ),
              ),
              actions: [
                TextButton(
                  onPressed: () => Navigator.pop(dialogContext, false),
                  child: const Text('Keep booking'),
                ),
                TextButton(
                  onPressed: () => Navigator.pop(dialogContext, true),
                  child: const Text('Cancel without refund'),
                ),
              ],
            ),
          );
          if (accepted == true && mounted) {
            setState(() {
              _acceptChangedOutcome = true;
              _isSubmitting = false;
            });
            await _submitCancellation();
            return;
          }
        }
        if (!mounted) return;
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text(error.message)));
      }
    } finally {
      if (mounted) setState(() => _isSubmitting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_isLoading) {
      return AppBackground(
        child: Scaffold(
          backgroundColor: Colors.transparent,
          appBar: AppHeader(
            title: widget.isCancelMode
                ? 'Cancel My Booking'
                : 'Reschedule Booking',
          ),
          body: const Center(child: CircularProgressIndicator()),
        ),
      );
    }

    final booking = _booking;
    final venueName = _venue['name']?.toString() ?? 'ACTIV Venue';
    final facilityName = _facility['name']?.toString() ?? 'Activity';
    final venueAddress = [
      (_venue['address'] ?? _venue['addressLine1'])?.toString(),
      (_venue['locality'] ?? _venue['neighborhood'])?.toString(),
      _venue['city']?.toString(),
    ].where((value) => value != null && value.trim().isNotEmpty).join(', ');
    final location = venueAddress.isNotEmpty
        ? venueAddress
        : (_venue['cityCode']?.toString() ?? '');
    final activityType = _slot['venueType']?.toString() ??
        _booking?['venueType']?.toString() ??
        'Activity';
    final activityVariation = _slot['configurationName']?.toString() ??
        _slot['courtType']?.toString() ??
        facilityName;
    final slotTime =
        '${_formatTime(booking?['startsAt']?.toString())} - ${_formatTime(_slot['endsAt']?.toString())}';

    return AppBackground(
      child: Scaffold(
        backgroundColor: Colors.transparent,
        appBar: AppHeader(
          title: widget.isCancelMode
              ? 'Cancel My Booking'
              : 'Reschedule Booking',
        ),
        body: SafeArea(
          child: booking == null
              ? Padding(
                  padding: const EdgeInsets.all(24),
                  child: Center(
                    child: AppText.small(
                      _error ?? 'Booking details are unavailable.',
                      color: AppColors.grey99,
                      fontSize: 16,
                      textAlign: TextAlign.center,
                    ),
                  ),
                )
              : SingleChildScrollView(
                  padding: const EdgeInsets.all(16.0),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      VenueSummaryCard(
                        name: venueName,
                        sport: facilityName,
                        location: location,
                        showSport: false,
                      ),
                      const SizedBox(height: 32),
                      _buildBookingSummaryCard(
                        activityType,
                        facilityName,
                        activityVariation,
                        slotTime,
                        _bookingResourceCount,
                      ),
                      const SizedBox(height: 40),
                      _buildReschedulingPolicy(),
                      if (widget.isCancelMode &&
                          _cancellationPreview != null) ...[
                        const SizedBox(height: 24),
                        _buildCancellationPreview(_cancellationPreview!),
                      ],
                      const SizedBox(height: 40),
                      SubSectionHeader(
                        title: widget.isCancelMode
                            ? 'Reason of Cancellation'
                            : 'Reason of Rescheduling',
                      ),
                      const SizedBox(height: 16),
                      _buildReasonDropdown(),
                      const SizedBox(height: 40),
                      _buildConfirmationCheckbox(),
                      const SizedBox(height: 40),
                      AppButton(
                        title: widget.isCancelMode
                            ? 'Continue'
                            : 'Select New Slot',
                        onTap: (_isConfirmed &&
                                _selectedReason?.trim().isNotEmpty == true &&
                                !_isSubmitting)
                            ? _handleContinue
                            : null,
                        backgroundColor: AppColors.blackColor2,
                        textColor: AppColors.primary,
                        showArrow: true,
                        isDisabled: !_isConfirmed ||
                            _selectedReason?.trim().isNotEmpty != true ||
                            _isSubmitting,
                      ),
                      const SizedBox(height: 24),
                    ],
                  ),
                ),
        ),
      ),
    );
  }

  Widget _buildCancellationPreview(Map<String, dynamic> preview) {
    final refund = _inr(preview['refundableAmountPaise']);
    final feePaise = _toInt(preview['platformFeePaise']) ?? 0;
    final feeGstPaise = _toInt(preview['platformFeeGstPaise']) ?? 0;
    final fee = _inr(feePaise);
    final feeGst = _inr(feeGstPaise);
    final eligible = preview['refundEligible'] == true;
    return AppCard(
      padding: const EdgeInsets.all(16),
      borderRadius: 12,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          AppText.bold(
            'Cancellation outcome',
            color: AppColors.textPrimary,
            fontSize: 18,
          ),
          const SizedBox(height: 12),
          AppText(
            eligible
                ? 'Refund to your original payment source: $refund'
                : CancellationPolicyUi.lateCancellationMessage(
                    preview: preview,
                    bookingStartsAt: DateTime.tryParse(
                      '${_booking?['startsAt'] ?? ''}',
                    ),
                  ),
            color: eligible ? AppColors.textPrimary : AppColors.errorRed2,
            fontSize: 15,
          ),
          if (feePaise > 0 || feeGstPaise > 0) ...[
            const SizedBox(height: 12),
            _previewRow('Platform fee (non-refundable)', fee),
            _previewRow('GST on platform fee (non-refundable)', feeGst),
          ],
        ],
      ),
    );
  }

  Widget _previewRow(String label, String value) => Padding(
    padding: const EdgeInsets.only(top: 6),
    child: Row(
      mainAxisAlignment: MainAxisAlignment.spaceBetween,
      children: [
        Expanded(
          child: AppText.small(label, color: AppColors.grey99, fontSize: 13),
        ),
        AppText.small(value, color: AppColors.grey99, fontSize: 13),
      ],
    ),
  );

  String _inr(dynamic paise) {
    final value = num.tryParse('$paise') ?? 0;
    return NumberFormat.currency(
      locale: 'en_IN',
      symbol: '₹',
      decimalDigits: 2,
    ).format(value / 100);
  }

  Widget _buildBookingSummaryCard(
    String activityType,
    String facilityName,
    String activityVariation,
    String slotTime,
    int courtCount,
  ) {
    return AppCard(
      padding: const EdgeInsets.all(20),
      borderRadius: 12,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  AppText.small(
                    'Booking ID',
                    color: AppColors.textPrimary,
                    fontSize: 14,
                  ),
                  const SizedBox(height: 4),
                  AppText.bold(
                    _booking?['publicCode']?.toString() ?? '',
                    color: AppColors.primary,
                    fontSize: 18,
                  ),
                ],
              ),
              Column(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  AppText.small(
                    'Sport',
                    color: AppColors.textPrimary,
                    fontSize: 14,
                  ),
                  const SizedBox(height: 4),
                  AppText.bold(
                    facilityName,
                    color: AppColors.textPrimary,
                    fontSize: 18,
                  ),
                ],
              ),
            ],
          ),
          const AppDivider(verticalPadding: 16),
          ...List.generate(
            courtCount,
            (index) => Padding(
              padding: EdgeInsets.only(top: index == 0 ? 0 : 14),
              child: _buildCourtRow(
                'Court ${index + 1}',
                '$activityType  |  $activityVariation',
                slotTime,
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildCourtRow(String courtName, String details, String time) {
    return Row(
      mainAxisAlignment: MainAxisAlignment.spaceBetween,
      crossAxisAlignment: CrossAxisAlignment.center,
      children: [
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              AppText.medium(
                courtName,
                color: AppColors.textPrimary,
                fontSize: 16,
              ),
              const SizedBox(height: 4),
              AppText.small(details, color: AppColors.grey99, fontSize: 14),
            ],
          ),
        ),
        if (time.isNotEmpty) ...[
          const SizedBox(width: 8),
          AppText.bold(time, color: AppColors.textPrimary, fontSize: 16),
        ],
      ],
    );
  }

  Widget _buildReschedulingPolicy() {
    final rules = _policyLoading
        ? const <String>['Loading policy...']
        : (_policyRules ??
              const <String>['Policy is not available right now.']);
    return AppCard(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 20),
      child: VenueExpandableSection(
        title: widget.isCancelMode
            ? 'Cancellation Policy'
            : 'Rescheduling Policy',
        iconAsset: AppAssets.venueRules,
        child: VenueRulesSection(rules: rules),
      ),
    );
  }

  Widget _buildReasonDropdown() {
    return GestureDetector(
      onTap: () async {
        final result = await showAppSelectionBottomSheet(
          context: context,
          title: widget.isCancelMode
              ? 'Reason of Cancellation'
              : 'Reason of Rescheduling',
          options: _reasons,
          initialSelection: _selectedReason ?? '',
          otherOptionText: 'Others',
        );
        if (result != null) {
          setState(() {
            _selectedReason = result;
          });
        }
      },
      child: AppCard(
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 16),
        borderRadius: 12,
        child: Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Expanded(
              child: AppText.small(
                _selectedReason?.isNotEmpty == true
                    ? _selectedReason!
                    : 'Select Reason',
                color: _selectedReason?.isNotEmpty == true
                    ? Colors.white
                    : AppColors.greyBorder,
                fontSize: 16,
              ),
            ),
            const AppSvg(
              AppAssets.downArrow,
              color: AppColors.grey85,
              width: 24,
              height: 24,
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildConfirmationCheckbox() {
    return GestureDetector(
      onTap: () {
        setState(() {
          _isConfirmed = !_isConfirmed;
        });
      },
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 1),
            child: AppSvg(
              _isConfirmed ? AppAssets.checkBox : AppAssets.checkBox2,
              width: 24,
              height: 24,
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: AppText.small(
              'I confirm that I have reviewed the ${widget.isCancelMode ? 'Cancellation' : 'Rescheduling'} Policy and accept all applicable terms and conditions.',
              color: AppColors.grey99,
              fontSize: 14,
            ),
          ),
        ],
      ),
    );
  }
}
