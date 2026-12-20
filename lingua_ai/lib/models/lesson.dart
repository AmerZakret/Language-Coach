const curriculumLevels = [
  'Beginner', 'Elementary', 'Pre-Intermediate',
  'Intermediate', 'Upper-Intermediate', 'Advanced',
];

bool isLessonLocked(Lesson lesson, List<Lesson> catalog, Set<String> completed) {
  if (completed.contains(lesson.id)) return false;
  const levels = curriculumLevels;
  final index = levels.indexOf(lesson.curriculumLevel);
  if (index <= 0) return false;
  return levels.take(index).any((level) {
    final required = catalog.where((item) =>
        item.targetLanguage == lesson.targetLanguage &&
        item.curriculumLevel == level);
    return required.isEmpty || required.any((item) => !completed.contains(item.id));
  });
}

class Question {
  final String id;
  final String question;
  final List<String> options;
  final String correctAnswer;
  final String type;

  Question({
    required this.id,
    required this.question,
    required this.options,
    required this.correctAnswer,
    required this.type,
  });

  factory Question.fromJson(Map<String, dynamic> json) {
    return Question(
      id: json['id']?.toString() ?? '',
      question:
          json['question'] ??
          json['text'] ??
          '', // Fallback for old 'text' field
      options: List<String>.from(json['options'] ?? []),
      correctAnswer: json['correctAnswer'] ?? '',
      type: json['type'] ?? 'multiple_choice',
    );
  }

  Map<String, dynamic> toJson() {
    return {
      'id': id,
      'question': question,
      'options': options,
      'correctAnswer': correctAnswer,
      'type': type,
    };
  }
}

class Lesson {
  // Lesson API values are codes; display names belong to the language UI.
  static const languageCodes = {'en', 'de', 'es', 'fr', 'ar'};
  final String id;
  final String targetLanguage;
  final String title;
  final String description;
  final String category;
  final String difficulty;
  final String? level;
  String get curriculumLevel {
    final value = level;
    return value == null || value.isEmpty ? difficulty : value;
  }

  final int duration;
  final int xpReward;
  final int? questionCount;
  final LegacyPlacement? curriculum;
  final List<Question> questions;
  final double progress; // 0.0 to 1.0

  Lesson({
    required this.id,
    required this.targetLanguage,
    required this.title,
    required this.description,
    required this.category,
    required this.difficulty,
    this.level,
    required this.duration,
    required this.xpReward,
    this.questionCount,
    this.curriculum,
    required this.questions,
    this.progress = 0.0,
  });

  factory Lesson.fromJson(Map<String, dynamic> json) {
    if (json.containsKey('error') ||
        json['id'] is! String ||
        (json['id'] as String).isEmpty ||
        json['title'] is! String ||
        (json['title'] as String).isEmpty ||
        !languageCodes.contains(json['targetLanguage'])) {
      throw const FormatException('Invalid lesson response');
    }
    return Lesson(
      id: json['id']?.toString() ?? '',
      targetLanguage: json['targetLanguage'] as String,
      title: json['title'] ?? '',
      description: json['description'] ?? '',
      category:
          json['category'] ??
          json['type'] ??
          'Vocabulary', // Fallback for 'type'
      difficulty:
          json['difficulty'] ??
          json['level'] ??
          'Beginner', // Fallback for 'level'
      level: json['level'] is String ? json['level'] as String : null,
      duration:
          json['duration'] ??
          json['durationMinutes'] ??
          0, // Fallback for 'durationMinutes'
      xpReward: json['xpReward'] ?? 0,
      questionCount: json['questionCount'] is int ? json['questionCount'] as int : null,
      curriculum: LegacyPlacement.parse(json['curriculum']),
      questions:
          (json['questions'] as List?)
              ?.map((q) => Question.fromJson(q))
              .toList() ??
          [],
      progress: (json['progress']?.toDouble()) ?? 0.0,
    );
  }

  Map<String, dynamic> toJson() {
    return {
      'id': id,
      'targetLanguage': targetLanguage,
      'title': title,
      'description': description,
      'category': category,
      'difficulty': difficulty,
      if (level != null) 'level': level,
      'duration': duration,
      'xpReward': xpReward,
      if (questionCount != null) 'questionCount': questionCount,
      if (curriculum != null) 'curriculum': curriculum!.toJson(),
      'questions': questions.map((q) => q.toJson()).toList(),
      'progress': progress,
    };
  }
}

class LegacyPlacement {
  const LegacyPlacement(this.courseId, this.unitId, this.order);

  final String courseId;
  final String unitId;
  final int order;

  static LegacyPlacement? parse(Object? value) {
    if (value case {
      'courseId': final String courseId,
      'unitId': final String unitId,
      'order': final int order,
      'checkpoint': 'unavailable',
      'skipTest': 'unavailable',
    } when courseId.isNotEmpty && unitId.isNotEmpty && order > 0) {
      return LegacyPlacement(courseId, unitId, order);
    }
    return null;
  }

  Map<String, dynamic> toJson() => {
    'courseId': courseId,
    'unitId': unitId,
    'order': order,
    'checkpoint': 'unavailable',
    'skipTest': 'unavailable',
  };
}
