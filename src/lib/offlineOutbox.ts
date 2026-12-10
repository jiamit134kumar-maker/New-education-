import { FIREBASE_CONFIG } from '../config';
import { firebaseAuth } from './firebase';
import { dataService } from './dataService';
import type { ChatMessage } from '../types';

const OUTBOX_DB_NAME = 'sankalp_chat_outbox_db';
const OUTBOX_DB_VERSION = 1;
const OUTBOX_STORE = 'pending_chat_outbox';
const OUTBOX_META_STORE = 'outbox_rtdb_meta';

export interface OutboxChatRecord {
  clientMsgId: string;
  groupId: string;
  chatType: 'group' | 'personal' | 'admin_group';
  peerUid?: string;
  rtdbPath: string;
  messagePayload: Omit<ChatMessage, 'id'>;
  metaUpdatePath?: string;
  metaUpdatePayload?: Record<string, unknown>;
  previewText: string;
  createdAt: number;
  status: 'pending' | 'sending';
}

export const OUTBOX_FLUSHED_EVENT = 'chat-outbox-flushed';

let flushInFlight: Promise<number> | null = null;
let swListenerAttached = false;

function isIndexedDbSupported(): boolean {
  return typeof window !== 'undefined' && typeof indexedDB !== 'undefined';
}

function openOutboxDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(OUTBOX_DB_NAME, OUTBOX_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(OUTBOX_STORE)) {
        db.createObjectStore(OUTBOX_STORE, { keyPath: 'clientMsgId' });
      }
      if (!db.objectStoreNames.contains(OUTBOX_META_STORE)) {
        db.createObjectStore(OUTBOX_META_STORE, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore<T>(
  storeName: string,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T> | void
): Promise<T | undefined> {
  if (!isIndexedDbSupported()) return undefined;
  const db = await openOutboxDb();
  return new Promise<T | undefined>((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    let result: T | undefined;
    const req = fn(store);
    if (req) {
      req.onsuccess = () => {
        result = req.result;
      };
      req.onerror = () => reject(req.error);
    }
    tx.oncomplete = () => {
      db.close();
      resolve(result);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export function generateClientMsgId(): string {
  const rand = Math.random().toString(36).slice(2, 9);
  return `outbox_${Date.now()}_${rand}`;
}

export function attachOutboxServiceWorkerListener(): void {
  if (swListenerAttached || typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return;
  }
  swListenerAttached = true;
  navigator.serviceWorker.addEventListener('message', (event: MessageEvent) => {
    const data = event.data as { type?: string; clientMsgId?: string; groupId?: string } | null;
    if (data && data.type === 'OUTBOX_ITEM_FLUSHED' && data.clientMsgId) {
      window.dispatchEvent(
        new CustomEvent(OUTBOX_FLUSHED_EVENT, {
          detail: { clientMsgId: data.clientMsgId, groupId: data.groupId },
        })
      );
    }
  });
}

/**
 * Persists the RTDB databaseURL and fresh Firebase Auth ID token into IndexedDB
 * so the Service Worker `sync` event (`flush-chat-outbox`) can flush messages even
 * when the PWA is closed or backgrounded.
 */
export async function syncOutboxAuthMeta(): Promise<void> {
  if (!isIndexedDbSupported()) return;
  const databaseURL = (FIREBASE_CONFIG.databaseURL || '').trim();
  if (!databaseURL) return;

  let idToken = '';
  try {
    if (firebaseAuth?.currentUser) {
      idToken = await firebaseAuth.currentUser.getIdToken();
    }
  } catch {
    // Offline or no user — keep existing token if present
    try {
      const existing = await withStore<{ key: string; idToken?: string }>(
        OUTBOX_META_STORE,
        'readonly',
        (s) => s.get('rtdb_config')
      );
      idToken = existing?.idToken || '';
    } catch {
      idToken = '';
    }
  }

  try {
    await withStore(OUTBOX_META_STORE, 'readwrite', (s) => {
      s.put({
        key: 'rtdb_config',
        databaseURL,
        idToken,
        updatedAt: Date.now(),
      });
    });
  } catch {
    // Non-fatal
  }
}

export async function registerChatBackgroundSync(): Promise<void> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    const reg = (await navigator.serviceWorker.ready) as ServiceWorkerRegistration & {
      sync?: { register: (tag: string) => Promise<void> };
    };
    if (reg?.sync && typeof reg.sync.register === 'function') {
      await reg.sync.register('flush-chat-outbox');
    }
  } catch {
    // Background Sync unsupported on iOS Safari / preview frames — foreground flush handles it cleanly
  }
}

export async function enqueueOfflineChatMessage(params: {
  clientMsgId?: string;
  groupId: string;
  chatType: 'group' | 'personal' | 'admin_group';
  peerUid?: string;
  messagePayload: Omit<ChatMessage, 'id'>;
  previewText: string;
}): Promise<{ record: OutboxChatRecord; optimisticMessage: ChatMessage }> {
  const clientMsgId = params.clientMsgId || generateClientMsgId();
  const createdAt = params.messagePayload.created_at || Date.now();

  const metaUpdatePath =
    params.chatType === 'group' || params.chatType === 'admin_group'
      ? `chat_groups/${params.groupId}`
      : `personal_contacts/${params.messagePayload.sender_id}/${params.groupId}`;

  const record: OutboxChatRecord = {
    clientMsgId,
    groupId: params.groupId,
    chatType: params.chatType,
    peerUid: params.peerUid,
    rtdbPath: `chat_messages/${params.groupId}`,
    messagePayload: {
      ...params.messagePayload,
      created_at: createdAt,
    },
    metaUpdatePath,
    metaUpdatePayload: {
      last_message: params.previewText,
      last_message_at: createdAt,
    },
    previewText: params.previewText,
    createdAt,
    status: 'pending',
  };

  try {
    await withStore(OUTBOX_STORE, 'readwrite', (s) => {
      s.put(record);
    });
  } catch {
    // Non-fatal
  }

  void syncOutboxAuthMeta();
  void registerChatBackgroundSync();

  const optimisticMessage: ChatMessage = {
    id: clientMsgId,
    ...record.messagePayload,
    pending: true,
    pending_offline: true,
  };

  return { record, optimisticMessage };
}

export async function getAllPendingOutbox(): Promise<OutboxChatRecord[]> {
  try {
    const items =
      (await withStore<OutboxChatRecord[]>(OUTBOX_STORE, 'readonly', (s) => s.getAll())) || [];
    return items.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  } catch {
    return [];
  }
}

export async function getPendingOutboxMessagesForChat(groupId: string): Promise<ChatMessage[]> {
  const all = await getAllPendingOutbox();
  return all
    .filter((item) => item.groupId === groupId)
    .map((item) => ({
      id: item.clientMsgId,
      ...item.messagePayload,
      pending: true,
      pending_offline: true,
    }));
}

export async function removeOutboxItem(clientMsgId: string): Promise<void> {
  try {
    await withStore(OUTBOX_STORE, 'readwrite', (s) => {
      s.delete(clientMsgId);
    });
  } catch {
    // Non-fatal
  }
}

/**
 * Flushes all pending offline chat messages in strict FIFO order using deterministic `clientMsgId`
 * keys so neither SW Background Sync nor reconnect events ever produce duplicate messages.
 */
export async function flushChatOutbox(): Promise<number> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return 0;
  if (flushInFlight) return flushInFlight;

  flushInFlight = (async () => {
    let flushedCount = 0;
    try {
      void syncOutboxAuthMeta();
      const pending = await getAllPendingOutbox();
      if (pending.length === 0) return 0;

      for (const item of pending) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) break;
        try {
          await dataService.flushQueuedOutboxMessage({
            clientMsgId: item.clientMsgId,
            groupId: item.groupId,
            chatType: item.chatType,
            peerUid: item.peerUid,
            messagePayload: item.messagePayload,
            previewText: item.previewText,
          });
          await removeOutboxItem(item.clientMsgId);
          flushedCount += 1;

          if (typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent(OUTBOX_FLUSHED_EVENT, {
                detail: { clientMsgId: item.clientMsgId, groupId: item.groupId },
              })
            );
          }
        } catch {
          // Stop flushing further items if network dropped again
          if (typeof navigator !== 'undefined' && !navigator.onLine) break;
        }
      }
    } finally {
      flushInFlight = null;
    }
    return flushedCount;
  })();

  return flushInFlight;
}
