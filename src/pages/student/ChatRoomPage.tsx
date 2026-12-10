import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  Ban,
  Check,
  Copy,
  Eraser,
  Lock,
  MoreVertical,
  Pencil,
  Pin,
  Plus,
  Reply,
  Search,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ChatListItem,
  ChatMessage,
  ChatReplyPreview,
  PinnedGroupMessage,
  StudentProfile,
} from '../../types';
import { dataService } from '../../lib/dataService';
import { compressImageFile, uploadImageToCloudinary } from '../../lib/cloudinary';
import { offlineDb } from '../../lib/offlineDb';
import { useVisualViewportHeight } from '../../hooks/useVisualViewportHeight';
import { ChatMediaLightbox, type LightboxImageInfo } from '../../components/ChatMediaLightbox';
import {
  ChatMessageBubble,
  getConsistentAvatarUrl,
  getDateDividerLabel,
  getDateKey,
  resolveMessageRole,
} from '../../components/ChatMessageBubble';
import { UserAvatarWithBadges } from '../../components/UserAvatarWithBadges';
import { triggerHaptic } from '../../lib/haptics';
import { showStudentStatusBarNotification } from '../../lib/pwaNotifications';
import { isUnreadCandidateForStudent, markChatRead } from '../../lib/chatReadTracker';
import { refreshLeaderboardBadgesNow } from '../../lib/leaderboardBadges';
import { markFilePickerOpen, useNativeBackHandler } from '../../lib/nativeBackHandler';
import {
  enqueueOfflineChatMessage,
  flushChatOutbox,
  generateClientMsgId,
  getPendingOutboxMessagesForChat,
  OUTBOX_FLUSHED_EVENT,
} from '../../lib/offlineOutbox';
import { OfflineActionError, runWithOfflineRetryTimeout } from '../../lib/offlineAction';

interface ChatRoomPageProps {
  student: StudentProfile;
  chat: ChatListItem;
  isDesktopSplit?: boolean;
  onBack: () => void;
  onChatListChanged: () => void;
  onChatRemoved: (chatId: string) => void;
}

interface PendingUpload {
  localBlobKey: string;
  previewUrl: string;
  blob: Blob;
  progress: number;
  done: boolean;
  secureUrl?: string;
  publicId?: string;
  error?: string;
  promise: Promise<{ secure_url: string; public_id: string }>;
}

interface ActiveActionMenu {
  msg: ChatMessage;
  canEdit: boolean;
  x: number;
  y: number;
}

export const ChatRoomPage: React.FC<ChatRoomPageProps> = ({
  student,
  chat,
  isDesktopSplit = false,
  onBack,
  onChatListChanged,
  onChatRemoved,
}) => {
  const { viewportHeight, isKeyboardOpen, isMobileLocked, containerStyle } =
    useVisualViewportHeight(isDesktopSplit);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [optimisticMessages, setOptimisticMessages] = useState<ChatMessage[]>([]);
  const [clearedBefore, setClearedBefore] = useState<number>(0);
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(() => new Set());
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());

  const [text, setText] = useState('');
  const [pendingUpload, setPendingUpload] = useState<PendingUpload | null>(null);
  const [replyingTo, setReplyingTo] = useState<ChatReplyPreview | null>(null);
  const [editingMsg, setEditingMsg] = useState<ChatMessage | null>(null);

  const [limitError, setLimitError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [lightboxImage, setLightboxImage] = useState<LightboxImageInfo | null>(null);

  const [menuOpen, setMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [actionMenu, setActionMenu] = useState<ActiveActionMenu | null>(null);
  const [showJumpDown, setShowJumpDown] = useState(false);
  const [unreadBelowCount, setUnreadBelowCount] = useState(0);

  const [isBlocked, setIsBlocked] = useState(Boolean(chat.blocked_by?.[student.uid]));
  const [liveMemberCount, setLiveMemberCount] = useState<number>(chat.member_count ?? 1);
  const [groupFrozenUntil, setGroupFrozenUntil] = useState<number | null>(
    chat.frozen_until ?? null
  );
  const [groupBlockedMembers, setGroupBlockedMembers] = useState<Record<string, boolean>>(
    chat.blocked_members || {}
  );
  const [pinnedMessage, setPinnedMessage] = useState<PinnedGroupMessage | null>(
    chat.pinnedMessage ?? null
  );

  const lastSentAtRef = useRef<number>(0);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const prevMsgCountRef = useRef<number>(0);
  const showJumpDownRef = useRef<boolean>(false);
  showJumpDownRef.current = showJumpDown;

  const isSelectionMode = selectedIds.size > 0;

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  // Android hardware Back button exits Multi-Select Mode cleanly before leaving room
  useNativeBackHandler(isSelectionMode, clearSelection, `chat_multiselect_${chat.chat_id}`);

  const studentAvatar = useMemo(
    () => getConsistentAvatarUrl(student.avatar_url, student.full_name, '#2563EB'),
    [student.avatar_url, student.full_name]
  );

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 2200);
    return () => window.clearTimeout(t);
  }, [toast]);

  // Close action menu or multi-select on Escape
  useEffect(() => {
    if (!actionMenu && !isSelectionMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (actionMenu) setActionMenu(null);
        else if (isSelectionMode) clearSelection();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [actionMenu, isSelectionMode, clearSelection]);

  // Sync block, moderation, pinned notice & local hidden/cleared state on chat switch
  useEffect(() => {
    setIsBlocked(Boolean(chat.blocked_by?.[student.uid]));
    setLiveMemberCount(chat.member_count ?? 1);
    setGroupFrozenUntil(chat.frozen_until ?? null);
    setGroupBlockedMembers(chat.blocked_members || {});
    setPinnedMessage(chat.pinnedMessage ?? null);
    setMenuOpen(false);
    setActionMenu(null);
    setSelectedIds(new Set());
    setSearchOpen(false);
    setSearchQuery('');
    setReplyingTo(null);
    setEditingMsg(null);
    setLimitError(null);
    setOptimisticMessages([]);
    setUnreadBelowCount(0);
    setShowJumpDown(false);
    prevMsgCountRef.current = 0;

    void Promise.all([
      offlineDb.getStudentClearedBefore(student.uid, chat.chat_id),
      offlineDb.getHiddenMessageIds(student.uid, chat.chat_id),
      getPendingOutboxMessagesForChat(chat.chat_id),
    ]).then(([clearedTs, hiddenMap, pendingQueued]) => {
      setClearedBefore(clearedTs);
      setHiddenIds(new Set(Object.keys(hiddenMap)));
      if (pendingQueued.length > 0) {
        setOptimisticMessages((prev) => {
          const existingIds = new Set(prev.map((m) => m.id));
          return [...prev, ...pendingQueued.filter((m) => !existingIds.has(m.id))];
        });
      }
    });

    if (typeof navigator !== 'undefined' && navigator.onLine) {
      void flushChatOutbox();
    }
  }, [
    chat.chat_id,
    chat.blocked_by,
    chat.member_count,
    chat.frozen_until,
    chat.blocked_members,
    chat.pinnedMessage,
    student.uid,
  ]);

  // Remove flushed offline-outbox bubbles smoothly once confirmed in RTDB
  useEffect(() => {
    const onFlushed = (evt: Event) => {
      const detail = (evt as CustomEvent<{ clientMsgId?: string; groupId?: string }>).detail;
      if (!detail || detail.groupId !== chat.chat_id || !detail.clientMsgId) return;
      setOptimisticMessages((prev) => prev.filter((m) => m.id !== detail.clientMsgId));
      onChatListChanged();
    };
    window.addEventListener(OUTBOX_FLUSHED_EVENT, onFlushed);
    return () => window.removeEventListener(OUTBOX_FLUSHED_EVENT, onFlushed);
  }, [chat.chat_id, onChatListChanged]);

  // 100-CONNECTION RTDB SAFETY: Attach ONLY inside active Chat Room and ALWAYS detach on unmount/switch
  useEffect(() => {
    void refreshLeaderboardBadgesNow(false);

    markChatRead(student.uid, chat.chat_id, chat.last_message_at || Date.now());
    onChatListChanged();

    let initialLoaded = false;
    let lastNotifiedId = '';
    const unsubscribe = dataService.subscribeChatMessages(
      chat.chat_id,
      student.uid,
      chat.type,
      (fresh) => {
        const newest = fresh.length > 0 ? fresh[fresh.length - 1] : null;
        const isTabHidden = typeof document !== 'undefined' && document.hidden;

        if (!isTabHidden) {
          markChatRead(student.uid, chat.chat_id, newest?.created_at || Date.now());
        } else if (
          initialLoaded &&
          newest &&
          newest.id !== lastNotifiedId &&
          isUnreadCandidateForStudent(newest, student.uid)
        ) {
          lastNotifiedId = newest.id;
          const preview = newest.text?.trim()
            ? newest.text.trim()
            : newest.image_url
              ? 'Sent a photo'
              : 'New message';
          void showStudentStatusBarNotification({
            kind: 'chat',
            title: chat.type === 'group' ? `${chat.name}` : newest.sender_name || chat.name,
            body: chat.type === 'group' ? `${newest.sender_name}: ${preview}` : preview,
            tag: `chat_${chat.chat_id}_${newest.id}`,
            route: '/?tab=chat',
          });
        }
        if (!initialLoaded && newest) {
          lastNotifiedId = newest.id;
        }
        initialLoaded = true;
        setMessages(fresh);
        onChatListChanged();
      }
    );

    const unsubGroupMeta =
      chat.type === 'group'
        ? dataService.subscribeGroupMeta(chat.chat_id, (g) => {
            if (!g || g.excluded_members?.[student.uid] === true) {
              onChatRemoved(chat.chat_id);
              return;
            }
            const excluded = g.excluded_members || {};
            const activeIds = Array.isArray(g.member_ids)
              ? g.member_ids.filter((id) => excluded[id] !== true).length
              : 0;
            const rawCount =
              typeof g.member_count === 'number' && Number.isFinite(g.member_count)
                ? g.member_count
                : 0;
            const isLegacySeed =
              (rawCount === 164 || rawCount === 158 || rawCount === 486) &&
              activeIds > 0 &&
              activeIds < 50;
            const exactCount = isLegacySeed
              ? activeIds
              : rawCount > 0
                ? rawCount
                : Math.max(1, activeIds);

            setLiveMemberCount(exactCount);
            setGroupFrozenUntil(g.frozen_until ?? null);
            setGroupBlockedMembers(g.blocked_members || {});
            setPinnedMessage(g.pinnedMessage ?? null);
          })
        : () => {};

    return () => {
      unsubscribe();
      unsubGroupMeta();
    };
  }, [chat.chat_id, chat.type, student.uid]);

  const visibleMessages = useMemo(() => {
    const liveIds = new Set(messages.map((m) => m.id));
    const remainingOptimistic = optimisticMessages.filter((m) => !liveIds.has(m.id));
    const combined = [...messages, ...remainingOptimistic].filter((m) => {
      if (clearedBefore && m.created_at <= clearedBefore) return false;
      if (hiddenIds.has(m.id)) return false;
      return true;
    });

    const q = searchQuery.trim().toLowerCase();
    if (!q) return combined;
    return combined.filter(
      (m) =>
        (m.text && m.text.toLowerCase().includes(q)) ||
        m.sender_name.toLowerCase().includes(q)
    );
  }, [messages, optimisticMessages, clearedBefore, hiddenIds, searchQuery]);

  // STRICT WHATSAPP EDIT RULE: Allow Edit ONLY on the user's own MOST RECENTLY SENT text message
  const latestOwnTextMsgId = useMemo(() => {
    for (let i = visibleMessages.length - 1; i >= 0; i--) {
      const m = visibleMessages[i];
      if (m.pending) continue;
      const role = resolveMessageRole(m);
      if (m.sender_id === student.uid && role === 'student' && m.text && m.text.trim().length > 0) {
        return m.id;
      }
    }
    return null;
  }, [visibleMessages, student.uid]);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    setUnreadBelowCount(0);
    bottomRef.current?.scrollIntoView({ behavior, block: 'end' });
  }, []);

  // Keep latest messages pinned above keyboard when soft keyboard opens or viewport resizes
  useEffect(() => {
    if (!isMobileLocked) return;
    if (!isKeyboardOpen) return;
    const raf = window.requestAnimationFrame(() => {
      const el = scrollAreaRef.current;
      if (el) {
        el.scrollTop = el.scrollHeight;
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [isKeyboardOpen, viewportHeight, isMobileLocked]);

  // Auto-scroll on initial load or when near bottom; count unread below when scrolled up
  useEffect(() => {
    const prevCount = prevMsgCountRef.current;
    const nextCount = visibleMessages.length;
    prevMsgCountRef.current = nextCount;

    if (nextCount === 0) return;
    const el = scrollAreaRef.current;
    if (!el || prevCount === 0) {
      scrollToBottom('auto');
      return;
    }
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distFromBottom < 220) {
      scrollToBottom('smooth');
    } else if (nextCount > prevCount) {
      const added = visibleMessages.slice(prevCount);
      const latestAdded = added[added.length - 1];
      const latestIsOwn =
        latestAdded &&
        latestAdded.sender_id === student.uid &&
        resolveMessageRole(latestAdded) === 'student';
      if (latestIsOwn) {
        scrollToBottom('smooth');
      } else {
        setUnreadBelowCount((c) => c + (nextCount - prevCount));
      }
    }
  }, [visibleMessages, student.uid, scrollToBottom]);

  const handleScrollAreaScroll = () => {
    const el = scrollAreaRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const awayFromBottom = distFromBottom > 180;
    setShowJumpDown(awayFromBottom);
    if (distFromBottom < 100 && unreadBelowCount > 0) {
      setUnreadBelowCount(0);
    }
  };

  // Auto-expanding textarea (starts 1-2 lines, grows up to 4 lines, then scrolls)
  const adjustTextareaHeight = () => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(100, Math.max(38, el.scrollHeight));
    el.style.height = `${nextHeight}px`;
  };

  const handlePickImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setLimitError(null);
    if (editingMsg) setEditingMsg(null);

    if (chat.type === 'personal') {
      if (isBlocked) {
        setLimitError('Unblock this user to send messages.');
        return;
      }
      const dailyCount = await dataService.getDailyPersonalImageCount(student.uid);
      if (dailyCount >= 8) {
        setLimitError('Daily limit reached: max 8 images per day in personal chats.');
        return;
      }
    }

    try {
      const compressed = await compressImageFile(file, 1280, 0.78);
      const localBlobKey = `img_${chat.chat_id}_${Date.now()}`;
      await offlineDb.saveChatImageBlob(localBlobKey, chat.chat_id, compressed.blob);
      if (pendingUpload?.previewUrl?.startsWith('blob:')) {
        URL.revokeObjectURL(pendingUpload.previewUrl);
      }
      const previewUrl = URL.createObjectURL(compressed.blob);

      const uploadPromise = uploadImageToCloudinary(compressed.blob, (pct) => {
        setPendingUpload((prev) =>
          prev && prev.localBlobKey === localBlobKey ? { ...prev, progress: pct } : prev
        );
        setOptimisticMessages((prev) =>
          prev.map((m) =>
            m.local_blob_key === localBlobKey ? { ...m, upload_progress: pct } : m
          )
        );
      })
        .then((res) => {
          setPendingUpload((prev) =>
            prev && prev.localBlobKey === localBlobKey
              ? {
                  ...prev,
                  progress: 100,
                  done: true,
                  secureUrl: res.secure_url,
                  publicId: res.public_id,
                }
              : prev
          );
          setOptimisticMessages((prev) =>
            prev.map((m) =>
              m.local_blob_key === localBlobKey ? { ...m, upload_progress: 100 } : m
            )
          );
          return res;
        })
        .catch((err) => {
          const errMsg = err instanceof Error ? err.message : 'Image upload failed';
          setPendingUpload((prev) =>
            prev && prev.localBlobKey === localBlobKey ? { ...prev, error: errMsg } : prev
          );
          throw err;
        });

      setPendingUpload({
        localBlobKey,
        previewUrl,
        blob: compressed.blob,
        progress: 5,
        done: false,
        promise: uploadPromise,
      });
    } catch {
      setLimitError('Failed to process selected image.');
    }
  };

  const handleRemovePendingImage = () => {
    if (pendingUpload) {
      URL.revokeObjectURL(pendingUpload.previewUrl);
      setPendingUpload(null);
    }
  };

  const pendingUploadRef = useRef(pendingUpload);
  pendingUploadRef.current = pendingUpload;

  useEffect(() => {
    return () => {
      const url = pendingUploadRef.current?.previewUrl;
      if (url && url.startsWith('blob:')) {
        URL.revokeObjectURL(url);
      }
    };
  }, []);

  const isGroupFrozen =
    chat.type === 'group' && Boolean(groupFrozenUntil && groupFrozenUntil > Date.now());
  const isMutedInGroup =
    chat.type === 'group' && Boolean(groupBlockedMembers[student.uid]);
  const isGroupReadOnly = isGroupFrozen || isMutedInGroup;

  const canSend = editingMsg
    ? text.trim().length > 0 && !isBlocked && !isGroupReadOnly
    : (text.trim().length > 0 || pendingUpload !== null) && !isBlocked && !isGroupReadOnly;

  const handleSend = async () => {
    if (!canSend) return;
    setLimitError(null);

    const trimmed = text.trim();

    if (editingMsg) {
      if (chat.type === 'personal' && trimmed.length > 1000) {
        setLimitError('Personal messages are limited to 1,000 characters.');
        return;
      }
      const targetMsg = editingMsg;
      const targetId = editingMsg.id;
      setEditingMsg(null);
      setText('');
      if (textareaRef.current) textareaRef.current.style.height = '38px';

      try {
        await runWithOfflineRetryTimeout(
          () => dataService.editChatMessageText(chat.chat_id, targetId, trimmed),
          { timeoutMs: 2500 }
        );
        setMessages((prev) =>
          prev.map((m) =>
            m.id === targetId ? { ...m, text: trimmed, edited_at: Date.now() } : m
          )
        );
        onChatListChanged();
        setToast('Message edited');
      } catch (err) {
        if (err instanceof OfflineActionError) {
          // Restore edit draft cleanly so user doesn't lose their edited text
          setEditingMsg(targetMsg);
          setText(trimmed);
          return;
        }
        setLimitError('Failed to edit message.');
      }
      return;
    }

    if (chat.type === 'personal') {
      if (isBlocked) {
        setLimitError('You have blocked this contact.');
        return;
      }
      if (trimmed.length > 1000) {
        setLimitError('Personal messages are limited to 1,000 characters.');
        return;
      }
      const now = Date.now();
      if (now - lastSentAtRef.current < 1000) {
        setLimitError('Please wait 1 second before sending another message.');
        return;
      }
      lastSentAtRef.current = now;
    }

    const activeUpload = pendingUpload;
    const activeReply = replyingTo;
    const isOfflineNow = typeof navigator !== 'undefined' && !navigator.onLine;

    // Images require an active upload connection; text messages queue seamlessly offline!
    if (isOfflineNow && activeUpload) {
      setToast('Connect to internet to send photos');
      return;
    }

    const clientMsgId = generateClientMsgId();
    const createdAt = Date.now();
    triggerHaptic(10);

    setText('');
    setPendingUpload(null);
    setReplyingTo(null);
    if (textareaRef.current) {
      textareaRef.current.style.height = '38px';
    }

    // WHATSAPP-STYLE OFFLINE TEXT OUTBOX (Queue in IndexedDB + Clock Icon + Auto-Sync)
    if (isOfflineNow && !activeUpload) {
      const payload: Omit<ChatMessage, 'id'> = {
        chat_id: chat.chat_id,
        sender_id: student.uid,
        sender_name: student.full_name,
        sender_avatar: studentAvatar,
        sender_role: 'student',
        sender_is_admin: false,
        text: trimmed,
        ...(activeReply ? { reply_to: activeReply } : {}),
        created_at: createdAt,
        is_seen: false,
      };
      const { optimisticMessage } = await enqueueOfflineChatMessage({
        clientMsgId,
        groupId: chat.chat_id,
        chatType: chat.type,
        peerUid: chat.peer_uid,
        messagePayload: payload,
        previewText: trimmed,
      });
      setOptimisticMessages((prev) => [...prev, optimisticMessage]);
      window.setTimeout(() => scrollToBottom('smooth'), 40);
      return;
    }

    const optimisticMsg: ChatMessage = {
      id: clientMsgId,
      chat_id: chat.chat_id,
      sender_id: student.uid,
      sender_name: student.full_name,
      sender_avatar: studentAvatar,
      sender_role: 'student',
      sender_is_admin: false,
      text: trimmed,
      image_url: activeUpload ? activeUpload.previewUrl : undefined,
      local_blob_key: activeUpload?.localBlobKey,
      upload_progress: activeUpload ? (activeUpload.done ? 100 : activeUpload.progress) : undefined,
      ...(activeReply ? { reply_to: activeReply } : {}),
      created_at: createdAt,
      is_seen: false,
      pending: true,
    };

    setOptimisticMessages((prev) => [...prev, optimisticMsg]);
    window.setTimeout(() => scrollToBottom('smooth'), 40);

    try {
      let secureUrl = activeUpload?.secureUrl;
      let publicId = activeUpload?.publicId;

      if (activeUpload && !activeUpload.done) {
        const res = await activeUpload.promise;
        secureUrl = res.secure_url;
        publicId = res.public_id;
      }

      if (activeUpload && publicId) {
        await offlineDb.saveChatImageBlob(publicId, chat.chat_id, activeUpload.blob);
      }

      await dataService.commitChatMessage({
        chatId: chat.chat_id,
        chatType: chat.type,
        peerUid: chat.peer_uid,
        sender: { ...student, avatar_url: studentAvatar },
        text: trimmed,
        imageUrl: secureUrl,
        imagePublicId: publicId,
        localBlobKey: activeUpload?.localBlobKey,
        replyTo: activeReply || undefined,
        clientMsgId,
        createdAt,
      });

      setOptimisticMessages((prev) => prev.filter((m) => m.id !== clientMsgId));
      onChatListChanged();
    } catch (err) {
      // If a text message failed due to dropped connection mid-send, queue in offline outbox seamlessly
      if (!activeUpload) {
        const payload: Omit<ChatMessage, 'id'> = {
          chat_id: chat.chat_id,
          sender_id: student.uid,
          sender_name: student.full_name,
          sender_avatar: studentAvatar,
          sender_role: 'student',
          sender_is_admin: false,
          text: trimmed,
          ...(activeReply ? { reply_to: activeReply } : {}),
          created_at: createdAt,
          is_seen: false,
        };
        await enqueueOfflineChatMessage({
          clientMsgId,
          groupId: chat.chat_id,
          chatType: chat.type,
          peerUid: chat.peer_uid,
          messagePayload: payload,
          previewText: trimmed,
        });
        setOptimisticMessages((prev) =>
          prev.map((m) => (m.id === clientMsgId ? { ...m, pending: true, pending_offline: true } : m))
        );
        return;
      }
      setOptimisticMessages((prev) => prev.filter((m) => m.id !== clientMsgId));
      setLimitError(err instanceof Error ? err.message : 'Failed to send message.');
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const isDesktop = typeof window !== 'undefined' && window.innerWidth >= 768;
    if (isDesktop && e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  // --- Header Menu Actions ---
  const handleOpenSearch = () => {
    setMenuOpen(false);
    setSearchOpen(true);
    window.setTimeout(() => searchInputRef.current?.focus(), 60);
  };

  const handleClearChatLocal = async () => {
    setMenuOpen(false);
    const now = Date.now();
    await offlineDb.setStudentClearedBefore(student.uid, chat.chat_id, now);
    setClearedBefore(now);
    setToast('Chat cleared on this device');
  };

  const handleToggleBlock = async () => {
    setMenuOpen(false);
    const next = !isBlocked;
    setIsBlocked(next);
    await dataService.toggleBlockPersonalContact(student.uid, chat.chat_id, next);
    onChatListChanged();
    setToast(next ? 'Contact blocked' : 'Contact unblocked');
  };

  const handleRemoveContact = async () => {
    setMenuOpen(false);
    await dataService.removePersonalContact(student.uid, chat.chat_id);
    onChatRemoved(chat.chat_id);
  };

  // --- WhatsApp Multi-Select Handlers ---
  const handleEnterSelectionMode = useCallback((msg: ChatMessage) => {
    setActionMenu(null);
    setMenuOpen(false);
    setSelectedIds(new Set([msg.id]));
  }, []);

  const handleToggleSelect = useCallback((msg: ChatMessage) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(msg.id)) next.delete(msg.id);
      else next.add(msg.id);
      return next;
    });
  }, []);

  const handleMultiCopy = async () => {
    const picked = visibleMessages
      .filter((m) => selectedIds.has(m.id) && m.text && m.text.trim().length > 0)
      .map((m) => m.text.trim());
    clearSelection();
    if (picked.length === 0) {
      setToast('No text in selected messages');
      return;
    }
    try {
      await navigator.clipboard.writeText(picked.join('\n'));
      setToast(`Copied ${picked.length} message${picked.length > 1 ? 's' : ''}`);
    } catch {
      setToast('Unable to copy');
    }
  };

  const handleMultiDeleteForMe = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    clearSelection();
    await offlineDb.hideMessagesForUser(student.uid, chat.chat_id, ids);
    setHiddenIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) next.add(id);
      return next;
    });
    setToast(`Deleted ${ids.length} message${ids.length > 1 ? 's' : ''} for you`);
  };

  // --- Unified Vertical Top-to-Bottom Action Menu (Viewport Clamped — NEVER Clips!) ---
  const handleOpenMessageActions = useCallback(
    (msg: ChatMessage, anchorRect: DOMRect, clickPoint?: { x: number; y: number }) => {
      const canEdit = msg.id === latestOwnTextMsgId;
      const vw = typeof window !== 'undefined' ? window.innerWidth : 390;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 844;
      const menuW = 196;
      const rowCount =
        (!isBlocked && !isGroupReadOnly ? 1 : 0) +
        (msg.text.trim() ? 1 : 0) +
        (canEdit && !isBlocked && !isGroupReadOnly ? 1 : 0) +
        1; // Delete for Me
      const menuH = Math.max(108, rowCount * 42 + 16);

      const targetX = clickPoint ? clickPoint.x : anchorRect.left + anchorRect.width / 2;
      const x = Math.max(12, Math.min(vw - menuW - 12, targetX - menuW / 2));

      let y = anchorRect.top - menuH - 8;
      if (y < 64) {
        y = Math.min(vh - menuH - 16, Math.max(64, anchorRect.bottom + 8));
      }

      setActionMenu({ msg, canEdit, x, y });
    },
    [latestOwnTextMsgId, isBlocked, isGroupReadOnly]
  );

  const handleActionReply = useCallback(
    (msg: ChatMessage) => {
      setActionMenu(null);
      if (isBlocked || isGroupReadOnly) return;
      setEditingMsg(null);
      const snippet = msg.text.trim() ? msg.text.trim().slice(0, 90) : msg.image_url ? 'Photo' : '';
      setReplyingTo({
        id: msg.id,
        sender_name: msg.sender_name,
        text: snippet,
        has_image: Boolean(msg.image_url),
      });
      textareaRef.current?.focus();
    },
    [isBlocked, isGroupReadOnly]
  );

  const handleActionCopy = async (msg: ChatMessage) => {
    setActionMenu(null);
    if (!msg.text.trim()) return;
    try {
      await navigator.clipboard.writeText(msg.text);
      setToast('Copied to clipboard');
    } catch {
      setToast('Unable to copy');
    }
  };

  const handleActionEdit = (msg: ChatMessage) => {
    setActionMenu(null);
    if (!msg.text.trim() || isBlocked || isGroupReadOnly) return;
    setReplyingTo(null);
    handleRemovePendingImage();
    setEditingMsg(msg);
    setText(msg.text);
    window.setTimeout(() => {
      adjustTextareaHeight();
      textareaRef.current?.focus();
    }, 30);
  };

  // STRICT WHATSAPP DELETE RULE: Delete for Me ONLY on normal message delete
  const handleActionDeleteForMe = async (msg: ChatMessage) => {
    setActionMenu(null);
    await offlineDb.hideMessageForUser(student.uid, chat.chat_id, msg.id);
    setHiddenIds((prev) => {
      const next = new Set(prev);
      next.add(msg.id);
      return next;
    });
    setToast('Deleted for you');
  };

  const containerClasses = isDesktopSplit
    ? 'h-screen flex flex-col overflow-hidden bg-[#FFFFFF] dark:bg-[#0B0F17]'
    : isMobileLocked
      ? 'fixed inset-0 z-50 flex flex-col overflow-hidden bg-[#FFFFFF] dark:bg-[#0B0F17]'
      : 'fixed inset-0 z-50 h-[100dvh] flex flex-col overflow-hidden bg-[#FFFFFF] dark:bg-[#0B0F17]';

  return (
    <div className={containerClasses} style={containerStyle}>
      {/* Hidden Image Picker (Image upload ONLY) */}
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        onClick={(e) => e.stopPropagation()}
        onChange={handlePickImage}
        className="hidden"
      />

      {/* Sticky 56px Chat Room Header (Transforms smoothly into WhatsApp Selection Action Bar) */}
      {isSelectionMode ? (
        <header className="z-20 h-14 px-3 md:px-5 flex items-center justify-between bg-[#1D4ED8] dark:bg-[#172554] text-white border-b border-blue-400/20 shrink-0 animate-fade-in">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={clearSelection}
              aria-label="Cancel selection"
              className="w-10 h-10 -ml-1 rounded-full flex items-center justify-center hover:bg-white/15 active:scale-[0.95] transition-all shrink-0"
            >
              <ArrowLeft className="w-5 h-5" strokeWidth={2} />
            </button>
            <span className="text-[15.5px] font-bold tabular-nums">
              {selectedIds.size} selected
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => void handleMultiCopy()}
              aria-label="Copy selected messages"
              className="w-10 h-10 rounded-full flex items-center justify-center hover:bg-white/15 active:scale-[0.95] transition-all"
            >
              <Copy className="w-[18px] h-[18px]" strokeWidth={2} />
            </button>
            <button
              type="button"
              onClick={() => void handleMultiDeleteForMe()}
              aria-label="Delete selected messages for me"
              className="w-10 h-10 rounded-full flex items-center justify-center hover:bg-red-500/25 text-white active:scale-[0.95] transition-all"
            >
              <Trash2 className="w-[18px] h-[18px]" strokeWidth={2} />
            </button>
          </div>
        </header>
      ) : (
        <header className="z-20 h-14 px-3 md:px-5 flex items-center justify-between bg-[#FFFFFF]/95 dark:bg-[#0F0F0F]/95 backdrop-blur-md border-b border-[#E5E7EB] dark:border-[#27272A] shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {!isDesktopSplit && (
              <button
                type="button"
                onClick={onBack}
                aria-label="Back to Chat List"
                className="w-10 h-10 -ml-1 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] active:scale-[0.95] transition-all shrink-0"
              >
                <ArrowLeft className="w-5 h-5" strokeWidth={1.75} />
              </button>
            )}
            <UserAvatarWithBadges
              uid={chat.type === 'personal' ? chat.peer_uid : undefined}
              src={chat.avatar_url}
              name={chat.name}
              size={32}
              showBadges={chat.type === 'personal'}
            />
            <div className="min-w-0">
              <h1 className="text-[15.5px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1] truncate leading-tight">
                {chat.name}
              </h1>
              {chat.type === 'group' && (
                <p className="text-[11px] font-medium tabular-nums text-[#64748B] dark:text-[#AAAAAA] leading-tight">
                  {liveMemberCount} {liveMemberCount === 1 ? 'member' : 'members'}
                </p>
              )}
            </div>
          </div>

          {/* Right: 3-Dot Menu for BOTH Group and Personal chats */}
          <div className="relative shrink-0">
            <button
              type="button"
              onClick={() => setMenuOpen((o) => !o)}
              aria-label="Chat options"
              className="w-9 h-9 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] transition-colors"
            >
              <MoreVertical className="w-5 h-5" strokeWidth={1.75} />
            </button>

            {menuOpen && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setMenuOpen(false)} />
                <div className="absolute right-0 mt-1.5 w-44 rounded-xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] shadow-xl py-1 z-40 animate-scale-in">
                  <button
                    type="button"
                    onClick={handleOpenSearch}
                    className="w-full px-3.5 py-2.5 text-left text-sm font-medium text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] flex items-center gap-2.5"
                  >
                    <Search className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA]" strokeWidth={1.75} />
                    <span>Search Chat</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleClearChatLocal()}
                    className="w-full px-3.5 py-2.5 text-left text-sm font-medium text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] flex items-center gap-2.5"
                  >
                    <Eraser className="w-4 h-4 text-[#64748B] dark:text-[#AAAAAA]" strokeWidth={1.75} />
                    <span>Clear Chat</span>
                  </button>

                  {chat.type === 'personal' && (
                    <>
                      <div className="my-1 border-t border-[#E5E7EB] dark:border-[#27272A]" />
                      <button
                        type="button"
                        onClick={() => void handleToggleBlock()}
                        className="w-full px-3.5 py-2.5 text-left text-sm font-medium text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] flex items-center gap-2.5"
                      >
                        <Ban className="w-4 h-4 text-[#F59E0B]" strokeWidth={1.75} />
                        <span>{isBlocked ? 'Unblock' : 'Block'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRemoveContact()}
                        className="w-full px-3.5 py-2.5 text-left text-sm font-medium text-[#EF4444] hover:bg-red-500/10 flex items-center gap-2.5"
                      >
                        <Trash2 className="w-4 h-4" strokeWidth={1.75} />
                        <span>Delete Chat</span>
                      </button>
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        </header>
      )}

      {/* Collapsible Inline Local Search Bar (0 Firebase reads) */}
      {searchOpen && (
        <div className="px-3 md:px-5 py-2 bg-[#F8F9FA] dark:bg-[#141416] border-b border-[#E5E7EB] dark:border-[#27272A] flex items-center gap-2 shrink-0 animate-fade-in">
          <Search className="w-4 h-4 text-[#64748B] dark:text-[#9CA3AF] shrink-0" strokeWidth={1.75} />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search messages in this chat..."
            className="flex-1 bg-transparent text-sm text-[#0F172A] dark:text-[#F1F1F1] placeholder:text-[#94A3B8] focus:outline-none"
          />
          {searchQuery.trim() && (
            <span className="text-[11px] font-semibold tabular-nums text-[#64748B] dark:text-[#9CA3AF] shrink-0">
              {visibleMessages.length} found
            </span>
          )}
          <button
            type="button"
            onClick={() => {
              setSearchQuery('');
              setSearchOpen(false);
            }}
            aria-label="Close search"
            className="w-7 h-7 rounded-full flex items-center justify-center text-[#64748B] hover:bg-black/5 dark:hover:bg-white/10 shrink-0"
          >
            <X className="w-4 h-4" strokeWidth={1.75} />
          </button>
        </div>
      )}

      {/* Admin Pinned Notice Bar (Group Chats Only) */}
      {chat.type === 'group' && pinnedMessage && (
        <div className="px-3 md:px-5 py-2 bg-[#EFF6FF] dark:bg-[#171C28] border-b border-[#DBEAFE] dark:border-[#263147] flex items-center gap-2 shrink-0">
          <Pin className="w-3.5 h-3.5 text-[#2563EB] dark:text-[#60A5FA] shrink-0" strokeWidth={2} />
          <p className="text-xs font-medium text-[#1E3A8A] dark:text-[#DBEAFE] truncate flex-1 font-hindi">
            {pinnedMessage.text}
          </p>
        </div>
      )}

      {/* Scrollable Chat Messages Area */}
      <div className="flex-1 min-h-0 relative flex flex-col overflow-hidden">
        <div
          ref={scrollAreaRef}
          onScroll={handleScrollAreaScroll}
          className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden overscroll-y-contain touch-pan-y chat-canvas px-3.5 md:px-5 pt-3 pb-3 flex flex-col"
        >
          {visibleMessages.length === 0 ? (
            <div className="my-auto py-12 text-center text-xs text-[#64748B] dark:text-[#AAAAAA]">
              {searchQuery.trim()
                ? 'No matching messages found.'
                : 'No messages yet. Start the conversation below.'}
            </div>
          ) : (
            <div className="mt-auto space-y-2.5">
              {visibleMessages.map((msg, idx) => {
                const prevMsg = idx > 0 ? visibleMessages[idx - 1] : null;
                const showDateDivider =
                  !prevMsg || getDateKey(prevMsg.created_at) !== getDateKey(msg.created_at);

                return (
                  <React.Fragment key={msg.id}>
                    {showDateDivider && (
                      <div className="flex justify-center py-1.5">
                        <span className="px-3 py-0.5 rounded-full text-[11px] font-medium tabular-nums bg-[#F1F5F9] dark:bg-[#1C1C21] text-[#64748B] dark:text-[#9CA3AF] border border-[#E2E8F0] dark:border-[#27272A]">
                          {getDateDividerLabel(msg.created_at)}
                        </span>
                      </div>
                    )}

                    <ChatMessageBubble
                      msg={msg}
                      chatType={chat.type}
                      viewerRole="student"
                      viewerUid={student.uid}
                      viewerName={student.full_name}
                      viewerAvatar={studentAvatar}
                      searchQuery={searchOpen ? searchQuery : undefined}
                      isHighlighted={actionMenu?.msg.id === msg.id}
                      selectionMode={isSelectionMode}
                      isSelected={selectedIds.has(msg.id)}
                      canSwipeReply={!isBlocked && !isGroupReadOnly}
                      onOpenImage={setLightboxImage}
                      onOpenActions={handleOpenMessageActions}
                      onEnterSelectionMode={handleEnterSelectionMode}
                      onToggleSelect={handleToggleSelect}
                      onSwipeReply={handleActionReply}
                    />
                  </React.Fragment>
                );
              })}
              <div ref={bottomRef} className="h-px shrink-0" />
            </div>
          )}
        </div>

        {/* Floating Circular ↓ Jump-to-Bottom Button with Live New-Message Count Badge */}
        {(showJumpDown || unreadBelowCount > 0) && (
          <button
            type="button"
            onClick={() => scrollToBottom('smooth')}
            aria-label="Jump to latest message"
            className="absolute bottom-3 right-3.5 z-10 w-9 h-9 rounded-full bg-[#FFFFFF] dark:bg-[#23262F] border border-[#E5E7EB] dark:border-[#323642] shadow-md flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#2C303B] active:scale-[0.94] transition"
          >
            <ArrowDown className="w-4 h-4" strokeWidth={2} />
            {unreadBelowCount > 0 && (
              <span className="absolute -top-2 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-blue-500 text-white text-[10px] font-bold tabular-nums flex items-center justify-center shadow-sm ring-2 ring-[#FFFFFF] dark:ring-[#0B0D12]">
                {unreadBelowCount > 9 ? '9+' : unreadBelowCount}
              </span>
            )}
          </button>
        )}
      </div>

      {/* Bottom Input Composer — 0px Gap Above Soft Keyboard */}
      <div
        className={`z-20 px-2.5 pt-2 md:px-4 border-t border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#141416] shrink-0 ${
          isKeyboardOpen ? 'pb-1.5' : 'pb-[max(8px,env(safe-area-inset-bottom))]'
        }`}
      >
        {isGroupFrozen ? (
          <div className="h-11 rounded-xl bg-[#F8F9FA] dark:bg-[#0F0F0F] border border-[#E5E7EB] dark:border-[#27272A] flex items-center justify-center gap-2 text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA]">
            <Lock className="w-3.5 h-3.5 text-amber-500" strokeWidth={2} />
            <span>Group is frozen by Admin</span>
          </div>
        ) : isMutedInGroup ? (
          <div className="h-11 rounded-xl bg-[#F8F9FA] dark:bg-[#0F0F0F] border border-[#E5E7EB] dark:border-[#27272A] flex items-center justify-center gap-2 text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA]">
            <Ban className="w-3.5 h-3.5 text-amber-500" strokeWidth={2} />
            <span>You cannot send messages in this group</span>
          </div>
        ) : (
          <>
            {limitError && (
              <p className="text-xs font-medium text-[#EF4444] px-2 pb-1.5">{limitError}</p>
            )}

            {isBlocked && (
              <p className="text-xs font-medium text-[#64748B] dark:text-[#AAAAAA] text-center py-2">
                You blocked this user. Tap the menu above to unblock.
              </p>
            )}

            {replyingTo && (
              <div className="mb-2 px-3 py-1.5 rounded-xl bg-[#F8F9FA] dark:bg-[#1C1E26] border-l-[3px] border-[#2563EB] dark:border-[#60A5FA] flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold text-[#2563EB] dark:text-[#60A5FA] truncate">
                    Replying to {replyingTo.sender_name}
                  </p>
                  <p className="text-xs text-[#64748B] dark:text-[#9CA3AF] truncate">
                    {replyingTo.text || (replyingTo.has_image ? 'Photo' : 'Message')}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setReplyingTo(null)}
                  aria-label="Cancel reply"
                  className="w-6 h-6 rounded-full flex items-center justify-center text-[#64748B] hover:bg-black/5 dark:hover:bg-white/10 shrink-0"
                >
                  <X className="w-3.5 h-3.5" strokeWidth={2} />
                </button>
              </div>
            )}

            {editingMsg && (
              <div className="mb-2 px-3 py-1.5 rounded-xl bg-[#EFF6FF] dark:bg-[#1A2233] border-l-[3px] border-[#2563EB] flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold text-[#2563EB] dark:text-[#60A5FA]">
                    Editing message
                  </p>
                  <p className="text-xs text-[#64748B] dark:text-[#9CA3AF] truncate">
                    {editingMsg.text}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setEditingMsg(null);
                    setText('');
                    if (textareaRef.current) textareaRef.current.style.height = '38px';
                  }}
                  aria-label="Cancel edit"
                  className="w-6 h-6 rounded-full flex items-center justify-center text-[#64748B] hover:bg-black/5 dark:hover:bg-white/10 shrink-0"
                >
                  <X className="w-3.5 h-3.5" strokeWidth={2} />
                </button>
              </div>
            )}

            {pendingUpload && !editingMsg && (
              <div className="mb-2 px-1 flex items-center">
                <div className="relative inline-block max-h-20 rounded-xl shadow-md overflow-hidden">
                  <img
                    src={pendingUpload.previewUrl}
                    alt="Upload preview"
                    className="max-h-20 w-auto max-w-[140px] object-cover block"
                  />
                  {!pendingUpload.done && (
                    <div className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded-full bg-black/70 backdrop-blur-sm text-white text-[10px] font-semibold tabular-nums">
                      {pendingUpload.progress}%
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={handleRemovePendingImage}
                    aria-label="Remove image"
                    className="absolute top-1 right-1 w-5 h-5 rounded-full bg-black/75 hover:bg-black text-white flex items-center justify-center"
                  >
                    <X className="w-3 h-3" strokeWidth={2.2} />
                  </button>
                </div>
              </div>
            )}

            <div className="rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#0F0F0F] px-2 py-1.5 flex items-end gap-1.5">
              {!editingMsg && (
                <button
                  type="button"
                  disabled={isBlocked}
                  onClick={(e) => {
                    e.stopPropagation();
                    markFilePickerOpen(20_000);
                    imageInputRef.current?.click();
                  }}
                  aria-label="Attach image"
                  className="w-[38px] h-[38px] rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-gray-200/70 dark:hover:bg-[#242424] active:scale-[0.95] transition-all shrink-0 disabled:opacity-40"
                >
                  <Plus className="w-5 h-5" strokeWidth={2} />
                </button>
              )}

              <textarea
                ref={textareaRef}
                rows={1}
                disabled={isBlocked}
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                  if (limitError) setLimitError(null);
                  adjustTextareaHeight();
                }}
                onKeyDown={handleKeyDown}
                placeholder={editingMsg ? 'Edit message...' : 'Message'}
                className="flex-1 min-h-[38px] max-h-[100px] py-2 px-1.5 bg-transparent text-[15px] text-[#0F172A] dark:text-[#F1F1F1] placeholder:text-[#94A3B8] focus:outline-none resize-none overflow-y-auto leading-snug"
              />

              <button
                type="button"
                disabled={!canSend}
                onClick={() => void handleSend()}
                aria-label={editingMsg ? 'Save edit' : 'Send message'}
                className="w-[38px] h-[38px] rounded-full bg-[#2563EB] hover:bg-blue-700 disabled:opacity-40 text-white flex items-center justify-center active:scale-[0.94] transition-all shrink-0"
              >
                {editingMsg ? (
                  <Check className="w-[18px] h-[18px]" strokeWidth={2.2} />
                ) : (
                  <Send className="w-[17px] h-[17px] translate-x-[0.5px]" strokeWidth={2} />
                )}
              </button>
            </div>
          </>
        )}
      </div>

      {/* Unified Sleek Vertical Top-to-Bottom Pop-up Menu (Matches Admin, NEVER Clips!) */}
      {actionMenu && (
        <div
          className="fixed inset-0 z-50"
          onClick={() => setActionMenu(null)}
          onContextMenu={(e) => {
            e.preventDefault();
            setActionMenu(null);
          }}
        >
          <div
            style={{ left: `${actionMenu.x}px`, top: `${actionMenu.y}px` }}
            onClick={(e) => e.stopPropagation()}
            className="fixed z-50 w-48 rounded-2xl bg-[#FFFFFF]/96 dark:bg-[#14171F]/98 backdrop-blur-xl border border-[#E5E7EB] dark:border-white/15 shadow-2xl py-1.5 animate-scale-in"
          >
            {!isBlocked && !isGroupReadOnly && (
              <button
                type="button"
                onClick={() => handleActionReply(actionMenu.msg)}
                className="w-full px-3.5 py-2.5 text-left text-[13px] font-semibold text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-white/10 flex items-center gap-2.5"
              >
                <Reply className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA]" strokeWidth={1.85} />
                <span>Reply</span>
              </button>
            )}

            {actionMenu.msg.text.trim() && (
              <button
                type="button"
                onClick={() => void handleActionCopy(actionMenu.msg)}
                className="w-full px-3.5 py-2.5 text-left text-[13px] font-semibold text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-white/10 flex items-center gap-2.5"
              >
                <Copy className="w-4 h-4 text-[#64748B] dark:text-[#9CA3AF]" strokeWidth={1.85} />
                <span>Copy</span>
              </button>
            )}

            {actionMenu.canEdit && !isBlocked && !isGroupReadOnly && (
              <button
                type="button"
                onClick={() => handleActionEdit(actionMenu.msg)}
                className="w-full px-3.5 py-2.5 text-left text-[13px] font-semibold text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-white/10 flex items-center gap-2.5"
              >
                <Pencil className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA]" strokeWidth={1.85} />
                <span>Edit</span>
              </button>
            )}

            <div className="my-1 border-t border-[#E5E7EB] dark:border-white/10" />

            <button
              type="button"
              onClick={() => void handleActionDeleteForMe(actionMenu.msg)}
              className="w-full px-3.5 py-2.5 text-left text-[13px] font-semibold text-[#EF4444] hover:bg-red-500/10 flex items-center gap-2.5"
            >
              <Trash2 className="w-4 h-4" strokeWidth={1.85} />
              <span>Delete</span>
            </button>
          </div>
        </div>
      )}

      {/* Full-Screen Media Lightbox */}
      {lightboxImage && (
        <ChatMediaLightbox image={lightboxImage} onClose={() => setLightboxImage(null)} />
      )}

      {/* Subtle Toast */}
      {toast && (
        <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-xl bg-[#0F172A] dark:bg-[#F1F1F1] text-white dark:text-[#0F0F0F] text-xs font-semibold shadow-lg animate-fade-in whitespace-nowrap">
          {toast}
        </div>
      )}
    </div>
  );
};
