import type { ChatMessage } from '../types';

/**
 * Lightweight per-chat last-read timestamp tracker stored in localStorage (`sankalp_chat_last_read`).
 * - 0 Firestore reads, 0 extra RTDB writes.
 * - Accurately counts unread messages in BOTH Admin Groups and Personal 1-to-1 Chats.
 * - Counts Admin messages (`sender_role === 'admin'` or `sender_is_admin === true`) as unread
 *   even when Admin tests using the exact same Google account UID.
 */

const BASE_KEY = 'sankalp_chat_last_read';

function storageKeyFor(uid: string): string {
  const clean = (uid || '').trim();
  return clean ? `${BASE_KEY}_${clean}` : BASE_KEY;
}

function readMap(uid: string): Record<string, number> {
  if (typeof window === 'undefined') return {};
  try {
    const raw =
      window.localStorage.getItem(storageKeyFor(uid)) ||
      window.localStorage.getItem(BASE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      const n = Number(v);
      if (k && Number.isFinite(n) && n > 0) {
        out[k] = n;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeMap(uid: string, map: Record<string, number>): void {
  if (typeof window === 'undefined') return;
  try {
    const serialized = JSON.stringify(map);
    window.localStorage.setItem(storageKeyFor(uid), serialized);
    window.localStorage.setItem(BASE_KEY, serialized);
  } catch {
    // ignore storage quota failures
  }
}

export function getChatLastReadAt(uid: string, chatId: string): number {
  if (!chatId) return 0;
  const map = readMap(uid);
  return map[chatId] || 0;
}

export function markChatRead(uid: string, chatId: string, latestTs?: number): void {
  if (!chatId) return;
  const map = readMap(uid);
  const nextTs = Math.max(Date.now(), Number(latestTs) || 0, map[chatId] || 0);
  if (map[chatId] === nextTs) return;
  map[chatId] = nextTs;
  writeMap(uid, map);
}

/**
 * Returns true if a chat message should count as unread for a student viewer.
 * Admin messages ALWAYS count as unread for students even when sharing the same Google UID.
 */
export function isUnreadCandidateForStudent(
  msg: Partial<ChatMessage>,
  currentStudentUid: string
): boolean {
  if (!msg) return false;
  const isAdminSender = msg.sender_role === 'admin' || msg.sender_is_admin === true;
  if (isAdminSender) return true;
  return Boolean(msg.sender_id && msg.sender_id !== currentStudentUid);
}

export function countUnreadMessagesForStudent(
  messages: Array<Partial<ChatMessage>>,
  currentStudentUid: string,
  lastReadAt: number
): number {
  if (!Array.isArray(messages) || messages.length === 0) return 0;
  let count = 0;
  for (const m of messages) {
    const ts = Number(m?.created_at) || 0;
    if (ts > lastReadAt && isUnreadCandidateForStudent(m, currentStudentUid)) {
      count += 1;
    }
  }
  return count;
}
