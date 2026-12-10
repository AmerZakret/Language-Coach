import 'dart:io';
import 'package:path_provider/path_provider.dart';

/// A take owns one known file in a newly allocated app temporary directory.
class PronunciationTake {
  final Directory _directory;
  final String _resolvedPath;
  PronunciationTake._(this._directory, this._resolvedPath);

  static Future<PronunciationTake> create({Directory? temporaryRoot}) async {
    final root = temporaryRoot ?? await getTemporaryDirectory();
    final directory = await Directory(root.path).createTemp('lugani-pronunciation-');
    return PronunciationTake._(directory, await directory.resolveSymbolicLinks());
  }

  String get path => '${_directory.path}${Platform.pathSeparator}take.m4a';

  Future<void> discard() async {
    if (await FileSystemEntity.type(_directory.path, followLinks: false) != FileSystemEntityType.directory ||
        await _directory.resolveSymbolicLinks() != _resolvedPath) {
      return;
    }
    final type = await FileSystemEntity.type(path, followLinks: false);
    if (type == FileSystemEntityType.file) await File(path).delete();
    // A nonempty directory is preserved instead of deleting other files.
    if (await _directory.list(followLinks: false).isEmpty) await _directory.delete();
  }
}
