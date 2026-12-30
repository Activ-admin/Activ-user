import 'package:flutter/material.dart';
import 'package:activ_user_app/core/constants/app_colors.dart';
import 'package:activ_user_app/core/network/activ_api_client.dart';
import 'package:activ_user_app/shared/widgets/widgets.dart';

class PolicyDocumentScreen extends StatefulWidget {
  final String policyType;
  final String appBarTitle;

  const PolicyDocumentScreen({
    super.key,
    required this.policyType,
    required this.appBarTitle,
  });

  @override
  State<PolicyDocumentScreen> createState() => _PolicyDocumentScreenState();
}

class _PolicyDocumentScreenState extends State<PolicyDocumentScreen> {
  String? _body;
  String? _title;
  String? _version;
  bool _isLoading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    final fallback = _fallbackPolicy;
    if (fallback != null) {
      _title = fallback['title'];
      _body = fallback['body'];
      _version = fallback['version'];
      _isLoading = false;
    }
    _loadPolicy();
  }

  Future<void> _loadPolicy() async {
    setState(() {
      _isLoading = _body == null;
      _error = null;
    });
    try {
      final policy = await ActivApiClient.instance.getPolicy(widget.policyType);
      if (!mounted) return;
      final nested = policy['policy'] ?? policy['document'];
      final document = nested is Map<String, dynamic> ? nested : policy;
      final rawBody = document['body'] ??
          document['content'] ??
          document['text'] ??
          (nested is String ? nested : null);
      final body = rawBody is List
          ? rawBody.map((item) => item.toString()).join('\n')
          : rawBody?.toString();
      if (body == null || body.trim().isEmpty) {
        final fallback = _fallbackPolicy;
        if (fallback != null) {
          setState(() {
            _title = fallback['title'];
            _body = fallback['body'];
            _version = fallback['version'];
            _error = null;
            _isLoading = false;
          });
          return;
        }
        throw const FormatException('Policy content was empty.');
      }
      setState(() {
        _title = document['title']?.toString() ?? widget.appBarTitle;
        _body = body;
        _version = document['version']?.toString();
        _isLoading = false;
      });
    } catch (e) {
      if (!mounted) return;
      final fallback = _fallbackPolicy;
      if (fallback != null) {
        setState(() {
          _title = fallback['title'];
          _body = fallback['body'];
          _version = fallback['version'];
          _error = null;
          _isLoading = false;
        });
        return;
      }
      setState(() {
        _error = 'Failed to load ${widget.appBarTitle.toLowerCase()}. Please try again.';
        _isLoading = false;
      });
    }
  }

  Map<String, String>? get _fallbackPolicy {
    if (widget.policyType == 'terms-of-service' ||
        widget.policyType == 'terms-and-conditions') {
      return {
        'title': 'Terms & Conditions',
        'version': 'v1',
        'body': [
          'By using ACTIV, you agree to these terms and to follow applicable venue rules.',
          '',
          '1. Your Account',
          'Keep your account details accurate and protect your sign-in credentials. You are responsible for activity made through your account.',
          '',
          '2. Bookings and Payments',
          'A booking is confirmed after successful payment and confirmation in the app. Review the venue, activity, date, time, and price before paying.',
          '',
          '3. Cancellations and Rescheduling',
          'Cancellations, refunds, and rescheduling follow the policy shown for the booking. Rescheduling is subject to eligible slots and venue availability.',
          '',
          '4. Venue Rules and Conduct',
          'Follow the venue rules and staff instructions. Arrive on time and use facilities safely and for their intended purpose.',
          '',
          '5. Changes and Availability',
          'Venue information and availability may change. ACTIV may update app features or these terms, and the latest version will be shown in the app.',
          '',
          '6. Support',
          'For help with a booking or these terms, contact ACTIV through the support options available in the app.',
        ].join('\n'),
      };
    }
    if (widget.policyType != 'privacy-policy') return null;
    return {
      'title': 'Privacy Policy',
      'version': 'v1',
      'body': [
        'At ACTIV, we respect your privacy. This Privacy Policy explains how we collect, use, and protect your data.',
        '',
        '1. Information We Collect',
        '- Personal Information: Name, email, phone number, Aadhaar/PAN (for verification).',
        '- Venue Information: Venue name, address, operating hours, amenities, photos.',
        '- Usage Data: Bookings, activity logs, preferences.',
        '- Device Data: IP address, device type, browser/app version.',
        '',
        '2. How we use your information',
        '- To onboard and verify partners.',
        '- To manage bookings, payments, and notifications.',
        '- To improve features and provide personalized experiences.',
        '- To comply with legal obligations.',
        '',
        '3. Data Sharing',
        '- Shared with payment providers, verification agencies, and analytics services.',
        '- We do not sell your personal data to third parties.',
        '',
        '4. Cancellations & Refunds',
        "- Customer cancellations and refunds will follow ACTIV's cancellation policy, available in the app.",
        '- Partners must honor bookings unless canceled through the system.',
        '',
        '5. Data & Content',
        '- By uploading photos, descriptions, or documents, partners grant ACTIV a non-exclusive license to display them within the platform.',
        '- Misuse of the platform, fraudulent documents, or misleading information may result in suspension.',
        '',
        '6. Liability',
        '- ACTIV acts as a technology platform and is not liable for injuries, damages, or disputes arising within venues.',
        '- Partners must ensure adequate insurance coverage and legal compliance.',
        '',
        '7. Termination',
        '- ACTIV reserves the right to suspend or terminate access if Terms are violated.',
        '- Partners may request deACTIVation at any time via the app.',
      ].join('\n'),
    };
  }

  @override
  Widget build(BuildContext context) {
    return AppBackground(
      child: Scaffold(
        backgroundColor: Colors.transparent,
      appBar: AppHeader(title: widget.appBarTitle),
      body: SafeArea(
        child: _isLoading
            ? const Center(child: CircularProgressIndicator(color: AppColors.primary))
            : _error != null
                ? Center(
                    child: Padding(
                      padding: const EdgeInsets.all(24),
                      child: Column(
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          AppText.medium(
                            _error!,
                            color: AppColors.errorRed2,
                            textAlign: TextAlign.center,
                          ),
                          const SizedBox(height: 16),
                          AppButton(title: 'Retry', showArrow: false, onTap: _loadPolicy),
                        ],
                      ),
                    ),
                  )
                : SingleChildScrollView(
                    padding: const EdgeInsets.symmetric(horizontal: 16.0, vertical: 24.0),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        if (_title != null && _title!.isNotEmpty) ...[
                          AppText.bold(
                            _title!,
                            fontSize: 22,
                            color: AppColors.textPrimary,
                          ),
                          if (_version != null) ...[
                            const SizedBox(height: 4),
                            AppText.small(
                              'Version $_version',
                              fontSize: 12,
                              color: AppColors.grey99,
                            ),
                          ],
                          const SizedBox(height: 16),
                        ],
                        AppText.medium(
                          _body ?? '',
                          fontSize: 15,
                          color: AppColors.textPrimary,
                          height: 1.6,
                        ),
                      ],
                    ),
                  ),
        ),
      ),
    );
  }
}
