import 'auth_service.dart';

class PracticeDrafts<T> {
  final _drafts = <String, T>{};
  int? _sessionVersion;

  Map<String, T> _forSession() {
    final version = AuthService().sessionVersion;
    if (_sessionVersion != version) {
      _drafts.clear();
      _sessionVersion = version;
    }
    return _drafts;
  }

  T? read(String language) => _forSession()[language];

  void write(String language, T draft) => _forSession()[language] = draft;
}
