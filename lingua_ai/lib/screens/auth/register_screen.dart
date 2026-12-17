import 'dart:async' show TimeoutException;

import 'package:http/http.dart' show ClientException;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../../core/routes/app_routes.dart';
import '../../widgets/lugani_auth_form.dart';
import '../../core/localization/language_service.dart';
import '../../services/auth_service.dart';
import '../../services/auth_api_service.dart';
import '../../services/progress_service.dart';

class RegisterScreen extends StatefulWidget {
  const RegisterScreen({super.key});

  @override
  State<RegisterScreen> createState() => _RegisterScreenState();
}

class _RegisterScreenState extends State<RegisterScreen> {
  final TextEditingController _nameController = TextEditingController();
  final TextEditingController _emailController = TextEditingController();
  final TextEditingController _passwordController = TextEditingController();
  final TextEditingController _confirmPasswordController =
      TextEditingController();
  final AuthApiService _apiService = AuthApiService();
  bool _isLoading = false;

  String? _error;

  void _showError(String message) => setState(() => _error = message);

  Future<void> _handleRegister() async {
    if (_isLoading) return;
    final lang = LanguageService();
    final auth = AuthService();
    var session = auth.captureSession();

    final name = _nameController.text.trim();
    final email = _emailController.text.trim();
    final password = _passwordController.text.trim();
    final confirmPassword = _confirmPasswordController.text.trim();

    // Local validation first
    final localError = auth.registerLocal(
      name,
      email,
      password,
      confirmPassword,
    );
    if (localError != null) {
      _showError(lang.getString(localError));
      return;
    }

    setState(() {
      _isLoading = true;
      _error = null;
    });

    try {
      final response = await _apiService.register(name, email, password);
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

      // Sync progress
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

  @override
  void dispose() {
    _nameController.dispose();
    _emailController.dispose();
    _passwordController.dispose();
    _confirmPasswordController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final lang = LanguageService();
    return ListenableBuilder(
      listenable: lang,
      builder: (context, child) => LuganiAuthForm(
        title: lang.getString('create_account'),
        error: _error,
        showBack: true,
        fields: [
          LuganiAuthField(
            controller: _nameController,
            label: lang.getString('full_name'),
            hint: AutofillHints.name,
          ),
          LuganiAuthField(
            controller: _emailController,
            label: lang.getString('email'),
            hint: AutofillHints.username,
            email: true,
          ),
          LuganiAuthField(
            controller: _passwordController,
            label: lang.getString('password'),
            hint: AutofillHints.newPassword,
            password: true,
          ),
          LuganiAuthField(
            controller: _confirmPasswordController,
            label: lang.getString('confirm_password'),
            hint: AutofillHints.newPassword,
            password: true,
            onSubmit: _handleRegister,
          ),
        ],
        actions: [
          FilledButton(
            onPressed: _isLoading ? null : _handleRegister,
            child: Text(
              lang.getString(_isLoading ? 'lesson_loading' : 'register'),
            ),
          ),
          TextButton(
            onPressed: _isLoading ? null : () => Navigator.pop(context),
            child: Text(lang.getString('sign_in')),
          ),
        ],
      ),
    );
  }
}
