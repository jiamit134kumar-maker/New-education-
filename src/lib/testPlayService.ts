import { get, ref, set, update } from 'firebase/database';
import { doc, updateDoc } from 'firebase/firestore';
import { HAS_RTDB, IS_DEMO_MODE } from '../config';
import type {
  StudentProfile,
  TestFeedCardItem,
  TestLeaderboardEntry,
  TestQuestionDifficulty,
  TestQuestionItem,
  TestReviewLocalRecord,
  TestReviewQuestionItem,
  TestScoreEntry,
  TestTop3Entry,
  WordDictionaryEntry,
} from '../types';
import { firestoreDb, realtimeDb } from './firebase';
import {
  estimatePayloadBytes,
  getActiveWriteFirebase,
  trackFirebaseBytes,
} from './firebaseManager';
import { routeLookupWordMeaning } from './aiRouter';
import { studentRouteGenerateTestBatch } from './studentAiRouter';
import { instantCache } from './instantCache';
import { offlineDb } from './offlineDb';
import { getTodayDateStr, makeAvatarSvg } from './demoData';
import { recordStudentScoreDelta } from './leaderboardBadges';

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const DEMO_TEST_FEED_KEY = 'sankalp_demo_test_feed_v1';

interface DemoTestStore {
  top7: TestLeaderboardEntry[];
  feed: TestFeedCardItem[];
  questionsByTestId: Record<string, TestQuestionItem[]>;
  scoresByTestId?: Record<string, Record<string, TestScoreEntry>>;
  studentTotals?: Record<string, number>;
  totalStudents: number;
}

function getTargetRtdb() {
  const active = getActiveWriteFirebase();
  return active.rtdb || realtimeDb;
}

function getTargetFirestore() {
  const active = getActiveWriteFirebase();
  return active.firestore || firestoreDb;
}

function stripMd(val: unknown): string {
  return String(val ?? '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/[*#_`~]/g, '')
    .trim();
}

function loadDemoStore(): DemoTestStore | null {
  try {
    const raw = window.localStorage.getItem(DEMO_TEST_FEED_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DemoTestStore;
    if (!parsed.questionsByTestId) parsed.questionsByTestId = {};
    if (!parsed.scoresByTestId) parsed.scoresByTestId = {};
    if (!parsed.studentTotals) parsed.studentTotals = {};
    return parsed;
  } catch {
    return null;
  }
}

function saveDemoStore(store: DemoTestStore): void {
  try {
    window.localStorage.setItem(DEMO_TEST_FEED_KEY, JSON.stringify(store));
  } catch {
    // ignore storage quota errors
  }
}

function seedDemoScoresForCard(card: TestFeedCardItem, store: DemoTestStore): Record<string, TestScoreEntry> {
  if (!store.scoresByTestId) store.scoresByTestId = {};
  if (store.scoresByTestId[card.id] && Object.keys(store.scoresByTestId[card.id]).length > 0) {
    return store.scoresByTestId[card.id];
  }

  const map: Record<string, TestScoreEntry> = {};
  const baseTs = card.createdAt + 600_000;

  // Populate from card.top3 first so leaderboard matches card podium exactly
  card.top3.forEach((t, idx) => {
    const maxRaw = card.totalQuestions * 10;
    const clampedScore = Math.min(maxRaw, t.score);
    map[t.uid] = {
      uid: t.uid,
      name: t.name,
      avatarUrl: t.avatarUrl,
      className: card.className,
      score: clampedScore,
      correctCount: Math.max(0, Math.min(card.totalQuestions, Math.round(clampedScore / 10))),
      totalQuestions: card.totalQuestions,
      playedAt: baseTs + idx * 120_000,
    };
  });

  // Add remaining Demo top7 peers if this card already had players so the Test Score 7-card deck looks rich
  if (card.uniquePlayedCount >= 5) {
    let offset = 1;
    for (const peer of store.top7) {
      if (map[peer.uid]) continue;
      if (Object.keys(map).length >= 7) break;
      const baseScore = Math.max(
        10,
        Math.round((card.highestScore || card.totalQuestions * 7) * (0.82 - offset * 0.08))
      );
      map[peer.uid] = {
        uid: peer.uid,
        name: peer.name,
        avatarUrl: peer.avatarUrl,
        className: peer.className || card.className,
        score: baseScore,
        correctCount: Math.max(1, Math.min(card.totalQuestions, Math.round(baseScore / 10))),
        totalQuestions: card.totalQuestions,
        playedAt: baseTs + (offset + 4) * 180_000,
      };
      offset++;
    }
  }

  store.scoresByTestId[card.id] = map;
  saveDemoStore(store);
  return map;
}

/**
 * Generates crisp, realistic Demo Mode questions for any subject/topic
 * so Demo Mode plays smoothly through all 5..30 questions without repeats.
 */
function buildDemoQuestionsRange(
  card: TestFeedCardItem,
  startIndex: number,
  count: number,
  difficulty: TestQuestionDifficulty
): TestQuestionItem[] {
  const isEnglish = /english|अंग्रेजी|अंग्रेज़ी/i.test(card.subject);
  const isHindiOrSanskrit = /hindi|हिंदी|हिन्दी|sanskrit|संस्कृत/i.test(card.subject);

  const englishBank: Array<{
    q: string;
    opts: [string, string, string, string];
    c: 0 | 1 | 2 | 3;
    d: TestQuestionDifficulty;
    exp: string;
  }> = [
    {
      q: 'Choose the correct verb form: Neither of the two students ___ present today. (सही क्रिया चुनें)',
      opts: ['was', 'were', 'are', 'have'],
      c: 0,
      d: 'easy',
      exp: '"Neither of" takes a singular verb (एकवचन क्रिया): "was".',
    },
    {
      q: 'Identify the Passive Voice of: "She writes a letter." (कर्मवाच्य पहचानें)',
      opts: [
        'A letter is written by her.',
        'A letter was written by her.',
        'A letter is writing by her.',
        'A letter has written by her.',
      ],
      c: 0,
      d: 'easy',
      exp: 'Simple Present Active changes to "is/am/are + V3" in Passive Voice.',
    },
    {
      q: 'Which word is a synonym (समानार्थी) of "Ancient"?',
      opts: ['Very old (प्राचीन)', 'Modern (आधुनिक)', 'Fast (तेज़)', 'Bright (चमकीला)'],
      c: 0,
      d: 'medium',
      exp: '"Ancient" means belonging to the very distant past (अत्यंत प्राचीन).',
    },
    {
      q: 'Fill in the blank: He has been studying ___ 6 AM. (सही Preposition चुनें)',
      opts: ['since', 'for', 'from', 'by'],
      c: 0,
      d: 'medium',
      exp: '"Since" is used for a fixed starting point of time (निश्चित समय).',
    },
    {
      q: 'Choose the Indirect Speech of: He said, "I am happy."',
      opts: [
        'He said that he was happy.',
        'He said that he is happy.',
        'He told that I was happy.',
        'He says that he was happy.',
      ],
      c: 0,
      d: 'hard',
      exp: 'When the reporting verb is in past tense ("said"), "am" changes to "was".',
    },
  ];

  const mathsScienceHindiBank: Array<{
    q: string;
    opts: [string, string, string, string];
    c: 0 | 1 | 2 | 3;
    d: TestQuestionDifficulty;
    exp: string;
  }> = [
    {
      q: 'यूक्लिड विभाजन प्रमेयिका (Euclid’s Division Lemma) के अनुसार, धनात्मक पूर्णांक a और b के लिए a = bq + r में r की सही शर्त क्या है?',
      opts: ['0 ≤ r < b', '0 < r ≤ b', '1 ≤ r < b', 'r > b'],
      c: 0,
      d: 'easy',
      exp: 'शेषफल (Remainder) r हमेशा शून्य से बड़ा या बराबर तथा भाजक (Divisor) b से छोटा होता है।',
    },
    {
      q: 'यदि HCF(306, 657) = 9 है, तो LCM(306, 657) का मान कितना होगा?',
      opts: ['22338', '21338', '22438', '18654'],
      c: 0,
      d: 'medium',
      exp: 'LCM = (306 × 657) / 9 = 34 × 657 = 22338।',
    },
    {
      q: 'निम्न में से किस परिमेय संख्या (Rational Number) का दशमलव प्रसार सांत (Terminating) है?',
      opts: ['13 / 3125', '29 / 343', '64 / 455', '77 / 210'],
      c: 0,
      d: 'medium',
      exp: '3125 = 5⁵ में केवल अभाज्य गुणनखंड 5 है, इसलिए 13/3125 का दशमलव प्रसार सांत है।',
    },
    {
      q: 'एक अशून्य परिमेय संख्या (Non-zero Rational) और एक अपरिमेय संख्या (Irrational) का गुणनफल हमेशा होता है:',
      opts: ['अपरिमेय संख्या (Irrational)', 'परिमेय संख्या (Rational)', 'शून्य (Zero)', 'पूर्णांक (Integer)'],
      c: 0,
      d: 'easy',
      exp: 'अशून्य परिमेय व अपरिमेय संख्या का गुणनफल सदैव अपरिमेय (Irrational) होता है।',
    },
    {
      q: 'किसी भी प्राकृत संख्या (Natural Number) n के लिए संख्या 6ⁿ कभी भी किस अंक पर समाप्त नहीं हो सकती?',
      opts: ['0', '6', '4', '2'],
      c: 0,
      d: 'hard',
      exp: '6ⁿ = (2 × 3)ⁿ के अभाज्य गुणनखंड में 5 नहीं है, इसलिए यह कभी 0 पर समाप्त नहीं होगी।',
    },
    {
      q: 'यदि दो धनात्मक पूर्णांक p = a²b³ तथा q = a³b (a, b अभाज्य) हैं, तो HCF(p, q) क्या होगा?',
      opts: ['a²b', 'a³b³', 'ab', 'a²b²'],
      c: 0,
      d: 'medium',
      exp: 'HCF में उभयनिष्ठ अभाज्य गुणनखंडों की सबसे छोटी घात ली जाती है: a²b।',
    },
    {
      q: 'सबसे छोटी भाज्य संख्या (Smallest Composite Number) कौन-सी है?',
      opts: ['4', '2', '1', '6'],
      c: 0,
      d: 'easy',
      exp: '4 सबसे छोटी संख्या है जिसके 2 से अधिक गुणनखंड (1, 2, 4) होते हैं।',
    },
    {
      q: 'यदि x = 2³ × 3 × 5² और y = 2² × 3³ हो, तो LCM(x, y) का मान क्या होगा?',
      opts: ['2³ × 3³ × 5²', '2² × 3 × 5²', '2³ × 3 × 5', '2² × 3³'],
      c: 0,
      d: 'hard',
      exp: 'LCM में प्रत्येक अभाज्य गुणनखंड की सबसे बड़ी घात ली जाती है: 2³ × 3³ × 5²।',
    },
    {
      q: '14587 / 1250 का दशमलव प्रसार कितने दशमलव स्थानों (Decimal Places) के बाद सांत होगा?',
      opts: ['4 दशमलव स्थान', '3 दशमलव स्थान', '2 दशमलव स्थान', '1 दशमलव स्थान'],
      c: 0,
      d: 'hard',
      exp: '1250 = 2¹ × 5⁴ में 2 और 5 की अधिकतम घात 4 है, अतः 4 स्थानों के बाद सांत होगा।',
    },
    {
      q: 'समीकरण (Equation) 3x − 7 = 2x + 5 में x का मान ज्ञात कीजिए:',
      opts: ['x = 12', 'x = 2', 'x = −12', 'x = 6'],
      c: 0,
      d: 'easy',
      exp: '3x − 2x = 5 + 7 ⇒ x = 12।',
    },
  ];

  const hindiBank: Array<{
    q: string;
    opts: [string, string, string, string];
    c: 0 | 1 | 2 | 3;
    d: TestQuestionDifficulty;
    exp: string;
  }> = [
    {
      q: 'गोलीय दर्पण की फोकस दूरी (f) और वक्रता त्रिज्या (R) के बीच सही संबंध क्या है?',
      opts: ['f = R / 2', 'f = 2R', 'f = R + 2', 'f = 1 / R'],
      c: 0,
      d: 'easy',
      exp: 'गोलीय दर्पण की फोकस दूरी उसकी वक्रता त्रिज्या की आधी होती है।',
    },
    {
      q: 'अवतल दर्पण द्वारा आभासी, सीधा तथा आवर्धित प्रतिबिंब तब बनता है जब वस्तु रखी हो:',
      opts: ['ध्रुव (P) और फोकस (F) के बीच', 'वक्रता केंद्र (C) पर', 'अनंत पर', 'F और C के बीच'],
      c: 0,
      d: 'medium',
      exp: 'जब वस्तु P और F के बीच होती है, तो प्रतिबिंब दर्पण के पीछे सीधा व बड़ा बनता है।',
    },
    {
      q: 'स्नेल के अपवर्तन नियम के अनुसार sin i / sin r का मान होता है:',
      opts: ['एक स्थिरांक (अपवर्तनांक)', 'हमेशा शून्य', 'आपतन कोण के बराबर', 'फोकस दूरी के बराबर'],
      c: 0,
      d: 'easy',
      exp: 'किन्हीं दो माध्यमों के लिए sin i / sin r एक स्थिरांक होता है जिसे अपवर्तनांक कहते हैं।',
    },
    {
      q: 'लेंस की क्षमता (Power of Lens) का SI मात्रक क्या है?',
      opts: ['डायोप्टर (Dioptre)', 'मीटर', 'वाट', 'न्यूटन'],
      c: 0,
      d: 'easy',
      exp: 'लेंस की क्षमता P = 1 / f (मीटर में) का SI मात्रक डायोप्टर (D) है।',
    },
    {
      q: 'यदि किसी उत्तल लेंस की फोकस दूरी +50 cm है, तो उसकी क्षमता कितनी होगी?',
      opts: ['+2 D', '−2 D', '+0.5 D', '+5 D'],
      c: 0,
      d: 'hard',
      exp: 'f = +50 cm = +0.5 m ⇒ P = 1 / 0.5 = +2 D।',
    },
    {
      q: '“हिमालय” शब्द में कौन-सी संधि है?',
      opts: ['दीर्घ स्वर संधि', 'गुण स्वर संधि', 'यण संधि', 'व्यंजन संधि'],
      c: 0,
      d: 'easy',
      exp: 'हिम + आलय = हिमालय (अ + आ = आ), अतः दीर्घ स्वर संधि है।',
    },
    {
      q: '“पीतांबर” शब्द में जब अर्थ “श्रीकृष्ण” लिया जाए तो कौन-सा समास होता है?',
      opts: ['बहुव्रीहि समास', 'द्विगु समास', 'द्वंद्व समास', 'अव्ययीभाव समास'],
      c: 0,
      d: 'medium',
      exp: 'अन्य पद (श्रीकृष्ण) प्रधान होने के कारण यहाँ बहुव्रीहि समास है।',
    },
    {
      q: 'जहाँ उपमेय में उपमान की संभावना या कल्पना की जाए, वहाँ कौन-सा अलंकार होता है?',
      opts: ['उत्प्रेक्षा अलंकार', 'यमक अलंकार', 'अनुप्रास अलंकार', 'श्लेष अलंकार'],
      c: 0,
      d: 'hard',
      exp: 'मनु, मानो, जनु, जानो आदि वाचक शब्दों के साथ संभावना व्यक्त करने पर उत्प्रेक्षा अलंकार होता है।',
    },
  ];

  const pool = isEnglish
    ? englishBank
    : isHindiOrSanskrit
      ? hindiBank
      : /science|विज्ञान/i.test(card.subject)
        ? hindiBank.slice(0, 5)
        : mathsScienceHindiBank;
  const result: TestQuestionItem[] = [];

  for (let i = 0; i < count; i++) {
    const qNum = startIndex + i;
    const base = pool[(qNum - 1) % pool.length];
    const cycle = Math.floor((qNum - 1) / pool.length);

    // Rotate options deterministically so correctIndex isn't always 0
    const shift = (qNum * 3) % 4;
    const rotated: [string, string, string, string] = [
      base.opts[(4 - shift) % 4],
      base.opts[(5 - shift) % 4],
      base.opts[(6 - shift) % 4],
      base.opts[(7 - shift) % 4],
    ];
    const newCorrect = ((base.c + shift) % 4) as 0 | 1 | 2 | 3;

    const suffix =
      cycle === 0
        ? ''
        : isEnglish
          ? ` (Practice Set ${cycle + 1})`
          : ` (अभ्यास सेट ${cycle + 1})`;

    result.push({
      id: `${card.id}_q_${qNum}`,
      index: qNum,
      questionText: `${base.q}${suffix}`,
      options: rotated,
      correctIndex: newCorrect,
      difficulty: i === 0 ? difficulty : base.d,
      explanation: base.exp,
    });
  }

  return result;
}

// Built-in compact offline academic Hindi <-> English glossary for instant 0ms lookups
const OFFLINE_GLOSSARY: Record<string, { translation: string; meaning: string }> = {
  euclid: { translation: 'यूक्लिड', meaning: 'प्रसिद्ध यूनानी गणितज्ञ जिन्होंने विभाजन प्रमेयिका और ज्यामिति के नियम दिए।' },
  division: { translation: 'विभाजन / भाग', meaning: 'किसी संख्या को बराबर भागों में बाँटने की गणितीय प्रक्रिया।' },
  lemma: { translation: 'प्रमेयिका', meaning: 'एक सिद्ध कथन जिसका उपयोग किसी अन्य कथन को सिद्ध करने में किया जाता है।' },
  rational: { translation: 'परिमेय', meaning: 'वह संख्या जिसे p/q के रूप में लिखा जा सके जहाँ q ≠ 0 हो।' },
  irrational: { translation: 'अपरिमेय', meaning: 'वह संख्या जिसे p/q के रूप में न लिखा जा सके (जैसे √2, π)।' },
  terminating: { translation: 'सांत (समाप्त होने वाला)', meaning: 'ऐसा दशमलव प्रसार जो कुछ अंकों के बाद पूरी तरह रुक जाता है।' },
  decimal: { translation: 'दशमलव', meaning: 'आधार-10 पर आधारित संख्या प्रणाली जिसमें दशमलव बिंदु (.) का उपयोग होता है।' },
  integer: { translation: 'पूर्णांक', meaning: 'धनात्मक, ऋणात्मक या शून्य वाली संपूर्ण संख्या (..., -2, -1, 0, 1, 2, ...)।' },
  integers: { translation: 'पूर्णांक', meaning: 'धनात्मक, ऋणात्मक या शून्य वाली संपूर्ण संख्याएँ।' },
  positive: { translation: 'धनात्मक', meaning: 'शून्य से बड़ा मान (+)।' },
  prime: { translation: 'अभाज्य', meaning: 'ऐसी संख्या जो केवल 1 और स्वयं से विभाजित हो (जैसे 2, 3, 5, 7)।' },
  composite: { translation: 'भाज्य', meaning: 'वह संख्या जिसके 2 से अधिक गुणनखंड हों (जैसे 4, 6, 8, 9)।' },
  remainder: { translation: 'शेषफल', meaning: 'भाग देने के बाद जो मान बच जाता है।' },
  equation: { translation: 'समीकरण', meaning: 'दो व्यंजकों के बराबर (=) होने को दर्शाने वाला गणितीय कथन।' },
  equations: { translation: 'समीकरण', meaning: 'दो व्यंजकों के बराबर (=) होने को दर्शाने वाले गणितीय कथन।' },
  linear: { translation: 'रैखिक', meaning: 'जिसमें चर की अधिकतम घात 1 हो और ग्राफ एक सीधी रेखा बने।' },
  variable: { translation: 'चर', meaning: 'ऐसा प्रतीक (जैसे x, y) जिसका मान बदल सकता है।' },
  principle: { translation: 'सिद्धांत', meaning: 'किसी विषय या विज्ञान का मूलभूत नियम।' },
  accuracy: { translation: 'सटीकता', meaning: 'उत्तर या माप का वास्तविक मान के बिल्कुल निकट होना।' },
  'गोलीय': { translation: 'Spherical', meaning: 'Shaped like a part of a hollow sphere, such as concave or convex mirrors.' },
  'दर्पण': { translation: 'Mirror', meaning: 'A polished reflecting surface that forms images by reflection of light.' },
  'फोकस': { translation: 'Focus', meaning: 'The point where parallel light rays meet or appear to diverge after reflection/refraction.' },
  'वक्रता': { translation: 'Curvature', meaning: 'The degree of bending of a curved mirror or lens surface.' },
  'त्रिज्या': { translation: 'Radius', meaning: 'Distance from the center of a sphere or circle to its boundary.' },
  'परावर्तन': { translation: 'Reflection', meaning: 'Bouncing back of light rays into the same medium after striking a smooth surface.' },
  'अपवर्तन': { translation: 'Refraction', meaning: 'Bending of light as it passes obliquely from one transparent medium to another.' },
  'अपवर्तनांक': { translation: 'Refractive Index', meaning: 'Ratio of speed of light in vacuum to its speed in a given medium (sin i / sin r).' },
  'आभासी': { translation: 'Virtual', meaning: 'An image that appears to form behind the mirror and cannot be obtained on a screen.' },
  'आवर्धित': { translation: 'Magnified', meaning: 'Enlarged or bigger in size compared to the actual object.' },
  'अवतल': { translation: 'Concave', meaning: 'Curved inward like the inside of a spoon; converges parallel light rays.' },
  'उत्तल': { translation: 'Convex', meaning: 'Curved outward; diverges rays in mirrors and converges rays in lenses.' },
  'संधि': { translation: 'Joining / Sandhi', meaning: 'Phonetic blending of two adjacent sounds/letters in Hindi grammar.' },
  'समास': { translation: 'Compound Word', meaning: 'Combining two or more words into a shorter meaningful single word.' },
  'अलंकार': { translation: 'Figure of Speech', meaning: 'Poetic device that enhances the beauty and meaning of a sentence or verse.' },
};

export function cleanWordToken(raw: string): string {
  return raw
    .trim()
    .replace(/^[^\p{L}\p{N}\u0900-\u097F]+|[^\p{L}\p{N}\u0900-\u097F]+$/gu, '')
    .trim();
}

export function normalizeQuestionBatch(
  rawList: Array<{
    questionText?: string;
    options?: string[];
    correctIndex?: number;
    difficulty?: string;
    explanation?: string;
  }>,
  testId: string,
  startIndex: number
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

    const idx = startIndex + out.length;
    out.push({
      id: `${testId}_q_${idx}`,
      index: idx,
      questionText: qText,
      options: opts,
      correctIndex,
      difficulty,
      ...(item?.explanation ? { explanation: stripMd(item.explanation) } : {}),
    });
  }
  return out;
}

export function computeAdaptiveDifficulty(
  recentOutcomes: boolean[]
): TestQuestionDifficulty {
  if (recentOutcomes.length < 2) return 'medium';
  const last2 = recentOutcomes.slice(-2);
  const last3 = recentOutcomes.slice(-3);
  if (last3.length >= 2 && last3.every((v) => v === true)) return 'hard';
  if (last2.every((v) => v === false)) return 'easy';
  return 'medium';
}

export function calculateTestScore(correctCount: number, wrongCount: number): number {
  const raw = correctCount * 10 - wrongCount * 2.5;
  return Math.max(0, Math.round(raw * 10) / 10);
}

export const testPlayService = {
  /**
   * Already-Played Entry Router (0 Firestore Reads, 0 Persistent RTDB Listeners):
   * Checks local played_test_ids AND 1-time RTDB get() on test_scores/{testId}/{uid}.
   * If already played -> returns mode: 'score' to SKIP Test Play completely!
   * Otherwise loads card + initial questions and returns mode: 'play'.
   */
  async resolveTestEntry(
    testId: string,
    student: StudentProfile
  ): Promise<{
    mode: 'play' | 'score';
    card: TestFeedCardItem | null;
    questions: TestQuestionItem[];
  }> {
    // 1. Resolve card metadata from instantCache -> IndexedDB -> RTDB 1-time get() -> Demo store
    let card: TestFeedCardItem | null =
      instantCache.getTestFeedCards().find((c) => c.id === testId) || null;

    if (!card) {
      const localFeed = await offlineDb.getCachedTestFeed();
      card = localFeed.find((c) => c.id === testId) || null;
    }

    if (!card && IS_DEMO_MODE) {
      const store = loadDemoStore();
      card = store?.feed.find((c) => c.id === testId) || null;
    }

    const targetRtdb = getTargetRtdb();
    if (!card && !IS_DEMO_MODE && HAS_RTDB && targetRtdb && navigator.onLine) {
      try {
        const snap = await get(ref(targetRtdb, `test_feed/${testId}`));
        if (snap.exists()) {
          card = snap.val() as TestFeedCardItem;
        }
      } catch {
        // ignore
      }
    }

    // 2. Check Already-Played Guard (Local IndexedDB first -> instant 0ms!)
    const localPlayed = await offlineDb.getPlayedTestRecord(testId);
    if (localPlayed) {
      return { mode: 'score', card, questions: [] };
    }

    // Check Demo store scores
    if (IS_DEMO_MODE) {
      const store = loadDemoStore();
      if (store?.scoresByTestId?.[testId]?.[student.uid]) {
        const existing = store.scoresByTestId[testId][student.uid];
        await offlineDb.markTestPlayed(testId, {
          score: existing.score,
          playedAt: existing.playedAt,
          expiresAt: card?.expiresAt,
        });
        const ids = await offlineDb.getPlayedTestIds();
        instantCache.setPlayedTestIds(ids);
        return { mode: 'score', card, questions: [] };
      }
    } else if (HAS_RTDB && targetRtdb && navigator.onLine) {
      // Cross-device Already-Played Guard via 1-time RTDB get() (0 Firestore reads!)
      try {
        const scoreSnap = await get(ref(targetRtdb, `test_scores/${testId}/${student.uid}`));
        if (scoreSnap.exists()) {
          const val = scoreSnap.val() as Partial<TestScoreEntry>;
          await offlineDb.markTestPlayed(testId, {
            score: Number(val.score) || 0,
            playedAt: Number(val.playedAt) || Date.now(),
            expiresAt: card?.expiresAt,
          });
          const ids = await offlineDb.getPlayedTestIds();
          instantCache.setPlayedTestIds(ids);
          return { mode: 'score', card, questions: [] };
        }
      } catch {
        // proceed if network check fails
      }
    }

    // 3. Not played yet -> load starter questions (IndexedDB -> RTDB 1-time get() -> Demo)
    let questions = (await offlineDb.getCachedTestQuestions(testId)) || [];

    if (questions.length === 0 && IS_DEMO_MODE) {
      const store = loadDemoStore();
      if (store?.questionsByTestId?.[testId]?.length) {
        questions = store.questionsByTestId[testId];
      } else if (card) {
        questions = buildDemoQuestionsRange(card, 1, Math.min(5, card.totalQuestions), 'easy');
        if (store) {
          store.questionsByTestId[testId] = questions;
          saveDemoStore(store);
        }
      }
      if (questions.length > 0 && card) {
        await offlineDb.saveCachedTestQuestions(testId, questions, card.createdAt, card.expiresAt);
      }
    } else if (questions.length === 0 && !IS_DEMO_MODE && HAS_RTDB && targetRtdb && navigator.onLine) {
      try {
        const qSnap = await get(ref(targetRtdb, `test_questions/${testId}`));
        if (qSnap.exists()) {
          const raw = qSnap.val();
          const arr = Array.isArray(raw) ? raw : Object.values(raw || {});
          questions = normalizeQuestionBatch(
            arr as Array<{
              questionText?: string;
              options?: string[];
              correctIndex?: number;
              difficulty?: string;
              explanation?: string;
            }>,
            testId,
            1
          );
          if (questions.length > 0 && card) {
            await offlineDb.saveCachedTestQuestions(
              testId,
              questions,
              card.createdAt,
              card.expiresAt
            );
          }
        }
      } catch {
        // ignore
      }
    }

    return { mode: 'play', card, questions };
  },

  /**
   * Rolling Background Adaptive Question Generator:
   * Fetches next batch (up to 5 unique questions), appends to local IndexedDB + RTDB,
   * and returns the newly added questions so TestPlayPage never stalls.
   */
  async fetchRollingQuestionBatch(params: {
    test: TestFeedCardItem;
    existingQuestions: TestQuestionItem[];
    targetDifficulty: TestQuestionDifficulty;
    count: number;
    signal?: AbortSignal;
  }): Promise<TestQuestionItem[]> {
    const { test, existingQuestions, targetDifficulty, count, signal } = params;
    const needed = Math.max(1, Math.min(5, count));
    const startIndex = existingQuestions.length + 1;
    const existingStems = existingQuestions.map((q) => q.questionText);
    const stemSet = new Set(existingStems.map((s) => s.toLowerCase().trim()));

    let newBatch: TestQuestionItem[] = [];

    if (IS_DEMO_MODE) {
      await new Promise((r) => window.setTimeout(r, 450));
      if (signal?.aborted) return [];
      newBatch = buildDemoQuestionsRange(test, startIndex, needed, targetDifficulty);
    } else {
      try {
        const { ok, data } = await studentRouteGenerateTestBatch({
          title: test.title,
          subject: test.subject,
          className: test.className,
          sourceContextSummary: test.sourceContextSummary || test.description || test.title,
          existingStems,
          targetDifficulty,
          count: needed,
          signal,
        });
        if (signal?.aborted) return [];

        if (data.demoFallback) {
          newBatch = buildDemoQuestionsRange(test, startIndex, needed, targetDifficulty);
        } else if (ok && Array.isArray(data.questions)) {
          const normalized = normalizeQuestionBatch(data.questions, test.id, startIndex);
          newBatch = normalized.filter((q) => !stemSet.has(q.questionText.toLowerCase().trim()));
        }
      } catch {
        if (signal?.aborted) return [];
      }
    }

    if (newBatch.length === 0) return [];

    // Re-index cleanly so indices are contiguous
    const reindexed = newBatch.map((q, i) => ({
      ...q,
      id: `${test.id}_q_${startIndex + i}`,
      index: startIndex + i,
    }));

    const merged = [...existingQuestions, ...reindexed];

    // Persist locally in IndexedDB
    await offlineDb.saveCachedTestQuestions(test.id, merged, test.createdAt, test.expiresAt);

    // Persist to Demo store or RTDB (1-time writes, 0 Firestore reads!)
    if (IS_DEMO_MODE) {
      const store = loadDemoStore();
      if (store) {
        store.questionsByTestId[test.id] = merged;
        const feedIdx = store.feed.findIndex((c) => c.id === test.id);
        if (feedIdx >= 0) {
          store.feed[feedIdx] = { ...store.feed[feedIdx], generatedCount: merged.length };
        }
        saveDemoStore(store);
      }
    } else {
      const targetRtdb = getTargetRtdb();
      if (HAS_RTDB && targetRtdb && navigator.onLine) {
        try {
          await Promise.all([
            set(ref(targetRtdb, `test_questions/${test.id}`), merged),
            update(ref(targetRtdb, `test_feed/${test.id}`), {
              generatedCount: merged.length,
            }),
          ]);
          void trackFirebaseBytes('rtdb', estimatePayloadBytes(reindexed));
        } catch {
          // Non-fatal background sync
        }
      }
    }

    return reindexed;
  },

  /**
   * Long-Press Word Meaning Dictionary (Hindi <-> English):
   * 1. Checks IndexedDB word_dictionary (<5ms, 0 API calls)
   * 2. Checks built-in offline glossary for instant 0ms response
   * 3. Calls direct browser AI (routeLookupWordMeaning) when online and caches permanently (500-word LRU)
   */
  async lookupWordMeaning(
    rawWord: string,
    contextSentence?: string,
    signal?: AbortSignal
  ): Promise<WordDictionaryEntry> {
    const cleaned = cleanWordToken(rawWord);
    const key = cleaned.toLowerCase();

    if (!key) {
      return {
        word: rawWord,
        displayWord: rawWord,
        translation: '—',
        meaning: 'Tap and hold a clear word to check its Hindi or English meaning.',
        lastUsedAt: Date.now(),
      };
    }

    // 1. IndexedDB permanent LRU cache (<5ms, 0 API calls!)
    const cached = await offlineDb.getWordDictionaryEntry(key);
    if (cached) {
      return cached;
    }

    // 2. Instant built-in academic glossary match
    const glossaryHit = OFFLINE_GLOSSARY[key];
    if (glossaryHit) {
      const entry: WordDictionaryEntry = {
        word: key,
        displayWord: cleaned,
        translation: glossaryHit.translation,
        meaning: glossaryHit.meaning,
        lastUsedAt: Date.now(),
      };
      await offlineDb.saveWordDictionaryEntry(entry);
      return entry;
    }

    // 3. Offline guard
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return {
        word: key,
        displayWord: cleaned,
        translation: 'Offline',
        meaning: 'Internet connection is needed the first time to look up this word. Looked-up words stay cached offline.',
        lastUsedAt: Date.now(),
      };
    }

    // 4. Tiny fast AI lookup via server proxy
    try {
      const { ok, data } = await routeLookupWordMeaning({
        word: cleaned,
        contextSentence,
        signal,
      });

      if (!data.demoFallback && ok && (data.translation || data.meaning)) {
        const entry: WordDictionaryEntry = {
          word: key,
          displayWord: cleaned,
          translation: stripMd(data.translation) || cleaned,
          meaning:
            stripMd(data.meaning) ||
            'A key academic term used in this question.',
          lastUsedAt: Date.now(),
        };
        await offlineDb.saveWordDictionaryEntry(entry);
        return entry;
      }
    } catch (err) {
      if (err instanceof Error && err.message === 'CANCELLED') {
        throw err;
      }
    }

    // Clean Demo / fallback explanation when Gemini API key is absent
    const isDevanagari = /[\u0900-\u097F]/.test(cleaned);
    const fallbackEntry: WordDictionaryEntry = {
      word: key,
      displayWord: cleaned,
      translation: isDevanagari ? 'Academic Term' : 'अकादमिक शब्द',
      meaning: isDevanagari
        ? `"${cleaned}" इस प्रश्न के मुख्य सिद्धांत या परिभाषा से जुड़ा एक महत्वपूर्ण हिंदी शब्द है।`
        : `"${cleaned}" इस प्रश्न में प्रयुक्त एक महत्वपूर्ण विषय-संबंधी शब्द है।`,
      lastUsedAt: Date.now(),
    };
    await offlineDb.saveWordDictionaryEntry(fallbackEntry);
    return fallbackEntry;
  },

  /**
   * Test Completion & Sync Engine (0 Firestore Reads, 0 Persistent RTDB Listeners):
   * - Computes exact 1/4 negative marking: correct * 10 - wrong * 2.5 (clamped >= 0)
   * - Saves private review locally in IndexedDB test_review_local/{testId}
   * - Marks test played locally in played_test_ids & instantCache
   * - Writes 60-byte score to RTDB test_scores/{testId}/{uid}
   * - Recomputes test_feed/{testId} top3, highestScore, uniquePlayedCount via 1-time get()
   * - Updates Student Total Test Score, Global Top 7, and Profile Activity Graph + Home Trend!
   */
  async completeTestAndSync(params: {
    test: TestFeedCardItem;
    student: StudentProfile;
    classNameLabel: string;
    questions: TestQuestionItem[];
    selections: Array<number | null>;
  }): Promise<{
    finalScore: number;
    correctCount: number;
    wrongCount: number;
    updatedStudent: StudentProfile;
    scores: TestScoreEntry[];
    updatedCard: TestFeedCardItem;
  }> {
    const { test, student, classNameLabel, questions, selections } = params;
    const now = Date.now();
    const expiresAt = test.expiresAt || test.createdAt + SEVEN_DAYS_MS;

    let correctCount = 0;
    let wrongCount = 0;

    const reviewItems: TestReviewQuestionItem[] = questions.map((q, idx) => {
      const sel = selections[idx] ?? null;
      if (sel !== null) {
        if (sel === q.correctIndex) correctCount++;
        else wrongCount++;
      }
      return {
        questionId: q.id,
        questionText: q.questionText,
        options: q.options,
        correctIndex: q.correctIndex,
        selectedIndex: sel,
        ...(q.explanation ? { explanation: q.explanation } : {}),
      };
    });

    const finalScore = calculateTestScore(correctCount, wrongCount);

    // 1. Save full private All Question Review locally in IndexedDB (0 KB server!)
    const reviewRecord: TestReviewLocalRecord = {
      testId: test.id,
      title: test.title,
      testName: test.title,
      studentName: student.full_name,
      className: classNameLabel || test.className || student.class_id,
      score: finalScore,
      correctCount,
      totalQuestions: questions.length,
      items: reviewItems,
      completedAt: now,
      expiresAt,
    };

    await Promise.all([
      offlineDb.saveTestReviewLocal(reviewRecord),
      offlineDb.markTestPlayed(test.id, { score: finalScore, playedAt: now, expiresAt }),
    ]);

    const playedIds = await offlineDb.getPlayedTestIds();
    instantCache.setPlayedTestIds(playedIds);

    // 2. Prepare compact ~60-byte score entry for RTDB test_scores/{testId}/{uid}
    const myScoreEntry: TestScoreEntry = {
      uid: student.uid,
      name: student.full_name,
      avatarUrl: student.avatar_url || makeAvatarSvg(student.full_name, '#2563EB'),
      className: classNameLabel || student.class_id,
      score: finalScore,
      correctCount,
      totalQuestions: questions.length,
      playedAt: now,
    };

    let allScores: TestScoreEntry[] = [myScoreEntry];

    // Optimistically compute updated card & Top 7 immediately so UI/cache NEVER stays stale at 0 played!
    const optimisticTopMap = new Map<string, TestTop3Entry>();
    (test.top3 || []).forEach((t) => optimisticTopMap.set(t.uid, t));
    const alreadyInTop3 = optimisticTopMap.has(student.uid);
    optimisticTopMap.set(student.uid, {
      rank: 1,
      uid: student.uid,
      name: student.full_name,
      avatarUrl: myScoreEntry.avatarUrl,
      score: finalScore,
    });
    const optimisticTop3: TestTop3Entry[] = Array.from(optimisticTopMap.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map((entry, idx) => ({ ...entry, rank: idx + 1 }));

    let updatedCard: TestFeedCardItem = {
      ...test,
      top3: optimisticTop3,
      uniquePlayedCount: Math.max(
        alreadyInTop3 ? test.uniquePlayedCount : test.uniquePlayedCount + 1,
        optimisticTop3.length
      ),
      highestScore: Math.max(test.highestScore || 0, finalScore),
    };

    const nextLocalTotal = Math.round(((student.total_test_score || 0) + finalScore) * 10) / 10;
    const buildMergedTop7 = (
      baseList: TestLeaderboardEntry[],
      studentTotalScore: number
    ): TestLeaderboardEntry[] => {
      const map = new Map<string, TestLeaderboardEntry>();
      baseList.forEach((e) => map.set(e.uid, e));
      map.set(student.uid, {
        rank: 1,
        uid: student.uid,
        name: student.full_name,
        userCode: student.user_code,
        className: classNameLabel || test.className,
        avatarUrl: myScoreEntry.avatarUrl,
        totalTestScore: studentTotalScore,
      });
      return Array.from(map.values())
        .sort((a, b) => b.totalTestScore - a.totalTestScore)
        .slice(0, 7)
        .map((e, idx) => ({ ...e, rank: idx + 1 }));
    };

    let syncedTop7: TestLeaderboardEntry[] = buildMergedTop7(
      instantCache.getTestLeaderboardTop7(),
      nextLocalTotal
    );

    if (IS_DEMO_MODE) {
      const store = loadDemoStore();
      if (store) {
        const seededMap = seedDemoScoresForCard(test, store);
        seededMap[student.uid] = myScoreEntry;
        store.scoresByTestId = store.scoresByTestId || {};
        store.scoresByTestId[test.id] = seededMap;

        allScores = Object.values(seededMap).sort((a, b) => {
          if (b.score !== a.score) return b.score - a.score;
          return a.playedAt - b.playedAt;
        });

        const top3: TestTop3Entry[] = allScores.slice(0, 3).map((s, idx) => ({
          rank: idx + 1,
          uid: s.uid,
          name: s.name,
          avatarUrl: s.avatarUrl,
          score: s.score,
        }));
        const uniquePlayedCount = Math.max(test.uniquePlayedCount + 1, allScores.length);
        const highestScore = allScores[0]?.score ?? finalScore;

        updatedCard = {
          ...test,
          top3,
          uniquePlayedCount,
          highestScore,
        };

        const cardIdx = store.feed.findIndex((c) => c.id === test.id);
        if (cardIdx >= 0) {
          store.feed[cardIdx] = updatedCard;
        } else {
          store.feed = [updatedCard, ...store.feed];
        }

        // Update Student All-Time Total Test Score & Global Top 7
        const prevTotal =
          store.studentTotals?.[student.uid] ?? (student.total_test_score || 0);
        const newTotal = Math.round((prevTotal + finalScore) * 10) / 10;
        store.studentTotals = store.studentTotals || {};
        store.studentTotals[student.uid] = newTotal;

        syncedTop7 = buildMergedTop7(store.top7, newTotal);
        store.top7 = syncedTop7;
        saveDemoStore(store);
      }
    } else {
      const targetRtdb = getTargetRtdb();
      if (HAS_RTDB && targetRtdb && navigator.onLine) {
        try {
          // 1. Write compact score entry to RTDB test_scores/{testId}/{uid}
          await set(ref(targetRtdb, `test_scores/${test.id}/${student.uid}`), myScoreEntry);
          void trackFirebaseBytes('rtdb', estimatePayloadBytes(myScoreEntry));

          // 2. Recompute exact uniquePlayedCount, highestScore, and sorted top3[] from test_scores/{testId}
          const scoresSnap = await get(ref(targetRtdb, `test_scores/${test.id}`));
          if (scoresSnap.exists()) {
            const rawScores = scoresSnap.val() as Record<string, Partial<TestScoreEntry>>;
            allScores = Object.entries(rawScores)
              .map(([uid, s]) => ({
                uid: String(s?.uid || uid),
                name: String(s?.name || 'Student'),
                avatarUrl: String(s?.avatarUrl || makeAvatarSvg(String(s?.name || 'ST'), '#2563EB')),
                className: String(s?.className || ''),
                score: Number(s?.score) || 0,
                correctCount: Number(s?.correctCount) || 0,
                totalQuestions: Number(s?.totalQuestions) || questions.length,
                playedAt: Number(s?.playedAt) || now,
              }))
              .sort((a, b) => {
                if (b.score !== a.score) return b.score - a.score;
                return a.playedAt - b.playedAt;
              });
          }

          if (!allScores.some((s) => s.uid === student.uid)) {
            allScores = [...allScores, myScoreEntry].sort((a, b) => {
              if (b.score !== a.score) return b.score - a.score;
              return a.playedAt - b.playedAt;
            });
          }

          const top3: TestTop3Entry[] = allScores.slice(0, 3).map((s, idx) => ({
            rank: idx + 1,
            uid: s.uid,
            name: s.name,
            avatarUrl: s.avatarUrl,
            score: s.score,
          }));
          const uniquePlayedCount = allScores.length;
          const highestScore = allScores[0]?.score ?? finalScore;

          updatedCard = {
            ...test,
            top3,
            uniquePlayedCount,
            highestScore,
          };

          await update(ref(targetRtdb, `test_feed/${test.id}`), {
            top3,
            uniquePlayedCount,
            highestScore,
          });

          // 3. Recompute & write Student All-Time Total Test Score & Global Top 7 (0 Firestore reads!)
          const [totalSnap, top7Snap] = await Promise.all([
            get(ref(targetRtdb, `student_test_totals/${student.uid}`)).catch(() => null),
            get(ref(targetRtdb, 'test_leaderboard_top7')).catch(() => null),
          ]);
          const prevServerTotal =
            totalSnap && totalSnap.exists()
              ? Number(totalSnap.val()) || 0
              : Number(student.total_test_score) || 0;
          const nextServerTotal = Math.round((prevServerTotal + finalScore) * 10) / 10;

          await set(ref(targetRtdb, `student_test_totals/${student.uid}`), nextServerTotal);

          const existingTop7: TestLeaderboardEntry[] = [];
          if (top7Snap && top7Snap.exists()) {
            const raw = top7Snap.val();
            const arr = Array.isArray(raw) ? raw : Object.values(raw || {});
            arr.forEach((item: Partial<TestLeaderboardEntry>) => {
              if (item && item.uid) {
                existingTop7.push({
                  rank: Number(item.rank) || 1,
                  uid: String(item.uid),
                  name: String(item.name || 'Student'),
                  userCode: String(item.userCode || ''),
                  className: String(item.className || ''),
                  avatarUrl: String(
                    item.avatarUrl || makeAvatarSvg(String(item.name || 'ST'), '#2563EB')
                  ),
                  totalTestScore: Number(item.totalTestScore) || 0,
                });
              }
            });
          }

          syncedTop7 = buildMergedTop7(existingTop7, nextServerTotal);
          await set(ref(targetRtdb, 'test_leaderboard_top7'), syncedTop7);
        } catch {
          // Optimistic updatedCard & syncedTop7 remain intact for immediate UI update
        }
      }
    }

    // 3. IMMEDIATELY update local Test Feed + Top 7 caches (IndexedDB + instantCache)
    await offlineDb.upsertCachedTestFeedCard(updatedCard);
    const prevFeed = instantCache.getTestFeedCards();
    const existsInFeed = prevFeed.some((c) => c.id === updatedCard.id);
    instantCache.setTestFeedCards(
      existsInFeed
        ? prevFeed.map((c) => (c.id === updatedCard.id ? updatedCard : c))
        : [updatedCard, ...prevFeed]
    );
    instantCache.setTestLeaderboardTop7(syncedTop7);

    // 3B. Update Automatic Weekly IST Score & Global 1KB RTDB Badge Registry (0 Firestore reads!)
    if (finalScore > 0) {
      void recordStudentScoreDelta({
        uid: student.uid,
        name: student.full_name,
        avatar: myScoreEntry.avatarUrl,
        userCode: student.user_code,
        className: classNameLabel || test.className,
        delta: finalScore,
        knownAllTimeTop7: syncedTop7,
        skipAllTimeTotalIncrement: true,
      });
    }

    // 4. Sync Profile Activity Graph & Home 3-State Trend Indicator (100% local IndexedDB!)
    // Scale test accuracy contribution cleanly onto the 0-100 daily activity graph (+0 to +25 pts)
    const activityDelta =
      finalScore > 0
        ? Math.min(25, Math.max(2, Math.round((finalScore / Math.max(10, questions.length * 10)) * 25 * 10) / 10))
        : wrongCount > 0
          ? -2.5
          : 0;

    const activityRes = await offlineDb.recordDailyActivityPoint(
      student.uid,
      getTodayDateStr(),
      activityDelta,
      student.progress_score
    );

    const nextTotalTestScore = Math.round(((student.total_test_score || 0) + finalScore) * 10) / 10;
    const updatedStudent: StudentProfile = {
      ...student,
      progress_score: activityRes.todayScore,
      weekly_score: activityRes.weeklyAvg,
      progress_trend: activityRes.trend,
      total_test_score: nextTotalTestScore,
    };

    await offlineDb.saveCachedProfile(updatedStudent);
    instantCache.setStudentProfile(updatedStudent);

    // Fire-and-forget write-only sync to Firestore students/{uid} (0 reads!) so Admin Dashboard stays accurate
    const targetDb = getTargetFirestore();
    if (!IS_DEMO_MODE && targetDb && navigator.onLine) {
      void updateDoc(doc(targetDb, 'students', student.uid), {
        progress_score: updatedStudent.progress_score,
        weekly_score: updatedStudent.weekly_score,
        progress_trend: updatedStudent.progress_trend,
        total_test_score: nextTotalTestScore,
      }).catch(() => {});
    }

    return {
      finalScore,
      correctCount,
      wrongCount,
      updatedStudent,
      scores: allScores,
      updatedCard,
    };
  },

  /**
   * Fetches Test-Specific Leaderboard & Card Metadata for Test Score Page
   * via strictly 1-time RTDB get() (0 Firestore reads, 0 persistent listeners).
   */
  async fetchTestScoreBoard(
    testId: string,
    currentStudent: StudentProfile
  ): Promise<{
    card: TestFeedCardItem | null;
    scores: TestScoreEntry[];
    localReview: TestReviewLocalRecord | null;
  }> {
    const [localReview, localFeed, localPlayed] = await Promise.all([
      offlineDb.getTestReviewLocal(testId),
      offlineDb.getCachedTestFeed(),
      offlineDb.getPlayedTestRecord(testId),
    ]);

    let card: TestFeedCardItem | null =
      instantCache.getTestFeedCards().find((c) => c.id === testId) ||
      localFeed.find((c) => c.id === testId) ||
      null;

    if (IS_DEMO_MODE) {
      const store = loadDemoStore();
      if (!card && store) {
        card = store.feed.find((c) => c.id === testId) || null;
      }
      if (store && card) {
        const map = seedDemoScoresForCard(card, store);
        if (!map[currentStudent.uid] && (localReview || localPlayed)) {
          map[currentStudent.uid] = {
            uid: currentStudent.uid,
            name: currentStudent.full_name,
            avatarUrl: currentStudent.avatar_url,
            className: localReview?.className || card.className,
            score: localReview?.score ?? localPlayed?.score ?? 0,
            correctCount: localReview?.correctCount ?? 0,
            totalQuestions: localReview?.totalQuestions ?? card.totalQuestions,
            playedAt: localReview?.completedAt ?? localPlayed?.playedAt ?? Date.now(),
          };
        }
        const sorted = Object.values(map).sort((a, b) => {
          if (b.score !== a.score) return b.score - a.score;
          return a.playedAt - b.playedAt;
        });
        return { card, scores: sorted, localReview };
      }
      return { card, scores: [], localReview };
    }

    const targetRtdb = getTargetRtdb();
    let scores: TestScoreEntry[] = [];

    if (HAS_RTDB && targetRtdb && navigator.onLine) {
      try {
        const [scoresSnap, cardSnap] = await Promise.all([
          get(ref(targetRtdb, `test_scores/${testId}`)),
          card ? Promise.resolve(null) : get(ref(targetRtdb, `test_feed/${testId}`)),
        ]);

        if (!card && cardSnap && cardSnap.exists()) {
          card = cardSnap.val() as TestFeedCardItem;
        }

        if (scoresSnap.exists()) {
          const raw = scoresSnap.val() as Record<string, Partial<TestScoreEntry>>;
          scores = Object.entries(raw)
            .map(([uid, s]) => ({
              uid: String(s?.uid || uid),
              name: String(s?.name || 'Student'),
              avatarUrl: String(
                s?.avatarUrl || makeAvatarSvg(String(s?.name || 'ST'), '#2563EB')
              ),
              className: String(s?.className || ''),
              score: Number(s?.score) || 0,
              correctCount: Number(s?.correctCount) || 0,
              totalQuestions: Number(s?.totalQuestions) || card?.totalQuestions || 0,
              playedAt: Number(s?.playedAt) || Date.now(),
            }))
            .sort((a, b) => {
              if (b.score !== a.score) return b.score - a.score;
              return a.playedAt - b.playedAt;
            });
        }
      } catch {
        // Offline fallback below
      }
    }

    // Ensure student's own local score appears even when strictly offline
    if (!scores.some((s) => s.uid === currentStudent.uid) && (localReview || localPlayed)) {
      scores.push({
        uid: currentStudent.uid,
        name: currentStudent.full_name,
        avatarUrl: currentStudent.avatar_url,
        className: localReview?.className || card?.className || '',
        score: localReview?.score ?? localPlayed?.score ?? 0,
        correctCount: localReview?.correctCount ?? 0,
        totalQuestions: localReview?.totalQuestions ?? card?.totalQuestions ?? 0,
        playedAt: localReview?.completedAt ?? localPlayed?.playedAt ?? Date.now(),
      });
      scores.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return a.playedAt - b.playedAt;
      });
    }

    return { card, scores, localReview };
  },
};
