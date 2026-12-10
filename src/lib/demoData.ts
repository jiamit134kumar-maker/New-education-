import { ADMIN_EMAIL } from '../config';
import type {
  ChatGroup,
  ChatMessage,
  ClassDoc,
  DailyContentDoc,
  DashboardStats,
  LiveBanner,
  PersonalContact,
  PromoBanner,
  SecurityConfig,
  StudentProfile,
  SubjectItem,
  TeacherRecord,
} from '../types';

/**
 * Deterministically encodes an email address into a safe Firestore document ID
 * matching ^[a-zA-Z0-9_-]+$ and Firestore Rules teacherEmailKey().
 */
export function encodeTeacherEmailKey(email: string): string {
  return email
    .trim()
    .toLowerCase()
    .replace(/@/g, '_at_')
    .replace(/\./g, '_dot_')
    .replace(/[^a-z0-9_-]/g, '_');
}

/**
 * Generates clean, zero-dependency inline SVG avatars so avatars never break
 * offline or in sandboxed environments.
 */
export function makeAvatarSvg(initials: string, bgHex: string): string {
  const safe = initials.slice(0, 2).toUpperCase();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><rect width="128" height="128" rx="64" fill="${bgHex}"/><text x="50%" y="53%" dominant-baseline="middle" text-anchor="middle" fill="#FFFFFF" font-family="Inter, sans-serif" font-size="48" font-weight="600">${safe}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export function formatYYYYMMDD(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Pure local India Standard Time (Asia/Kolkata) date helper returning YYYY-MM-DD.
 * Uses zero network or Firestore reads.
 */
export function getTodayIST(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  } catch {
    return formatYYYYMMDD(new Date());
  }
}

export function getTodayDateStr(): string {
  return getTodayIST();
}

export function getYesterdayDateStr(): string {
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(yesterday);
  } catch {
    return formatYYYYMMDD(yesterday);
  }
}

/**
 * Verifies a daily_content record actually contains at least one non-empty LIVE note
 * OR at least one LIVE homework item (auto or regular).
 */
export function hasVerifiedLiveDailyContent(
  record: Pick<DailyContentDoc, 'note' | 'auto_homework' | 'regular_homework'> | null | undefined
): boolean {
  if (!record) return false;
  const noteBlocks = Array.isArray(record.note?.blocks) ? record.note.blocks : [];
  const hasVerifiedNote =
    Boolean(record.note) &&
    (noteBlocks.length > 0 || Boolean(record.note?.raw_flat_text?.trim()));
  const hasVerifiedAutoHw =
    Array.isArray(record.auto_homework) && record.auto_homework.length > 0;
  const hasVerifiedRegularHw =
    Array.isArray(record.regular_homework) && record.regular_homework.length > 0;
  return hasVerifiedNote || hasVerifiedAutoHw || hasVerifiedRegularHw;
}

/**
 * Strict Today (IST) check for Home Page Subject Cards.
 * A subject is active today ONLY if its last_live_date strictly equals today's IST date
 * AND it has verified live note or live homework content.
 */
export function isSubjectActiveTodayIST(
  subject: Pick<SubjectItem, 'last_live_date' | 'has_live_content' | 'today_class_status'> | null | undefined,
  todayIST: string = getTodayIST()
): boolean {
  if (!subject) return false;
  if (subject.last_live_date !== todayIST) return false;
  return subject.has_live_content !== undefined
    ? Boolean(subject.has_live_content)
    : Boolean(subject.today_class_status);
}

/**
 * Normalizes a cached or live SubjectItem against Today's IST date (0 Firestore reads).
 */
export function normalizeSubjectForTodayIST(
  subject: SubjectItem,
  todayIST: string = getTodayIST()
): SubjectItem {
  if (isSubjectActiveTodayIST(subject, todayIST)) {
    return {
      ...subject,
      today_class_status: true,
      has_new_note: true,
      has_live_content: true,
    };
  }
  return {
    ...subject,
    today_class_status: false,
    has_new_note: false,
    has_live_content: false,
    today_topic: '',
  };
}

const NOW = Date.now();
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Precomputed SHA-256 hashes (zero plain-text passwords stored in client code).
 * Demo Admin Passcode hash = SHA-256("admin123")
 * Demo Entry Password hash = SHA-256("sankalp2026")
 * Demo Peer Chat Password hash = SHA-256("1234")
 */
export const DEMO_SECURITY_CONFIG: SecurityConfig = {
  site_name: 'Sankalp Coaching',
  open_admission: true,
  entry_password_enabled: false,
  entry_password_hash:
    'c6f598d7186cc0d270a1be49751d7f9f5d701d9e0f2585b4f90fd66006589f2c',
  admin_passcode_hash:
    '240be518fabd2724ddb6f04eeb1da5967448d7e831c08c8fa822809f74c720a9',
  admin_email: ADMIN_EMAIL,
};

export const DEMO_CHAT_PASSWORD_HASH =
  '03ac674216f3e15c761ee1a5e255f067953623c8b388b4459e13f978d7c846f4';

export const DEMO_LIVE_BANNER: LiveBanner = {
  site_name: 'Sankalp Coaching',
  today_status: 'Open',
  morning_timing: '6:00 AM - 9:00 AM',
  evening_timing: '4:00 PM - 7:00 PM',
  today_notice: 'शनिवार साप्ताहिक गणित टेस्ट सुबह 7:00 बजे होगा।',
  updated_at: NOW,
  slots: [
    {
      id: 'morning',
      label: 'Morning Class',
      enabled: true,
      timing: '6:00 AM - 9:00 AM',
      is_default: true,
    },
    {
      id: 'evening',
      label: 'Evening Class',
      enabled: true,
      timing: '4:00 PM - 7:00 PM',
      is_default: true,
    },
  ],
};

function makePromoBannerSvg(
  title: string,
  subtitle: string,
  badge: string,
  bgFrom: string,
  bgTo: string
): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="360" viewBox="0 0 960 360">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${bgFrom}"/>
        <stop offset="100%" stop-color="${bgTo}"/>
      </linearGradient>
    </defs>
    <rect width="960" height="360" rx="28" fill="url(#g)"/>
    <circle cx="840" cy="70" r="140" fill="#FFFFFF" fill-opacity="0.08"/>
    <circle cx="770" cy="310" r="110" fill="#FFFFFF" fill-opacity="0.06"/>
    <rect x="48" y="48" width="180" height="34" rx="17" fill="#FFFFFF" fill-opacity="0.18"/>
    <text x="138" y="70" text-anchor="middle" fill="#FFFFFF" font-family="Inter, sans-serif" font-size="14" font-weight="700">${badge}</text>
    <text x="48" y="168" fill="#FFFFFF" font-family="Inter, sans-serif" font-size="40" font-weight="800">${title}</text>
    <text x="48" y="220" fill="#E2E8F0" font-family="Inter, sans-serif" font-size="22" font-weight="500">${subtitle}</text>
    <rect x="48" y="264" width="210" height="44" rx="14" fill="#FFFFFF"/>
    <text x="153" y="292" text-anchor="middle" fill="${bgFrom}" font-family="Inter, sans-serif" font-size="16" font-weight="700">Tap to View Details</text>
  </svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export const DEMO_PROMO_BANNERS: PromoBanner[] = [
  {
    id: 'promo_board_2026',
    image_url: makePromoBannerSvg(
      'Board Exam Crash Batch',
      'Daily Revision Notes + Weekly OMR Mock Test for Class 9 & 10',
      'NEW BATCH OPEN',
      '#1D4ED8',
      '#0F172A'
    ),
    link_url: 'https://youtube.com',
    created_at: NOW - 2 * 60 * 60 * 1000,
  },
  {
    id: 'promo_sunday_test',
    image_url: makePromoBannerSvg(
      'Sunday Scholarship Test',
      'Top 3 Rankers Win Free Monthly Test Series & Study Material',
      'THIS SUNDAY · 8 AM',
      '#047857',
      '#064E3B'
    ),
    link_url: '',
    created_at: NOW - 5 * 60 * 60 * 1000,
  },
];

export const DEMO_TEACHERS: TeacherRecord[] = [
  {
    id: encodeTeacherEmailKey('rahul.maths@gmail.com'),
    email: 'rahul.maths@gmail.com',
    name: 'Rahul Verma',
    allowedClasses: ['class_9', 'class_10'],
    assignedSubject: 'maths',
    allowedTools: ['dashboard', 'upload', 'setting'],
    firstLoginDone: false,
    createdAt: NOW - 3 * DAY_MS,
  },
];

const DEMO_TODAY_IST = getTodayIST();

export const DEMO_CLASSES: ClassDoc[] = [
  {
    id: 'class_8',
    name: 'Class 8',
    sort_order: 1,
    subjects: [
      {
        id: 'maths',
        name: 'Maths',
        icon_key: 'calculator',
        accent_color: '#2563EB',
        today_class_status: true,
        has_new_note: true,
        today_topic: 'संख्या पद्धति (Number System)',
        last_live_date: DEMO_TODAY_IST,
        has_live_content: true,
      },
      {
        id: 'science',
        name: 'Science',
        icon_key: 'flask',
        accent_color: '#10B981',
        today_class_status: true,
        has_new_note: true,
        today_topic: 'रासायनिक अभिक्रियाएँ',
        last_live_date: DEMO_TODAY_IST,
        has_live_content: true,
      },
      {
        id: 'hindi',
        name: 'Hindi',
        icon_key: 'book',
        accent_color: '#F59E0B',
        today_class_status: false,
        has_new_note: false,
        has_live_content: false,
      },
      {
        id: 'english',
        name: 'English',
        icon_key: 'languages',
        accent_color: '#8B5CF6',
        today_class_status: true,
        has_new_note: true,
        today_topic: 'Tenses & Active Voice',
        last_live_date: DEMO_TODAY_IST,
        has_live_content: true,
      },
    ],
  },
  {
    id: 'class_9',
    name: 'Class 9',
    sort_order: 2,
    subjects: [
      {
        id: 'maths',
        name: 'Maths',
        icon_key: 'calculator',
        accent_color: '#2563EB',
        today_class_status: true,
        has_new_note: true,
        today_topic: 'संख्या पद्धति (Number System)',
        last_live_date: DEMO_TODAY_IST,
        has_live_content: true,
      },
      {
        id: 'science',
        name: 'Science',
        icon_key: 'atom',
        accent_color: '#10B981',
        today_class_status: true,
        has_new_note: true,
        today_topic: 'रासायनिक अभिक्रियाएँ एवं समीकरण',
        last_live_date: DEMO_TODAY_IST,
        has_live_content: true,
      },
      {
        id: 'hindi',
        name: 'Hindi',
        icon_key: 'book',
        accent_color: '#F59E0B',
        today_class_status: true,
        has_new_note: true,
        today_topic: 'दो बैलों की कथा',
        last_live_date: DEMO_TODAY_IST,
        has_live_content: true,
      },
      {
        id: 'sst',
        name: 'Social Science',
        icon_key: 'globe',
        accent_color: '#0EA5E9',
        today_class_status: false,
        has_new_note: false,
        has_live_content: false,
      },
    ],
  },
  {
    id: 'class_10',
    name: 'Class 10',
    sort_order: 3,
    subjects: [
      {
        id: 'maths',
        name: 'Maths',
        icon_key: 'calculator',
        accent_color: '#2563EB',
        today_class_status: true,
        has_new_note: true,
        today_topic: 'संख्या पद्धति (Number System)',
        last_live_date: DEMO_TODAY_IST,
        has_live_content: true,
      },
      {
        id: 'science',
        name: 'Science',
        icon_key: 'flask',
        accent_color: '#10B981',
        today_class_status: true,
        has_new_note: true,
        today_topic: 'रासायनिक अभिक्रियाएँ एवं समीकरण',
        last_live_date: DEMO_TODAY_IST,
        has_live_content: true,
      },
      {
        id: 'hindi',
        name: 'Hindi',
        icon_key: 'book',
        accent_color: '#F59E0B',
        today_class_status: true,
        has_new_note: true,
        today_topic: 'सूरदास के पद',
        last_live_date: DEMO_TODAY_IST,
        has_live_content: true,
      },
      {
        id: 'english',
        name: 'English',
        icon_key: 'languages',
        accent_color: '#6366F1',
        today_class_status: false,
        has_new_note: false,
        has_live_content: false,
      },
      {
        id: 'sst',
        name: 'Social Science',
        icon_key: 'globe',
        accent_color: '#0EA5E9',
        today_class_status: true,
        has_new_note: true,
        today_topic: 'यूरोप में राष्ट्रवाद का उदय',
        last_live_date: DEMO_TODAY_IST,
        has_live_content: true,
      },
      {
        id: 'sanskrit',
        name: 'Sanskrit',
        icon_key: 'pen',
        accent_color: '#EC4899',
        today_class_status: false,
        has_new_note: false,
        has_live_content: false,
      },
    ],
  },
];

export function buildDemoDailyContent(
  classId: string,
  subjectId: string,
  date: string
): DailyContentDoc {
  const key = `${classId}_${subjectId}_${date}`;
  const isToday = date === getTodayDateStr();
  const isYesterday = date === getYesterdayDateStr();

  if (!isToday && !isYesterday) {
    return {
      key,
      class_id: classId,
      subject_id: subjectId,
      date,
      note: null,
      auto_homework: [],
      regular_homework: [],
    };
  }

  if (subjectId === 'maths') {
    return {
      key,
      class_id: classId,
      subject_id: subjectId,
      date,
      note: {
        id: `note_${key}`,
        topic_name: isYesterday
          ? 'बहुपद (Polynomials) — मूल सिद्धांत'
          : 'संख्या पद्धति (Number System)',
        short_slug: isYesterday ? 'polynomials' : 'number',
        blocks: isYesterday
          ? [
              {
                type: 'definition',
                title: 'परिभाषा (Definition)',
                segments: [
                  { text: 'ऐसा बीजीय व्यंजक जिसमें चर (variable) की घात सदैव ' },
                  { text: 'पूर्ण संख्या (Whole Number)', bold: true, underline: true },
                  { text: ' होती है, बहुपद कहलाता है।' },
                ],
              },
              {
                type: 'formula',
                title: 'सूत्र (Formula)',
                lines: [
                  'द्विघात बहुपद: p(x) = ax² + bx + c  (जहाँ a ≠ 0)',
                  'शून्यकों का योग (α + β) = -b / a',
                  'शून्यकों का गुणनफल (α · β) = c / a',
                ],
              },
              {
                type: 'exam_important',
                title: 'Exam Important',
                segments: [
                  { text: 'बोर्ड परीक्षा में हर वर्ष ' },
                  { text: 'शून्यकों और गुणांकों के बीच संबंध', bold: true, underline: true },
                  { text: ' से 3 अंक का प्रश्न निश्चित रूप से पूछा जाता है।' },
                ],
              },
            ]
          : [
              {
                type: 'heading',
                text: '1. वास्तविक संख्याएँ एवं उनके प्रकार',
              },
              {
                type: 'paragraph',
                segments: [
                  { text: 'गणित में ' },
                  { text: 'संख्या पद्धति', bold: true, underline: true },
                  {
                    text: ' वह प्रणाली है जिसके द्वारा संख्याओं को लिखा, पढ़ा और उनकी गणना की जाती है। सभी परिमेय और अपरिमेय संख्याओं का संग्रह वास्तविक संख्याएँ कहलाता है।',
                  },
                ],
              },
              {
                type: 'definition',
                title: 'परिभाषा (Definition)',
                segments: [
                  { text: 'परिमेय संख्या (Rational Number): वह संख्या जिसे ' },
                  { text: 'p / q', bold: true, underline: true },
                  {
                    text: ' के रूप में लिखा जा सके, जहाँ p और q पूर्णांक हों तथा q ≠ 0 हो। उदाहरण: 3/5, -7/2, 0, 4।',
                  },
                ],
              },
              {
                type: 'bullets',
                items: [
                  [
                    { text: 'प्राकृत संख्याएँ (N): ', bold: true },
                    { text: '1, 2, 3, 4, ... अनंत तक।' },
                  ],
                  [
                    { text: 'पूर्ण संख्याएँ (W): ', bold: true },
                    { text: '0, 1, 2, 3, 4, ... (0 सहित प्राकृत संख्याएँ)।' },
                  ],
                  [
                    { text: 'अभाज्य संख्याएँ: ', bold: true },
                    { text: 'वे संख्याएँ जिनके केवल दो गुणनखंड (1 और स्वयं) हों, जैसे 2, 3, 5, 7, 11।' },
                  ],
                ],
              },
              {
                type: 'formula',
                title: 'सूत्र (Formula)',
                lines: [
                  'यूक्लिड विभाजन प्रमेयिका:  a = bq + r   (0 ≤ r < b)',
                  'दो संख्याओं का गुणनफल = HCF(a, b) × LCM(a, b)',
                  'प्रथम n प्राकृत संख्याओं का योग = n(n + 1) / 2',
                ],
              },
              {
                type: 'exam_important',
                title: 'Exam Important',
                segments: [
                  { text: 'याद रखें: ' },
                  { text: '2 सबसे छोटी सम अभाज्य संख्या', bold: true, underline: true },
                  {
                    text: ' है और √2, √3, π अपरिमेय संख्याएँ हैं। सिद्ध कीजिए कि √5 एक अपरिमेय संख्या है — यह प्रश्न बोर्ड परीक्षा के लिए अत्यंत महत्वपूर्ण है।',
                  },
                ],
              },
            ],
      },
      auto_homework: isYesterday
        ? [
            {
              id: `auto_${key}_1`,
              question_text: 'बहुपद x² - 7x + 12 के शून्यकों का योग ज्ञात कीजिए।',
              expected_answer: '7',
            },
          ]
        : [
            {
              id: `auto_${key}_1`,
              question_text: '225 × 2010 = ?',
              expected_answer: '452250',
            },
            {
              id: `auto_${key}_2`,
              question_text: 'यदि HCF(26, 91) = 13 है, तो LCM(26, 91) का मान ज्ञात कीजिए।',
              expected_answer: '182',
            },
          ],
      regular_homework: [
        {
          id: `reg_${key}_1`,
          question_text: 'प्रश्नावली 1.1 के प्रश्न संख्या 1 से 4 तक अपनी फेयर कॉपी में हल करें।',
        },
        {
          id: `reg_${key}_2`,
          question_text: 'सिद्ध कीजिए कि √3 एक अपरिमेय संख्या है।',
        },
        {
          id: `reg_${key}_3`,
          question_text: 'यूक्लिड विभाजन एल्गोरिथ्म से 135 और 225 का HCF ज्ञात करें।',
        },
      ],
    };
  }

  if (subjectId === 'science') {
    return {
      key,
      class_id: classId,
      subject_id: subjectId,
      date,
      note: {
        id: `note_${key}`,
        topic_name: 'रासायनिक अभिक्रियाएँ एवं समीकरण',
        short_slug: 'chemical',
        blocks: [
          {
            type: 'definition',
            title: 'परिभाषा (Definition)',
            segments: [
              { text: 'जब दो या दो से अधिक पदार्थ मिलकर ' },
              { text: 'नए गुणधर्म वाले पदार्थ', bold: true, underline: true },
              { text: ' का निर्माण करते हैं, तो इस प्रक्रिया को रासायनिक अभिक्रिया कहते हैं।' },
            ],
          },
          {
            type: 'formula',
            title: 'सूत्र (Formula)',
            lines: [
              '2Mg + O₂  →  2MgO  (मैग्नीशियम ऑक्साइड)',
              'CaO + H₂O  →  Ca(OH)₂ + ऊष्मा  (संयोजन अभिक्रिया)',
            ],
          },
          {
            type: 'exam_important',
            title: 'Exam Important',
            segments: [
              { text: 'द्रव्यमान संरक्षण के नियम के अनुसार समीकरण का ' },
              { text: 'संतुलित होना अनिवार्य', bold: true, underline: true },
              { text: ' है।' },
            ],
          },
        ],
      },
      auto_homework: [
        {
          id: `auto_${key}_1`,
          question_text: 'संतुलित समीकरण लिखिए: Fe + H₂O → Fe₃O₄ + H₂',
          expected_answer: '3Fe + 4H2O -> Fe3O4 + 4H2',
        },
      ],
      regular_homework: [
        {
          id: `reg_${key}_1`,
          question_text: 'ऊष्माक्षेपी एवं ऊष्माशोषी अभिक्रिया में 2 अंतर लिखें।',
        },
        {
          id: `reg_${key}_2`,
          question_text: 'अध्याय 1 के सभी मुख्य सूत्र याद करके आएँ।',
        },
      ],
    };
  }

  return {
    key,
    class_id: classId,
    subject_id: subjectId,
    date,
    note: {
      id: `note_${key}`,
      topic_name: 'अध्याय सारांश एवं मुख्य बिंदु',
      short_slug: subjectId,
      blocks: [
        {
          type: 'heading',
          text: 'मुख्य अध्ययन नोट्स',
        },
        {
          type: 'paragraph',
          segments: [
            { text: 'आज की कक्षा में अध्याय के प्रमुख ' },
            { text: 'तथ्यों एवं प्रश्नोत्तर', bold: true, underline: true },
            { text: ' का विस्तार से अभ्यास कराया गया।' },
          ],
        },
        {
          type: 'exam_important',
          title: 'Exam Important',
          segments: [
            { text: 'सभी लघु उत्तरीय प्रश्नों को ' },
            { text: 'बिंदुवार (Point-wise)', bold: true, underline: true },
            { text: ' लिखने का अभ्यास करें।' },
          ],
        },
      ],
    },
    auto_homework: [
      {
        id: `auto_${key}_1`,
        question_text: 'आज पढ़ाए गए अध्याय के 3 मुख्य बिंदु संक्षेप में लिखिए।',
        expected_answer: 'मुख्य बिंदु स्पष्ट और शुद्ध वर्तनी में लिखे हों',
      },
    ],
    regular_homework: [
      {
        id: `reg_${key}_1`,
        question_text: 'अध्याय के अभ्यास प्रश्न 1 से 3 तक कॉपी में लिखकर याद करें।',
      },
    ],
  };
}

export const DEMO_STUDENTS: StudentProfile[] = [
  {
    uid: 'stu_aarav',
    user_code: 'EDU1042',
    email: 'aarav.sharma@gmail.com',
    full_name: 'Aarav Sharma',
    class_id: 'class_10',
    mobile_number: '9876543210',
    avatar_url: makeAvatarSvg('AS', '#2563EB'),
    chat_password_hash: DEMO_CHAT_PASSWORD_HASH,
    status: 'active',
    frozen_until: null,
    exited_at: null,
    progress_score: 94,
    weekly_score: 96,
    progress_trend: 'up',
    joined_at: NOW - 85 * DAY_MS,
  },
  {
    uid: 'stu_ananya',
    user_code: 'EDU1045',
    email: 'ananya.verma@gmail.com',
    full_name: 'Ananya Verma',
    class_id: 'class_10',
    mobile_number: '9811223344',
    avatar_url: makeAvatarSvg('AV', '#10B981'),
    chat_password_hash: DEMO_CHAT_PASSWORD_HASH,
    status: 'active',
    frozen_until: null,
    exited_at: null,
    progress_score: 91,
    weekly_score: 98,
    progress_trend: 'up',
    joined_at: NOW - 72 * DAY_MS,
  },
  {
    uid: 'stu_rohit',
    user_code: 'EDU1088',
    email: 'rohit.kumar@gmail.com',
    full_name: 'Rohit Kumar',
    class_id: 'class_9',
    mobile_number: '9755443322',
    avatar_url: makeAvatarSvg('RK', '#6366F1'),
    chat_password_hash: DEMO_CHAT_PASSWORD_HASH,
    status: 'frozen',
    frozen_until: NOW + 3 * DAY_MS,
    exited_at: null,
    progress_score: 68,
    weekly_score: 52,
    progress_trend: 'down',
    joined_at: NOW - 48 * DAY_MS,
  },
  {
    uid: 'stu_priya',
    user_code: 'EDU1103',
    email: 'priya.singh@gmail.com',
    full_name: 'Priya Singh',
    class_id: 'class_8',
    mobile_number: '9622334455',
    avatar_url: makeAvatarSvg('PS', '#F59E0B'),
    chat_password_hash: DEMO_CHAT_PASSWORD_HASH,
    status: 'active',
    frozen_until: null,
    exited_at: null,
    progress_score: 84,
    weekly_score: 88,
    progress_trend: 'up',
    joined_at: NOW - 30 * DAY_MS,
  },
  {
    uid: 'stu_vikas',
    user_code: 'EDU1019',
    email: 'vikas.yadav@gmail.com',
    full_name: 'Vikas Yadav',
    class_id: 'class_10',
    mobile_number: '9544332211',
    avatar_url: makeAvatarSvg('VY', '#64748B'),
    chat_password_hash: DEMO_CHAT_PASSWORD_HASH,
    status: 'exited',
    frozen_until: null,
    exited_at: NOW - 11 * DAY_MS,
    progress_score: 54,
    weekly_score: 0,
    progress_trend: 'down',
    joined_at: NOW - 120 * DAY_MS,
  },
  {
    uid: 'stu_neha',
    user_code: 'EDU1024',
    email: 'neha.gupta@gmail.com',
    full_name: 'Neha Gupta',
    class_id: 'class_9',
    mobile_number: '9433221100',
    avatar_url: makeAvatarSvg('NG', '#0EA5E9'),
    chat_password_hash: DEMO_CHAT_PASSWORD_HASH,
    status: 'exited',
    frozen_until: null,
    exited_at: NOW - 5 * DAY_MS,
    progress_score: 61,
    weekly_score: 0,
    progress_trend: 'down',
    joined_at: NOW - 95 * DAY_MS,
  },
];

export const DEMO_DASHBOARD_STATS: DashboardStats = {
  total_students: 5,
  peak_students: 5,
  student_growth_percent: 100,
  total_subjects: 14,
  total_classes: 3,
  total_exit_students: 1,
  peak_exit_students: 1,
  exit_percent: 100,
  best_score_student: null,
  weekly_top_student: null,
};

export const DEMO_CHAT_GROUPS: ChatGroup[] = [
  {
    id: 'grp_all_notices',
    name: 'All Coaching Notice',
    scope: 'all',
    member_ids: ['stu_aarav', 'stu_ananya', 'stu_rohit', 'stu_priya'],
    blocked_members: {},
    excluded_members: {},
    frozen_until: null,
    created_at: NOW - 45 * DAY_MS,
    avatar_url: makeAvatarSvg('AC', '#2563EB'),
    member_count: 4,
    last_message: 'कल सुबह की कक्षा समय पर 6:00 बजे शुरू होगी।',
    last_message_at: NOW - 25 * 60 * 1000,
    unread_count: 2,
  },
  {
    id: 'grp_class_9_maths',
    name: 'Class 9 Maths',
    scope: 'class',
    class_id: 'class_9',
    member_ids: ['stu_rohit'],
    blocked_members: {},
    excluded_members: {},
    frozen_until: null,
    created_at: NOW - 20 * DAY_MS,
    avatar_url: makeAvatarSvg('C9', '#6366F1'),
    member_count: 1,
    last_message: 'Sir, प्रश्नावली 1.3 का प्रश्न 4 कल क्लास में समझा दीजिएगा।',
    last_message_at: NOW - 42 * 60 * 1000,
    unread_count: 1,
  },
  {
    id: 'grp_class_10',
    name: 'Class 10 Doubt Group',
    scope: 'class',
    class_id: 'class_10',
    member_ids: ['stu_aarav', 'stu_ananya'],
    blocked_members: {},
    excluded_members: {},
    frozen_until: null,
    created_at: NOW - 30 * DAY_MS,
    avatar_url: makeAvatarSvg('C10', '#10B981'),
    member_count: 2,
    last_message: 'प्रश्नावली 1.1 के नोट्स अपलोड कर दिए गए हैं।',
    last_message_at: NOW - 55 * 60 * 1000,
    unread_count: 1,
  },
];

export function buildDemoPersonalContacts(currentUid: string): PersonalContact[] {
  const peer = DEMO_STUDENTS.find((s) => s.uid === 'stu_ananya')!;
  const chatId = ['p', ...[currentUid, peer.uid].sort()].join('_');
  return [
    {
      chat_id: chatId,
      peer_uid: peer.uid,
      peer_user_code: peer.user_code,
      peer_name: peer.full_name,
      peer_avatar_url: peer.avatar_url,
      last_message: 'Number System वाला प्रश्न 2 हल कर लिया क्या?',
      last_message_at: NOW - 14 * 60 * 1000,
      unread_count: 1,
    },
  ];
}

export function buildDemoInitialMessages(
  currentUid: string,
  currentName: string,
  currentAvatar: string
): Record<string, ChatMessage[]> {
  const peer = DEMO_STUDENTS.find((s) => s.uid === 'stu_ananya')!;
  const rohit = DEMO_STUDENTS.find((s) => s.uid === 'stu_rohit')!;
  const aarav = DEMO_STUDENTS.find((s) => s.uid === 'stu_aarav')!;
  const personalChatId = ['p', ...[currentUid, peer.uid].sort()].join('_');
  const teacherAvatar = makeAvatarSvg('AD', '#2563EB');

  return {
    grp_all_notices: [
      {
        id: 'm_grp_1',
        chat_id: 'grp_all_notices',
        sender_id: 'admin_teacher',
        sender_name: 'Master Admin',
        sender_avatar: teacherAvatar,
        sender_is_admin: true,
        text: 'नमस्ते विद्यार्थियों! इस शनिवार साप्ताहिक गणित टेस्ट सुबह 7:00 बजे होगा।',
        created_at: NOW - 120 * 60 * 1000,
        is_seen: true,
      },
      {
        id: 'm_grp_stu_1',
        chat_id: 'grp_all_notices',
        sender_id: aarav.uid,
        sender_name: aarav.full_name,
        sender_avatar: aarav.avatar_url,
        sender_is_admin: false,
        text: 'जी सर, टेस्ट का सिलेबस Chapter 1 और Chapter 2 रहेगा क्या?',
        created_at: NOW - 60 * 60 * 1000,
        is_seen: true,
      },
      {
        id: 'm_grp_2',
        chat_id: 'grp_all_notices',
        sender_id: 'admin_teacher',
        sender_name: 'Master Admin',
        sender_avatar: teacherAvatar,
        sender_is_admin: true,
        text: 'कल सुबह की कक्षा समय पर 6:00 बजे शुरू होगी।',
        created_at: NOW - 25 * 60 * 1000,
        is_seen: true,
      },
    ],
    grp_class_9_maths: [
      {
        id: 'm_c9_1',
        chat_id: 'grp_class_9_maths',
        sender_id: 'admin_teacher',
        sender_name: 'Maths Sir',
        sender_avatar: teacherAvatar,
        sender_is_admin: true,
        text: 'कक्षा 9 के सभी छात्र संख्या पद्धति के आज के नोट्स पढ़कर आएँ।',
        created_at: NOW - 95 * 60 * 1000,
        is_seen: true,
      },
      {
        id: 'm_c9_2',
        chat_id: 'grp_class_9_maths',
        sender_id: rohit.uid,
        sender_name: rohit.full_name,
        sender_avatar: rohit.avatar_url,
        sender_is_admin: false,
        text: 'Sir, प्रश्नावली 1.3 का प्रश्न 4 कल क्लास में समझा दीजिएगा।',
        created_at: NOW - 42 * 60 * 1000,
        is_seen: true,
      },
    ],
    grp_class_10: [
      {
        id: 'm_c10_1',
        chat_id: 'grp_class_10',
        sender_id: 'admin_teacher',
        sender_name: 'Maths Sir',
        sender_avatar: teacherAvatar,
        sender_is_admin: true,
        text: 'प्रश्नावली 1.1 के नोट्स अपलोड कर दिए गए हैं। सभी छात्र रिवीजन कर लें।',
        created_at: NOW - 55 * 60 * 1000,
        is_seen: true,
      },
      {
        id: 'm_c10_2',
        chat_id: 'grp_class_10',
        sender_id: peer.uid,
        sender_name: peer.full_name,
        sender_avatar: peer.avatar_url,
        sender_is_admin: false,
        text: 'Thank you sir! नोट्स बहुत साफ हैं।',
        created_at: NOW - 35 * 60 * 1000,
        is_seen: true,
      },
    ],
    [personalChatId]: [
      {
        id: 'm_p_1',
        chat_id: personalChatId,
        sender_id: currentUid,
        sender_name: currentName,
        sender_avatar: currentAvatar,
        text: 'आज के Maths नोट्स डाउनलोड कर लिए हैं।',
        created_at: NOW - 40 * 60 * 1000,
        is_seen: true,
      },
      {
        id: 'm_p_2',
        chat_id: personalChatId,
        sender_id: peer.uid,
        sender_name: peer.full_name,
        sender_avatar: peer.avatar_url,
        text: 'Number System वाला प्रश्न 2 हल कर लिया क्या?',
        created_at: NOW - 14 * 60 * 1000,
        is_seen: false,
      },
    ],
  };
}
