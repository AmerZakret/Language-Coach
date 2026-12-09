import 'package:flutter/material.dart';

final _strongScript = RegExp(
  r'[A-Za-z\u00C0-\u024F\u0620-\u063F\u0641-\u064A\u066E-\u06D3]',
);

TextDirection lessonTextDirection(String value) {
  final first = _strongScript.firstMatch(value)?.group(0)?.codeUnitAt(0) ?? 0;
  return first >= 0x0620 ? TextDirection.rtl : TextDirection.ltr;
}
