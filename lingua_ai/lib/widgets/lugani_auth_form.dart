import 'package:flutter/material.dart';

import '../core/localization/language_service.dart';
import '../core/theme/app_theme.dart';
import '../core/theme/lugani_motion.dart';
import '../screens/welcome/entry_flow.dart';
import '../screens/welcome/welcome_art.dart';
import '../screens/welcome/welcome_copy.dart';
import '../services/theme_service.dart';

/// Lugani sign-in and registration layout: illustrated stage beside a focused
/// form on wide screens, and a compact keyboard-aware form on phones.
class LuganiAuthForm extends StatelessWidget {
  const LuganiAuthForm({
    super.key,
    required this.title,
    required this.fields,
    required this.actions,
    required this.error,
    this.subtitle,
    this.showBack = false,
    this.footer = const [],
  });

  final String title;
  final String? subtitle;
  final List<Widget> fields;
  final List<Widget> actions;
  final List<Widget> footer;
  final String? error;
  final bool showBack;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: Listenable.merge([LanguageService(), ThemeService()]),
      builder: (context, _) => Scaffold(
        body: SafeArea(
          child: LayoutBuilder(
            builder: (context, box) {
              final wide = box.maxWidth >= 860;
              final header = EntryHeader(
                leading: Navigator.canPop(context)
                    ? IconButton(
                        tooltip: welcomeCopy('back'),
                        onPressed: () => Navigator.maybePop(context),
                        icon: const Icon(Icons.arrow_back_rounded),
                      )
                    : null,
              );
              final form = _form(context);
              if (!wide) {
                return Column(
                  children: [
                    header,
                    Expanded(
                      child: SingleChildScrollView(
                        keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
                        padding: const EdgeInsets.fromLTRB(22, 8, 22, 24),
                        child: Center(
                          child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 460), child: form),
                        ),
                      ),
                    ),
                  ],
                );
              }
              return Column(
                children: [
                  header,
                  Expanded(
                    child: Padding(
                      padding: const EdgeInsets.fromLTRB(24, 4, 24, 24),
                      child: Row(
                        children: [
                          const Expanded(flex: 5, child: WelcomeArt()),
                          const SizedBox(width: 32),
                          Expanded(
                            flex: 4,
                            child: SingleChildScrollView(
                              child: Center(
                                child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 440), child: form),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ],
              );
            },
          ),
        ),
      ),
    );
  }

  Widget _form(BuildContext context) => LuganiEntrance(
        duration: LuganiMotion.page,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Semantics(header: true, child: Text(title, style: AppTheme.editorial(32))),
            if (subtitle != null) ...[
              const SizedBox(height: 6),
              Text(subtitle!, style: TextStyle(color: AppTheme.textSecondary, height: 1.4)),
            ],
            const SizedBox(height: 22),
            AutofillGroup(
              onDisposeAction: AutofillContextAction.cancel,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  for (final field in fields) Padding(padding: const EdgeInsets.only(bottom: 14), child: field),
                ],
              ),
            ),
            LuganiSizeChange(
              child: error == null
                  ? const SizedBox(width: double.infinity)
                  : Padding(padding: const EdgeInsets.only(bottom: 12), child: EntryMessage(error!)),
            ),
            ...actions,
            ...footer,
          ],
        ),
      );
}

class LuganiAuthField extends StatefulWidget {
  const LuganiAuthField({
    super.key,
    required this.controller,
    required this.label,
    required this.hint,
    this.password = false,
    this.email = false,
    this.onSubmit,
    this.errorText,
    this.helperText,
    this.focusNode,
  });

  final TextEditingController controller;
  final String label;
  final String hint;
  final bool password;
  final bool email;
  final VoidCallback? onSubmit;
  final String? errorText;
  final String? helperText;
  final FocusNode? focusNode;

  @override
  State<LuganiAuthField> createState() => _LuganiAuthFieldState();
}

class _LuganiAuthFieldState extends State<LuganiAuthField> {
  bool _visible = false;

  @override
  Widget build(BuildContext context) {
    final password = widget.password;
    return TextFormField(
      controller: widget.controller,
      focusNode: widget.focusNode,
      decoration: InputDecoration(
        labelText: widget.label,
        floatingLabelBehavior: FloatingLabelBehavior.always,
        floatingLabelStyle: const TextStyle(fontSize: 17),
        errorText: widget.errorText,
        errorMaxLines: 3,
        helperText: widget.helperText,
        helperMaxLines: 2,
        suffixIcon: password
            ? IconButton(
                tooltip: welcomeCopy(_visible ? 'hidePassword' : 'showPassword'),
                isSelected: _visible,
                onPressed: () => setState(() => _visible = !_visible),
                icon: Icon(_visible ? Icons.visibility_off_outlined : Icons.visibility_outlined),
              )
            : null,
      ),
      autofillHints: [widget.hint],
      keyboardType: widget.email
          ? TextInputType.emailAddress
          : password
              ? TextInputType.visiblePassword
              : TextInputType.name,
      textDirection: widget.email || password ? TextDirection.ltr : null,
      autocorrect: !password && !widget.email,
      enableSuggestions: !password && !widget.email,
      obscureText: password && !_visible,
      textInputAction: widget.onSubmit == null ? TextInputAction.next : TextInputAction.done,
      onFieldSubmitted: widget.onSubmit == null ? null : (_) => widget.onSubmit!(),
    );
  }
}
