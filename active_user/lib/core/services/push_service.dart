import 'dart:async';
import 'dart:io' show Platform;

import 'package:activ_user_app/core/network/activ_api_client.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';

@pragma('vm:entry-point')
Future<void> firebaseMessagingBackgroundHandler(RemoteMessage message) async {
  try {
    if (Firebase.apps.isEmpty) {
      await Firebase.initializeApp();
    }
  } catch (_) {}
}

/// Wraps Firebase Cloud Messaging for the ACTIV user app.
///
/// Registers the FCM token with the backend `POST /devices` endpoint
/// whenever Firebase is configured (`google-services.json` / `GoogleService-Info.plist`).
class PushService {
  PushService._();

  static final instance = PushService._();

  bool _enabled = false;
  String? _token;
  StreamSubscription<String>? _tokenRefreshSub;
  final FlutterLocalNotificationsPlugin _localNotifications =
      FlutterLocalNotificationsPlugin();
  static const AndroidNotificationChannel _channel = AndroidNotificationChannel(
    'activ_default_channel',
    'ACTIV Notifications',
    description: 'Booking and activity notifications',
    importance: Importance.high,
  );

  bool get isEnabled => _enabled;

  /// Invoked on notification tap while the app is in foreground/background.
  /// Data payload (e.g. `{"type": "booking"}`) can be routed by the caller.
  void Function(Map<String, dynamic> data)? onNotificationTap;

  /// Initializes Firebase Messaging. Safe to call more than once.
  Future<void> init() async {
    if (_enabled) return;
    if (kIsWeb) return;
    if (!Platform.isAndroid && !Platform.isIOS) return;

    try {
      if (Firebase.apps.isEmpty) {
        await Firebase.initializeApp();
      }
      FirebaseMessaging.onBackgroundMessage(firebaseMessagingBackgroundHandler);

      await FirebaseMessaging.instance.requestPermission();
      _enabled = true;

      await FirebaseMessaging.instance
          .setForegroundNotificationPresentationOptions(
        alert: true,
        badge: true,
        sound: true,
      );

      await _initLocalNotifications();

      // Foreground messages: show in system tray and route on tap.
      FirebaseMessaging.onMessage.listen((message) {
        _showForegroundNotification(message);
        final data = _data(message);
        if (data.isNotEmpty) onNotificationTap?.call(data);
      });
      FirebaseMessaging.onMessageOpenedApp.listen(_handleOpened);
      FirebaseMessaging.instance.getInitialMessage().then((message) {
        if (message != null) _handleOpened(message);
      });

      await _tokenRefreshSub?.cancel();
      _tokenRefreshSub =
          FirebaseMessaging.instance.onRegistered.listen((newToken) async {
        _token = newToken;
        try {
          await ActivApiClient.instance.registerDevice(
            platform: Platform.isIOS ? 'ios' : 'android',
            token: newToken,
          );
        } catch (_) {}
      });

      await _sync();
    } catch (_) {
      // Firebase not configured (missing google-services.json / GoogleService-Info.plist)
      // or platform channel unavailable on this test build.
      _enabled = false;
    }
  }

  Future<void> _handleOpened(RemoteMessage? message) async {
    if (message == null) return;
    final data = _data(message);
    if (data.isNotEmpty) onNotificationTap?.call(data);
  }

  /// Registers (or refreshes) the push token on the backend.
  Future<void> sync() async {
    if (!_enabled) return;
    await _sync();
  }

  Future<void> _sync() async {
    try {
      await FirebaseMessaging.instance.register();
    } catch (_) {
      // Backend offline or session expired; token will sync on next app start.
    }
  }

  /// Removes the device from the backend on logout.
  Future<void> unregister() async {
    if (!_enabled || _token == null) return;
    try {
      await ActivApiClient.instance.unregisterDevice(_token!);
    } catch (_) {
      // Best effort.
    }
    _token = null;
  }

  Map<String, dynamic> _data(RemoteMessage message) {
    return Map<String, dynamic>.from(message.data);
  }

  Future<void> _initLocalNotifications() async {
    const androidInit = AndroidInitializationSettings('@mipmap/ic_launcher');
    const iosInit = DarwinInitializationSettings();
    const initSettings = InitializationSettings(
      android: androidInit,
      iOS: iosInit,
    );
    await _localNotifications.initialize(initSettings);
    await _localNotifications
        .resolvePlatformSpecificImplementation<
            AndroidFlutterLocalNotificationsPlugin>()
        ?.createNotificationChannel(_channel);
  }

  Future<void> _showForegroundNotification(RemoteMessage message) async {
    final notification = message.notification;
    if (notification == null) return;
    await _localNotifications.show(
      notification.hashCode,
      notification.title,
      notification.body,
      NotificationDetails(
        android: AndroidNotificationDetails(
          _channel.id,
          _channel.name,
          channelDescription: _channel.description,
          importance: Importance.high,
          priority: Priority.high,
          icon: '@mipmap/ic_launcher',
        ),
        iOS: const DarwinNotificationDetails(),
      ),
    );
  }
}
