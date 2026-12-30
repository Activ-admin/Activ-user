import 'package:flutter/material.dart';
import 'package:flutter/cupertino.dart' show DefaultCupertinoLocalizations;
import 'package:activ_user_app/core/theme/app_theme.dart';
import 'package:activ_user_app/core/storage/shared_pref_service.dart';
import 'package:activ_user_app/core/services/push_service.dart';
import 'package:activ_user_app/routes/app_routes.dart';
import 'package:activ_user_app/routes/route_generator.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:activ_user_app/core/config/env_config.dart';
import 'package:activ_user_app/core/network/activ_api_client.dart';
import 'package:activ_user_app/core/services/customer_location_billing_service.dart';

final navigatorKey = GlobalKey<NavigatorState>();

/// Notification taps open the in-app notification inbox.
void _handleNotificationTap(Map<String, dynamic> data) {
  WidgetsBinding.instance.addPostFrameCallback((_) {
    final nav = navigatorKey.currentState;
    if (nav == null) return;
    nav.popUntil((route) => route.isFirst);
    nav.pushNamed(AppRoutes.notifications);
  });
}

void main() async {
  WidgetsFlutterBinding.ensureInitialized();
  ActivApiClient.navigatorKey = navigatorKey;
  await EnvConfig.init();
  await SharedPrefService.init();
  PushService.instance.onNotificationTap = _handleNotificationTap;
  await PushService.instance.init();
  if (SharedPrefService.isLoggedIn) {
    await CustomerLocationBillingService.instance.refreshIfStale();
  }
  runApp(const ProviderScope(child: MyApp()));
}

class MyApp extends StatelessWidget {
  const MyApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      navigatorKey: navigatorKey,
      debugShowCheckedModeBanner: false,
      title: 'ACTIV',
      theme: AppTheme.darkTheme,
      supportedLocales: const [Locale('en', 'US')],
      localizationsDelegates: const [
        DefaultMaterialLocalizations.delegate,
        DefaultWidgetsLocalizations.delegate,
        DefaultCupertinoLocalizations.delegate,
      ],
      initialRoute: AppRoutes.splash,
      onGenerateRoute: RouteGenerator.generateRoute,
      builder: (context, child) {
        return GestureDetector(
          onTap: () {
            FocusManager.instance.primaryFocus?.unfocus();
          },
          child: SafeArea(
            top: false, // We want the status bar to be edge-to-edge
            left: false,
            right: false,
            child: child!,
          ),
        );
      },
    );
  }
}
