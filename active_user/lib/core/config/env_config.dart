import 'package:flutter/foundation.dart';
import 'package:flutter_dotenv/flutter_dotenv.dart';

class EnvConfig {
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
    return override.trim().isNotEmpty
        ? override.trim()
        : (dotenv.env[apiBaseUrlKey] ?? '');
  }

  static Future<void> init() async {
    if (kReleaseMode) {
      await dotenv.load(fileName: '.env.production');
    } else {
      await dotenv.load(fileName: '.env.development');
    }
  }
}
