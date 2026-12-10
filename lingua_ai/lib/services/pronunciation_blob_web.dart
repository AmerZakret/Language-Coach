import 'dart:js_interop';

@JS('URL.revokeObjectURL')
external void _revoke(JSString url);

void revokePronunciationBlob(String url) {
  if (url.startsWith('blob:')) _revoke(url.toJS);
}
