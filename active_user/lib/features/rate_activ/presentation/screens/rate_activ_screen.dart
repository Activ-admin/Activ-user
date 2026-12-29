import 'package:flutter/material.dart';
import 'package:activ_user_app/core/constants/app_colors.dart';
import 'package:activ_user_app/core/network/activ_api_client.dart';
import 'package:activ_user_app/shared/widgets/widgets.dart';
import 'package:activ_user_app/features/rate_activ/presentation/widgets/review_success_bottom_sheet.dart';
import 'package:activ_user_app/routes/app_routes.dart';

class RateActivScreen extends StatefulWidget {
  const RateActivScreen({super.key});

  @override
  State<RateActivScreen> createState() => _RateActivScreenState();
}

class _RateActivScreenState extends State<RateActivScreen> {
  int _selectedRating = 0;
  final TextEditingController _feedbackController = TextEditingController();
  bool _isSubmitting = false;

  bool _isInit = true;
  bool _isEdit = false;
  String? _reviewId;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_isInit) {
      final args =
          ModalRoute.of(context)?.settings.arguments as Map<String, dynamic>? ??
              {};
      _isEdit = args['isEdit'] ?? false;
      _reviewId = args['reviewId']?.toString();
      if (_isEdit) {
        final initialRating = args['initialRating'] as int? ?? 5;
        _selectedRating = initialRating.clamp(1, 5);
        _feedbackController.text = args['initialFeedback']?.toString() ?? '';
      }
      _isInit = false;
    }
  }

  @override
  void dispose() {
    _feedbackController.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_isSubmitting) return;
    if (_selectedRating <= 0) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Please select a star rating.')),
      );
      return;
    }
    setState(() => _isSubmitting = true);
    try {
      final args =
          ModalRoute.of(context)?.settings.arguments as Map<String, dynamic>? ??
              {};
      final bool isVenueReview = args['isVenueReview'] ?? false;
      final String bookingId = args['bookingId']?.toString() ?? '';
      final body = _feedbackController.text.trim();
      if (_isEdit) {
        if (_reviewId == null || _reviewId!.isEmpty) {
          throw const ActivApiException('Review ID is missing.', 0);
        }
        await ActivApiClient.instance
            .editReview(_reviewId!, rating: _selectedRating, body: body);
      } else if (isVenueReview) {
        if (bookingId.isEmpty) {
          throw const ActivApiException('Booking ID is missing.', 0);
        }
        await ActivApiClient.instance
            .submitReview(bookingId, rating: _selectedRating, body: body);
      } else {
        await ActivApiClient.instance.createSupportTicket(
          subject: 'Rate ACTIV Feedback ($_selectedRating Stars)',
          message: body.isEmpty
              ? 'App rated as $_selectedRating stars.'
              : body,
        );
      }
      if (!mounted) return;
      showReviewSuccessBottomSheet(
        context: context,
        title: 'Review Submitted!',
        description:
            'Thanks for sharing your experience.\nYour feedback helps us improve.',
        onDone: () {
          Navigator.of(context).pop(); // pop the bottom sheet
          Navigator.of(context).pop(); // pop the screen
        },
      );
    } on ActivApiException catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(error.message)),
        );
      }
    } finally {
      if (mounted) setState(() => _isSubmitting = false);
    }
  }

  String _getRatingLabel(int rating) {
    switch (rating) {
      case 5:
        return 'Amazing';
      case 4:
        return 'Good';
      case 3:
        return 'Okay';
      case 2:
        return 'Bad';
      case 1:
        return 'Poor';
      default:
        return '';
    }
  }

  Widget _buildStarRating() {
    return Column(
      children: [
        Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: List.generate(5, (index) {
            final starNumber = index + 1;
            final isFilled = starNumber <= _selectedRating;
            return GestureDetector(
              onTap: () {
                setState(() {
                  _selectedRating = starNumber;
                });
              },
              behavior: HitTestBehavior.opaque,
              child: Padding(
                padding:
                    const EdgeInsets.symmetric(horizontal: 8.0, vertical: 8.0),
                child: isFilled
                    ? Image.asset(
                        'assets/starticon/star.png',
                        width: 40,
                        height: 40,
                        filterQuality: FilterQuality.high,
                      )
                    : const Icon(
                        Icons.star_outline_rounded,
                        size: 42,
                        color: AppColors.grey85,
                      ),
              ),
            );
          }),
        ),
        if (_selectedRating > 0) ...[
          const SizedBox(height: 6),
          AppText.medium(
            _getRatingLabel(_selectedRating),
            color: AppColors.primary,
            fontSize: 14,
          ),
        ],
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final args =
        ModalRoute.of(context)?.settings.arguments as Map<String, dynamic>? ??
            {};
    final bool isVenueReview = args['isVenueReview'] ?? false;
    final String venueName = args['venueName'] ?? 'Venue';
    final String bookingTime = args['bookingTime'] ?? '';

    return AppBackground(
      child: Scaffold(
        backgroundColor: Colors.transparent,
        appBar: AppHeader(
            title: _isEdit
                ? 'Edit Review'
                : (isVenueReview ? 'Rate & Review' : 'Rate ACTIV')),
        body: SafeArea(
          child: SingleChildScrollView(
            padding: const EdgeInsets.symmetric(horizontal: 16.0),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const SizedBox(height: 16),
                AppCard(
                  padding: const EdgeInsets.all(20),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      if (isVenueReview) ...[
                        AppText.bold(
                          'How was your experience?',
                          color: AppColors.textPrimary,
                          fontSize: 18,
                        ),
                        const SizedBox(height: 8),
                        AppText.medium(
                          venueName,
                          color: AppColors.grey99,
                          fontSize: 14,
                        ),
                        const SizedBox(height: 4),
                        AppText.medium(
                          bookingTime,
                          color: AppColors.grey99,
                          fontSize: 14,
                        ),
                        const AppDivider(verticalPadding: 24),
                        AppText.bold(
                          'Rate the venue',
                          fontSize: 16,
                          color: AppColors.textPrimary,
                        ),
                      ] else ...[
                        AppText.bold(
                          'Rate your experience',
                          fontSize: 16,
                          color: AppColors.textPrimary,
                        ),
                      ],
                      const SizedBox(height: 16),
                      _buildStarRating(),
                      const AppDivider(verticalPadding: 24),
                      AppText.bold(
                        'Tell Us More',
                        color: AppColors.textPrimary,
                        fontSize: 16,
                      ),
                      const SizedBox(height: 16),
                      Container(
                        decoration: BoxDecoration(
                          borderRadius: BorderRadius.circular(12),
                          border: Border.all(
                            color: AppColors.lightGreyBorder,
                            width: 1,
                          ),
                        ),
                        child: AppInpuField(
                          controller: _feedbackController,
                          hintText: 'Please mention here...',
                          maxLines: 5,
                          borderRadius: 12,
                          keyboardType: TextInputType.multiline,
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 40),
                AppButton(
                  title: _isEdit
                      ? 'Submit'
                      : (isVenueReview ? 'Submit Review' : 'Send Feedback'),
                  backgroundColor: AppColors.blackColor2,
                  textColor: AppColors.primary,
                  isLoading: _isSubmitting,
                  showArrow: true,
                  onTap: _submit,
                ),
                if (!_isEdit && !isVenueReview) ...[
                  const SizedBox(height: 16),
                  Center(
                    child: GestureDetector(
                      onTap: () {
                        Navigator.of(context).pushNamed(AppRoutes.reviewHistory);
                      },
                      child: AppText.medium(
                        'View My Reviews',
                        color: AppColors.primary,
                        fontSize: 14,
                      ),
                    ),
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}
