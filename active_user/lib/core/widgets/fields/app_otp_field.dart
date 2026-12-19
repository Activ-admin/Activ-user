import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:activ_user_app/core/constants/app_colors.dart';

class AppOtpField extends StatefulWidget {
  final TextEditingController controller;
  final FocusNode? focusNode;
  final Function(String)? onCompleted;
  final int length;
  final bool hasError;

  const AppOtpField({
    super.key,
    required this.controller,
    this.focusNode,
    this.onCompleted,
    this.length = 4,
    this.hasError = false,
  });

  @override
  State<AppOtpField> createState() => _AppOtpFieldState();
}

class _AppOtpFieldState extends State<AppOtpField> {
  late FocusNode _focusNode;
  bool _ownsFocusNode = false;
  String _lastCompleted = '';

  @override
  void initState() {
    super.initState();
    if (widget.focusNode != null) {
      _focusNode = widget.focusNode!;
    } else {
      _focusNode = FocusNode();
      _ownsFocusNode = true;
    }
    widget.controller.addListener(_onTextChanged);
    _focusNode.addListener(_onFocusChanged);
  }

  @override
  void didUpdateWidget(covariant AppOtpField oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.controller != widget.controller) {
      oldWidget.controller.removeListener(_onTextChanged);
      widget.controller.addListener(_onTextChanged);
    }
    if (oldWidget.focusNode != widget.focusNode) {
      _focusNode.removeListener(_onFocusChanged);
      if (_ownsFocusNode) {
        _focusNode.dispose();
        _ownsFocusNode = false;
      }
      if (widget.focusNode != null) {
        _focusNode = widget.focusNode!;
      } else {
        _focusNode = FocusNode();
        _ownsFocusNode = true;
      }
      _focusNode.addListener(_onFocusChanged);
    }
  }

  @override
  void dispose() {
    widget.controller.removeListener(_onTextChanged);
    _focusNode.removeListener(_onFocusChanged);
    if (_ownsFocusNode) {
      _focusNode.dispose();
    }
    super.dispose();
  }

  void _onFocusChanged() {
    if (mounted) setState(() {});
  }

  void _onTextChanged() {
    final text = widget.controller.text;
    if (text.length == widget.length && text != _lastCompleted) {
      _lastCompleted = text;
      widget.onCompleted?.call(text);
    } else if (text.length < widget.length) {
      _lastCompleted = '';
    }
    if (mounted) setState(() {});
  }

  @override
  Widget build(BuildContext context) {
    final text = widget.controller.text;
    final activeIndex = text.length.clamp(0, widget.length - 1);

    return GestureDetector(
      onTap: () => _focusNode.requestFocus(),
      behavior: HitTestBehavior.opaque,
      child: Stack(
        alignment: Alignment.center,
        children: [
          // Hidden TextField captures keyboard input, paste, and autofill.
          SizedBox(
            width: 1,
            height: 1,
            child: Opacity(
              opacity: 0,
              child: TextField(
                controller: widget.controller,
                focusNode: _focusNode,
                autofocus: true,
                keyboardType: TextInputType.number,
                maxLength: widget.length,
                autofillHints: const [AutofillHints.oneTimeCode],
                inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                decoration: const InputDecoration(
                  counterText: '',
                  border: InputBorder.none,
                ),
              ),
            ),
          ),
          Row(
            mainAxisSize: MainAxisSize.min,
            children: List.generate(widget.length * 2 - 1, (i) {
              if (i.isOdd) return const SizedBox(width: 24);
              final index = i ~/ 2;
              final isFilled = index < text.length;
              final isFocused = _focusNode.hasFocus && index == activeIndex;

              final double size = isFocused ? 60 : 56;
              final Color bgColor;
              final Color borderColor;
              final double borderWidth;
              final Color textColor;

              if (widget.hasError) {
                bgColor = AppColors.blackColor2;
                borderColor = AppColors.errorRed;
                borderWidth = 1;
                textColor = AppColors.errorRed;
              } else if (isFocused) {
                bgColor = AppColors.primary.withValues(alpha: 0.05);
                borderColor = AppColors.primary;
                borderWidth = 1.5;
                textColor = isFilled ? AppColors.primary : AppColors.white;
              } else if (isFilled) {
                bgColor = AppColors.yellowDark;
                borderColor = AppColors.primary.withValues(alpha: 0.3);
                borderWidth = 1;
                textColor = AppColors.primary;
              } else {
                bgColor = AppColors.blackColor2;
                borderColor = AppColors.lightGreyBorder;
                borderWidth = 1;
                textColor = AppColors.white;
              }

              return AnimatedContainer(
                duration: const Duration(milliseconds: 120),
                width: size,
                height: size,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  color: bgColor,
                  borderRadius: BorderRadius.circular(8),
                  border: Border.all(color: borderColor, width: borderWidth),
                ),
                child: Text(
                  isFilled ? text[index] : '',
                  style: TextStyle(fontSize: 24, color: textColor),
                ),
              );
            }),
          ),
        ],
      ),
    );
  }
}
