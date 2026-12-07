import 'package:intl/intl.dart';

final NumberFormat _inrFormatter = NumberFormat.currency(
  locale: 'en_IN',
  symbol: '₹',
  decimalDigits: 2,
);

String formatInr(num rupees) => _inrFormatter.format(rupees);
