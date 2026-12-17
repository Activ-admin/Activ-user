import 'package:flutter/material.dart';
import 'package:activ_user_app/core/network/activ_api_client.dart';
import 'package:activ_user_app/core/constants/app_colors.dart';
import 'package:activ_user_app/shared/widgets/widgets.dart';

class FaqsScreen extends StatefulWidget {
  const FaqsScreen({super.key});

  @override
  State<FaqsScreen> createState() => _FaqsScreenState();
}

class _FaqsScreenState extends State<FaqsScreen> {
  List<Map<String, String>> _faqs = [];
  bool _isLoading = true;
  bool _failed = false;

  @override
  void initState() {
    super.initState();
    _loadFaqs();
  }

  Future<void> _loadFaqs() async {
    setState(() {
      _isLoading = true;
    });
    try {
      final rows = await ActivApiClient.instance.getFaqs();
      if (!mounted) return;
      setState(() {
        _faqs = rows.whereType<Map>().map((row) => {
          'question': row['question'].toString(),
          'answer': row['answer'].toString(),
        }).toList();
        _failed = false;
        _isLoading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _failed = true;
        _isLoading = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    return AppBackground(
      showGradient: false,
      child: Scaffold(
        backgroundColor: Colors.transparent,
        appBar: const AppHeader(title: 'FAQs'),
        body: SafeArea(
          child: _isLoading
              ? const Center(
                  child: CircularProgressIndicator(color: AppColors.primary),
                )
              : _failed
              ? Center(child: Column(mainAxisSize: MainAxisSize.min, children: [
                  const Text('Could not load FAQs.'),
                  TextButton(onPressed: _loadFaqs, child: const Text('Retry')),
                ]))
              : _faqs.isEmpty
              ? const _FaqEmptyView()
              : ListView.separated(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 24.0,
                    vertical: 18.0,
                  ),
                  itemCount: _faqs.length,
                  separatorBuilder: (context, index) =>
                      const SizedBox(height: 16),
                  itemBuilder: (context, index) {
                    final faq = _faqs[index];
                    return _FaqItem(
                      number: index + 1,
                      question: faq['question'] ?? '',
                      answer: faq['answer'] ?? '',
                      isInitiallyExpanded: index == 0,
                    );
                  },
                ),
        ),
      ),
    );
  }
}

class _FaqEmptyView extends StatelessWidget {
  const _FaqEmptyView();

  @override
  Widget build(BuildContext context) {
    return Center(
      child: AppText.medium(
        'No FAQs available right now.',
        color: AppColors.grey99,
      ),
    );
  }
}

class _FaqItem extends StatefulWidget {
  final int number;
  final String question;
  final String answer;
  final bool isInitiallyExpanded;

  const _FaqItem({
    required this.number,
    required this.question,
    required this.answer,
    this.isInitiallyExpanded = false,
  });

  @override
  State<_FaqItem> createState() => _FaqItemState();
}

class _FaqItemState extends State<_FaqItem> {
  late bool _isExpanded;

  @override
  void initState() {
    super.initState();
    _isExpanded = widget.isInitiallyExpanded;
  }

  @override
  Widget build(BuildContext context) {
    return AppCard(
      color: AppColors.blackColor2,
      padding: const EdgeInsets.symmetric(horizontal: 26, vertical: 24),
      borderRadius: 8,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          GestureDetector(
            onTap: () {
              setState(() {
                _isExpanded = !_isExpanded;
              });
            },
            behavior: HitTestBehavior.opaque,
            child: Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(
                  child: AppText(
                    '${widget.number}. ${widget.question}',
                    color: AppColors.textPrimary,
                    fontSize: 16,
                    fontWeight: FontWeight.w400,
                    height: 1.25,
                    letterSpacing: 0,
                    textAlign: TextAlign.center,
                  ),
                ),
                Icon(
                  _isExpanded
                      ? Icons.keyboard_arrow_up
                      : Icons.keyboard_arrow_down,
                  color: AppColors.textPrimary,
                  size: 20,
                ),
              ],
            ),
          ),
          if (_isExpanded) ...[
            const SizedBox(height: 16),
            AppText(
              widget.answer,
              color: AppColors.greyBorder,
              fontSize: 15,
              height: 1.35,
            ),
          ],
        ],
      ),
    );
  }
}
