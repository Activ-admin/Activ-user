import 'dart:async';

import 'package:activ_user_app/core/constants/app_colors.dart';
import 'package:activ_user_app/core/utils/inr_formatter.dart';
import 'package:activ_user_app/features/payment/presentation/models/payment_method_option.dart';
import 'package:activ_user_app/shared/widgets/app_text.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

class AddNewCardScreen extends StatefulWidget {
  final double amountRupees;
  final DateTime? expiresAt;

  const AddNewCardScreen({
    super.key,
    required this.amountRupees,
    required this.expiresAt,
  });

  @override
  State<AddNewCardScreen> createState() => _AddNewCardScreenState();
}

class _AddNewCardScreenState extends State<AddNewCardScreen> {
  final _formKey = GlobalKey<FormState>();

  @override
  Widget build(BuildContext context) {
    return _PaymentCountdownScaffold(
      title: 'Add new card',
      amountRupees: widget.amountRupees,
      expiresAt: widget.expiresAt,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 20, 16, 0),
        child: Form(
          key: _formKey,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const AppText(
                'We accept credit and debit cards from visa, mastercard, rupay & american express',
                color: AppColors.textPrimary,
                fontSize: 16,
                height: 1.35,
              ),
              const SizedBox(height: 32),
              _CardInputField(
                label: 'Cardholder name',
                textCapitalization: TextCapitalization.words,
                inputFormatters: [
                  FilteringTextInputFormatter.allow(RegExp(r"[a-zA-Z .'-]")),
                  LengthLimitingTextInputFormatter(50),
                ],
                validator: (value) {
                  final name = value?.trim() ?? '';
                  if (name.isEmpty) return 'Enter the name on your card';
                  if (name.replaceAll(RegExp(r'\s+'), ' ').length < 2) {
                    return 'Enter a valid cardholder name';
                  }
                  return null;
                },
              ),
              const SizedBox(height: 16),
              _CardInputField(
                label: 'Card Number',
                keyboardType: TextInputType.number,
                inputFormatters: [_CardNumberFormatter()],
                validator: (value) {
                  final digits = value?.replaceAll(RegExp(r'\D'), '') ?? '';
                  if (digits.length < 12 || digits.length > 19) {
                    return 'Enter a valid card number';
                  }
                  return _passesLuhnCheck(digits)
                      ? null
                      : 'Check your card number';
                },
              ),
              const SizedBox(height: 16),
              _CardInputField(
                label: 'Expiry date (MM/YY)',
                keyboardType: TextInputType.datetime,
                inputFormatters: [_ExpiryDateFormatter()],
                validator: _validateExpiry,
              ),
              const SizedBox(height: 16),
              _CardInputField(
                label: 'CVV',
                keyboardType: TextInputType.number,
                obscureText: true,
                inputFormatters: [
                  FilteringTextInputFormatter.digitsOnly,
                  LengthLimitingTextInputFormatter(4),
                ],
                validator: (value) => value != null &&
                        (value.length == 3 || value.length == 4)
                    ? null
                    : 'Enter a valid CVV',
              ),
              const Spacer(),
              GestureDetector(
                onTap: () {
                  if (_formKey.currentState?.validate() ?? false) {
                    Navigator.pop(context, PaymentMethodOption.card);
                  }
                },
                child: Container(
                  width: double.infinity,
                  alignment: Alignment.center,
                  padding: const EdgeInsets.symmetric(vertical: 18),
                  decoration: BoxDecoration(
                    color: AppColors.blackColor3,
                    borderRadius: BorderRadius.circular(28),
                  ),
                  child: AppText.bold('Continue securely', fontSize: 16),
                ),
              ),
              const SizedBox(height: 32),
            ],
          ),
        ),
      ),
    );
  }
}

String? _validateExpiry(String? value) {
  final match = RegExp(r'^(0[1-9]|1[0-2])/([0-9]{2})$').firstMatch(
    value?.trim() ?? '',
  );
  if (match == null) return 'Use MM/YY format';

  final month = int.parse(match.group(1)!);
  final year = 2000 + int.parse(match.group(2)!);
  final now = DateTime.now();
  if (year < now.year || (year == now.year && month < now.month)) {
    return 'Card has expired';
  }
  return null;
}

bool _passesLuhnCheck(String digits) {
  var sum = 0;
  var doubleDigit = false;
  for (var index = digits.length - 1; index >= 0; index--) {
    var digit = int.parse(digits[index]);
    if (doubleDigit) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    doubleDigit = !doubleDigit;
  }
  return sum % 10 == 0;
}

class _CardNumberFormatter extends TextInputFormatter {
  @override
  TextEditingValue formatEditUpdate(
    TextEditingValue oldValue,
    TextEditingValue newValue,
  ) {
    final digits = newValue.text.replaceAll(RegExp(r'\D'), '');
    final limited = digits.length > 19 ? digits.substring(0, 19) : digits;
    final buffer = StringBuffer();
    for (var i = 0; i < limited.length; i++) {
      if (i > 0 && i % 4 == 0) buffer.write(' ');
      buffer.write(limited[i]);
    }
    final text = buffer.toString();
    return TextEditingValue(
      text: text,
      selection: TextSelection.collapsed(offset: text.length),
    );
  }
}

class _ExpiryDateFormatter extends TextInputFormatter {
  @override
  TextEditingValue formatEditUpdate(
    TextEditingValue oldValue,
    TextEditingValue newValue,
  ) {
    final digits = newValue.text.replaceAll(RegExp(r'\D'), '');
    final limited = digits.length > 4 ? digits.substring(0, 4) : digits;
    final text = limited.length <= 2
        ? limited
        : '${limited.substring(0, 2)}/${limited.substring(2)}';
    return TextEditingValue(
      text: text,
      selection: TextSelection.collapsed(offset: text.length),
    );
  }
}

class _CardInputField extends StatelessWidget {
  final String label;
  final TextInputType? keyboardType;
  final bool obscureText;
  final TextCapitalization textCapitalization;
  final List<TextInputFormatter>? inputFormatters;
  final String? Function(String?)? validator;

  const _CardInputField({
    required this.label,
    this.keyboardType,
    this.obscureText = false,
    this.textCapitalization = TextCapitalization.none,
    this.inputFormatters,
    this.validator,
  });

  @override
  Widget build(BuildContext context) {
    return TextFormField(
      keyboardType: keyboardType,
      obscureText: obscureText,
      textCapitalization: textCapitalization,
      inputFormatters: inputFormatters,
      validator: validator,
      style: const TextStyle(color: AppColors.textPrimary, fontSize: 16),
      decoration: InputDecoration(
        labelText: label,
        labelStyle: const TextStyle(color: AppColors.grey99, fontSize: 16),
        enabledBorder: const UnderlineInputBorder(
          borderSide: BorderSide(color: AppColors.grey99),
        ),
        focusedBorder: const UnderlineInputBorder(
          borderSide: BorderSide(color: AppColors.primary),
        ),
        errorStyle: const TextStyle(color: AppColors.errorRed),
      ),
    );
  }
}

class _PaymentCountdownScaffold extends StatelessWidget {
  final String title;
  final double amountRupees;
  final DateTime? expiresAt;
  final Widget child;

  const _PaymentCountdownScaffold({
    required this.title,
    required this.amountRupees,
    required this.expiresAt,
    required this.child,
  });

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.background,
      body: SafeArea(
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
              child: Row(
                children: [
                  GestureDetector(
                    onTap: () => Navigator.pop(context),
                    child: const Icon(
                      Icons.chevron_left,
                      color: AppColors.textPrimary,
                      size: 28,
                    ),
                  ),
                  const SizedBox(width: 4),
                  Expanded(
                    child: AppText(
                      title,
                      color: AppColors.textPrimary,
                      fontSize: 18,
                    ),
                  ),
                  _AmountTimerPill(
                    amountRupees: amountRupees,
                    expiresAt: expiresAt,
                  ),
                ],
              ),
            ),
            Expanded(child: child),
          ],
        ),
      ),
    );
  }
}

class _AmountTimerPill extends StatefulWidget {
  final double amountRupees;
  final DateTime? expiresAt;

  const _AmountTimerPill({required this.amountRupees, required this.expiresAt});

  @override
  State<_AmountTimerPill> createState() => _AmountTimerPillState();
}

class _AmountTimerPillState extends State<_AmountTimerPill> {
  Timer? _timer;
  Duration _remaining = Duration.zero;

  @override
  void initState() {
    super.initState();
    _tick();
    _timer = Timer.periodic(const Duration(seconds: 1), (_) => _tick());
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  void _tick() {
    final expiresAt = widget.expiresAt;
    final next = expiresAt == null
        ? Duration.zero
        : expiresAt.difference(DateTime.now());
    if (mounted) {
      setState(() => _remaining = next.isNegative ? Duration.zero : next);
    }
  }

  @override
  Widget build(BuildContext context) {
    final minutes = _remaining.inMinutes.toString().padLeft(2, '0');
    final seconds = (_remaining.inSeconds % 60).toString().padLeft(2, '0');
    return Container(
      decoration: BoxDecoration(
        color: AppColors.black,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: AppColors.lightGreyBorder),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
            child: AppText.bold(formatInr(widget.amountRupees), fontSize: 16),
          ),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
            decoration: BoxDecoration(
              color: AppColors.blackColor3,
              borderRadius: BorderRadius.circular(20),
            ),
            child: AppText.bold(
              '$minutes:$seconds',
              color: AppColors.primary,
              fontSize: 16,
            ),
          ),
        ],
      ),
    );
  }
}
