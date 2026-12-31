class CancellationPolicyUi {
  static List<String> rules({
    required Map<String, dynamic>? preview,
    required DateTime? bookingStartsAt,
  }) {
    if (preview == null) return const [];
    final cutoff = DateTime.tryParse('${preview['cutoffAt'] ?? ''}');
    final start =
        bookingStartsAt ??
        DateTime.tryParse('${preview['bookingStartsAt'] ?? ''}');
    if (cutoff == null || start == null || !cutoff.isBefore(start)) {
      return const [];
    }

    final cutoffMinutes = start.difference(cutoff).inMinutes;
    final cancellationAllowed = preview['cancellationAllowed'] == true;
    final refundEligible = preview['refundEligible'] == true;
    final fee = _paise(preview['platformFeePaise']);
    final feeGst = _paise(preview['platformFeeGstPaise']);
    final rules = <String>[];

    if (!cancellationAllowed) {
      rules.add('Cancellation is not available after the slot has started.');
    } else {
      rules.add(
        'Cancel at or before the configured refund cutoff '
        '($cutoffMinutes minutes before your slot starts) to receive a refund '
        'on the eligible booking amount.',
      );
      rules.add(
        'Cancellations after the refund cutoff remain allowed before the slot '
        'starts, but no refund will be issued.',
      );
    }

    if (fee > 0 || feeGst > 0) {
      rules.add(
        'Platform fees and applicable GST on platform fees are non-refundable.',
      );
    }
    if (rules.isEmpty || (!refundEligible && !cancellationAllowed)) {
      return rules;
    }
    return rules;
  }

  static String lateCancellationMessage({
    required Map<String, dynamic> preview,
    required DateTime? bookingStartsAt,
  }) {
    final cutoff = DateTime.tryParse('${preview['cutoffAt'] ?? ''}');
    final start =
        bookingStartsAt ??
        DateTime.tryParse('${preview['bookingStartsAt'] ?? ''}');
    if (cutoff != null && start != null && cutoff.isBefore(start)) {
      final minutes = start.difference(cutoff).inMinutes;
      return 'This booking can still be cancelled, but the $minutes-minute '
          'refund cutoff has passed. No refund will be issued.';
    }
    return 'This booking can still be cancelled, but the refund cutoff has '
        'passed. No refund will be issued.';
  }

  static int _paise(dynamic value) => int.tryParse('$value') ?? 0;
}
