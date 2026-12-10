import type {
  AdminUploadEntry,
  AiUploadJobCheckpoint,
  ChatMessage,
  ClassDoc,
  CreateTestDraftCheckpoint,
  DailyContentDoc,
  DailyTestQuotaRecord,
  DownloadedNoteRecord,
  LiveBanner,
  PlayedTestRecord,
  PromoBanner,
  StudentApiKeyRecord,
  StudentProfile,
  TestFeedCardItem,
  TestQuestionItem,
  TestQuestionsCacheRecord,
  TestReviewLocalRecord,
  WordDictionaryEntry,
} from '../types';

const DB_NAME = 'sankalp_coaching_offline_v1';
const DB_VERSION = 8;

const MAX_CHAT_CACHE_BYTES = 50 * 1024 * 1024; // 50 MB LRU cap
const MAX_CHAT_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MAX_DIAGRAM_AUDIO_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days strict full audio auto-cleanup
const MAX_TEST_FEED_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_DICTIONARY_WORDS = 500; // ~50 KB LRU cap

export interface CachedImageRecord {
  key: string;
  chat_id: string;
  blob: Blob;
  size: number;
  last_accessed: number;
  created_at: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('profile')) {
        db.createObjectStore('profile', { keyPath: 'uid' });
      }
      if (!db.objectStoreNames.contains('classes')) {
        db.createObjectStore('classes', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('daily_content')) {
        db.createObjectStore('daily_content', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('downloaded_notes')) {
        db.createObjectStore('downloaded_notes', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('chat_messages')) {
        const msgStore = db.createObjectStore('chat_messages', { keyPath: 'id' });
        msgStore.createIndex('by_chat', 'chat_id', { unique: false });
        msgStore.createIndex('by_created', 'created_at', { unique: false });
      }
      if (!db.objectStoreNames.contains('chat_images')) {
        const imgStore = db.createObjectStore('chat_images', { keyPath: 'key' });
        imgStore.createIndex('by_accessed', 'last_accessed', { unique: false });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('ai_upload_jobs')) {
        db.createObjectStore('ai_upload_jobs', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('test_feed_cache')) {
        db.createObjectStore('test_feed_cache', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('test_questions_cache')) {
        db.createObjectStore('test_questions_cache', { keyPath: 'testId' });
      }
      if (!db.objectStoreNames.contains('test_review_local')) {
        db.createObjectStore('test_review_local', { keyPath: 'testId' });
      }
      if (!db.objectStoreNames.contains('played_test_ids')) {
        db.createObjectStore('played_test_ids', { keyPath: 'testId' });
      }
      if (!db.objectStoreNames.contains('word_dictionary')) {
        db.createObjectStore('word_dictionary', { keyPath: 'word' });
      }
      if (!db.objectStoreNames.contains('student_api_keys')) {
        db.createObjectStore('student_api_keys', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('daily_test_creates')) {
        db.createObjectStore('daily_test_creates', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('create_test_draft')) {
        db.createObjectStore('create_test_draft', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('teacher_avatar_cache')) {
        db.createObjectStore('teacher_avatar_cache', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('temp_note_prewarm_cache')) {
        db.createObjectStore('temp_note_prewarm_cache', { keyPath: 'noteId' });
      }
      if (!db.objectStoreNames.contains('diagram_audio_cache')) {
        db.createObjectStore('diagram_audio_cache', { keyPath: 'url' });
      }
      if (!db.objectStoreNames.contains('iconify_svg_cache')) {
        db.createObjectStore('iconify_svg_cache', { keyPath: 'iconName' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

  return dbPromise;
}

async function idbGet<T>(storeName: string, key: IDBValidKey): Promise<T | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function idbGetAll<T>(storeName: string): Promise<T[]> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve((req.result as T[]) ?? []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

async function idbPut<T>(storeName: string, value: T): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(value);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Gracefully ignore storage quota errors
  }
}

async function idbDelete(storeName: string, key: IDBValidKey): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore
  }
}

export const offlineDb = {
  // Meta & version flags
  async getMeta<T>(key: string): Promise<T | null> {
    const rec = await idbGet<{ key: string; value: T }>('meta', key);
    return rec ? rec.value : null;
  },
  async setMeta<T>(key: string, value: T): Promise<void> {
    await idbPut('meta', { key, value });
  },

  // Permanent 3D Teacher Avatar offline cache
  async getTeacherAvatarCache(): Promise<{
    id: string;
    url: string;
    dataUrl: string;
    updatedAt: number;
  } | null> {
    return idbGet<{ id: string; url: string; dataUrl: string; updatedAt: number }>(
      'teacher_avatar_cache',
      'active'
    );
  },
  async setTeacherAvatarCache(record: { url: string; dataUrl: string }): Promise<void> {
    await idbPut('teacher_avatar_cache', {
      id: 'active',
      url: record.url,
      dataUrl: record.dataUrl,
      updatedAt: Date.now(),
    });
  },
  async clearTeacherAvatarCache(): Promise<void> {
    await idbDelete('teacher_avatar_cache', 'active');
  },

  // Live banner & promo banners cache
  async getCachedBanner(): Promise<LiveBanner | null> {
    return this.getMeta<LiveBanner>('live_banner');
  },
  async setCachedBanner(banner: LiveBanner): Promise<void> {
    await this.setMeta('live_banner', banner);
  },
  async getCachedPromoBanners(): Promise<PromoBanner[] | null> {
    return this.getMeta<PromoBanner[]>('promo_banners');
  },
  async setCachedPromoBanners(banners: PromoBanner[]): Promise<void> {
    await this.setMeta('promo_banners', banners);
  },

  // Student profile cache
  async getCachedProfile(uid?: string): Promise<StudentProfile | null> {
    if (uid) return idbGet<StudentProfile>('profile', uid);
    const all = await idbGetAll<StudentProfile>('profile');
    return all[0] ?? null;
  },
  async saveCachedProfile(profile: StudentProfile): Promise<void> {
    await idbPut('profile', profile);
    await this.setMeta('active_uid', profile.uid);
  },
  async clearCachedProfile(uid: string): Promise<void> {
    await idbDelete('profile', uid);
    await idbDelete('meta', 'active_uid');
  },

  // Classes cache (bundled subjects)
  async getCachedClasses(): Promise<ClassDoc[]> {
    const list = await idbGetAll<ClassDoc>('classes');
    return list.sort((a, b) => a.sort_order - b.sort_order);
  },
  async getCachedClass(classId: string): Promise<ClassDoc | null> {
    return idbGet<ClassDoc>('classes', classId);
  },
  async saveCachedClass(cls: ClassDoc): Promise<void> {
    await idbPut('classes', cls);
  },
  async saveCachedClasses(classes: ClassDoc[]): Promise<void> {
    for (const cls of classes) {
      await idbPut('classes', cls);
    }
  },
  async deleteCachedClass(classId: string): Promise<void> {
    await idbDelete('classes', classId);
  },

  // Daily content cache (Note + Auto HW + Regular HW bundled)
  async getCachedDailyContent(key: string): Promise<DailyContentDoc | null> {
    return idbGet<DailyContentDoc>('daily_content', key);
  },
  async saveCachedDailyContent(doc: DailyContentDoc): Promise<void> {
    await idbPut('daily_content', doc);
  },

  // Downloaded notes (NEVER auto-deleted by LRU)
  async saveDownloadedNote(record: DownloadedNoteRecord): Promise<void> {
    await idbPut('downloaded_notes', record);
  },
  async isNoteDownloaded(id: string): Promise<boolean> {
    if (!id) return false;
    const found = await idbGet<DownloadedNoteRecord>('downloaded_notes', id);
    return Boolean(found);
  },
  async getDownloadedNotes(): Promise<DownloadedNoteRecord[]> {
    const all = await idbGetAll<DownloadedNoteRecord>('downloaded_notes');
    return all.sort((a, b) => b.downloaded_at - a.downloaded_at);
  },
  async deleteDownloadedNote(id: string): Promise<void> {
    await idbDelete('downloaded_notes', id);
    await idbDelete('temp_note_prewarm_cache', id);
  },

  // Ephemeral background note pre-warm cache (strictly auto-cleaned unless note is downloaded)
  async getTempPrewarm<T>(noteId: string): Promise<T | null> {
    if (!noteId) return null;
    return idbGet<T>('temp_note_prewarm_cache', noteId);
  },
  async saveTempPrewarm<T extends { noteId: string }>(record: T): Promise<void> {
    if (!record?.noteId) return;
    await idbPut('temp_note_prewarm_cache', record);
  },
  async deleteTempPrewarm(noteId: string): Promise<void> {
    if (!noteId) return;
    await idbDelete('temp_note_prewarm_cache', noteId);
  },
  async getAllTempPrewarmIds(): Promise<string[]> {
    const all = await idbGetAll<{ noteId: string }>('temp_note_prewarm_cache');
    return all.map((r) => r.noteId).filter(Boolean);
  },

  // Admin recent uploads local cache (distinct from Student downloaded_notes)
  async getAdminUploads(): Promise<AdminUploadEntry[]> {
    const list = await this.getMeta<AdminUploadEntry[]>('admin_uploads_v1');
    return Array.isArray(list) ? list : [];
  },
  async saveAdminUploads(entries: AdminUploadEntry[]): Promise<void> {
    await this.setMeta('admin_uploads_v1', entries);
  },

  // 3-Stage Checkpointed Resumable AI Upload Jobs
  async saveAiUploadJob(job: AiUploadJobCheckpoint): Promise<void> {
    await idbPut('ai_upload_jobs', job);
  },
  async getAiUploadJob(id: string): Promise<AiUploadJobCheckpoint | null> {
    return idbGet<AiUploadJobCheckpoint>('ai_upload_jobs', id);
  },
  async deleteAiUploadJob(id: string): Promise<void> {
    await idbDelete('ai_upload_jobs', id);
  },
  async getAllAiUploadJobs(): Promise<AiUploadJobCheckpoint[]> {
    return idbGetAll<AiUploadJobCheckpoint>('ai_upload_jobs');
  },

  // Logged-in user's own chat password stored ONLY locally on their device for 1-tap copy
  async saveOwnChatPassword(uid: string, plainPassword: string): Promise<void> {
    await this.setMeta(`own_chat_password_${uid}`, plainPassword);
  },
  async getOwnChatPassword(uid: string): Promise<string | null> {
    return this.getMeta<string>(`own_chat_password_${uid}`);
  },

  // 100% Local IndexedDB All-Time Activity Timeline (Join Date -> Today, 0 Firestore reads)
  async getActivityTimeline(
    uid: string,
    joinedAt: number,
    fallbackCurrentScore: number
  ): Promise<{ date: string; score: number }[]> {
    const key = `activity_timeline_${uid}`;
    const saved = await this.getMeta<Record<string, number>>(key);
    const map: Record<string, number> = saved ? { ...saved } : {};

    const startDate = new Date(joinedAt || Date.now());
    startDate.setHours(0, 0, 0, 0);
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    // Ensure at least a clean timeline from Join Date to Today
    const toYMD = (d: Date) => {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    };

    const totalDays = Math.max(
      1,
      Math.round((today.getTime() - startDate.getTime()) / (24 * 60 * 60 * 1000)) + 1
    );

    // If no local points recorded yet, seed a realistic baseline progression up to fallbackCurrentScore
    if (Object.keys(map).length === 0) {
      const target = Math.max(0, Math.min(100, fallbackCurrentScore || 0));
      for (let i = 0; i < totalDays; i++) {
        const d = new Date(startDate.getTime() + i * 24 * 60 * 60 * 1000);
        const ymd = toYMD(d);
        if (totalDays === 1) {
          map[ymd] = target;
        } else {
          const progress = i / (totalDays - 1);
          const wave = Math.round(Math.sin(i * 0.7) * 4);
          const val =
            i === totalDays - 1
              ? target
              : Math.max(0, Math.min(100, Math.round(target * (0.25 + 0.75 * progress) + wave)));
          map[ymd] = val;
        }
      }
      await this.setMeta(key, map);
    }

    const points: { date: string; score: number }[] = [];
    let lastKnown = 0;
    for (let i = 0; i < totalDays; i++) {
      const d = new Date(startDate.getTime() + i * 24 * 60 * 60 * 1000);
      const ymd = toYMD(d);
      if (typeof map[ymd] === 'number') {
        lastKnown = map[ymd];
      }
      points.push({ date: ymd, score: lastKnown });
    }

    return points;
  },

  async recordDailyActivityPoint(
    uid: string,
    dateYMD: string,
    deltaPoints: number,
    fallbackCurrentScore: number
  ): Promise<{ todayScore: number; weeklyAvg: number; trend: 'up' | 'down' | 'flat'; todayNet: number }> {
    const key = `activity_timeline_${uid}`;
    const netKey = `activity_daily_net_${uid}`;
    const saved = (await this.getMeta<Record<string, number>>(key)) || {};
    const savedNet = (await this.getMeta<Record<string, number>>(netKey)) || {};

    const existingDates = Object.keys(saved).sort();
    const prevLatest =
      existingDates.length > 0
        ? saved[existingDates[existingDates.length - 1]]
        : fallbackCurrentScore;

    const base = typeof saved[dateYMD] === 'number' ? saved[dateYMD] : prevLatest;
    const rawNext = base + deltaPoints;
    const todayScore = Math.round(Math.min(100, Math.max(0, rawNext)) * 10) / 10;
    saved[dateYMD] = todayScore;

    const todayNet = Math.round(((savedNet[dateYMD] || 0) + deltaPoints) * 10) / 10;
    savedNet[dateYMD] = todayNet;

    await Promise.all([
      this.setMeta(key, saved),
      this.setMeta(netKey, savedNet),
    ]);

    // Compute weekly score & 3-state trend from today's net score delta
    const recent7 = Object.keys(saved)
      .sort()
      .slice(-7)
      .map((k) => saved[k]);
    const weeklyAvg = recent7.length
      ? Math.round((recent7.reduce((a, b) => a + b, 0) / recent7.length) * 10) / 10
      : todayScore;

    let trend: 'up' | 'down' | 'flat' = 'flat';
    if (todayNet > 0) {
      trend = 'up';
    } else if (todayNet < 0) {
      trend = 'down';
    }

    return { todayScore, weeklyAvg, trend, todayNet };
  },

  async getHomeworkAttemptMap(
    uid: string
  ): Promise<Record<string, 'unattempted' | 'wrong' | 'correct'>> {
    const map = await this.getMeta<Record<string, 'unattempted' | 'wrong' | 'correct'>>(
      `hw_attempts_${uid}`
    );
    return map && typeof map === 'object' ? map : {};
  },

  async setHomeworkAttemptStatus(
    uid: string,
    hwId: string,
    status: 'unattempted' | 'wrong' | 'correct'
  ): Promise<Record<string, 'unattempted' | 'wrong' | 'correct'>> {
    const current = await this.getHomeworkAttemptMap(uid);
    // Once solved correctly, keep locked as 'correct'
    if (current[hwId] === 'correct') {
      return current;
    }
    const next = { ...current, [hwId]: status };
    await this.setMeta(`hw_attempts_${uid}`, next);
    return next;
  },

  // WhatsApp-style Offline Chat Messages Cache
  async getCachedMessages(chatId: string): Promise<ChatMessage[]> {
    try {
      const db = await openDb();
      const rows = await new Promise<ChatMessage[]>((resolve, reject) => {
        const tx = db.transaction('chat_messages', 'readonly');
        const index = tx.objectStore('chat_messages').index('by_chat');
        const req = index.getAll(chatId);
        req.onsuccess = () => resolve((req.result as ChatMessage[]) ?? []);
        req.onerror = () => reject(req.error);
      });
      return rows.sort((a, b) => a.created_at - b.created_at);
    } catch {
      return [];
    }
  },
  async saveChatMessage(msg: ChatMessage): Promise<void> {
    await idbPut('chat_messages', msg);
  },
  async saveChatMessages(messages: ChatMessage[]): Promise<void> {
    for (const msg of messages) {
      await idbPut('chat_messages', msg);
    }
  },
  async deleteChatMessage(msgId: string): Promise<void> {
    await idbDelete('chat_messages', msgId);
  },
  async getAdminClearedBefore(groupId: string): Promise<number> {
    const map = (await this.getMeta<Record<string, number>>('admin_chat_cleared_before')) || {};
    return map[groupId] || 0;
  },
  async setAdminClearedBefore(groupId: string, ts: number): Promise<void> {
    const map = (await this.getMeta<Record<string, number>>('admin_chat_cleared_before')) || {};
    map[groupId] = ts;
    await this.setMeta('admin_chat_cleared_before', map);
  },
  async getStudentClearedBefore(uid: string, chatId: string): Promise<number> {
    const map =
      (await this.getMeta<Record<string, number>>(`student_chat_cleared_before_${uid}`)) || {};
    return map[chatId] || 0;
  },
  async setStudentClearedBefore(uid: string, chatId: string, ts: number): Promise<void> {
    const map =
      (await this.getMeta<Record<string, number>>(`student_chat_cleared_before_${uid}`)) || {};
    map[chatId] = ts;
    await this.setMeta(`student_chat_cleared_before_${uid}`, map);
  },
  async getHiddenMessageIds(uid: string, chatId: string): Promise<Record<string, boolean>> {
    const map =
      (await this.getMeta<Record<string, boolean>>(`hidden_messages_${uid}_${chatId}`)) || {};
    return map && typeof map === 'object' ? map : {};
  },
  async hideMessageForUser(
    uid: string,
    chatId: string,
    messageId: string
  ): Promise<Record<string, boolean>> {
    const current = await this.getHiddenMessageIds(uid, chatId);
    const next = { ...current, [messageId]: true };
    await this.setMeta(`hidden_messages_${uid}_${chatId}`, next);
    return next;
  },
  async hideMessagesForUser(
    uid: string,
    chatId: string,
    messageIds: string[]
  ): Promise<Record<string, boolean>> {
    const current = await this.getHiddenMessageIds(uid, chatId);
    const next = { ...current };
    for (const id of messageIds) {
      if (id) next[id] = true;
    }
    await this.setMeta(`hidden_messages_${uid}_${chatId}`, next);
    return next;
  },

  // WhatsApp-style Offline Chat Image Blob Cache
  async saveChatImageBlob(key: string, chatId: string, blob: Blob): Promise<void> {
    const now = Date.now();
    const record: CachedImageRecord = {
      key,
      chat_id: chatId,
      blob,
      size: blob.size,
      last_accessed: now,
      created_at: now,
    };
    await idbPut('chat_images', record);
    void this.runChatLruCleanup();
  },

  async getChatImageBlob(key: string): Promise<Blob | null> {
    const rec = await idbGet<CachedImageRecord>('chat_images', key);
    if (!rec) return null;
    // Touch LRU timestamp
    void idbPut('chat_images', { ...rec, last_accessed: Date.now() });
    return rec.blob;
  },

  async deleteChatImageByKey(key: string): Promise<void> {
    await idbDelete('chat_images', key);
  },

  /**
   * Auto-LRU Cleanup: keeps chat_images + chat_messages under 50 MB / 30 days
   * while NEVER touching downloaded_notes.
   */
  async runChatLruCleanup(): Promise<void> {
    try {
      const cutoff = Date.now() - MAX_CHAT_AGE_MS;

      // 1. Delete chat messages older than 30 days
      const allMsgs = await idbGetAll<ChatMessage>('chat_messages');
      for (const m of allMsgs) {
        if (m.created_at < cutoff) {
          await idbDelete('chat_messages', m.id);
        }
      }

      // 2. Delete expired images (> 30 days) and enforce 50 MB LRU cap
      const allImgs = await idbGetAll<CachedImageRecord>('chat_images');
      const activeImgs: CachedImageRecord[] = [];
      let totalBytes = 0;

      for (const img of allImgs) {
        if (img.created_at < cutoff) {
          await idbDelete('chat_images', img.key);
        } else {
          activeImgs.push(img);
          totalBytes += img.size || 0;
        }
      }

      if (totalBytes > MAX_CHAT_CACHE_BYTES) {
        activeImgs.sort((a, b) => a.last_accessed - b.last_accessed);
        for (const img of activeImgs) {
          if (totalBytes <= MAX_CHAT_CACHE_BYTES * 0.85) break;
          await idbDelete('chat_images', img.key);
          totalBytes -= img.size || 0;
        }
      }
    } catch {
      // Non-critical cleanup failure
    }
  },

  // =========================================================================
  // TEST FEED PHASE A — LOCAL INDEXEDDB CACHES (7-Day Auto-Purged)
  // =========================================================================
  async getCachedTestFeed(): Promise<TestFeedCardItem[]> {
    const now = Date.now();
    const all = await idbGetAll<TestFeedCardItem>('test_feed_cache');
    return all
      .filter((t) => (t.expiresAt || t.createdAt + MAX_TEST_FEED_AGE_MS) > now)
      .sort((a, b) => b.createdAt - a.createdAt);
  },

  async saveCachedTestFeed(items: TestFeedCardItem[]): Promise<void> {
    try {
      const db = await openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('test_feed_cache', 'readwrite');
        const store = tx.objectStore('test_feed_cache');
        store.clear();
        for (const item of items) {
          store.put(item);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // ignore
    }
  },

  async upsertCachedTestFeedCard(item: TestFeedCardItem): Promise<void> {
    await idbPut('test_feed_cache', item);
  },

  async saveCachedTestQuestions(
    testId: string,
    questions: TestQuestionItem[],
    createdAt?: number,
    expiresAt?: number
  ): Promise<void> {
    const now = createdAt || Date.now();
    const record: TestQuestionsCacheRecord = {
      testId,
      questions,
      createdAt: now,
      expiresAt: expiresAt || now + MAX_TEST_FEED_AGE_MS,
    };
    await idbPut('test_questions_cache', record);
  },

  async getCachedTestQuestions(testId: string): Promise<TestQuestionItem[] | null> {
    const rec = await idbGet<TestQuestionsCacheRecord>('test_questions_cache', testId);
    if (!rec) return null;
    if (rec.expiresAt && rec.expiresAt <= Date.now()) {
      await idbDelete('test_questions_cache', testId);
      return null;
    }
    return rec.questions;
  },

  async saveTestReviewLocal(record: TestReviewLocalRecord): Promise<void> {
    await idbPut('test_review_local', record);
  },

  async getTestReviewLocal(testId: string): Promise<TestReviewLocalRecord | null> {
    const rec = await idbGet<TestReviewLocalRecord>('test_review_local', testId);
    if (!rec) return null;
    if (rec.expiresAt && rec.expiresAt <= Date.now()) {
      await idbDelete('test_review_local', testId);
      return null;
    }
    return rec;
  },

  async getPlayedTestIds(): Promise<string[]> {
    const now = Date.now();
    const rows = await idbGetAll<Partial<PlayedTestRecord> & { testId: string }>('played_test_ids');
    return rows
      .filter((r) => {
        const exp = r.expiresAt || (r.playedAt ? r.playedAt + MAX_TEST_FEED_AGE_MS : now + 1);
        return exp > now;
      })
      .map((r) => r.testId);
  },

  async getPlayedTestRecord(testId: string): Promise<PlayedTestRecord | null> {
    const rec = await idbGet<Partial<PlayedTestRecord> & { testId: string }>(
      'played_test_ids',
      testId
    );
    if (!rec) return null;
    const now = Date.now();
    const playedAt = rec.playedAt || now;
    const expiresAt = rec.expiresAt || playedAt + MAX_TEST_FEED_AGE_MS;
    if (expiresAt <= now) {
      await idbDelete('played_test_ids', testId);
      return null;
    }
    return {
      testId: rec.testId,
      score: Number(rec.score) || 0,
      playedAt,
      expiresAt,
    };
  },

  async markTestPlayed(
    testId: string,
    meta?: { score?: number; playedAt?: number; expiresAt?: number }
  ): Promise<void> {
    const playedAt = meta?.playedAt || Date.now();
    const record: PlayedTestRecord = {
      testId,
      score: Number(meta?.score) || 0,
      playedAt,
      expiresAt: meta?.expiresAt || playedAt + MAX_TEST_FEED_AGE_MS,
    };
    await idbPut('played_test_ids', record);
  },

  // =========================================================================
  // LONG-PRESS WORD MEANING DICTIONARY CACHE (Max 500 words ~50 KB LRU)
  // =========================================================================
  async getWordDictionaryEntry(rawWord: string): Promise<WordDictionaryEntry | null> {
    const key = rawWord.trim().toLowerCase();
    if (!key) return null;
    const rec = await idbGet<WordDictionaryEntry>('word_dictionary', key);
    if (!rec) return null;
    // Touch LRU timestamp asynchronously
    void idbPut('word_dictionary', { ...rec, lastUsedAt: Date.now() });
    return rec;
  },

  async saveWordDictionaryEntry(entry: WordDictionaryEntry): Promise<void> {
    const key = entry.word.trim().toLowerCase();
    if (!key) return;
    await idbPut('word_dictionary', {
      ...entry,
      word: key,
      lastUsedAt: entry.lastUsedAt || Date.now(),
    });
    // Enforce 500-word LRU cap
    try {
      const all = await idbGetAll<WordDictionaryEntry>('word_dictionary');
      if (all.length > MAX_DICTIONARY_WORDS) {
        all.sort((a, b) => (a.lastUsedAt || 0) - (b.lastUsedAt || 0));
        const excess = all.length - MAX_DICTIONARY_WORDS;
        for (let i = 0; i < excess; i++) {
          await idbDelete('word_dictionary', all[i].word);
        }
      }
    } catch {
      // Non-critical LRU trim
    }
  },

  /**
   * 7-Day Local Auto-Purge:
   * Permanently removes expired entries from test_feed_cache, test_questions_cache,
   * test_review_local, and played_test_ids so low-end devices stay under ~1 MB for tests.
   * NEVER touches student scores, activity_timeline_*, profile, or downloaded_notes!
   */
  async purgeExpiredLocalTests(): Promise<number> {
    let deletedCount = 0;
    try {
      const now = Date.now();
      const cutoff = now - MAX_TEST_FEED_AGE_MS;

      const feedCards = await idbGetAll<TestFeedCardItem>('test_feed_cache');
      for (const card of feedCards) {
        const exp = card.expiresAt || card.createdAt + MAX_TEST_FEED_AGE_MS;
        if (exp <= now || card.createdAt < cutoff) {
          await idbDelete('test_feed_cache', card.id);
          deletedCount++;
        }
      }

      const qRows = await idbGetAll<TestQuestionsCacheRecord>('test_questions_cache');
      for (const row of qRows) {
        const exp = row.expiresAt || row.createdAt + MAX_TEST_FEED_AGE_MS;
        if (exp <= now || row.createdAt < cutoff) {
          await idbDelete('test_questions_cache', row.testId);
          deletedCount++;
        }
      }

      const reviewRows = await idbGetAll<TestReviewLocalRecord>('test_review_local');
      for (const row of reviewRows) {
        const exp = row.expiresAt || row.completedAt + MAX_TEST_FEED_AGE_MS;
        if (exp <= now || row.completedAt < cutoff) {
          await idbDelete('test_review_local', row.testId);
          deletedCount++;
        }
      }

      const playedRows = await idbGetAll<Partial<PlayedTestRecord> & { testId: string }>(
        'played_test_ids'
      );
      for (const row of playedRows) {
        const exp = row.expiresAt || (row.playedAt ? row.playedAt + MAX_TEST_FEED_AGE_MS : 0);
        if (exp > 0 && exp <= now) {
          await idbDelete('played_test_ids', row.testId);
          deletedCount++;
        }
      }
    } catch {
      // Non-critical
    }
    return deletedCount;
  },

  // =========================================================================
  // STUDENT PRIVATE BYOK API KEYS (100% Local IndexedDB — 0 Firebase Cost!)
  // =========================================================================
  async getStudentApiKeys(): Promise<StudentApiKeyRecord[]> {
    const rows = await idbGetAll<StudentApiKeyRecord>('student_api_keys');
    const now = Date.now();
    const today = new Date().toISOString().slice(0, 10);
    const normalized: StudentApiKeyRecord[] = [];

    for (const row of rows) {
      if (
        row.status === 'cooldown' &&
        ((row.cooldownUntil && row.cooldownUntil <= now) ||
          (row.cooldownDate && row.cooldownDate !== today))
      ) {
        const recovered: StudentApiKeyRecord = {
          ...row,
          status: 'ready',
          cooldownUntil: undefined,
          cooldownDate: undefined,
        };
        await idbPut('student_api_keys', recovered);
        normalized.push(recovered);
      } else {
        normalized.push(row);
      }
    }

    return normalized.sort((a, b) => a.createdAt - b.createdAt);
  },

  async saveStudentApiKey(record: StudentApiKeyRecord): Promise<void> {
    await idbPut('student_api_keys', record);
  },

  async deleteStudentApiKey(id: string): Promise<void> {
    await idbDelete('student_api_keys', id);
  },

  async markStudentApiKeyCooldown(id: string, cooldownMs = 5 * 60 * 1000): Promise<void> {
    const existing = await idbGet<StudentApiKeyRecord>('student_api_keys', id);
    if (!existing) return;
    await idbPut('student_api_keys', {
      ...existing,
      status: 'cooldown',
      cooldownUntil: Date.now() + cooldownMs,
      cooldownDate: new Date().toISOString().slice(0, 10),
    });
  },

  async markStudentApiKeyReady(id: string): Promise<void> {
    const existing = await idbGet<StudentApiKeyRecord>('student_api_keys', id);
    if (!existing || existing.status === 'ready') return;
    await idbPut('student_api_keys', {
      ...existing,
      status: 'ready',
      cooldownUntil: undefined,
      cooldownDate: undefined,
    });
  },

  // =========================================================================
  // DAILY 3-TEST CREATION QUOTA (Per Student UID, Local + RTDB Synced)
  // =========================================================================
  async getDailyTestCreateCount(uid: string, yyyymmdd: string): Promise<number> {
    const rec = await idbGet<DailyTestQuotaRecord>('daily_test_creates', `${uid}_${yyyymmdd}`);
    return rec ? Math.max(0, Number(rec.count) || 0) : 0;
  },

  async setDailyTestCreateCount(uid: string, yyyymmdd: string, count: number): Promise<void> {
    const record: DailyTestQuotaRecord = {
      id: `${uid}_${yyyymmdd}`,
      uid,
      date: yyyymmdd,
      count: Math.max(0, Math.round(count)),
      updatedAt: Date.now(),
    };
    await idbPut('daily_test_creates', record);
  },

  // =========================================================================
  // CHECKPOINTED RESUMABLE CREATE TEST DRAFT (Temporary IndexedDB Store)
  // =========================================================================
  async getCreateTestDraft(uid: string): Promise<CreateTestDraftCheckpoint | null> {
    const rec = await idbGet<CreateTestDraftCheckpoint>('create_test_draft', 'active_draft');
    if (!rec || rec.uid !== uid) return null;
    // Expire stale drafts older than 12 hours
    if (Date.now() - (rec.updatedAt || 0) > 12 * 60 * 60 * 1000) {
      await idbDelete('create_test_draft', 'active_draft');
      return null;
    }
    return rec;
  },

  async saveCreateTestDraft(draft: CreateTestDraftCheckpoint): Promise<void> {
    await idbPut('create_test_draft', {
      ...draft,
      id: 'active_draft',
      updatedAt: Date.now(),
    });
  },

  async clearCreateTestDraft(): Promise<void> {
    await idbDelete('create_test_draft', 'active_draft');
  },

  // =========================================================================
  // STUDIO DIAGRAM AUDIO CACHE (0ms Offline Play + Strict 30-Day Auto-Cleanup)
  // =========================================================================
  async getCachedDiagramAudio(url: string): Promise<{
    url: string;
    blob: Blob;
    noteId?: string;
    cachedAt: number;
    size: number;
  } | null> {
    if (!url) return null;
    const rec = await idbGet<{
      url: string;
      blob: Blob;
      noteId?: string;
      cachedAt: number;
      size: number;
    }>('diagram_audio_cache', url);
    if (!rec) return null;
    if (Date.now() - (rec.cachedAt || 0) > MAX_DIAGRAM_AUDIO_AGE_MS) {
      await idbDelete('diagram_audio_cache', url);
      return null;
    }
    return rec;
  },

  async saveCachedDiagramAudio(record: {
    url: string;
    blob: Blob;
    noteId?: string;
  }): Promise<void> {
    if (!record.url || !record.blob) return;
    await idbPut('diagram_audio_cache', {
      url: record.url,
      blob: record.blob,
      noteId: record.noteId || '',
      cachedAt: Date.now(),
      size: record.blob.size || 0,
    });
  },

  /**
   * STRICT 30-DAY FULL AUDIO AUTO-CLEANUP:
   * Deletes ALL `diagram_audio_cache` entries older than 30 days EVEN IF their note
   * is saved in `downloaded_notes`. NEVER touches `downloaded_notes` text or diagrams!
   */
  async purgeExpiredDiagramAudioCache(maxAgeMs = MAX_DIAGRAM_AUDIO_AGE_MS): Promise<number> {
    try {
      const all = await idbGetAll<{ url: string; cachedAt?: number }>('diagram_audio_cache');
      const cutoff = Date.now() - maxAgeMs;
      let removed = 0;
      for (const item of all) {
        if ((item.cachedAt || 0) < cutoff) {
          await idbDelete('diagram_audio_cache', item.url);
          removed += 1;
        }
      }
      return removed;
    } catch {
      return 0;
    }
  },

  // =========================================================================
  // FREE ICONIFY HD VECTOR CACHE (Offline Science / SST / Biology Icons)
  // =========================================================================
  async getCachedIconifySvg(iconName: string): Promise<{
    iconName: string;
    dataUri: string;
    cachedAt: number;
  } | null> {
    if (!iconName) return null;
    return idbGet<{ iconName: string; dataUri: string; cachedAt: number }>(
      'iconify_svg_cache',
      iconName
    );
  },

  async saveCachedIconifySvg(iconName: string, dataUri: string): Promise<void> {
    if (!iconName || !dataUri) return;
    await idbPut('iconify_svg_cache', {
      iconName,
      dataUri,
      cachedAt: Date.now(),
    });
  },
};
