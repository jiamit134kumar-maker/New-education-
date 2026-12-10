export interface BannerTimingSlot {
  id: string;
  label: string;
  enabled: boolean;
  timing: string;
  is_default?: boolean;
}

export interface LiveBanner {
  site_name: string;
  today_status: 'Open' | 'Closed';
  morning_timing: string;
  evening_timing: string;
  today_notice: string;
  updated_at: number;
  slots?: BannerTimingSlot[];
}

export interface PromoBanner {
  id: string;
  image_url: string;
  public_id?: string;
  link_url?: string;
  created_at: number;
}

export type StudentStatus = 'active' | 'frozen' | 'exited';

export interface StudentProfile {
  uid: string;
  user_code: string;
  email: string;
  full_name: string;
  class_id: string;
  mobile_number: string;
  avatar_url: string;
  chat_password_hash: string;
  status: StudentStatus;
  frozen_until: number | null;
  exited_at: number | null;
  progress_score: number;
  weekly_score: number;
  progress_trend: 'up' | 'down' | 'flat';
  joined_at: number;
  user_code_locked?: boolean;
  total_test_score?: number;
  last_hw_date?: string;
  hw_streak_days?: number;
  last_hw_milestone_awarded?: number;
}

export interface ActivityPoint {
  date: string; // YYYY-MM-DD
  score: number; // 0-100 cumulative/daily activity score
}

export type SubjectIconKey =
  | 'calculator'
  | 'flask'
  | 'book'
  | 'globe'
  | 'languages'
  | 'atom'
  | 'pen';

export interface SubjectItem {
  id: string;
  name: string;
  icon_key: SubjectIconKey;
  accent_color: string;
  today_class_status: boolean;
  has_new_note: boolean;
  today_topic?: string;
  /** Strict IST (Asia/Kolkata) YYYY-MM-DD date of the latest verified LIVE note or homework */
  last_live_date?: string;
  /** True only when the latest live record for last_live_date has verified non-empty note or live homework */
  has_live_content?: boolean;
}

export interface ClassDoc {
  id: string;
  name: string;
  sort_order: number;
  subjects: SubjectItem[];
}

export interface NoteInlineSegment {
  text: string;
  bold?: boolean;
  underline?: boolean;
}

export type Shape3DType =
  | 'cube'
  | 'cuboid'
  | 'cylinder'
  | 'cone'
  | 'sphere'
  | 'prism'
  | 'pyramid';

export interface FormulaEntry {
  label?: string;
  formula: string;
  meaning?: string;
}

export type DiagramArchetype =
  | 'number_line'
  | 'geometry_or_graph'
  | 'flowchart'
  | 'process_cycle'
  | 'hierarchy_tree'
  | 'timeline'
  | 'comparison_split';

export interface DiagramBlueprintNode {
  id: string;
  label: string;
  sublabel?: string;
  color?: string;
  stepIndex: number;
  iconEmoji?: string;
  /** Free Iconify HD vector icon name (e.g. "twemoji:sun", "mdi:atom", "noto:microscope") */
  iconifyIcon?: string;
  parentId?: string;
  column?: 'left' | 'right';
  year?: string;
}

export interface DiagramBlueprintEdge {
  from: string;
  to: string;
  label?: string;
  stepIndex: number;
}

export interface DiagramGeoPoint {
  id?: string;
  x: number;
  y: number;
  label?: string;
  color?: string;
  stepIndex: number;
}

export interface DiagramGeoSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  label?: string;
  color?: string;
  dashed?: boolean;
  arrow?: boolean;
  stepIndex: number;
}

export interface DiagramGeoCircle {
  cx: number;
  cy: number;
  r: number;
  label?: string;
  color?: string;
  stepIndex: number;
}

export interface DiagramGeoLabel {
  x: number;
  y: number;
  text: string;
  color?: string;
  stepIndex: number;
}

export interface DiagramBlueprint {
  archetype: DiagramArchetype;
  title: string;
  steps: string[];
  // number_line
  min?: number;
  max?: number;
  denominator?: number;
  targetValue?: number;
  targetLabel?: string;
  jumpDirection?: 'left' | 'right';
  jumpCount?: number;
  // geometry_or_graph
  axes?: {
    show?: boolean;
    xMin?: number;
    xMax?: number;
    yMin?: number;
    yMax?: number;
    xLabel?: string;
    yLabel?: string;
  };
  points?: DiagramGeoPoint[];
  segments?: DiagramGeoSegment[];
  circles?: DiagramGeoCircle[];
  labels?: DiagramGeoLabel[];
  /** Optional glowing translucent polygon/area fill for Maths geometry (e.g., Heron's triangle area) */
  polygonFill?: {
    points: Array<{ x: number; y: number }>;
    color?: string;
    label?: string;
    stepIndex: number;
  };
  /** Optional glowing formula callouts overlaid on dark canvas */
  formulaOverlays?: Array<{
    text: string;
    x?: number;
    y?: number;
    color?: string;
    stepIndex: number;
  }>;
  // flowchart / process_cycle / hierarchy_tree / timeline / comparison_split
  nodes?: DiagramBlueprintNode[];
  edges?: DiagramBlueprintEdge[];
  leftTitle?: string;
  rightTitle?: string;
}

export type StudioVoiceId = 'Aoede' | 'Kore' | 'Leda' | 'Charon' | 'Puck' | 'Fenrir';

export type SubjectVoiceMap = Record<string, StudioVoiceId>;

export interface DiagramStudioAudio {
  voiceId: StudioVoiceId;
  gender: 'female' | 'male';
  /** Index 0 = Step 0 (Intro Greeting), Index 1..N = Diagram Steps 1..N */
  stepAudioUrls: string[];
  publicIds?: string[];
  createdAt: number;
}

export type NoteBlock =
  | { type: 'heading'; text: string }
  | { type: 'paragraph'; segments: NoteInlineSegment[] }
  | { type: 'definition'; title?: string; segments: NoteInlineSegment[] }
  | { type: 'formula'; title?: string; lines: string[]; entries?: FormulaEntry[] }
  | { type: 'exam_important'; title?: string; segments: NoteInlineSegment[] }
  | {
      type: 'example';
      title?: string;
      segments?: NoteInlineSegment[];
      items?: NoteInlineSegment[][];
      question?: string;
      steps?: string[];
      answer?: string;
    }
  | { type: 'bullets'; items: NoteInlineSegment[][]; ordered?: boolean }
  | { type: 'table'; title?: string; headers: string[]; rows: string[][] }
  | {
      type: 'experiment';
      title: string;
      materials: string;
      method: string;
      observation: string;
      conclusion: string;
    }
  | {
      type: 'diagram_3d';
      shape: Shape3DType;
      title: string;
      steps: string[];
      audio?: DiagramStudioAudio;
    }
  | {
      type: 'diagram_svg';
      title: string;
      svg: string;
      steps: string[];
      audio?: DiagramStudioAudio;
    }
  | {
      type: 'diagram_blueprint';
      title: string;
      blueprint: DiagramBlueprint;
      steps: string[];
      audio?: DiagramStudioAudio;
    }
  | {
      type: 'revision';
      title?: string;
      items: NoteInlineSegment[][];
    };

export interface NotePayload {
  id: string;
  topic_name: string;
  short_slug: string;
  blocks: NoteBlock[];
  /** Preserved raw Flat-Tag note text for 100% lossless offline replay */
  raw_flat_text?: string;
}

export interface AutoHomeworkItem {
  id: string;
  question_text: string;
  expected_answer: string;
  step_by_step_solution?: string;
}

export interface RegularHomeworkItem {
  id: string;
  question_text: string;
}

export interface DailyContentDoc {
  key: string;
  class_id: string;
  subject_id: string;
  date: string; // YYYY-MM-DD
  note: NotePayload | null;
  auto_homework: AutoHomeworkItem[];
  regular_homework: RegularHomeworkItem[];
}

export interface DownloadedNoteRecord {
  id: string;
  subject_id: string;
  subject_name: string;
  class_id: string;
  date: string;
  topic_name: string;
  short_slug: string;
  note: NotePayload;
  downloaded_at: number;
}

export interface DashboardTopper {
  uid?: string;
  name: string;
  avatar_url: string;
  score: number;
}

export interface WeeklyScoreEntry {
  uid: string;
  name: string;
  avatar: string;
  score: number;
  updatedAt: number;
}

export type AllTimeTop7Rank = 1 | 2 | 3 | 4 | 5 | 6 | 7;
export type WeeklyTop3Rank = 1 | 2 | 3;

export interface LeaderboardBadgesRegistry {
  weekKey: string;
  allTimeTop7: Record<string, AllTimeTop7Rank>;
  weeklyTop3: Record<string, WeeklyTop3Rank>;
  weeklyTop3List?: WeeklyScoreEntry[];
  updatedAt?: number;
}

export interface DashboardStats {
  total_students: number;
  peak_students?: number;
  student_growth_percent: number;
  total_subjects: number;
  total_classes: number;
  total_exit_students: number;
  peak_exit_students?: number;
  exit_percent: number;
  best_score_student: DashboardTopper | null;
  weekly_top_student: DashboardTopper | null;
}

export type TeacherVoicePresetId =
  | 'female_priya'
  | 'female_ananya'
  | 'female_meera'
  | 'male_aarav'
  | 'male_rohan'
  | 'male_vikram';

export interface SecurityConfig {
  site_name?: string;
  open_admission?: boolean;
  entry_password_enabled: boolean;
  entry_password_hash: string;
  admin_passcode_hash: string;
  admin_email: string;
  /** Subject-wise Gemini Studio HD Voice mapping (stored inside existing app_security/config doc — 0 extra reads!) */
  subject_voices?: SubjectVoiceMap;
  /** Legacy fields kept optional solely for backward compatibility with older stored documents */
  teacher_avatar_url?: string;
  teacher_voice_preset?: TeacherVoicePresetId;
}

export interface PinnedGroupMessage {
  id: string;
  text: string;
  sender_name: string;
  pinned_at: number;
}

export interface ChatReplyPreview {
  id: string;
  sender_name: string;
  text: string;
  has_image?: boolean;
}

export interface ChatGroup {
  id: string;
  name: string;
  scope: 'all' | 'class' | 'custom';
  class_id?: string;
  member_ids?: string[];
  blocked_members?: Record<string, boolean>;
  excluded_members?: Record<string, boolean>;
  frozen_until?: number | null;
  pinnedMessage?: PinnedGroupMessage | null;
  created_at?: number;
  avatar_url: string;
  member_count: number;
  last_message: string;
  last_message_at: number;
  unread_count: number;
}

export interface PersonalContact {
  chat_id: string;
  peer_uid: string;
  peer_user_code: string;
  peer_name: string;
  peer_avatar_url: string;
  last_message: string;
  last_message_at: number;
  unread_count: number;
  blocked_by?: Record<string, boolean>;
}

export interface ChatListItem {
  chat_id: string;
  type: 'group' | 'personal';
  name: string;
  avatar_url: string;
  last_message: string;
  last_message_at: number;
  unread_count: number;
  member_count?: number;
  peer_uid?: string;
  peer_user_code?: string;
  blocked_by?: Record<string, boolean>;
  frozen_until?: number | null;
  blocked_members?: Record<string, boolean>;
  pinnedMessage?: PinnedGroupMessage | null;
}

export interface ChatMessage {
  id: string;
  chat_id: string;
  sender_id: string;
  sender_name: string;
  sender_avatar: string;
  sender_role?: 'student' | 'admin';
  sender_is_admin?: boolean;
  text: string;
  image_url?: string;
  image_public_id?: string;
  local_blob_key?: string;
  upload_progress?: number;
  reply_to?: ChatReplyPreview;
  edited_at?: number;
  created_at: number;
  is_seen: boolean;
  pending?: boolean;
  pending_offline?: boolean;
}

export interface VerificationResult {
  isCorrect: boolean;
  shortReason: string;
  stepByStepSolution: string;
  feedback?: string;
}

export type HomeworkAttemptStatus = 'unattempted' | 'wrong' | 'correct';

export interface HomeworkAttemptStats {
  attempted: number;
  correct: number;
  wrong: number;
}

export type AdminToolId =
  | 'dashboard'
  | 'students'
  | 'upload'
  | 'class_subject'
  | 'group_chat'
  | 'setting';

export interface TeacherRecord {
  id: string; // encodedEmail key in Firestore teachers/{encodedEmail}
  email: string;
  name: string;
  allowedClasses: string[];
  /** STRICTLY ONE single assigned subject ID per normal teacher */
  assignedSubject: string;
  allowedTools: AdminToolId[];
  firstLoginDone: boolean;
  createdAt: number;
}

export interface AdminUserSession {
  uid: string;
  email: string;
  role: 'master_admin' | 'teacher';
  displayName: string;
  /** For 'teacher': multiple allowed classes. For 'master_admin': empty (means all classes). */
  allowedClasses: string[];
  /** For 'teacher': STRICTLY ONE single assigned subject ID (never multiple). */
  assignedSubject?: string;
  /** Permitted Admin Drawer tools for this session */
  allowedTools: AdminToolId[];
  firstLoginDone?: boolean;
  teacherDocId?: string;
}

export type UploadGenerationStatus = 'generating' | 'ready' | 'invalid' | 'error';

export type AiPipelineStage = 1 | 2 | 3;

export type UploadSourceItem =
  | {
      id: string;
      kind: 'image';
      base64: string;
      mimeType: string;
      previewUrl: string;
    }
  | {
      id: string;
      kind: 'url';
      url: string;
      videoTitle?: string;
      channelName?: string;
      videoId?: string;
    }
  | {
      id: string;
      kind: 'text';
      text: string;
      researchedSummary?: string;
      researchedContent?: string;
    };

export type AiFailedWorker =
  | 'stage1'
  | 'homework'
  | 'notes'
  | 'diagrams'
  | 'combined_stage3'
  | 'publish';

export interface AiUploadJobCheckpoint {
  id: string;
  entryId?: string;
  classId?: string;
  className: string;
  subjectId?: string;
  subjectName: string;
  topicHint?: string;
  images?: Array<{ base64: string; mimeType: string }>;
  urls?: string[];
  texts?: string[];
  manualHomework?: string[];
  stage: AiPipelineStage;
  status: UploadGenerationStatus;
  progress?: number;
  stageLabel?: string;
  isValidStudyContent?: boolean;
  rejectReason?: string;
  detectedSubject?: string;
  topicName?: string;
  extractedText?: string;
  researchBrief?: string;
  sourceSummaries?: string[];
  stage1Done?: boolean;
  stage2Done?: boolean;
  notesDone?: boolean;
  hwDone?: boolean;
  diagramsDone?: boolean;
  activeKeyLabel?: string;
  rateLimitNotice?: string;
  failedWorker?: AiFailedWorker;
  note?: NotePayload | null;
  autoHomework?: AutoHomeworkItem[];
  error?: string;
  createdAt?: number;
  updatedAt: number;
}

export interface AdminUploadEntry {
  id: string;
  class_id: string;
  class_name: string;
  subject_id: string;
  subject_name: string;
  date: string; // YYYY-MM-DD
  topic_name: string;
  short_slug: string;
  note: NotePayload | null;
  auto_homework: AutoHomeworkItem[];
  active_key_label?: string;
  regular_homework: RegularHomeworkItem[];
  status: UploadGenerationStatus;
  generation_stage?: AiPipelineStage;
  generation_progress?: number;
  stage_label?: string;
  checkpoint_job_id?: string;
  error_message?: string;
  created_at: number;
  updated_at: number;
  regen_status?: 'idle' | 'generating' | 'preview' | 'error';
  regen_candidate_note?: NotePayload | null;
  regen_error?: string;
}

export type StudentTab = 'home' | 'chat' | 'test_feed' | 'profile' | 'history';
export type AdminPage =
  | 'login'
  | 'dashboard'
  | 'students'
  | 'upload'
  | 'class_subject'
  | 'group_chat'
  | 'setting';

export interface FirebaseConfigFields {
  apiKey: string;
  authDomain: string;
  databaseURL: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
  firestoreDatabaseId?: string;
}

export interface FirebaseProfile {
  id: string;
  label: string;
  config: FirebaseConfigFields;
  isPrimary: boolean;
  createdAt: number;
}

export interface CloudinaryProfile {
  id: string;
  label: string;
  cloudName: string;
  uploadPreset: string;
  apiKey?: string;
  createdAt: number;
}

export type AiProviderType = 'gemini' | 'groq' | 'openrouter' | 'other';

export interface AiKeyRecord {
  id: string;
  provider: AiProviderType;
  baseUrl: string;
  apiKey: string;
  status: 'active' | 'limit_hit';
  limitHitDate?: string;
  createdAt: number;
}

export interface SystemRegistryDoc {
  firebase_profiles: FirebaseProfile[];
  active_firebase_id: string;
  cloudinary_profiles: CloudinaryProfile[];
  active_cloudinary_id: string;
  ai_keys: AiKeyRecord[];
  updated_at: number;
}

export interface PublicRuntimeRouting {
  active_firebase_id: string;
  active_cloudinary_cloudName: string;
  active_cloudinary_preset: string;
  updated_at: number;
}

export interface FirebaseUsageStats {
  firestore_bytes: number;
  rtdb_bytes: number;
  updated_at: number;
}

export interface CloudinaryUsageStats {
  storage_bytes: number;
  bandwidth_bytes: number;
  updated_at: number;
}

export interface AiDailyUsageStats {
  date: string;
  calls: number;
}

export interface FirebaseCleanItem {
  id: string;
  category: 'chat' | 'notes_hw' | 'activity';
  title: string;
  subtitle: string;
  date: string; // YYYY-MM-DD
  timestamp: number;
  bytes: number;
  refPath: string;
  source: 'rtdb' | 'firestore';
  profileId?: string;
  meta?: Record<string, string>;
}

export interface CloudinaryCleanItem {
  id: string;
  mediaType: 'chat_image' | 'banner' | 'profile_photo' | 'diagram_audio';
  title: string;
  imageUrl: string;
  date: string; // YYYY-MM-DD
  timestamp: number;
  bytes: number;
  refPath: string;
  source: 'rtdb';
  meta?: Record<string, string>;
}

// =========================================================================
// TEST FEED (PHASE A — 0 FIRESTORE READS, RTDB + INDEXEDDB)
// =========================================================================
export interface TestLeaderboardEntry {
  rank: number; // 1..7
  uid: string;
  name: string;
  userCode: string;
  className: string;
  avatarUrl: string;
  totalTestScore: number;
}

export interface TestTop3Entry {
  rank: number; // 1..3
  uid: string;
  name: string;
  avatarUrl: string;
  score: number;
}

export interface TestCreatorInfo {
  uid: string;
  name: string;
  userCode: string;
  avatarUrl: string;
  score: number;
}

export type TestQuestionDifficulty = 'easy' | 'medium' | 'hard';

export interface TestQuestionItem {
  id: string;
  index: number;
  questionText: string;
  options: [string, string, string, string];
  correctIndex: 0 | 1 | 2 | 3;
  difficulty: TestQuestionDifficulty;
  explanation?: string;
}

export interface TestFeedCardItem {
  id: string;
  title: string;
  description: string;
  subject: string;
  classId: string;
  className: string;
  fromClassBook: boolean;
  lesson: string;
  totalQuestions: number; // 5..30
  generatedCount: number; // starts at 5 in Phase A
  status?: 'ready' | 'generating';
  creator: TestCreatorInfo;
  top3: TestTop3Entry[];
  uniquePlayedCount: number;
  highestScore: number;
  sourceContextSummary: string;
  createdAt: number;
  expiresAt: number; // createdAt + 7 * 86400000
}

export interface TestQuestionsCacheRecord {
  testId: string;
  questions: TestQuestionItem[];
  createdAt: number;
  expiresAt: number;
}

export interface TestReviewQuestionItem {
  questionId: string;
  questionText: string;
  options: [string, string, string, string];
  correctIndex: 0 | 1 | 2 | 3;
  selectedIndex: number | null;
  explanation?: string;
}

export interface TestReviewLocalRecord {
  testId: string;
  title: string;
  testName: string;
  studentName: string;
  className: string;
  score: number;
  correctCount: number;
  totalQuestions: number;
  items: TestReviewQuestionItem[];
  answers?: Array<{
    questionId: string;
    selectedIndex: number;
    correctIndex: number;
    isCorrect: boolean;
  }>;
  completedAt: number;
  expiresAt: number;
}

export interface TestScoreEntry {
  uid: string;
  name: string;
  avatarUrl: string;
  className?: string;
  score: number;
  correctCount: number;
  totalQuestions: number;
  playedAt: number;
}

export interface PlayedTestRecord {
  testId: string;
  score: number;
  playedAt: number;
  expiresAt: number;
}

export interface WordDictionaryEntry {
  word: string; // normalized lowercase key
  displayWord: string;
  translation: string;
  meaning: string;
  lastUsedAt: number;
}

// =========================================================================
// STUDENT BYOK API KEYS, 3-TEST/DAY QUOTA & RESUMABLE DRAFT CHECKPOINT
// =========================================================================
export interface StudentApiKeyRecord {
  id: string;
  provider: AiProviderType;
  baseUrl: string;
  apiKey: string;
  status: 'ready' | 'cooldown';
  cooldownUntil?: number;
  cooldownDate?: string;
  createdAt: number;
}

export interface DailyTestQuotaRecord {
  id: string; // `${uid}_${YYYYMMDD}`
  uid: string;
  date: string; // YYYYMMDD
  count: number;
  updatedAt: number;
}

export interface CreateTestDraftCheckpoint {
  id: string; // 'active_draft'
  uid: string;
  subject: string;
  totalQuestions: number;
  title: string;
  description: string;
  fromClassBook: boolean;
  lesson: string;
  stage1Done: boolean;
  stage2Done: boolean;
  cleanedTopic: string;
  extractedSummary: string;
  researchSummary: string;
  updatedAt: number;
}



