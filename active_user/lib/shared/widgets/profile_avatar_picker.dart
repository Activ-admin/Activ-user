import 'dart:convert';
import 'dart:typed_data';
import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:activ_user_app/core/constants/app_colors.dart';
import 'package:activ_user_app/core/storage/shared_pref_service.dart';
import 'package:activ_user_app/core/utils/profile_image_helper.dart';
import 'package:activ_user_app/shared/widgets/app_text.dart';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import 'package:image_cropper/image_cropper.dart';
import 'package:activ_user_app/core/constants/app_assets.dart';
import 'package:activ_user_app/shared/widgets/app_svg.dart';

class ProfileAvatarPicker extends StatefulWidget {
  final double size;
  final ValueChanged<String?>? onImageChanged;

  const ProfileAvatarPicker({super.key, this.size = 86, this.onImageChanged});

  @override
  State<ProfileAvatarPicker> createState() => _ProfileAvatarPickerState();
}

class _ProfileAvatarPickerState extends State<ProfileAvatarPicker> {
  Uint8List? _selectedImageBytes;
  String? _savedBase64;
  final ImagePicker _picker = ImagePicker();

  @override
  void initState() {
    super.initState();
    _savedBase64 = SharedPrefService.profilePhotoBase64;
  }

  Future<void> _pickImage(ImageSource source, BuildContext sheetContext) async {
    Navigator.pop(sheetContext);

    final XFile? image = await _picker.pickImage(
      source: source,
      imageQuality: 80,
      maxWidth: 800,
      maxHeight: 800,
    );

    if (image == null) return;
    if (!mounted) return;

    // image_cropper's web dialog needs a localized BuildContext, which isn't
    // reliably available from this picker in the current web route tree. The
    // picker already limits dimensions and quality, so save its bytes directly
    // on web and keep native cropping on Android/iOS.
    if (kIsWeb) {
      try {
        final bytes = await image.readAsBytes();
        if (!mounted) return;
        final encoded = base64Encode(bytes);
        setState(() {
          _selectedImageBytes = bytes;
          _savedBase64 = encoded;
        });
        widget.onImageChanged?.call(encoded);
      } catch (error) {
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(content: Text('Unable to load image: $error')),
          );
        }
      }
      return;
    }

    CroppedFile? croppedImage;
    try {
      croppedImage = await ImageCropper().cropImage(
        sourcePath: image.path,
        maxWidth: 512,
        maxHeight: 512,
        compressFormat: ImageCompressFormat.jpg,
        compressQuality: 85,
        uiSettings: [
          AndroidUiSettings(
            toolbarTitle: 'Crop Photo',
            toolbarColor: const Color(0xFF1A1A1A),
            toolbarWidgetColor: Colors.white,
            backgroundColor: const Color(0xFF1A1A1A),
            initAspectRatio: CropAspectRatioPreset.square,
            lockAspectRatio: true,
            hideBottomControls: true,
            cropStyle: CropStyle.circle,
          ),
          IOSUiSettings(
            title: 'Crop Photo',
            cropStyle: CropStyle.circle,
            aspectRatioLockEnabled: true,
            resetButtonHidden: true,
          ),
        ],
      );
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Unable to crop image: $error')),
        );
      }
      return;
    }

    if (croppedImage == null) return;

    final bytes = await croppedImage.readAsBytes();
    final base64 = base64Encode(bytes);

    if (!mounted) return;
    setState(() {
      _selectedImageBytes = bytes;
      _savedBase64 = base64;
    });

    widget.onImageChanged?.call(base64);
  }

  void _removeImage() {
    Navigator.pop(context);

    setState(() {
      _selectedImageBytes = null;
      _savedBase64 = null;
    });

    widget.onImageChanged?.call(null);
  }

  void _showImagePickerSheet() {
    showModalBottomSheet(
      context: context,
      backgroundColor: const Color(0xFF1A1A1A),
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(22)),
      ),
      builder: (sheetContext) {
        return SafeArea(
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 16),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                _sheetItem(
                  icon: Icons.camera_alt_outlined,
                  title: 'Take Photo',
                  onTap: () => _pickImage(ImageSource.camera, sheetContext),
                ),
                _sheetItem(
                  icon: Icons.photo_library_outlined,
                  title: 'Choose from Gallery',
                  onTap: () => _pickImage(ImageSource.gallery, sheetContext),
                ),
                if (_selectedImageBytes != null || _savedBase64 != null)
                  _sheetItem(
                    icon: Icons.delete_outline,
                    title: 'Remove Photo',
                    color: Colors.redAccent,
                    onTap: _removeImage,
                  ),
              ],
            ),
          ),
        );
      },
    );
  }

  Widget _sheetItem({
    required IconData icon,
    required String title,
    required VoidCallback onTap,
    Color color = Colors.white,
  }) {
    return ListTile(
      leading: Icon(icon, color: color),
      title: Text(title, style: TextStyle(color: color, fontSize: 15)),
      onTap: onTap,
    );
  }

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: _showImagePickerSheet,
      child: Column(
        children: [
          CircleAvatar(
            radius: widget.size / 2,
            backgroundColor: AppColors.lightGrey,
            backgroundImage: _selectedImageBytes != null
                ? MemoryImage(_selectedImageBytes!)
                : getProfileImageProvider(_savedBase64),
            child: _selectedImageBytes == null && getProfileImageProvider(_savedBase64) == null
                ? AppSvg(
                    AppAssets.navProfile,
                    width: 70,
                    height: 70,
                    color: Colors.grey,
                  )
                : null,
          ),
          const SizedBox(height: 12),

          AppText.medium(
            'Change Profile Photo',
            fontSize: 18,
            color: AppColors.textPrimary,
          ),
        ],
      ),
    );
  }
}
