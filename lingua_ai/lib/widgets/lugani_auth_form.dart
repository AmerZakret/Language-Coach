import 'package:flutter/material.dart';
import '../core/localization/language_service.dart';
import '../core/theme/app_theme.dart';
import 'lugani_brand.dart';

class LuganiAuthForm extends StatelessWidget {
  const LuganiAuthForm({
    super.key,
    required this.title,
    required this.fields,
    required this.actions,
    required this.error,
    this.showBack = false,
  });

  final String title;
  final List<Widget> fields;
  final List<Widget> actions;
  final String? error;
  final bool showBack;

  @override
  Widget build(BuildContext context) {
    final lang = LanguageService();
    return Scaffold(
      appBar: AppBar(
        automaticallyImplyLeading: showBack,
        backgroundColor: Colors.transparent,
        actions: [
          TextButton(
            onPressed: lang.toggleLanguage,
            child: Text(lang.currentLanguage.toUpperCase()),
          ),
        ],
      ),
      body: SafeArea(
        top: false,
        child: Align(
          alignment: Alignment.topCenter,
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 480),
            child: ListView(
              padding: const EdgeInsets.fromLTRB(22, 12, 22, 24),
              children: [
                const Align(
                  alignment: AlignmentDirectional.centerStart,
                  child: LuganiBrand(width: 150),
                ),
                const SizedBox(height: 24),
                Semantics(
                  header: true,
                  child: Text(title, style: AppTheme.editorial(32)),
                ),
                const SizedBox(height: 16),
                if (error != null) ...[
                  Semantics(
                    liveRegion: true,
                    child: Container(
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: AppTheme.errorSurface,
                        borderRadius: BorderRadius.circular(10),
                      ),
                      child: Text(
                        error!,
                        style: TextStyle(color: AppTheme.error),
                      ),
                    ),
                  ),
                  const SizedBox(height: 12),
                ],
                AutofillGroup(
                  onDisposeAction: AutofillContextAction.cancel,
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      for (final field in fields)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 12),
                          child: field,
                        ),
                    ],
                  ),
                ),
                const SizedBox(height: 4),
                ...actions,
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class LuganiAuthField extends StatelessWidget {
  const LuganiAuthField({
    super.key,
    required this.controller,
    required this.label,
    required this.hint,
    this.password = false,
    this.email = false,
    this.onSubmit,
  });

  final TextEditingController controller;
  final String label;
  final String hint;
  final bool password;
  final bool email;
  final VoidCallback? onSubmit;

  @override
  Widget build(BuildContext context) => TextFormField(
    controller: controller,
    decoration: InputDecoration(labelText: label),
    autofillHints: [hint],
    keyboardType: email ? TextInputType.emailAddress : null,
    autocorrect: !password && !email,
    enableSuggestions: !password,
    obscureText: password,
    textInputAction: onSubmit == null
        ? TextInputAction.next
        : TextInputAction.done,
    onFieldSubmitted: onSubmit == null ? null : (_) => onSubmit!(),
  );
}
