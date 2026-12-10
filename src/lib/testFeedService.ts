import { get, ref, remove, set } from 'firebase/database';
import { doc, getDoc } from 'firebase/firestore';
import { HAS_RTDB, IS_DEMO_MODE } from '../config';
import type {
  StudentProfile,
  TestFeedCardItem,
  TestLeaderboardEntry,
  TestQuestionDifficulty,
  TestQuestionItem,
  TestTop3Entry,
} from '../types';
import { firestoreDb, realtimeDb } from './firebase';
import {
  estimatePayloadBytes,
  getActiveWriteFirebase,
  trackFirebaseBytes,
} from './firebaseManager';
import {
  formatCleanStudentAiError,
  studentRouteGenerateTestStage,
} from './studentAiRouter';
import { instantCache } from './instantCache';
import { offlineDb } from './offlineDb';
import { makeAvatarSvg } from './demoData';
import { syncAllTimeTop7IntoLocalBadges } from './leaderboardBadges';

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const DEMO_TEST_FEED_KEY = 'sankalp_demo_test_feed_v1';

interface DemoTestStore {
  top7: TestLeaderboardEntry[];
  feed: TestFeedCardItem[];
  questionsByTestId: Record<string, TestQuestionItem[]>;
  totalStudents: number;
}

function stripMd(val: unknown): string {
  return String(val ?? '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/[*#_`~]/g, '')
    .trim();
}

function buildInitialDemoStore(): DemoTestStore {
  const now = Date.now();
  const h = 60 * 60 * 1000;

  const top7: TestLeaderboardEntry[] = [
    {
      rank: 1,
      uid: 'demo_stu_top1',
      name: 'Aarav Sharma',
      userCode: 'AARAV10',
      className: 'Class 10',
      avatarUrl: makeAvatarSvg('Aarav Sharma', '#F59E0B'),
      totalTestScore: 550,
    },
    {
      rank: 2,
      uid: 'demo_stu_top2',
      name: 'Priya Patel',
      userCode: 'PRIYA10',
      className: 'Class 10',
      avatarUrl: makeAvatarSvg('Priya Patel', '#2563EB'),
      totalTestScore: 520,
    },
    {
      rank: 3,
      uid: 'demo_stu_top3',
      name: 'Rohan Verma',
      userCode: 'ROHAN09',
      className: 'Class 9',
      avatarUrl: makeAvatarSvg('Rohan Verma', '#10B981'),
      totalTestScore: 495,
    },
    {
      rank: 4,
      uid: 'demo_stu_top4',
      name: 'Ananya Gupta',
      userCode: 'ANANYA8',
      className: 'Class 8',
      avatarUrl: makeAvatarSvg('Ananya Gupta', '#8B5CF6'),
      totalTestScore: 470,
    },
    {
      rank: 5,
      uid: 'demo_stu_top5',
      name: 'Kabir Yadav',
      userCode: 'KABIR10',
      className: 'Class 10',
      avatarUrl: makeAvatarSvg('Kabir Yadav', '#EC4899'),
      totalTestScore: 445,
    },
    {
      rank: 6,
      uid: 'demo_stu_top6',
      name: 'Neha Singh',
      userCode: 'NEHA09',
      className: 'Class 9',
      avatarUrl: makeAvatarSvg('Neha Singh', '#0EA5E9'),
      totalTestScore: 420,
    },
    {
      rank: 7,
      uid: 'demo_stu_top7',
      name: 'Vikram Tiwari',
      userCode: 'VIKRAM8',
      className: 'Class 8',
      avatarUrl: makeAvatarSvg('Vikram Tiwari', '#14B8A6'),
      totalTestScore: 398,
    },
  ];

  const feed: TestFeedCardItem[] = [
    {
      id: 'test_demo_number_system',
      title: 'Number System & Real Numbers',
      description: 'Euclid division lemma, rational & irrational numbers, decimal expansions.',
      subject: 'Maths',
      classId: 'class_10',
      className: 'Class 10',
      fromClassBook: true,
      lesson: 'Lesson 1: Real Numbers',
      totalQuestions: 20,
      generatedCount: 5,
      status: 'ready',
      creator: {
        uid: 'demo_stu_top1',
        name: 'Aarav Sharma',
        userCode: 'AARAV10',
        avatarUrl: top7[0].avatarUrl,
        score: 550,
      },
      top3: [
        { rank: 1, uid: 'demo_stu_top1', name: 'Aarav Sharma', avatarUrl: top7[0].avatarUrl, score: 195 },
        { rank: 2, uid: 'demo_stu_top2', name: 'Priya Patel', avatarUrl: top7[1].avatarUrl, score: 182 },
        { rank: 3, uid: 'demo_stu_top5', name: 'Kabir Yadav', avatarUrl: top7[4].avatarUrl, score: 170 },
      ],
      uniquePlayedCount: 45,
      highestScore: 195,
      sourceContextSummary:
        'Euclid division algorithm, fundamental theorem of arithmetic, HCF-LCM relation, terminating vs non-terminating decimals.',
      createdAt: now - 3 * h,
      expiresAt: now - 3 * h + SEVEN_DAYS_MS,
    },
    {
      id: 'test_demo_light_optics',
      title: 'प्रकाश का परावर्तन और अपवर्तन',
      description: 'गोलीय दर्पण सूत्र, आवर्धन और स्नेल का अपवर्तन नियम।',
      subject: 'Science',
      classId: 'class_10',
      className: 'Class 10',
      fromClassBook: true,
      lesson: 'Lesson 10: Light',
      totalQuestions: 15,
      generatedCount: 5,
      status: 'ready',
      creator: {
        uid: 'demo_stu_top2',
        name: 'Priya Patel',
        userCode: 'PRIYA10',
        avatarUrl: top7[1].avatarUrl,
        score: 520,
      },
      top3: [
        { rank: 1, uid: 'demo_stu_top2', name: 'Priya Patel', avatarUrl: top7[1].avatarUrl, score: 145 },
        { rank: 2, uid: 'demo_stu_top1', name: 'Aarav Sharma', avatarUrl: top7[0].avatarUrl, score: 138 },
        { rank: 3, uid: 'demo_stu_top3', name: 'Rohan Verma', avatarUrl: top7[2].avatarUrl, score: 125 },
      ],
      uniquePlayedCount: 32,
      highestScore: 145,
      sourceContextSummary:
        'Mirror formula 1/f = 1/v + 1/u, lens formula, Snell law n1 sin i = n2 sin r, focal length & power of lens.',
      createdAt: now - 9 * h,
      expiresAt: now - 9 * h + SEVEN_DAYS_MS,
    },
    {
      id: 'test_demo_hindi_vyakaran',
      title: 'संधि, समास एवं अलंकार अभ्यास',
      description: 'बोर्ड परीक्षा के लिए महत्वपूर्ण हिंदी व्याकरण बहुविकल्पीय प्रश्न।',
      subject: 'Hindi',
      classId: 'class_9',
      className: 'Class 9',
      fromClassBook: true,
      lesson: 'Lesson 4: व्याकरण',
      totalQuestions: 10,
      generatedCount: 5,
      status: 'ready',
      creator: {
        uid: 'demo_stu_top3',
        name: 'Rohan Verma',
        userCode: 'ROHAN09',
        avatarUrl: top7[2].avatarUrl,
        score: 495,
      },
      top3: [],
      uniquePlayedCount: 0,
      highestScore: 0,
      sourceContextSummary: 'स्वर संधि, व्यंजन संधि, तत्पुरुष व बहुव्रीहि समास, उपमा तथा रूपक अलंकार।',
      createdAt: now - 18 * h,
      expiresAt: now - 18 * h + SEVEN_DAYS_MS,
    },
    {
      id: 'test_demo_linear_eq',
      title: 'Linear Equations in One Variable',
      description: 'Word problems and algebraic balancing equations for Class 8.',
      subject: 'Maths',
      classId: 'class_8',
      className: 'Class 8',
      fromClassBook: true,
      lesson: 'Lesson 2: Linear Equations',
      totalQuestions: 15,
      generatedCount: 5,
      status: 'ready',
      creator: {
        uid: 'demo_stu_top4',
        name: 'Ananya Gupta',
        userCode: 'ANANYA8',
        avatarUrl: top7[3].avatarUrl,
        score: 470,
      },
      top3: [
        { rank: 1, uid: 'demo_stu_top4', name: 'Ananya Gupta', avatarUrl: top7[3].avatarUrl, score: 140 },
        { rank: 2, uid: 'demo_stu_top7', name: 'Vikram Tiwari', avatarUrl: top7[6].avatarUrl, score: 130 },
      ],
      uniquePlayedCount: 19,
      highestScore: 140,
      sourceContextSummary: 'Solving ax + b = c, transposing terms, age & perimeter word problems.',
      createdAt: now - 30 * h,
      expiresAt: now - 30 * h + SEVEN_DAYS_MS,
    },
  ];

  return {
    top7,
    feed,
    questionsByTestId: {},
    totalStudents: 120,
  };
}

function loadDemoTestStore(): DemoTestStore {
  try {
    const raw = window.localStorage.getItem(DEMO_TEST_FEED_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as DemoTestStore;
      if (parsed && Array.isArray(parsed.feed) && Array.isArray(parsed.top7)) {
        const now = Date.now();
        parsed.feed = parsed.feed.filter((c) => (c.expiresAt || c.createdAt + SEVEN_DAYS_MS) > now);
        return parsed;
      }
    }
  } catch {
    // ignore
  }
  const initial = buildInitialDemoStore();
  saveDemoTestStore(initial);
  return initial;
}

function saveDemoTestStore(store: DemoTestStore): void {
  try {
    window.localStorage.setItem(DEMO_TEST_FEED_KEY, JSON.stringify(store));
  } catch {
    // ignore
  }
}

function getTargetRtdb() {
  const active = getActiveWriteFirebase();
  return active.rtdb || realtimeDb;
}

function getTargetFirestore() {
  const active = getActiveWriteFirebase();
  return active.firestore || firestoreDb;
}

/**
 * Resolves the REAL active website student count (never hardcoded 500!).
 * Checks Firestore app_meta/dashboard_stats.total_students (single doc read) or real active
 * students count, mirrors to RTDB meta/total_students, and falls back gracefully offline.
 */
async function resolveRealActiveStudentCount(
  rtdbCountSnap: { exists: () => boolean; val: () => unknown } | null,
  fallbackFloor: number
): Promise<number> {
  const rtdbVal =
    rtdbCountSnap && rtdbCountSnap.exists() ? Math.max(0, Number(rtdbCountSnap.val()) || 0) : 0;

  // Spark Quota Guard: Trust RTDB meta/total_students first (0 Firestore reads!)
  if (rtdbVal > 0) {
    return Math.max(rtdbVal, fallbackFloor, 1);
  }

  const cachedDashboardCount = Math.max(
    0,
    Number(instantCache.getDashboardStats()?.total_students) || 0
  );
  const cachedTotalCount = Math.max(0, Number(instantCache.getTotalStudentsCount()) || 0);
  if (cachedDashboardCount > 0 || cachedTotalCount > 0) {
    return Math.max(cachedDashboardCount, cachedTotalCount, fallbackFloor, 1);
  }

  // Last-resort single-doc read only if RTDB & cache are both empty (gracefully ignored for students)
  let firestoreVal = 0;
  const targetDb = getTargetFirestore();
  if (targetDb && (typeof navigator === 'undefined' || navigator.onLine)) {
    try {
      const statsSnap = await getDoc(doc(targetDb, 'app_meta', 'dashboard_stats'));
      if (statsSnap.exists()) {
        const raw = Number((statsSnap.data() as { total_students?: number })?.total_students);
        if (Number.isFinite(raw) && raw > 0) {
          firestoreVal = Math.round(raw);
        }
      }
    } catch {
      // Expected for non-admin student accounts where app_meta/dashboard_stats is admin-only
    }
  }

  // Mirror fresh Firestore count to RTDB meta/total_students (best-effort)
  const targetRtdb = getTargetRtdb();
  if (firestoreVal > 0 && HAS_RTDB && targetRtdb) {
    void set(ref(targetRtdb, 'meta/total_students'), firestoreVal).catch(() => {});
  }

  return Math.max(firestoreVal, fallbackFloor, 1);
}

function normalizeQuestionList(
  rawList: Array<{
    questionText?: string;
    options?: string[];
    correctIndex?: number;
    difficulty?: string;
    explanation?: string;
  }>,
  testId: string
): TestQuestionItem[] {
  const out: TestQuestionItem[] = [];
  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    const qText = stripMd(item?.questionText);
    const rawOpts = Array.isArray(item?.options)
      ? item.options.map((o) => stripMd(o)).filter(Boolean)
      : [];
    if (!qText || rawOpts.length < 4) continue;

    const opts: [string, string, string, string] = [
      rawOpts[0],
      rawOpts[1],
      rawOpts[2],
      rawOpts[3],
    ];
    const idxNum = Number(item?.correctIndex);
    const correctIndex: 0 | 1 | 2 | 3 =
      idxNum === 1 || idxNum === 2 || idxNum === 3 ? idxNum : 0;
    const rawDiff = String(item?.difficulty || 'medium').toLowerCase();
    const difficulty: TestQuestionDifficulty =
      rawDiff === 'easy' || rawDiff === 'hard' ? rawDiff : 'medium';

    out.push({
      id: `${testId}_q_${out.length + 1}`,
      index: out.length + 1,
      questionText: qText,
      options: opts,
      correctIndex,
      difficulty,
      ...(item?.explanation ? { explanation: stripMd(item.explanation) } : {}),
    });
  }
  return out;
}

function buildDemoFallbackQuestions(
  testId: string,
  title: string,
  subject: string,
  className: string
): TestQuestionItem[] {
  const isEnglishSubject = /english|अंग्रेजी|अंग्रेज़ी/i.test(subject);
  const isHindiOrSanskrit = /hindi|हिंदी|हिन्दी|sanskrit|संस्कृत/i.test(subject);

  if (isEnglishSubject) {
    return [
      {
        id: `${testId}_q_1`,
        index: 1,
        questionText: `Which grammatical rule best represents the core concept of "${title}"?`,
        options: [
          'Using accurate tense and subject-verb agreement (सही काल और क्रिया का प्रयोग)',
          'Ignoring sentence punctuation',
          'Mixing singular and plural verbs randomly',
          'Skipping basic sentence structure',
        ],
        correctIndex: 0,
        difficulty: 'easy',
        explanation: 'Correct tense and subject-verb agreement form the base of clear English.',
      },
      {
        id: `${testId}_q_2`,
        index: 2,
        questionText: `When answering a ${className} English question on "${title}", what should you check first?`,
        options: [
          'Only the length of the options',
          'The key tense, context, and grammar clues (संदर्भ और व्याकरण संकेत)',
          'Unrelated chapters',
          'The option letter',
        ],
        correctIndex: 1,
        difficulty: 'easy',
        explanation: 'Context clues and tense markers guide you directly to the right choice.',
      },
      {
        id: `${testId}_q_3`,
        index: 3,
        questionText: `Which common mistake reduces marks in "${title}" English MCQs?`,
        options: [
          'Reading the full sentence carefully',
          'Missing negative words like "NOT" or "EXCEPT" (नकारात्मक शब्द छोड़ देना)',
          'Eliminating wrong choices first',
          'Checking spelling carefully',
        ],
        correctIndex: 1,
        difficulty: 'medium',
        explanation: 'Always underline qualifiers like NOT or EXCEPT before choosing.',
      },
      {
        id: `${testId}_q_4`,
        index: 4,
        questionText: `How should you identify the most accurate synonym/usage in "${title}"?`,
        options: [
          'Guess by sound alone',
          'Match the word meaning to the exact sentence context (वाक्य के संदर्भ के अनुसार)',
          'Pick the shortest word always',
          'Ignore parts of speech',
        ],
        correctIndex: 1,
        difficulty: 'medium',
        explanation: 'Meaning and part of speech must match the sentence context.',
      },
      {
        id: `${testId}_q_5`,
        index: 5,
        questionText: `Which habit helps master advanced "${title}" comprehension and grammar questions?`,
        options: [
          'Practising active-passive, direct-indirect, and contextual vocabulary together',
          'Memorizing option letters blindly',
          'Skipping tricky grammar rules',
          'Reading without understanding meaning',
        ],
        correctIndex: 0,
        difficulty: 'hard',
        explanation: 'Combining grammar rules with context builds strong exam accuracy.',
      },
    ];
  }

  if (isHindiOrSanskrit) {
    return [
      {
        id: `${testId}_q_1`,
        index: 1,
        questionText: `${title} का सबसे मूलभूत सिद्धांत निम्नलिखित में से कौन-सा है?`,
        options: [
          'सटीक परिभाषा और नियम का क्रमबद्ध प्रयोग',
          'केवल रटकर उत्तर याद करना',
          'बिना उदाहरण के अनुमान लगाना',
          'इनमें से कोई नहीं',
        ],
        correctIndex: 0,
        difficulty: 'easy',
        explanation: 'सही अवधारणा और नियम का प्रयोग प्रत्येक अध्याय की नींव होता है।',
      },
      {
        id: `${testId}_q_2`,
        index: 2,
        questionText: `${className} के ${subject} विषय में "${title}" से संबंधित मुख्य विशेषता पहचानिए:`,
        options: [
          'यह केवल मौखिक अभ्यास तक सीमित है',
          'यह बोर्ड परीक्षा में संकल्पनात्मक समझ जाँचता है',
          'इसका अन्य अध्यायों से कोई संबंध नहीं है',
          'इसमें नियम का उपयोग नहीं होता',
        ],
        correctIndex: 1,
        difficulty: 'easy',
        explanation: 'यह अध्याय विद्यार्थियों की मूल संकल्पनात्मक समझ विकसित करता है।',
      },
      {
        id: `${testId}_q_3`,
        index: 3,
        questionText: `${title} पर आधारित प्रश्न हल करते समय पहला सही चरण क्या होना चाहिए?`,
        options: [
          'दिए गए तथ्यों और शर्तों को स्पष्ट रूप से समझना',
          'सीधे अंतिम विकल्प का अनुमान लगाना',
          'प्रश्न का केवल अंतिम शब्द पढ़ना',
          'सभी चरण छोड़कर उत्तर लिखना',
        ],
        correctIndex: 0,
        difficulty: 'medium',
        explanation: 'दिए गए मान व शर्तें समझने से त्रुटि की संभावना न्यूनतम हो जाती है।',
      },
      {
        id: `${testId}_q_4`,
        index: 4,
        questionText: `${title} में प्रायः विद्यार्थी कौन-सी सामान्य गलती करते हैं?`,
        options: [
          'नियमों की तुलना करना',
          'शर्त या शब्द-अर्थ की अनदेखी करना',
          'सही क्रम से हल करना',
          'उत्तर की पुनः जाँच करना',
        ],
        correctIndex: 1,
        difficulty: 'medium',
        explanation: 'शर्त और अर्थ की अनदेखी करने से उत्तर गलत हो जाता है।',
      },
      {
        id: `${testId}_q_5`,
        index: 5,
        questionText: `${title} के उच्च-स्तरीय अनुप्रयोग के लिए कौन-सा कथन सर्वाधिक उपयुक्त है?`,
        options: [
          'अवधारणा को नए प्रश्नों और उदाहरणों से जोड़ना',
          'केवल एक ही उदाहरण को बार-बार दोहराना',
          'कठिन प्रश्नों को छोड़ देना',
          'परिभाषा को अपूर्ण याद रखना',
        ],
        correctIndex: 0,
        difficulty: 'hard',
        explanation: 'अवधारणा को नए संदर्भों में लागू करना उच्च स्तरीय समझ दर्शाता है।',
      },
    ];
  }

  // Maths, Science, Social Science & General -> Bihar student natural Hindi with English terms in parentheses
  return [
    {
      id: `${testId}_q_1`,
      index: 1,
      questionText: `${subject} के "${title}" अध्याय का सबसे मूलभूत सिद्धांत (Core Principle) कौन-सा है?`,
      options: [
        'सटीक परिभाषा (Definition) और नियम का क्रमबद्ध प्रयोग',
        'बिना शर्त जाँचे केवल अनुमान (Guess) लगाना',
        'मात्रक (Units) और चिह्नों की अनदेखी करना',
        'इनमें से कोई नहीं (None of these)',
      ],
      correctIndex: 0,
      difficulty: 'easy',
      explanation: 'सटीक परिभाषा और सूत्र (Formula) का सही प्रयोग हर अध्याय की नींव होता है।',
    },
    {
      id: `${testId}_q_2`,
      index: 2,
      questionText: `${className} के ${subject} में "${title}" से जुड़ा प्रश्न हल करते समय सबसे पहले क्या पहचानना चाहिए?`,
      options: [
        'केवल सबसे लंबा विकल्प',
        'दिए गए मान (Given Values), शर्तें और अज्ञात राशि',
        'दूसरे अध्याय के असंबद्ध सूत्र',
        'प्रश्न की क्रम संख्या',
      ],
      correctIndex: 1,
      difficulty: 'easy',
      explanation: 'दिए गए मान (Given Values) लिखने से गणना की गलती नहीं होती।',
    },
    {
      id: `${testId}_q_3`,
      index: 3,
      questionText: `"${title}" के प्रश्नों में मध्य चरणों (Intermediate Steps) की जाँच क्यों आवश्यक है?`,
      options: [
        'इससे समय व्यर्थ होता है',
        'इससे चिह्न (Sign), मात्रक (Unit) और तर्क की गलती तुरंत पकड़ में आती है',
        'इससे सूत्र याद रखने की जरूरत नहीं पड़ती',
        'यह केवल निबंध के लिए उपयोगी है',
      ],
      correctIndex: 1,
      difficulty: 'medium',
      explanation: 'मध्य चरणों की जाँच से परीक्षा में नकारात्मक अंक (Negative Marking) से बचाव होता है।',
    },
    {
      id: `${testId}_q_4`,
      index: 4,
      questionText: `"${title}" पर आधारित बहुविकल्पीय (MCQ) प्रश्नों में विद्यार्थी प्रायः कौन-सी गलती करते हैं?`,
      options: [
        'सभी चारों विकल्प ध्यान से पढ़ना',
        '"नहीं" (NOT) या "असत्य" (FALSE) जैसे मुख्य शब्दों को अनदेखा करना',
        'गलत विकल्पों को हटाना (Elimination)',
        'सूत्र की पुनः जाँच करना',
      ],
      correctIndex: 1,
      difficulty: 'medium',
      explanation: 'नकारात्मक शब्द (NOT/EXCEPT) ध्यान से न पढ़ने पर आता हुआ प्रश्न भी गलत हो जाता है।',
    },
    {
      id: `${testId}_q_5`,
      index: 5,
      questionText: `"${title}" (${className}) के कठिन अनुप्रयोग (Application) प्रश्नों में महारत कैसे हासिल करें?`,
      options: [
        'मुख्य सूत्रों (Formulas) को अवधारणात्मक उदाहरणों और विशेष स्थितियों से जोड़कर',
        'केवल पुराने टेस्ट के विकल्प अक्षर रटकर',
        'बहु-चरणीय (Multi-step) प्रश्नों को छोड़कर',
        'बिना समझे केवल तेज़ी से उत्तर चुनकर',
      ],
      correctIndex: 0,
      difficulty: 'hard',
      explanation: 'सूत्रों को संकल्पनात्मक समझ (Conceptual Understanding) से जोड़ने पर कठिन प्रश्न भी सरल हो जाते हैं।',
    },
  ];
}

export const testFeedService = {
  /**
   * 0-Firestore-Read Snapshot Fetch (strictly 1-time RTDB get() — ZERO persistent listeners!)
   * Fetches test_leaderboard_top7, test_feed, and total student count cleanly.
   */
  async fetchTestFeedBundle(student: StudentProfile | null): Promise<{
    top7: TestLeaderboardEntry[];
    feed: TestFeedCardItem[];
    playedIds: string[];
    totalStudents: number;
  }> {
    const playedIds = await offlineDb.getPlayedTestIds();
    instantCache.setPlayedTestIds(playedIds);

    if (IS_DEMO_MODE) {
      const store = loadDemoTestStore();
      const now = Date.now();
      const validFeed = store.feed
        .filter((c) => (c.expiresAt || c.createdAt + SEVEN_DAYS_MS) > now)
        .sort((a, b) => b.createdAt - a.createdAt);

      instantCache.setTestLeaderboardTop7(store.top7);
      instantCache.setTestFeedCards(validFeed);
      instantCache.setTotalStudentsCount(store.totalStudents);
      await offlineDb.saveCachedTestFeed(validFeed);

      return {
        top7: store.top7,
        feed: validFeed,
        playedIds,
        totalStudents: store.totalStudents,
      };
    }

    // Offline fallback -> serve 100% from local IndexedDB + instantCache (0 network calls)
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      const cachedFeed = await offlineDb.getCachedTestFeed();
      return {
        top7: instantCache.getTestLeaderboardTop7(),
        feed: cachedFeed.length > 0 ? cachedFeed : instantCache.getTestFeedCards(),
        playedIds,
        totalStudents:
          instantCache.getTotalStudentsCount() ??
          instantCache.getDashboardStats()?.total_students ??
          0,
      };
    }

    const targetRtdb = getTargetRtdb();
    if (!HAS_RTDB || !targetRtdb) {
      const cachedFeed = await offlineDb.getCachedTestFeed();
      return {
        top7: instantCache.getTestLeaderboardTop7(),
        feed: cachedFeed,
        playedIds,
        totalStudents: instantCache.getTotalStudentsCount() ?? 0,
      };
    }

    try {
      // Strictly 1-time get() calls (ZERO onValue listeners -> 0 concurrent connections consumed!)
      const [top7Snap, feedSnap, countSnap] = await Promise.all([
        get(ref(targetRtdb, 'test_leaderboard_top7')),
        get(ref(targetRtdb, 'test_feed')),
        get(ref(targetRtdb, 'meta/total_students')).catch(() => null),
      ]);

      // Parse Top 7 Deck (strictly real students only — never fake names!)
      let top7: TestLeaderboardEntry[] = [];
      if (top7Snap.exists()) {
        const raw = top7Snap.val();
        const arr: Partial<TestLeaderboardEntry>[] = Array.isArray(raw)
          ? raw
          : Object.values(raw as Record<string, Partial<TestLeaderboardEntry>>);
        top7 = arr
          .filter((item): item is Partial<TestLeaderboardEntry> => Boolean(item && item.uid))
          .sort((a, b) => (Number(b.totalTestScore) || 0) - (Number(a.totalTestScore) || 0))
          .slice(0, 7)
          .map((item, idx) => ({
            rank: idx + 1,
            uid: String(item.uid),
            name: String(item.name || 'Student'),
            userCode: String(item.userCode || ''),
            className: String(item.className || ''),
            avatarUrl: String(item.avatarUrl || makeAvatarSvg(String(item.name || 'ST'), '#2563EB')),
            totalTestScore: Number(item.totalTestScore) || 0,
          }));
      }
      if (top7.length > 0) {
        syncAllTimeTop7IntoLocalBadges(top7);
      }

      // Parse 7-Day Feed Cards (filter out expired client-side immediately)
      const now = Date.now();
      let feed: TestFeedCardItem[] = [];
      if (feedSnap.exists()) {
        const rawFeed = feedSnap.val() as Record<string, Partial<TestFeedCardItem>>;
        feed = Object.entries(rawFeed)
          .map(([key, item]) => {
            const createdAt = Number(item?.createdAt) || now;
            const expiresAt = Number(item?.expiresAt) || createdAt + SEVEN_DAYS_MS;
            const rawTop3: Array<Partial<TestTop3Entry>> = Array.isArray(item?.top3)
              ? (item.top3 as Array<Partial<TestTop3Entry>>)
              : item?.top3 && typeof item.top3 === 'object'
                ? (Object.values(item.top3) as Array<Partial<TestTop3Entry>>)
                : [];
            return {
              id: String(item?.id || key),
              title: String(item?.title || 'Untitled Test'),
              description: String(item?.description || ''),
              subject: String(item?.subject || 'General'),
              classId: String(item?.classId || ''),
              className: String(item?.className || ''),
              fromClassBook: Boolean(item?.fromClassBook),
              lesson: String(item?.lesson || ''),
              totalQuestions: Math.max(5, Math.min(30, Number(item?.totalQuestions) || 10)),
              generatedCount: Number(item?.generatedCount) || 5,
              status: item?.status === 'generating' ? 'generating' : 'ready',
              creator: {
                uid: String(item?.creator?.uid || ''),
                name: String(item?.creator?.name || 'Student'),
                userCode: String(item?.creator?.userCode || ''),
                avatarUrl: String(
                  item?.creator?.avatarUrl ||
                    makeAvatarSvg(String(item?.creator?.name || 'ST'), '#2563EB')
                ),
                score: Number(item?.creator?.score) || 0,
              },
              top3: rawTop3
                .filter((t): t is Partial<TestTop3Entry> => Boolean(t && t.uid))
                .sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0))
                .slice(0, 3)
                .map((t, idx) => ({
                  rank: idx + 1,
                  uid: String(t.uid),
                  name: String(t.name || 'Student'),
                  avatarUrl: String(t.avatarUrl || makeAvatarSvg(String(t.name || 'ST'), '#2563EB')),
                  score: Number(t.score) || 0,
                })),
              uniquePlayedCount: Number(item?.uniquePlayedCount) || 0,
              highestScore: Number(item?.highestScore) || 0,
              sourceContextSummary: String(item?.sourceContextSummary || ''),
              createdAt,
              expiresAt,
            } as TestFeedCardItem;
          })
          .filter((card) => card.expiresAt > now)
          .sort((a, b) => b.createdAt - a.createdAt);
      }

      // Merge with fresh local cache so recently completed test stats/top3/top7 never regress to 0
      const localCachedCards = instantCache.getTestFeedCards();
      const localCardById = new Map(localCachedCards.map((c) => [c.id, c]));
      const playedSet = new Set(playedIds);
      feed = feed.map((remoteCard) => {
        const localCard = localCardById.get(remoteCard.id);
        if (
          localCard &&
          playedSet.has(remoteCard.id) &&
          (localCard.uniquePlayedCount > remoteCard.uniquePlayedCount ||
            (localCard.top3.length > 0 && remoteCard.top3.length === 0))
        ) {
          return {
            ...remoteCard,
            uniquePlayedCount: Math.max(remoteCard.uniquePlayedCount, localCard.uniquePlayedCount),
            highestScore: Math.max(remoteCard.highestScore, localCard.highestScore),
            top3: remoteCard.top3.length >= localCard.top3.length ? remoteCard.top3 : localCard.top3,
          };
        }
        return remoteCard;
      });

      const localTop7 = instantCache.getTestLeaderboardTop7();
      if (top7.length === 0 && localTop7.length > 0) {
        top7 = localTop7;
      }

      // Resolve REAL active website student count (never hardcoded 500!)
      const maxPlayedInFeed = feed.reduce((m, c) => Math.max(m, c.uniquePlayedCount), 0);
      const totalStudents = await resolveRealActiveStudentCount(
        countSnap,
        Math.max(maxPlayedInFeed, top7.length, student ? 1 : 0)
      );

      instantCache.setTestLeaderboardTop7(top7);
      instantCache.setTestFeedCards(feed);
      instantCache.setTotalStudentsCount(totalStudents);
      await offlineDb.saveCachedTestFeed(feed);

      return { top7, feed, playedIds, totalStudents };
    } catch {
      const cachedFeed = await offlineDb.getCachedTestFeed();
      return {
        top7: instantCache.getTestLeaderboardTop7(),
        feed: cachedFeed.length > 0 ? cachedFeed : instantCache.getTestFeedCards(),
        playedIds,
        totalStudents: Math.max(
          instantCache.getTotalStudentsCount() ?? 0,
          instantCache.getDashboardStats()?.total_students ?? 0,
          1
        ),
      };
    }
  },

  /**
   * 100% Local Client-Side YouTube-Style Interest Ranking Algorithm (0 server load):
   * - +50 pts: Student's own Class
   * - +30 pts: Weak Subject inferred from local IndexedDB homework/activity history
   * - +20 pts: Unplayed Test (not in playedIds)
   * - +10 pts: Recency boost (decays smoothly across 7 days)
   */
  rankTestFeedForStudent(params: {
    cards: TestFeedCardItem[];
    student: StudentProfile | null;
    playedIds: string[];
    weakSubjects: string[];
  }): TestFeedCardItem[] {
    const { cards, student, playedIds, weakSubjects } = params;
    const playedSet = new Set(playedIds);
    const weakSet = new Set(weakSubjects.map((s) => s.toLowerCase().trim()).filter(Boolean));
    const now = Date.now();

    const scoreCard = (card: TestFeedCardItem): number => {
      let score = 0;
      if (student && card.classId && card.classId === student.class_id) {
        score += 50;
      }
      if (weakSet.size > 0 && weakSet.has(card.subject.toLowerCase().trim())) {
        score += 30;
      }
      if (!playedSet.has(card.id)) {
        score += 20;
      }
      const ageRatio = Math.max(0, 1 - (now - card.createdAt) / SEVEN_DAYS_MS);
      score += ageRatio * 10;
      return score;
    };

    return [...cards].sort((a, b) => {
      const diff = scoreCard(b) - scoreCard(a);
      if (Math.abs(diff) > 0.01) return diff;
      return b.createdAt - a.createdAt;
    });
  },

  /**
   * Infers student's weak subjects purely from local IndexedDB homework attempts & activity (0 DB reads).
   */
  async getLocalWeakSubjects(student: StudentProfile | null): Promise<string[]> {
    if (!student) return [];
    try {
      const [attemptMap, classDoc] = await Promise.all([
        offlineDb.getHomeworkAttemptMap(student.uid),
        offlineDb.getCachedClass(student.class_id),
      ]);

      const wrongCount = Object.values(attemptMap).filter((v) => v === 'wrong').length;
      if (wrongCount === 0 && student.progress_score >= 60) {
        return [];
      }

      // Highlight subjects in the student's class that need extra practice when overall trend is flat/down
      const subjects = classDoc?.subjects || instantCache.getClassSubjects(student.class_id);
      if (subjects.length === 0) return [];
      return subjects.slice(0, 2).map((s) => s.name);
    } catch {
      return [];
    }
  },

  /**
   * Stage 1 — Analyze Entered Info + Local Sources (strictly using Student BYOK Key #1)
   */
  async runCreateTestStage1Analyze(params: {
    title: string;
    subject: string;
    className: string;
    description: string;
    lesson: string;
    fromClassBook: boolean;
    totalQuestions: number;
    sourceTexts: string[];
    sourceUrls: string[];
    images: Array<{ base64: string; mimeType: string }>;
    preferredKeyIndex?: number;
    signal?: AbortSignal;
  }): Promise<{ cleanedTopic: string; extractedSummary: string }> {
    const { ok, status, data } = await studentRouteGenerateTestStage({
      stage: 'analyze',
      title: params.title,
      subject: params.subject,
      className: params.className,
      description: params.description,
      lesson: params.lesson,
      fromClassBook: params.fromClassBook,
      totalQuestions: params.totalQuestions,
      sourceTexts: params.sourceTexts,
      sourceUrls: params.sourceUrls,
      images: params.images,
      preferredKeyIndex: params.preferredKeyIndex ?? 0,
      signal: params.signal,
    });

    if (data.demoFallback) {
      await new Promise((r) => window.setTimeout(r, 650));
      if (params.signal?.aborted) throw new Error('CANCELLED');
      const snippet = [
        params.title,
        params.lesson ? `Lesson: ${params.lesson}` : '',
        params.description,
        params.sourceTexts.join(' ').slice(0, 450),
      ]
        .filter(Boolean)
        .join(' — ')
        .slice(0, 900);
      return {
        cleanedTopic: params.title,
        extractedSummary: snippet || params.title,
      };
    }

    if (!ok || data.error) {
      throw new Error(
        formatCleanStudentAiError(data.error || 'Failed to analyze sources', status)
      );
    }

    return {
      cleanedTopic: stripMd(data.cleanedTopic) || params.title,
      extractedSummary:
        stripMd(data.extractedSummary) || params.description || params.title,
    };
  },

  /**
   * Stage 2 — Research Concept & Build Compact Knowledge Base (strictly using Student BYOK Key #2)
   */
  async runCreateTestStage2Research(params: {
    title: string;
    subject: string;
    className: string;
    description: string;
    lesson: string;
    fromClassBook: boolean;
    totalQuestions: number;
    extractedSummary: string;
    preferredKeyIndex?: number;
    signal?: AbortSignal;
  }): Promise<string> {
    const { ok, status, data } = await studentRouteGenerateTestStage({
      stage: 'research',
      title: params.title,
      subject: params.subject,
      className: params.className,
      description: params.description,
      lesson: params.lesson,
      fromClassBook: params.fromClassBook,
      totalQuestions: params.totalQuestions,
      contextSummary: params.extractedSummary,
      preferredKeyIndex: params.preferredKeyIndex ?? 1,
      signal: params.signal,
    });

    if (data.demoFallback) {
      await new Promise((r) => window.setTimeout(r, 650));
      if (params.signal?.aborted) throw new Error('CANCELLED');
      return `${params.className} ${params.subject}: ${params.title}. ${params.extractedSummary}`.slice(
        0,
        1400
      );
    }

    if (!ok || data.error) {
      throw new Error(
        formatCleanStudentAiError(data.error || 'Failed to research concept base', status)
      );
    }

    return (
      stripMd(data.sourceContextSummary) ||
      params.extractedSummary ||
      params.title
    ).slice(0, 1500);
  },

  /**
   * Stage 3A — Draft First 5 Adaptive MCQs (can run in parallel with Stage 2 when 2+ student keys exist!)
   */
  async runCreateTestStage3DraftQuestions(params: {
    testId: string;
    title: string;
    subject: string;
    className: string;
    description: string;
    fromClassBook: boolean;
    lesson: string;
    totalQuestions: number;
    contextSummary: string;
    weakTopics: string[];
    preferredKeyIndex?: number;
    signal?: AbortSignal;
  }): Promise<TestQuestionItem[]> {
    const { ok, status, data } = await studentRouteGenerateTestStage({
      stage: 'questions',
      title: params.title,
      subject: params.subject,
      className: params.className,
      description: params.description,
      lesson: params.lesson,
      fromClassBook: params.fromClassBook,
      totalQuestions: params.totalQuestions,
      contextSummary: params.contextSummary,
      weakTopics: params.weakTopics,
      preferredKeyIndex: params.preferredKeyIndex ?? 2,
      signal: params.signal,
    });

    if (data.demoFallback) {
      await new Promise((r) => window.setTimeout(r, 700));
      if (params.signal?.aborted) throw new Error('CANCELLED');
      return buildDemoFallbackQuestions(
        params.testId,
        params.title,
        params.subject,
        params.className
      );
    }

    if (!ok || data.error) {
      throw new Error(
        formatCleanStudentAiError(data.error || 'Failed to prepare adaptive questions', status)
      );
    }

    const questions = normalizeQuestionList(
      Array.isArray(data.questions) ? data.questions : [],
      params.testId
    );
    if (questions.length < 3) {
      throw new Error('Could not generate enough valid questions — Tap Resume to retry');
    }
    return questions;
  },

  /**
   * Stage 3B — Publish Prepared Test Card & Starter Questions to RTDB + IndexedDB (0 Firestore reads!)
   */
  async publishPreparedTest(params: {
    testId: string;
    student: StudentProfile;
    classId: string;
    className: string;
    title: string;
    subject: string;
    description: string;
    fromClassBook: boolean;
    lesson: string;
    totalQuestions: number;
    sourceContextSummary: string;
    questions: TestQuestionItem[];
  }): Promise<{ card: TestFeedCardItem; questions: TestQuestionItem[] }> {
    const now = Date.now();
    const clampedTotal = Math.max(5, Math.min(30, Math.round(params.totalQuestions)));
    const expiresAt = now + SEVEN_DAYS_MS;

    const card: TestFeedCardItem = {
      id: params.testId,
      title: params.title.trim(),
      description: params.description.trim(),
      subject: params.subject.trim(),
      classId: params.classId,
      className: params.className,
      fromClassBook: params.fromClassBook,
      lesson: params.fromClassBook ? params.lesson.trim() : '',
      totalQuestions: clampedTotal,
      generatedCount: params.questions.length,
      status: 'ready',
      creator: {
        uid: params.student.uid,
        name: params.student.full_name,
        userCode: params.student.user_code,
        avatarUrl: params.student.avatar_url,
        score: Math.round(params.student.progress_score || 0),
      },
      top3: [],
      uniquePlayedCount: 0,
      highestScore: 0,
      sourceContextSummary: params.sourceContextSummary.slice(0, 1500),
      createdAt: now,
      expiresAt,
    };

    if (IS_DEMO_MODE) {
      const store = loadDemoTestStore();
      store.feed = [card, ...store.feed];
      store.questionsByTestId[params.testId] = params.questions;
      saveDemoTestStore(store);
    } else {
      const targetRtdb = getTargetRtdb();
      if (HAS_RTDB && targetRtdb) {
        await Promise.all([
          set(ref(targetRtdb, `test_feed/${params.testId}`), card),
          set(ref(targetRtdb, `test_questions/${params.testId}`), params.questions),
        ]);
        const bytes = estimatePayloadBytes(card) + estimatePayloadBytes(params.questions);
        void trackFirebaseBytes('rtdb', bytes);
      }
    }

    await Promise.all([
      offlineDb.upsertCachedTestFeedCard(card),
      offlineDb.saveCachedTestQuestions(params.testId, params.questions, now, expiresAt),
    ]);
    const prevFeed = instantCache.getTestFeedCards();
    instantCache.setTestFeedCards([card, ...prevFeed.filter((c) => c.id !== params.testId)]);

    return { card, questions: params.questions };
  },

  /**
   * Stage 3 — Convenience sequential wrapper (Draft + Publish)
   */
  async runCreateTestStage3AndPublish(params: {
    student: StudentProfile;
    classId: string;
    className: string;
    title: string;
    subject: string;
    description: string;
    fromClassBook: boolean;
    lesson: string;
    totalQuestions: number;
    sourceContextSummary: string;
    weakTopics: string[];
    preferredKeyIndex?: number;
    signal?: AbortSignal;
  }): Promise<{ card: TestFeedCardItem; questions: TestQuestionItem[] }> {
    const testId = `test_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const questions = await this.runCreateTestStage3DraftQuestions({
      testId,
      title: params.title,
      subject: params.subject,
      className: params.className,
      description: params.description,
      fromClassBook: params.fromClassBook,
      lesson: params.lesson,
      totalQuestions: params.totalQuestions,
      contextSummary: params.sourceContextSummary,
      weakTopics: params.weakTopics,
      preferredKeyIndex: params.preferredKeyIndex,
      signal: params.signal,
    });
    return this.publishPreparedTest({
      testId,
      student: params.student,
      classId: params.classId,
      className: params.className,
      title: params.title,
      subject: params.subject,
      description: params.description,
      fromClassBook: params.fromClassBook,
      lesson: params.lesson,
      totalQuestions: params.totalQuestions,
      sourceContextSummary: params.sourceContextSummary,
      questions,
    });
  },

  /**
   * 7-Day Server Auto-Purge (RTDB):
   * Removes ONLY expired tests (> 7 days) from test_feed, test_questions, and test_scores,
   * and subtracts freed bytes from system_usage/firebase.
   * STRICTLY NEVER deletes Student Total Test Scores, test_leaderboard_top7, or activity_history!
   */
  async purgeExpiredServerTests(): Promise<number> {
    const now = Date.now();
    const cutoff = now - SEVEN_DAYS_MS;

    if (IS_DEMO_MODE) {
      const store = loadDemoTestStore();
      let removed = 0;
      const kept: TestFeedCardItem[] = [];
      for (const card of store.feed) {
        const exp = card.expiresAt || card.createdAt + SEVEN_DAYS_MS;
        if (exp <= now || card.createdAt < cutoff) {
          delete store.questionsByTestId[card.id];
          removed++;
        } else {
          kept.push(card);
        }
      }
      if (removed > 0) {
        store.feed = kept;
        saveDemoTestStore(store);
      }
      return removed;
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) return 0;
    const targetRtdb = getTargetRtdb();
    if (!HAS_RTDB || !targetRtdb) return 0;

    try {
      const feedSnap = await get(ref(targetRtdb, 'test_feed'));
      if (!feedSnap.exists()) return 0;

      const rawFeed = feedSnap.val() as Record<string, Partial<TestFeedCardItem>>;
      let removedCount = 0;
      let freedBytes = 0;

      for (const [testId, item] of Object.entries(rawFeed)) {
        const createdAt = Number(item?.createdAt) || 0;
        const expiresAt = Number(item?.expiresAt) || (createdAt ? createdAt + SEVEN_DAYS_MS : 0);
        if (expiresAt > 0 && (expiresAt <= now || createdAt < cutoff)) {
          freedBytes += estimatePayloadBytes(item) + 2500; // feed card + question/score node estimate
          await Promise.all([
            remove(ref(targetRtdb, `test_feed/${testId}`)).catch(() => {}),
            remove(ref(targetRtdb, `test_questions/${testId}`)).catch(() => {}),
            remove(ref(targetRtdb, `test_scores/${testId}`)).catch(() => {}),
          ]);
          removedCount++;
        }
      }

      if (freedBytes > 0) {
        void trackFirebaseBytes('rtdb', -freedBytes);
      }
      return removedCount;
    } catch {
      return 0;
    }
  },
};
