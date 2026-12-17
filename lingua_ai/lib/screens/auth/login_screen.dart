import 'dart:async' show TimeoutException;

import 'package:http/http.dart' show ClientException;
import '../../services/beta_api.dart';
import '../../widgets/safety_actions.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../../core/routes/app_routes.dart';
import '../../widgets/lugani_auth_form.dart';
import '../../core/localization/language_service.dart';
import '../../services/auth_service.dart';
import '../../services/auth_api_service.dart';
import '../../services/progress_service.dart';

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key});

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final TextEditingController _emailController = TextEditingController();
  final TextEditingController _passwordController = TextEditingController();
  final AuthApiService _apiService = AuthApiService();
  bool _isLoading = false;

  String? _error;

  void _showError(String message) => setState(() => _error = message);

  Future<void> _handleLogin() async {
    if (_isLoading) return;
    final lang = LanguageService();
    final auth = AuthService();
    var session = auth.captureSession();

    final email = _emailController.text.trim();
    final password = _passwordController.text.trim();

    // Local validation first
    final localError = auth.loginLocal(email, password);
    if (localError != null) {
      _showError(lang.getString(localError));
      return;
    }

    setState(() {
      _isLoading = true;
      _error = null;
    });

    try {
      final response = await _apiService.login(email, password);
      if (!mounted || !session.isDataCurrent) return;

      final userData = response['user'] as Map<String, dynamic>;
      // Update session with backend data
      final save = auth.setBackendSession(
        name: userData['name'] as String,
        email: userData['email'] as String,
        token: response['access_token'] as String,
        id: userData['id'] as String,
        targetLanguage: userData['targetLanguage'],
      );
      session = auth.captureSession();
      await save;
      if (!mounted || !session.isDataCurrent) return;

      // Sync progress from backend
      await ProgressService().syncWithBackend();

      if (mounted && session.isDataCurrent) {
        TextInput.finishAutofillContext();
        Navigator.pushNamedAndRemoveUntil(
          context,
          AppRoutes.home,
          (route) => false,
        );
      }
    } catch (e) {
      if (mounted && session.isDataCurrent) {
        _showError(e is ClientException || e is TimeoutException
            ? lang.getString('auth_connection_failed')
            : e.toString().replaceAll('Exception: ', ''));
      }
    } finally {
      if (mounted && session.isDataCurrent) {
        setState(() => _isLoading = false);
      }
    }
  }

  Future<void> _handleGuestLogin() async {
    if (_isLoading) return;
    setState(() {
      _isLoading = true;
      _error = null;
    });
    final auth = AuthService();
    var session = auth.captureSession();

    try {
      final response = await _apiService.loginGuest();
      if (!mounted || !session.isDataCurrent) return;
      final userData = response['user'] as Map<String, dynamic>;
      final save = auth.setGuestSession(
        token: response['access_token'] as String,
        id: userData['id'] as String,
        email: userData['email'] as String,
        name: userData['name'] as String,
      );
      session = auth.captureSession();
      await save;
    } catch (_) {
      if (!mounted || !session.isDataCurrent) return;
      // Server unreachable — fall back to local guest mode
      debugPrint('Guest login backend failed, falling back to local mode.');
      final save = auth.loginAsGuest();
      session = auth.captureSession();
      await save;
    }

    if (mounted && session.isDataCurrent) {
      setState(() => _isLoading = false);
      Navigator.pushNamedAndRemoveUntil(
        context,
        AppRoutes.home,
        (route) => false,
      );
    }
  }

  @override
  void dispose() {
    _emailController.dispose();
    _passwordController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final lang = LanguageService();
    return ListenableBuilder(
      listenable: lang,
      builder: (context, child) => LuganiAuthForm(
        title: lang.getString('sign_in'),
        error: _error,
        showBack: false,
        fields: [
          LuganiAuthField(
            controller: _emailController,
            label: lang.getString('email'),
            hint: AutofillHints.username,
            email: true,
          ),
          LuganiAuthField(
            controller: _passwordController,
            label: lang.getString('password'),
            hint: AutofillHints.password,
            password: true,
            onSubmit: _handleLogin,
          ),
        ],
        actions: [
          TextButton(onPressed: _isLoading ? null : () async {
            final email = _emailController.text.trim();
            if (!email.contains('@')) { _showError(lang.getString('invalid_email_error')); return; }
            final session = AuthService().captureSession();
            if (!await confirmSafetyAction(context, 'recovery_submit', 'recovery_help') ||
                !context.mounted || !session.isCurrent) { return; }
            setState(() => _isLoading = true);
            try {
              final reference = await BetaApi.recovery(email);
              if (context.mounted && session.isCurrent) {
                await showDialog<void>(context: context, builder: (dialog) => AlertDialog(
                  title: Text(lang.getString('recovery_reference')),
                  content: SelectableText(reference),
                  actions: [TextButton(onPressed: () => Navigator.pop(dialog), child: Text(lang.getString('done')))],
                ));
              }
            } catch (_) {
              if (context.mounted && session.isCurrent) _showError(lang.getString('safety_request_failed'));
            } finally {
              if (mounted) setState(() => _isLoading = false);
            }
          }, child: Text(lang.getString('recovery_request'))),

          FilledButton(
            onPressed: _isLoading ? null : _handleLogin,
            child: Text(
              lang.getString(_isLoading ? 'lesson_loading' : 'sign_in'),
            ),
          ),
          const SizedBox(height: 8),
          OutlinedButton(
            onPressed: _isLoading ? null : _handleGuestLogin,
            child: Text(lang.getString('continue_as_guest')),
          ),
          TextButton(
            onPressed: _isLoading
                ? null
                : () => Navigator.pushNamed(context, AppRoutes.register),
            child: Text(lang.getString('create_account')),
          ),
        ],
      ),
    );
  }
}
