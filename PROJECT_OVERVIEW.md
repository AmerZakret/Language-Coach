# LinguaAI Project Overview

Welcome to the **LinguaAI** project documentation. LinguaAI is a modern language learning application designed specifically for Turkish users aiming to learn and practice English. 

This document serves as the central source of truth for the project's architecture, data flows, security decisions, and roadmap.

---

## 1. System Architecture

LinguaAI is built using a modern, decoupled client-server architecture to ensure scalability, security, and a seamless user experience.

- **Flutter Mobile App (Frontend):** 
  The cross-platform mobile application providing the core user interface. It handles user interactions, local state management (via `SharedPreferences` and `ChangeNotifier`), and caching to provide offline capabilities.
  
- **React Web App (Frontend):**
  A responsive React frontend built using Vite and TypeScript that mirrors the mobile dashboard, lessons curriculum, flashcards, writing practice, and AI Coach.

- **NestJS Backend (API Server):** 
  A robust Node.js backend built with the NestJS framework. It serves as the secure middleman between the frontend apps, the database, and third-party APIs. It handles routing, validation, and business logic.
  
- **MongoDB Atlas (Database):** 
  A cloud-hosted NoSQL database used to store persistent user data, lesson content, progress tracking, and AI Coach conversation history.

- **Python Whisper Service (Pronunciation API):**
  A lightweight FastAPI service executing `faster-whisper` for transcribing audio recordings to evaluate user pronunciation and calculate speech correctness score.
  
- **Google Gemini AI API:** 
  The generative AI engine powering the "AI Coach" feature. It provides grammar corrections, conversational practice, and tailored learning tips.

---

## 2. Core Data Flows

### Login / Register Flow
1. The user enters their credentials in the Flutter app.
2. The app sends a POST request to the NestJS backend (`/auth/login` or `/auth/register`).
3. The backend validates the input, authenticates the user, and returns a JSON response (along with dummy tokens for now).
4. The Flutter app saves the session data locally in `SharedPreferences` to keep the user logged in across app restarts.

### Lesson Loading
1. The Flutter app requests the lesson catalog from the NestJS backend via a GET request (`/lessons`).
2. The backend fetches the lessons from MongoDB and returns them to the app.
3. The app caches these lessons or relies on local dummy data if the backend is unreachable.

### Lesson Completion & Progress Sync
1. When a user completes a lesson, the Flutter `ProgressService` immediately updates the UI locally.
2. The `ProgressApiService` asynchronously sends a POST request (`/progress/:userId/complete-lesson`) to the backend.
3. The backend updates the user's progress record in MongoDB (e.g., adding XP, updating streaks).
4. If the backend is offline, the app retains the progress locally until the next successful sync.

### AI Coach Message Flow
1. The user types an English sentence into the AI Coach screen in Flutter.
2. The Flutter app sends a POST request to the NestJS backend (`/ai-coach/chat`) containing the user's ID, message, and preferred UI language.
3. The backend receives the request, injects a system prompt instructing the AI to act as a supportive English teacher, and forwards the request to the Google Gemini API.
4. Gemini processes the text, generates a conversational reply, and formulates a grammar correction if necessary.
5. The backend receives Gemini's response, saves the entire interaction to MongoDB (for conversation history), and returns the parsed JSON to Flutter.
6. Flutter displays the AI's response and any grammar corrections directly in the chat UI.

---

## 3. Security: Why the AI API Key is Backend-Only

A critical architectural decision was made to **never** store the Google Gemini API key inside the Flutter application. 

If an API key is bundled into a mobile app, malicious users can extract it by reverse-engineering the APK/IPA file, leading to unauthorized usage, data breaches, and massive financial bills. 

By keeping the Gemini API key safely tucked away in the NestJS backend's `.env` file, the Flutter app simply asks the backend to communicate with the AI. The backend securely holds the keys, validates all incoming traffic, and enforces rate limits and safety rules before ever talking to Gemini.

---

## 4. Offline Fallback & Resilience

LinguaAI is designed with professional-grade resilience to run smoothly under unstable network conditions:

- **Local Storage & SharedPreferences Caching**: Stores user session details, themes, stats, and caches fetched lessons and community feeds. When offline, users immediately load lessons and flashcards from local cache.
- **Chronological Mutation Queueing**: Creating/updating/deleting flashcards, submitting card reviews, and completing lessons offline automatically updates the local interface instantly and queues the mutations chronologically.
- **Auto-Sync & ID Mapping**: As soon as connection is restored, the client worker drains the queue in order. Temporary IDs generated offline (e.g. `local_123`) are automatically mapped to final MongoDB ObjectIds returned by the backend, rewriting any dependent subsequent actions in the queue to maintain data integrity.
- **Friendly Offline Block Screens**: Features requiring live AI processing (AI Coach, Writing practice, Pronunciation practice) display beautifully styled connection warning overlays, disabling forms and submissions. Banners on the community screen notify users they are viewing cached data and disable posting/liking.

---

## 5. Language Support & Localization

LinguaAI is explicitly tailored for Turkish speakers learning English:
- **English Target:** The core curriculum and AI practice revolve around mastering the English language.
- **UI Localization (English / Turkish):** The user can seamlessly toggle the entire application's interface between English and Turkish. This is managed by the local `LanguageService`.
- **Bilingual AI Coach:** When the UI is set to Turkish, the AI Coach is instructed to provide grammar explanations and error feedback in Turkish, ensuring beginner students fully understand their mistakes.

---

## 6. Current Implemented Features

- [x] **Modular Architecture:** Clean separation of UI, Services, and Theming on Flutter (Mobile) and React + Vite (Web).
- [x] **Production Authentication:** Real JWT-based authentication, password hashing with bcrypt, and dynamic session-isolated guest logins.
- [x] **Home Dashboard:** Displays current XP, streak, levels, and daily learning goals.
- [x] **Lesson System:** Categorized vocabulary and grammar lessons with automatic local caching.
- [x] **Progress Tracking:** XP accumulation and lesson completions dynamically synced between local storage and backend.
- [x] **Flashcards Spaced-Repetition**: Add, update, delete, and review flashcards offline (SM-2 scheduler running locally) with auto-sync on reconnect.
- [x] **AI Coach Conversation**: Real-time conversational practice with Gemini AI, dynamic grammar suggestions, and chat history sync across Web and Mobile.
- [x] **Writing Practice**: AI assessment of essay/topic writing, scoring spelling/grammar/clarity out of 100.
- [x] **Pronunciation Practice**: Python FastAPI Whisper service transcribes speech recordings, scores correctness via similarity distance, and receives Gemini encouragement.
- [x] **Community Feed**: Multi-user feed displaying shared learning tips, with image attachments and real-time likes.

---

## 7. Future Roadmap

- [ ] **Expanded Curriculum:** Populate the database with hundreds of structured lessons across different CEFR levels (A1 to C2).
- [ ] **Admin Panel:** Create a content management dashboard for administrators to easily add, edit, or remove lessons without modifying code.
- [ ] **AI-driven Course Customization**: Automatically select topics and flashcards for a user based on their specific weaknesses found in AI Coach conversations.


## Managed learning on MongoDB

Published courses use explicit authoring IDs. A `learningcourses` document contains ordered unit records, lesson references, unit prerequisites and revisioned assessment definitions. An existing `lessons` record joins a managed course only when its delivery is `managed` and its `learningCourseId`, `learningUnitId`, language and level match the authored membership. Lesson content has a positive `contentRevision`. Course and unit references use author-assigned IDs. The validation order rejects forward and circular dependencies. Required lessons can depend on earlier required lessons. Optional lessons can depend on earlier available content and never gate the checkpoint.

The legacy catalog keeps its existing identifiers, level grouping, bundled exercises, completions and offline queue. Editorial mappings require explicit review before adopting managed course membership. New published content should use fresh identities. Existing records can remain legacy indefinitely. There is no automatic conversion or course publication during application startup.

The legacy `GET /lessons` list optionally returns `curriculum` metadata with a stable compatibility course ID, unit ID and assessment availability. The checked-in mapping uses the seed's language, level and authored order. A stored lesson receives metadata only when its identity, language, level and order still agree with that source. Unrecognized or locally edited records retain the existing level-based presentation. A compatibility unit has no protected assessment bank. The lesson detail, legacy gating and completion contracts are unchanged.

From `lingua_ai_backend`, run `node -r ts-node/register scripts/audit-legacy-curriculum.ts --dry-run` to validate the repository mapping and print an inventory. The audit requires no database. Topic suggestions in `src/lessons/data/legacy-unit-proposals.json` are inactive editorial notes. Publish any future managed course only after its prerequisites, objectives, revisioned assessment banks and compatibility with historical progress have been approved.

Authenticated APIs are under `/progress/learning`.

| Method and suffix | Contract |
| --- | --- |
| `GET /courses?targetLanguage=en` | Course and unit metadata, enrollment status, authoritative requirements, lesson progress, available assessments and next required lesson. |
| `POST /courses/:courseId/enroll` | Empty body. Idempotent self-enrollment for published open courses. Restricted courses require provisioned membership. |
| `POST /courses/:courseId/attempts` | `unitId`, `kind`, `lessonId` for lessons, and the previous finalized `retryOf` for a deliberate retry. Reopens an existing eligible attempt. |
| `POST /attempts/:id/answer` | Exercise ID, revision, typed answer kind and choice index. An identical replay returns current state. Conflicting answers are rejected. |
| `POST /attempts/:id/finish` | Empty body. Returns a durable result after all answers. Repeated Finish returns the same stored attempt. |
| `GET /courses/:courseId/history?before=...` | The learner's finalized attempts in reverse order, 30 at a time. Used scores are integer basis points. |

The managed client presents one exercise at a time. The server evaluates `single_choice` revision 1, including the seven existing choice-based lesson labels. Choice options and localized prompt text are public to an eligible attempt. Answer keys stay in MongoDB until an explicitly checked lesson answer permits feedback. Checkpoints and skip tests return no question solutions. Future exercise kinds need an explicit payload validator, safe public serializer, authoritative evaluator, revision rules and accessibility design. UI labels alone do not define evidence for passing.

Managed lessons pass at 70% and assessments at 80%. Thresholds use integer comparisons before formatting. A checkpoint requires all required lessons to pass. A passing checkpoint or skip test grants unit progression. A skip pass leaves lesson history and ordinary lesson XP unchanged. Finalized attempts retain the learner, epoch, timeline and content revision. The existing MongoDB replica-set transaction fence commits the managed lesson pass to the same unique progress ledger and applies XP and level updates atomically. Account deletion includes learning attempts. A progress reset advances the existing epoch, invalidating previous attempt IDs while preserving enrollment.

Managed metadata can be cached within the learner and timeline scope. Starting, checking and finalizing protected content requires connectivity. Ambiguous replies reconcile by reopening the same attempt or replaying the identical answer or Finish. Legacy offline lessons and sync continue to use the existing queue. The release must provision the new managed collections and indexes through the normal database operator process before activating authored content in a verify-only production environment. This package ran against a disposable MongoDB replica set.

The managed catalog returns nullable `progress` metadata on lessons, checkpoints and skip tests. When the learner can resume a current attempt, `answered` counts stored answers and `total` is the number of exercises. The projection uses the current progress epoch, data timeline and content revision. Completed attempts remain in history, and superseded drafts do not appear as resumable. The catalog exposes approved localized text fields and progress counts without exercise payloads.
