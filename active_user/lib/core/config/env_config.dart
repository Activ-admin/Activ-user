import 'package:flutter/foundation.dart';
import 'package:flutter_dotenv/flutter_dotenv.dart';

class EnvConfig {
  static const String _fallbackApiBaseUrl =
      'https://activ-user-ys0c.onrender.com';
  static const String razorpayKeyIdKey = 'RAZORPAY_KEY_ID';
  static const String apiBaseUrlKey = 'API_BASE_URL';
  static const String mockAppDataKey = 'MOCK_APP_DATA';
  static const String mockAppDataScenarioKey = 'MOCK_APP_DATA_SCENARIO';

  static bool get useMockAppData => false;

  static String get mockAppDataScenario {
    if (kReleaseMode) return 'success';
    return (dotenv.env[mockAppDataScenarioKey] ?? 'success').toLowerCase();
  }

  static String get razorpayKeyId {
    return dotenv.env[razorpayKeyIdKey] ?? '';
  }

  /// A compile-time override makes local GST testing unambiguous even when a
  /// release build would otherwise load `.env.production`.
  static String get apiBaseUrl {
    const override = String.fromEnvironment(apiBaseUrlKey);
    final configured = dotenv.env[apiBaseUrlKey]?.trim() ?? '';
    return override.trim().isNotEmpty
        ? override.trim()
        : (configured.isNotEmpty ? configured : _fallbackApiBaseUrl);
  }

  static Future<void> init() async {
    if (kReleaseMode) {
      await dotenv.load(fileName: '.env.production');
    } else {
      await dotenv.load(fileName: '.env.development');
    }
  }
}
