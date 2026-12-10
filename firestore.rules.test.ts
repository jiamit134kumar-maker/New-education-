/**
 * Phase 0: Payload-First Security Test Specification for Sankalp Coaching Firestore Rules.
 * Verifies all 12 "Dirty Dozen" payloads against the hardened security invariants.
 */

export interface DirtyDozenCase {
  id: number;
  name: string;
  actor: {
    uid: string | null;
    email?: string;
    email_verified?: boolean;
  };
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  payload?: Record<string, unknown>;
  expectedResult: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Identity Spoofing on Create',
    actor: { uid: 'stu_1', email: 's1@gmail.com', email_verified: true },
    operation: 'create',
    path: '/students/stu_1',
    payload: {
      uid: 'stu_2',
      user_code: 'EDU1111',
      email: 's1@gmail.com',
      full_name: 'Spoof User',
      class_id: 'class_10',
      mobile_number: '9876543210',
      avatar_url: '',
      chat_password_hash: '0'.repeat(64),
      status: 'active',
      frozen_until: null,
      exited_at: null,
      progress_score: 0,
      weekly_score: 0,
      progress_trend: 'up',
      joined_at: 1700000000000,
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Shadow Field Injection',
    actor: { uid: 'stu_1', email: 's1@gmail.com', email_verified: true },
    operation: 'create',
    path: '/students/stu_1',
    payload: {
      uid: 'stu_1',
      isAdmin: true,
      user_code: 'EDU1111',
      email: 's1@gmail.com',
      full_name: 'Shadow User',
      class_id: 'class_10',
      mobile_number: '9876543210',
      avatar_url: '',
      chat_password_hash: '0'.repeat(64),
      status: 'active',
      frozen_until: null,
      exited_at: null,
      progress_score: 0,
      weekly_score: 0,
      progress_trend: 'up',
      joined_at: 1700000000000,
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'PII Cross-Read',
    actor: { uid: 'stu_1', email: 's1@gmail.com', email_verified: true },
    operation: 'get',
    path: '/students/stu_2',
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Student Collection Scraping',
    actor: { uid: 'stu_1', email: 's1@gmail.com', email_verified: true },
    operation: 'list',
    path: '/students',
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Cross-Class Daily Content Leak',
    actor: { uid: 'stu_class8', email: 'c8@gmail.com', email_verified: true },
    operation: 'get',
    path: '/daily_content/class_10_maths_2026-12-03',
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Score Jump / Type Poisoning',
    actor: { uid: 'stu_1', email: 's1@gmail.com', email_verified: true },
    operation: 'update',
    path: '/students/stu_1',
    payload: { progress_score: 100 },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Self-Unfreeze Before Expiry',
    actor: { uid: 'stu_frozen', email: 'fr@gmail.com', email_verified: true },
    operation: 'update',
    path: '/students/stu_frozen',
    payload: { status: 'active', frozen_until: null },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Terminal Exited State Bypass',
    actor: { uid: 'stu_exited', email: 'ex@gmail.com', email_verified: true },
    operation: 'update',
    path: '/students/stu_exited',
    payload: { status: 'active', exited_at: null },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Immutable Field Tampering',
    actor: { uid: 'stu_1', email: 's1@gmail.com', email_verified: true },
    operation: 'update',
    path: '/students/stu_1',
    payload: { user_code: 'EDU9999' },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Unverified Admin Email Spoof',
    actor: { uid: 'spoof', email: 'jiamit134kumar@gmail.com', email_verified: false },
    operation: 'list',
    path: '/students',
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Path ID & String Resource Poisoning',
    actor: { uid: 'a'.repeat(200), email: 'p@gmail.com', email_verified: true },
    operation: 'create',
    path: `/students/${'a'.repeat(200)}`,
    payload: { full_name: 'x'.repeat(5000) },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Dashboard Stats Tampering',
    actor: { uid: 'stu_1', email: 's1@gmail.com', email_verified: true },
    operation: 'update',
    path: '/app_meta/dashboard_stats',
    payload: { total_students: 99999, total_exit_students: 0 },
    expectedResult: 'PERMISSION_DENIED',
  },
];
