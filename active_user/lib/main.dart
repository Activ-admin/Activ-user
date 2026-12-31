import 'dart:async';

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
import 'package:activ_user_app/features/splash/presentation/screens/splash_screen.dart';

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

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  ActivApiClient.navigatorKey = navigatorKey;
  PushService.instance.onNotificationTap = _handleNotificationTap;
  runApp(const ProviderScope(child: MyApp()));
}

class MyApp extends StatefulWidget {
  const MyApp({super.key});

  @override
  State<MyApp> createState() => _MyAppState();
}

class _MyAppState extends State<MyApp> {
  bool _ready = false;

  @override
  void initState() {
    super.initState();
    unawaited(_initialize());
  }

  Future<void> _initialize() async {
    await Future.wait<void>([
      _initializeStep('environment', EnvConfig.init()),
      _initializeStep('preferences', SharedPrefService.init()),
    ]);
    if (!mounted) return;
    setState(() => _ready = true);

    // Notification setup and location lookup cannot prevent the app opening.
    unawaited(_initializeBackgroundServices());
  }

  Future<void> _initializeStep(String name, Future<void> task) async {
    try {
      await task.timeout(const Duration(seconds: 8));
    } catch (error, stackTrace) {
      debugPrint('ACTIV $name initialization failed: $error\n$stackTrace');
    }
  }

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
      home: _ready ? const SplashScreen() : const _StartupScreen(),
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

class _StartupScreen extends StatelessWidget {
  const _StartupScreen();

  @override
  Widget build(BuildContext context) {
    return const Scaffold(
      backgroundColor: Colors.black,
      body: Center(child: CircularProgressIndicator(color: Color(0xFFDAFF50))),
    );
  }
}

Future<void> _initializeBackgroundServices() async {
  try {
    await PushService.instance.init();
  } catch (error, stackTrace) {
    debugPrint('ACTIV push initialization failed: $error\n$stackTrace');
  }

  if (!SharedPrefService.isLoggedIn) return;
  try {
    await CustomerLocationBillingService.instance.refreshIfStale();
  } catch (error, stackTrace) {
    debugPrint('ACTIV startup location refresh failed: $error\n$stackTrace');
  }
}
