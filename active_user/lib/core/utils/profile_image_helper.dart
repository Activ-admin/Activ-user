import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:cached_network_image/cached_network_image.dart';

ImageProvider? getProfileImageProvider(String? photo) {
  if (photo == null || photo.isEmpty) return null;
  final trimmed = photo.trim();
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return CachedNetworkImageProvider(trimmed);
  }
  try {
    return MemoryImage(base64Decode(trimmed));
  } catch (_) {
    return null;
  }
}
