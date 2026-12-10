import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  Ban,
  Check,
  Copy,
  Eraser,
  ImagePlus,
  Loader2,
  Lock,
  MoreVertical,
  Pencil,
  Pin,
  Plus,
  Reply,
  Search,
  Send,
  Snowflake,
  Trash2,
  Unlock,
  UserMinus,
  Users,
  X,
} from 'lucide-react';
import type {
  AdminUserSession,
  ChatGroup,
  ChatMessage,
  ChatReplyPreview,
  ClassDoc,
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
import { ResilientAvatar } from '../../components/UserAvatarWithBadges';
import { AdminGroupStudentPickerModal } from './AdminGroupStudentPickerModal';
import { markFilePickerOpen, useNativeBackHandler } from '../../lib/nativeBackHandler';
import {
  enqueueOfflineChatMessage,
  flushChatOutbox,
  generateClientMsgId,
  getPendingOutboxMessagesForChat,
  OUTBOX_FLUSHED_EVENT,
} from '../../lib/offlineOutbox';
import { OfflineActionError, runWithOfflineRetryTimeout } from '../../lib/offlineAction';

interface AdminGroupChatRoomProps {
  session: AdminUserSession;
  group: ChatGroup;
  students: StudentProfile[];
  classes: ClassDoc[];
  isDesktopSplit?: boolean;
  onBack: () => void;
  onGroupsChanged: () => void;
  onGroupDeleted: (groupId: string) => void;
}

interface PendingUpload {
  localBlobKey: string;
  previewUrl: string;
  blob: Blob;
  progress: number;
  done: boolean;
  secureUrl?: string;
  publicId?: string;
  promise: Promise<{ secure_url: string; public_id: string }>;
}

interface AdminActionMenu {
  msg: ChatMessage;
  isStudentMsg: boolean;
  canEdit: boolean;
  x: number;
  y: number;
}

export const AdminGroupChatRoom: React.FC<AdminGroupChatRoomProps> = ({
  session,
  group,
  students,
  classes,
  isDesktopSplit = false,
  onBack,
  onGroupsChanged,
  onGroupDeleted,
}) => {
  const { viewportHeight, isKeyboardOpen, isMobileLocked, containerStyle } =
    useVisualViewportHeight(isDesktopSplit);

  const [liveGroup, setLiveGroup] = useState<ChatGroup>(group);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [optimisticMessages, setOptimisticMessages] = useState<ChatMessage[]>([]);
  const [clearedBefore, setClearedBefore] = useState<number>(0);
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(() => new Set());
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());

  const [text, setText] = useState('');
  const [pendingUpload, setPendingUpload] = useState<PendingUpload | null>(null);
  const [replyingTo, setReplyingTo] = useState<ChatReplyPreview | null>(null);
  const [editingMsg, setEditingMsg] = useState<ChatMessage | null>(null);

  const [lightboxImage, setLightboxImage] = useState<LightboxImageInfo | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [showJumpDown, setShowJumpDown] = useState(false);
  const [unreadBelowCount, setUnreadBelowCount] = useState(0);
  const [toast, setToast] = useState<string | null>(null);

  // Modals for header menu options
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editName, setEditName] = useState(group.name);
  const [editAvatarPreview, setEditAvatarPreview] = useState(group.avatar_url);
  const [editAvatarFile, setEditAvatarFile] = useState<File | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const editLogoInputRef = useRef<HTMLInputElement>(null);

  const [membersPickerOpen, setMembersPickerOpen] = useState(false);

  const [freezeModalOpen, setFreezeModalOpen] = useState(false);
  const [customFreezeDate, setCustomFreezeDate] = useState('');
  const [freezeBusy, setFreezeBusy] = useState(false);

  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deletingGroup, setDeletingGroup] = useState(false);

  // Floating Message Action / Moderation Menu
  const [msgMenu, setMsgMenu] = useState<AdminActionMenu | null>(null);

  const imageInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const prevMsgCountRef = useRef<number>(0);

  const adminAvatar = useMemo(
    () => getConsistentAvatarUrl(undefined, session.displayName || 'Admin', '#2563EB'),
    [session.displayName]
  );

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 2400);
    return () => window.clearTimeout(t);
  }, [toast]);

  const adminHideScopeUid = `admin_${session.uid}`;
  const isSelectionMode = selectedIds.size > 0;
  const clearSelection = useCallback(() => setSelectedIds(new Set()), []);
  useNativeBackHandler(isSelectionMode, clearSelection, `admin_chat_select_${group.id}`);

  // Close action menu or selection on Escape
  useEffect(() => {
    if (!msgMenu && !isSelectionMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (msgMenu) setMsgMenu(null);
        else if (isSelectionMode) clearSelection();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [msgMenu, isSelectionMode, clearSelection]);

  // Reset local state when switching groups
  useEffect(() => {
    setLiveGroup(group);
    setOptimisticMessages([]);
    setMenuOpen(false);
    setMsgMenu(null);
    setSelectedIds(new Set());
    setSearchOpen(false);
    setSearchQuery('');
    setReplyingTo(null);
    setEditingMsg(null);
    setUnreadBelowCount(0);
    setShowJumpDown(false);
    prevMsgCountRef.current = 0;
    void Promise.all([
      offlineDb.getAdminClearedBefore(group.id),
      offlineDb.getHiddenMessageIds(adminHideScopeUid, group.id),
      getPendingOutboxMessagesForChat(group.id),
    ]).then(([ts, hiddenMap, pendingQueued]) => {
      setClearedBefore(ts);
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
  }, [group.id, adminHideScopeUid]);

  // Remove flushed offline-outbox bubbles smoothly once confirmed in RTDB
  useEffect(() => {
    const onFlushed = (evt: Event) => {
      const detail = (evt as CustomEvent<{ clientMsgId?: string; groupId?: string }>).detail;
      if (!detail || detail.groupId !== group.id || !detail.clientMsgId) return;
      setOptimisticMessages((prev) => prev.filter((m) => m.id !== detail.clientMsgId));
      onGroupsChanged();
    };
    window.addEventListener(OUTBOX_FLUSHED_EVENT, onFlushed);
    return () => window.removeEventListener(OUTBOX_FLUSHED_EVENT, onFlushed);
  }, [group.id, onGroupsChanged]);

  // 100-CONNECTION RTDB SAFETY: Attach ONLY inside active Admin Group Room & ALWAYS detach on unmount/switch
  useEffect(() => {
    const unsubMsgs = dataService.subscribeChatMessages(
      group.id,
      session.uid,
      'group',
      (fresh) => {
        setMessages(fresh);
      }
    );
    const unsubMeta = dataService.subscribeGroupMeta(group.id, (updated) => {
      if (updated) {
        setLiveGroup(updated);
      }
    });

    return () => {
      unsubMsgs();
      unsubMeta();
    };
  }, [group.id, session.uid]);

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

  // STRICT WHATSAPP EDIT RULE: Allow Edit ONLY on Admin's own MOST RECENTLY SENT text message
  const latestOwnAdminTextMsgId = useMemo(() => {
    for (let i = visibleMessages.length - 1; i >= 0; i--) {
      const m = visibleMessages[i];
      if (m.pending) continue;
      if (resolveMessageRole(m) === 'admin' && m.sender_id === session.uid && m.text && m.text.trim().length > 0) {
        return m.id;
      }
    }
    return null;
  }, [visibleMessages, session.uid]);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    setUnreadBelowCount(0);
    bottomRef.current?.scrollIntoView({ behavior, block: 'end' });
  }, []);

  // Keep latest messages pinned above keyboard when soft keyboard opens or viewport resizes
  useEffect(() => {
    if (!isMobileLocked || !isKeyboardOpen) return;
    const raf = window.requestAnimationFrame(() => {
      const el = scrollAreaRef.current;
      if (el) {
        el.scrollTop = el.scrollHeight;
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [isKeyboardOpen, viewportHeight, isMobileLocked]);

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
        latestAdded.sender_id === session.uid &&
        resolveMessageRole(latestAdded) === 'admin';
      if (latestIsOwn) {
        scrollToBottom('smooth');
      } else {
        setUnreadBelowCount((c) => c + (nextCount - prevCount));
      }
    }
  }, [visibleMessages, session.uid, scrollToBottom]);

  const handleScrollAreaScroll = () => {
    const el = scrollAreaRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowJumpDown(distFromBottom > 180);
    if (distFromBottom < 100 && unreadBelowCount > 0) {
      setUnreadBelowCount(0);
    }
  };

  const isFrozen = Boolean(liveGroup.frozen_until && liveGroup.frozen_until > Date.now());

  // Compute current active member UIDs and silently keep RTDB member_count 100% synced
  const currentMemberIds = useMemo(() => {
    const activeSet = new Set<string>();
    const excluded = liveGroup.excluded_members || {};
    for (const s of students) {
      if (s.status === 'exited') continue;
      if (excluded[s.uid] === true) continue;
      if (liveGroup.scope === 'all') {
        activeSet.add(s.uid);
      } else if (liveGroup.class_id && s.class_id === liveGroup.class_id) {
        activeSet.add(s.uid);
      } else if (Array.isArray(liveGroup.member_ids) && liveGroup.member_ids.includes(s.uid)) {
        activeSet.add(s.uid);
      }
    }
    return Array.from(activeSet);
  }, [liveGroup, students]);

  useEffect(() => {
    if (students.length === 0) return;
    if (liveGroup.member_count !== currentMemberIds.length) {
      void dataService.syncChatGroupMemberCount(liveGroup.id, currentMemberIds.length);
    }
  }, [liveGroup.id, liveGroup.member_count, currentMemberIds.length, students.length]);

  const adjustTextareaHeight = () => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(100, Math.max(38, el.scrollHeight));
    el.style.height = `${nextHeight}px`;
  };

  // --- Image Pick & Optimistic Send ---
  const handlePickImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (editingMsg) setEditingMsg(null);

    try {
      const compressed = await compressImageFile(file, 1280, 0.78);
      const localBlobKey = `img_${group.id}_${Date.now()}`;
      await offlineDb.saveChatImageBlob(localBlobKey, group.id, compressed.blob);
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
      }).then((res) => {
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
        // FIX 4: Clear stuck 99% badge immediately on optimistic bubbles already in chat!
        setOptimisticMessages((prev) =>
          prev.map((m) =>
            m.local_blob_key === localBlobKey ? { ...m, upload_progress: 100 } : m
          )
        );
        return res;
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
      setToast('Failed to process image');
    }
  };

  const handleRemovePendingImage = () => {
    if (pendingUpload) {
      URL.revokeObjectURL(pendingUpload.previewUrl);
      setPendingUpload(null);
    }
  };

  const canSend = editingMsg
    ? text.trim().length > 0
    : text.trim().length > 0 || pendingUpload !== null;

  const handleSend = async () => {
    if (!canSend) return;
    const trimmed = text.trim();

    if (editingMsg) {
      const targetMsg = editingMsg;
      const targetId = editingMsg.id;
      setEditingMsg(null);
      setText('');
      if (textareaRef.current) textareaRef.current.style.height = '38px';

      try {
        await runWithOfflineRetryTimeout(
          () => dataService.editChatMessageText(group.id, targetId, trimmed),
          { timeoutMs: 2500 }
        );
        setMessages((prev) =>
          prev.map((m) =>
            m.id === targetId ? { ...m, text: trimmed, edited_at: Date.now() } : m
          )
        );
        onGroupsChanged();
        setToast('Message edited');
      } catch (err) {
        if (err instanceof OfflineActionError) {
          setEditingMsg(targetMsg);
          setText(trimmed);
          return;
        }
        setToast('Failed to edit message');
      }
      return;
    }

    const activeUpload = pendingUpload;
    const activeReply = replyingTo;
    const isOfflineNow = typeof navigator !== 'undefined' && !navigator.onLine;

    if (isOfflineNow && activeUpload) {
      setToast('Connect to internet to send photos');
      return;
    }

    const clientMsgId = generateClientMsgId();
    const createdAt = Date.now();

    setText('');
    setPendingUpload(null);
    setReplyingTo(null);
    if (textareaRef.current) textareaRef.current.style.height = '38px';

    if (isOfflineNow && !activeUpload) {
      const payload: Omit<ChatMessage, 'id'> = {
        chat_id: group.id,
        sender_id: session.uid,
        sender_name: session.displayName,
        sender_avatar: adminAvatar,
        sender_role: 'admin',
        sender_is_admin: true,
        text: trimmed,
        ...(activeReply ? { reply_to: activeReply } : {}),
        created_at: createdAt,
        is_seen: true,
      };
      const { optimisticMessage } = await enqueueOfflineChatMessage({
        clientMsgId,
        groupId: group.id,
        chatType: 'admin_group',
        messagePayload: payload,
        previewText: trimmed,
      });
      setOptimisticMessages((prev) => [...prev, optimisticMessage]);
      window.setTimeout(() => scrollToBottom('smooth'), 40);
      return;
    }

    const optimisticMsg: ChatMessage = {
      id: clientMsgId,
      chat_id: group.id,
      sender_id: session.uid,
      sender_name: session.displayName,
      sender_avatar: adminAvatar,
      sender_role: 'admin',
      sender_is_admin: true,
      text: trimmed,
      image_url: activeUpload ? activeUpload.previewUrl : undefined,
      local_blob_key: activeUpload?.localBlobKey,
      upload_progress: activeUpload ? (activeUpload.done ? 100 : activeUpload.progress) : undefined,
      ...(activeReply ? { reply_to: activeReply } : {}),
      created_at: createdAt,
      is_seen: true,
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
        await offlineDb.saveChatImageBlob(publicId, group.id, activeUpload.blob);
      }

      await dataService.sendAdminGroupMessage({
        groupId: group.id,
        senderUid: session.uid,
        senderName: session.displayName,
        senderAvatar: adminAvatar,
        text: trimmed,
        imageUrl: secureUrl,
        imagePublicId: publicId,
        localBlobKey: activeUpload?.localBlobKey,
        replyTo: activeReply || undefined,
        clientMsgId,
        createdAt,
      });

      setOptimisticMessages((prev) => prev.filter((m) => m.id !== clientMsgId));
      onGroupsChanged();
    } catch {
      if (!activeUpload) {
        const payload: Omit<ChatMessage, 'id'> = {
          chat_id: group.id,
          sender_id: session.uid,
          sender_name: session.displayName,
          sender_avatar: adminAvatar,
          sender_role: 'admin',
          sender_is_admin: true,
          text: trimmed,
          ...(activeReply ? { reply_to: activeReply } : {}),
          created_at: createdAt,
          is_seen: true,
        };
        await enqueueOfflineChatMessage({
          clientMsgId,
          groupId: group.id,
          chatType: 'admin_group',
          messagePayload: payload,
          previewText: trimmed,
        });
        setOptimisticMessages((prev) =>
          prev.map((m) => (m.id === clientMsgId ? { ...m, pending: true, pending_offline: true } : m))
        );
        return;
      }
      setOptimisticMessages((prev) => prev.filter((m) => m.id !== clientMsgId));
      setToast('Failed to send message');
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const isDesktop = typeof window !== 'undefined' && window.innerWidth >= 768;
    if (isDesktop && e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  // --- Header 3-Dot Menu Actions ---
  const openEditModal = () => {
    setMenuOpen(false);
    setEditName(liveGroup.name);
    setEditAvatarPreview(liveGroup.avatar_url);
    setEditAvatarFile(null);
    setEditModalOpen(true);
  };

  const handlePickEditLogo = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (editAvatarPreview && editAvatarPreview.startsWith('blob:')) {
      URL.revokeObjectURL(editAvatarPreview);
    }
    setEditAvatarFile(file);
    setEditAvatarPreview(URL.createObjectURL(file));
  };

  useEffect(() => {
    return () => {
      if (editAvatarPreview && editAvatarPreview.startsWith('blob:')) {
        URL.revokeObjectURL(editAvatarPreview);
      }
    };
  }, [editAvatarPreview]);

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

  const handleSaveEditGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (editSaving || !editName.trim()) return;
    setEditSaving(true);
    try {
      await runWithOfflineRetryTimeout(async () => {
        let avatarUrl = liveGroup.avatar_url;
        if (editAvatarFile) {
          const compressed = await compressImageFile(editAvatarFile, 512, 0.78);
          const uploaded = await uploadImageToCloudinary(compressed.blob, () => {});
          avatarUrl = uploaded.secure_url;
        }
        await dataService.updateChatGroupMeta(group.id, {
          name: editName.trim(),
          avatar_url: avatarUrl,
        });
        setLiveGroup((prev) => ({ ...prev, name: editName.trim(), avatar_url: avatarUrl }));
      }, { timeoutMs: editAvatarFile ? 8000 : 2500 });
      setEditModalOpen(false);
      onGroupsChanged();
      setToast('Group updated');
    } catch (err) {
      if (!(err instanceof OfflineActionError)) {
        setToast('Failed to update group');
      }
    } finally {
      setEditSaving(false);
    }
  };

  const handleConfirmMembers = async (nextSelectedIds: string[]) => {
    const selectedSet = new Set(nextSelectedIds);
    const nextExcluded: Record<string, boolean> = { ...(liveGroup.excluded_members || {}) };

    for (const s of students) {
      if (s.status === 'exited') continue;
      const isAutoEligible =
        liveGroup.scope === 'all' || (liveGroup.class_id && s.class_id === liveGroup.class_id);
      if (isAutoEligible) {
        if (!selectedSet.has(s.uid)) {
          nextExcluded[s.uid] = true;
        } else {
          delete nextExcluded[s.uid];
        }
      } else if (selectedSet.has(s.uid)) {
        delete nextExcluded[s.uid];
      }
    }

    await dataService.updateChatGroupMembers(group.id, {
      member_ids: nextSelectedIds,
      excluded_members: nextExcluded,
      member_count: nextSelectedIds.length,
    });

    setLiveGroup((prev) => ({
      ...prev,
      member_ids: nextSelectedIds,
      excluded_members: nextExcluded,
      member_count: nextSelectedIds.length,
    }));
    setMembersPickerOpen(false);
    onGroupsChanged();
    setToast('Members updated');
  };

  const handleToggleBlockMember = async (student: StudentProfile, nextBlocked: boolean) => {
    await dataService.toggleBlockGroupMember(group.id, student.uid, nextBlocked);
    setLiveGroup((prev) => {
      const nextMap = { ...(prev.blocked_members || {}) };
      if (nextBlocked) nextMap[student.uid] = true;
      else delete nextMap[student.uid];
      return { ...prev, blocked_members: nextMap };
    });
    setToast(
      nextBlocked ? `${student.full_name} muted in group` : `${student.full_name} unmuted`
    );
  };

  const handleFreezeForDays = async (days: number) => {
    if (freezeBusy) return;
    setFreezeBusy(true);
    try {
      const until = Date.now() + days * 24 * 60 * 60 * 1000;
      await dataService.setGroupFreeze(group.id, until);
      setLiveGroup((prev) => ({ ...prev, frozen_until: until }));
      setFreezeModalOpen(false);
      onGroupsChanged();
      setToast(`Group frozen for ${days} day${days > 1 ? 's' : ''}`);
    } finally {
      setFreezeBusy(false);
    }
  };

  const handleFreezeCustomDate = async () => {
    if (freezeBusy || !customFreezeDate) return;
    const targetDate = new Date(`${customFreezeDate}T23:59:59`).getTime();
    if (Number.isNaN(targetDate) || targetDate <= Date.now()) {
      setToast('Pick a future date');
      return;
    }
    setFreezeBusy(true);
    try {
      await dataService.setGroupFreeze(group.id, targetDate);
      setLiveGroup((prev) => ({ ...prev, frozen_until: targetDate }));
      setFreezeModalOpen(false);
      onGroupsChanged();
      setToast('Group frozen');
    } finally {
      setFreezeBusy(false);
    }
  };

  const handleUnfreezeGroup = async () => {
    setMenuOpen(false);
    await dataService.setGroupFreeze(group.id, null);
    setLiveGroup((prev) => ({ ...prev, frozen_until: null }));
    onGroupsChanged();
    setToast('Group unfrozen');
  };

  const handleOpenSearch = () => {
    setMenuOpen(false);
    setSearchOpen(true);
    window.setTimeout(() => searchInputRef.current?.focus(), 60);
  };

  const handleClearChatAdminOnly = async () => {
    setMenuOpen(false);
    const now = Date.now();
    await offlineDb.setAdminClearedBefore(group.id, now);
    setClearedBefore(now);
    setToast('Admin chat view cleared');
  };

  const handleConfirmDeleteGroup = async () => {
    if (deletingGroup) return;
    setDeletingGroup(true);
    try {
      await dataService.deleteChatGroup(group.id);
      setDeleteConfirmOpen(false);
      onGroupDeleted(group.id);
    } finally {
      setDeletingGroup(false);
    }
  };

  // --- WhatsApp Multi-Select Handlers ---
  const handleEnterSelectionMode = useCallback((msg: ChatMessage) => {
    setMsgMenu(null);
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
    await offlineDb.hideMessagesForUser(adminHideScopeUid, group.id, ids);
    setHiddenIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) next.add(id);
      return next;
    });
    setToast(`Deleted ${ids.length} message${ids.length > 1 ? 's' : ''} for you`);
  };

  // --- Floating Vertical 1-Tap Message Action Menu (Viewport Clamped) ---
  const handleOpenMessageActions = useCallback(
    (msg: ChatMessage, anchorRect: DOMRect, clickPoint?: { x: number; y: number }) => {
      const msgRole = resolveMessageRole(msg);
      const isStudentMsg = msgRole === 'student';
      const canEdit = msg.id === latestOwnAdminTextMsgId;

      const vw = typeof window !== 'undefined' ? window.innerWidth : 390;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 844;
      const w = 208;
      const h = isStudentMsg ? 270 : 220;

      const targetX = clickPoint ? clickPoint.x : anchorRect.left + anchorRect.width / 2;
      const x = Math.max(12, Math.min(vw - w - 12, targetX - w / 2));

      let y = anchorRect.top - h - 8;
      if (y < 64) {
        y = Math.min(vh - h - 16, Math.max(64, anchorRect.bottom + 8));
      }

      setMsgMenu({ msg, isStudentMsg, canEdit, x, y });
    },
    [latestOwnAdminTextMsgId]
  );

  const handleActionReply = useCallback((msg: ChatMessage) => {
    setMsgMenu(null);
    setEditingMsg(null);
    const snippet = msg.text.trim() ? msg.text.trim().slice(0, 90) : msg.image_url ? 'Photo' : '';
    setReplyingTo({
      id: msg.id,
      sender_name: msg.sender_name,
      text: snippet,
      has_image: Boolean(msg.image_url),
    });
    textareaRef.current?.focus();
  }, []);

  const handleActionCopy = async (msg: ChatMessage) => {
    setMsgMenu(null);
    if (!msg.text.trim()) return;
    try {
      await navigator.clipboard.writeText(msg.text);
      setToast('Copied to clipboard');
    } catch {
      setToast('Unable to copy');
    }
  };

  const handleActionEdit = (msg: ChatMessage) => {
    setMsgMenu(null);
    if (!msg.text.trim()) return;
    setReplyingTo(null);
    handleRemovePendingImage();
    setEditingMsg(msg);
    setText(msg.text);
    window.setTimeout(() => {
      adjustTextareaHeight();
      textareaRef.current?.focus();
    }, 30);
  };

  const handleTogglePinMessage = async (msg: ChatMessage) => {
    setMsgMenu(null);
    const isAlreadyPinned = liveGroup.pinnedMessage?.id === msg.id;
    const nextPinned = isAlreadyPinned
      ? null
      : {
          id: msg.id,
          text: msg.text.trim() || (msg.image_url ? 'Photo notice' : 'Pinned notice'),
          sender_name: msg.sender_name,
          pinned_at: Date.now(),
        };
    await dataService.setGroupPinnedMessage(group.id, nextPinned);
    setLiveGroup((prev) => ({ ...prev, pinnedMessage: nextPinned }));
    setToast(isAlreadyPinned ? 'Notice unpinned' : 'Message pinned to top');
  };

  const handleUnpinNoticeBar = async () => {
    await dataService.setGroupPinnedMessage(group.id, null);
    setLiveGroup((prev) => ({ ...prev, pinnedMessage: null }));
    setToast('Notice unpinned');
  };

  // STRICT WHATSAPP DELETE RULE: Delete for Me ONLY (persisted locally on Admin's device)
  const handleDeleteMessageForMe = async (msg: ChatMessage) => {
    setMsgMenu(null);
    await offlineDb.hideMessageForUser(adminHideScopeUid, group.id, msg.id);
    setHiddenIds((prev) => {
      const next = new Set(prev);
      next.add(msg.id);
      return next;
    });
    setToast('Deleted for you');
  };

  const handleMuteSenderFromMsg = async (msg: ChatMessage) => {
    setMsgMenu(null);
    const alreadyMuted = Boolean(liveGroup.blocked_members?.[msg.sender_id]);
    await dataService.toggleBlockGroupMember(group.id, msg.sender_id, !alreadyMuted);
    setLiveGroup((prev) => {
      const next = { ...(prev.blocked_members || {}) };
      if (!alreadyMuted) next[msg.sender_id] = true;
      else delete next[msg.sender_id];
      return { ...prev, blocked_members: next };
    });
    setToast(
      !alreadyMuted
        ? `${msg.sender_name} muted in this group`
        : `${msg.sender_name} unmuted`
    );
  };

  const handleRemoveSenderFromMsg = async (msg: ChatMessage) => {
    setMsgMenu(null);
    await dataService.removeStudentFromGroup(group.id, msg.sender_id);
    setLiveGroup((prev) => ({
      ...prev,
      member_ids: (prev.member_ids || []).filter((id) => id !== msg.sender_id),
      excluded_members: { ...(prev.excluded_members || {}), [msg.sender_id]: true },
      member_count: Math.max(0, (prev.member_count || 1) - 1),
    }));
    onGroupsChanged();
    setToast(`${msg.sender_name} removed from group`);
  };

  const containerClasses = isDesktopSplit
    ? 'h-screen flex flex-col overflow-hidden bg-[#FFFFFF] dark:bg-[#0B0F17]'
    : isMobileLocked
      ? 'fixed inset-0 z-50 flex flex-col overflow-hidden bg-[#FFFFFF] dark:bg-[#0B0F17]'
      : 'fixed inset-0 z-50 h-[100dvh] flex flex-col overflow-hidden bg-[#FFFFFF] dark:bg-[#0B0F17]';

  return (
    <div className={containerClasses} style={containerStyle}>
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        onClick={(e) => e.stopPropagation()}
        onChange={handlePickImage}
        className="hidden"
      />
      <input
        ref={editLogoInputRef}
        type="file"
        accept="image/*"
        onClick={(e) => e.stopPropagation()}
        onChange={handlePickEditLogo}
        className="hidden"
      />

      {/* Sticky 56px Frosted Header (Transforms into WhatsApp Multi-Select Bar) */}
      {isSelectionMode ? (
        <header className="z-20 h-14 px-3 md:px-4 flex items-center justify-between bg-[#1D4ED8] dark:bg-[#172554] text-white border-b border-blue-400/20 shrink-0 animate-fade-in">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={clearSelection}
              aria-label="Cancel selection"
              className="w-10 h-10 -ml-1 rounded-full flex items-center justify-center hover:bg-white/15 active:scale-[0.95] transition shrink-0"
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
              className="w-10 h-10 rounded-full flex items-center justify-center hover:bg-white/15 active:scale-[0.95] transition"
            >
              <Copy className="w-[18px] h-[18px]" strokeWidth={2} />
            </button>
            <button
              type="button"
              onClick={() => void handleMultiDeleteForMe()}
              aria-label="Delete selected messages for me"
              className="w-10 h-10 rounded-full flex items-center justify-center hover:bg-red-500/25 text-white active:scale-[0.95] transition"
            >
              <Trash2 className="w-[18px] h-[18px]" strokeWidth={2} />
            </button>
          </div>
        </header>
      ) : (
      <header className="z-20 h-14 px-3 md:px-4 flex items-center justify-between bg-[#FFFFFF]/95 dark:bg-[#0F0F0F]/95 backdrop-blur-md border-b border-[#E5E7EB] dark:border-[#27272A] shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {!isDesktopSplit && (
            <button
              type="button"
              onClick={onBack}
              aria-label="Back to groups"
              className="w-10 h-10 -ml-1 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] active:scale-[0.95] transition shrink-0"
            >
              <ArrowLeft className="w-5 h-5" strokeWidth={1.75} />
            </button>
          )}
          <ResilientAvatar
            src={liveGroup.avatar_url}
            name={liveGroup.name}
            className="w-8 h-8"
            textClassName="text-[11px]"
          />
          <div className="min-w-0">
            <h1 className="text-[15px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1] truncate leading-tight">
              {liveGroup.name}
            </h1>
            {isFrozen ? (
              <p className="text-[10.5px] font-semibold text-amber-600 dark:text-amber-400 flex items-center gap-1 leading-tight">
                <Lock className="w-2.5 h-2.5" /> Frozen for students
              </p>
            ) : (
              <p className="text-[11px] font-medium tabular-nums text-[#64748B] dark:text-[#AAAAAA] leading-tight">
                {currentMemberIds.length} {currentMemberIds.length === 1 ? 'member' : 'members'}
              </p>
            )}
          </div>
        </div>

        {/* Right: 3-Dot Admin Group Controls Menu */}
        <div className="relative shrink-0">
          <button
            type="button"
            onClick={() => setMenuOpen((o) => !o)}
            aria-label="Group options"
            className="w-9 h-9 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424]"
          >
            <MoreVertical className="w-5 h-5" strokeWidth={1.75} />
          </button>

          {menuOpen && (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setMenuOpen(false)} />
              <div className="absolute right-0 mt-1.5 w-48 rounded-xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] shadow-xl py-1 z-40 animate-scale-in">
                <button
                  type="button"
                  onClick={openEditModal}
                  className="w-full px-3.5 py-2.5 text-left text-sm font-medium hover:bg-[#F8F9FA] dark:hover:bg-[#242424] flex items-center gap-2.5"
                >
                  <Pencil className="w-4 h-4 text-[#2563EB] dark:text-[#3B82F6]" strokeWidth={1.75} />
                  <span>Edit</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    setMembersPickerOpen(true);
                  }}
                  className="w-full px-3.5 py-2.5 text-left text-sm font-medium hover:bg-[#F8F9FA] dark:hover:bg-[#242424] flex items-center gap-2.5"
                >
                  <Users className="w-4 h-4 text-[#2563EB] dark:text-[#3B82F6]" strokeWidth={1.75} />
                  <span>All Members</span>
                </button>
                {isFrozen ? (
                  <button
                    type="button"
                    onClick={() => void handleUnfreezeGroup()}
                    className="w-full px-3.5 py-2.5 text-left text-sm font-medium text-[#10B981] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] flex items-center gap-2.5"
                  >
                    <Unlock className="w-4 h-4" strokeWidth={1.75} />
                    <span>Unfreeze Group</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      setCustomFreezeDate('');
                      setFreezeModalOpen(true);
                    }}
                    className="w-full px-3.5 py-2.5 text-left text-sm font-medium text-amber-600 dark:text-amber-400 hover:bg-[#F8F9FA] dark:hover:bg-[#242424] flex items-center gap-2.5"
                  >
                    <Snowflake className="w-4 h-4" strokeWidth={1.75} />
                    <span>Freeze Group</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleOpenSearch}
                  className="w-full px-3.5 py-2.5 text-left text-sm font-medium hover:bg-[#F8F9FA] dark:hover:bg-[#242424] flex items-center gap-2.5"
                >
                  <Search className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA]" strokeWidth={1.75} />
                  <span>Search Chat</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleClearChatAdminOnly()}
                  className="w-full px-3.5 py-2.5 text-left text-sm font-medium hover:bg-[#F8F9FA] dark:hover:bg-[#242424] flex items-center gap-2.5"
                >
                  <Eraser className="w-4 h-4 text-[#64748B] dark:text-[#AAAAAA]" strokeWidth={1.75} />
                  <span>Clear Chat</span>
                </button>
                <div className="my-1 border-t border-[#E5E7EB] dark:border-[#27272A]" />
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    setDeleteConfirmOpen(true);
                  }}
                  className="w-full px-3.5 py-2.5 text-left text-sm font-medium text-[#EF4444] hover:bg-red-500/10 flex items-center gap-2.5"
                >
                  <Trash2 className="w-4 h-4" strokeWidth={1.75} />
                  <span>Delete Group</span>
                </button>
              </div>
            </>
          )}
        </div>
      </header>
      )}

      {/* Collapsible Inline Local Search Bar (0 Firebase reads) */}
      {searchOpen && (
        <div className="px-3 md:px-4 py-2 bg-[#F8F9FA] dark:bg-[#141416] border-b border-[#E5E7EB] dark:border-[#27272A] flex items-center gap-2 shrink-0 animate-fade-in">
          <Search className="w-4 h-4 text-[#64748B] dark:text-[#9CA3AF] shrink-0" strokeWidth={1.75} />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search messages in this group..."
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

      {/* Admin Pinned Notice Bar (with × Unpin Button) */}
      {liveGroup.pinnedMessage && (
        <div className="px-3 md:px-4 py-2 bg-[#EFF6FF] dark:bg-[#171C28] border-b border-[#DBEAFE] dark:border-[#263147] flex items-center gap-2 shrink-0">
          <Pin className="w-3.5 h-3.5 text-[#2563EB] dark:text-[#60A5FA] shrink-0" strokeWidth={2} />
          <p className="text-xs font-medium text-[#1E3A8A] dark:text-[#DBEAFE] truncate flex-1 font-hindi">
            {liveGroup.pinnedMessage.text}
          </p>
          <button
            type="button"
            onClick={() => void handleUnpinNoticeBar()}
            aria-label="Unpin notice"
            title="Unpin notice"
            className="w-6 h-6 rounded-full flex items-center justify-center text-[#2563EB] dark:text-[#93C5FD] hover:bg-blue-500/15 shrink-0"
          >
            <X className="w-3.5 h-3.5" strokeWidth={2} />
          </button>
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
                : 'No messages in this view. Send an official notice below.'}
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
                      chatType="group"
                      viewerRole="admin"
                      viewerUid={session.uid}
                      viewerName={session.displayName}
                      viewerAvatar={adminAvatar}
                      isSenderMuted={Boolean(liveGroup.blocked_members?.[msg.sender_id])}
                      searchQuery={searchOpen ? searchQuery : undefined}
                      isHighlighted={msgMenu?.msg.id === msg.id}
                      selectionMode={isSelectionMode}
                      isSelected={selectedIds.has(msg.id)}
                      canSwipeReply={true}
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

        {/* Floating Circular ↓ Jump-to-Bottom Button with Live Unread Count Pill */}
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

      {/* Bottom Composer — 0px Gap Above Soft Keyboard */}
      <div
        className={`z-20 px-2.5 pt-2 md:px-4 border-t border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#141416] shrink-0 ${
          isKeyboardOpen ? 'pb-1.5' : 'pb-[max(8px,env(safe-area-inset-bottom))]'
        }`}
      >
        {/* Quote Reply Strip */}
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

        {/* Edit Message Strip */}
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

        {/* FIX 4: Clean Floating Borderless Thumbnail Preview */}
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
              onClick={(e) => {
                e.stopPropagation();
                markFilePickerOpen(20_000);
                imageInputRef.current?.click();
              }}
              aria-label="Attach image"
              className="w-[38px] h-[38px] rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-gray-200/70 dark:hover:bg-[#242424] active:scale-[0.95] transition shrink-0"
            >
              <Plus className="w-5 h-5" strokeWidth={2} />
            </button>
          )}

          <textarea
            ref={textareaRef}
            rows={1}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              adjustTextareaHeight();
            }}
            onKeyDown={handleKeyDown}
            placeholder={editingMsg ? 'Edit message...' : 'Message as Admin...'}
            className="flex-1 min-h-[38px] max-h-[100px] py-2 px-1.5 bg-transparent text-[15px] text-[#0F172A] dark:text-[#F1F1F1] placeholder:text-[#94A3B8] focus:outline-none resize-none overflow-y-auto leading-snug"
          />

          <button
            type="button"
            disabled={!canSend}
            onClick={() => void handleSend()}
            aria-label={editingMsg ? 'Save edit' : 'Send message'}
            className="w-[38px] h-[38px] rounded-full bg-[#2563EB] hover:bg-blue-700 disabled:opacity-40 text-white flex items-center justify-center active:scale-[0.94] transition shrink-0"
          >
            {editingMsg ? (
              <Check className="w-[18px] h-[18px]" strokeWidth={2.2} />
            ) : (
              <Send className="w-[17px] h-[17px] translate-x-[0.5px]" strokeWidth={2} />
            )}
          </button>
        </div>
      </div>

      {/* ================================================================= */}
      {/* MESSAGE ACTION & MODERATION MENU (1-Tap Text / Long-Press Image)  */}
      {/* ================================================================= */}
      {msgMenu && (
        <div
          className="fixed inset-0 z-50"
          onClick={() => setMsgMenu(null)}
          onContextMenu={(e) => {
            e.preventDefault();
            setMsgMenu(null);
          }}
        >
          <div
            style={{ left: `${msgMenu.x}px`, top: `${msgMenu.y}px` }}
            onClick={(e) => e.stopPropagation()}
            className="fixed z-50 w-52 rounded-2xl bg-[#FFFFFF]/96 dark:bg-[#14171F]/98 backdrop-blur-xl border border-[#E5E7EB] dark:border-white/15 shadow-2xl py-1.5 animate-scale-in"
          >
            <button
              type="button"
              onClick={() => handleActionReply(msgMenu.msg)}
              className="w-full px-3.5 py-2.5 text-left text-[13px] font-semibold text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-white/10 flex items-center gap-2.5"
            >
              <Reply className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA]" strokeWidth={1.85} />
              <span>Reply</span>
            </button>

            <button
              type="button"
              onClick={() => void handleTogglePinMessage(msgMenu.msg)}
              className="w-full px-3.5 py-2.5 text-left text-[13px] font-semibold text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-white/10 flex items-center gap-2.5"
            >
              <Pin className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA]" strokeWidth={1.85} />
              <span>{liveGroup.pinnedMessage?.id === msgMenu.msg.id ? 'Unpin Notice' : 'Pin Notice'}</span>
            </button>

            {msgMenu.msg.text.trim() && (
              <button
                type="button"
                onClick={() => void handleActionCopy(msgMenu.msg)}
                className="w-full px-3.5 py-2.5 text-left text-[13px] font-semibold text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-white/10 flex items-center gap-2.5"
              >
                <Copy className="w-4 h-4 text-[#64748B] dark:text-[#9CA3AF]" strokeWidth={1.85} />
                <span>Copy</span>
              </button>
            )}

            {msgMenu.canEdit && msgMenu.msg.text.trim() && (
              <button
                type="button"
                onClick={() => handleActionEdit(msgMenu.msg)}
                className="w-full px-3.5 py-2.5 text-left text-[13px] font-semibold text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-white/10 flex items-center gap-2.5"
              >
                <Pencil className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA]" strokeWidth={1.85} />
                <span>Edit</span>
              </button>
            )}

            <div className="my-1 border-t border-[#E5E7EB] dark:border-white/10" />

            <button
              type="button"
              onClick={() => void handleDeleteMessageForMe(msgMenu.msg)}
              className="w-full px-3.5 py-2.5 text-left text-[13px] font-semibold text-[#EF4444] hover:bg-red-500/10 flex items-center gap-2.5"
            >
              <Trash2 className="w-4 h-4" strokeWidth={1.85} />
              <span>Delete</span>
            </button>

            {msgMenu.isStudentMsg && (
              <>
                <button
                  type="button"
                  onClick={() => void handleMuteSenderFromMsg(msgMenu.msg)}
                  className="w-full px-3.5 py-2.5 text-left text-xs font-semibold text-amber-600 dark:text-amber-400 hover:bg-amber-500/10 flex items-center gap-2.5"
                >
                  <Ban className="w-4 h-4" strokeWidth={1.75} />
                  <span>
                    {liveGroup.blocked_members?.[msgMenu.msg.sender_id]
                      ? 'Unmute User'
                      : 'Mute User'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleRemoveSenderFromMsg(msgMenu.msg)}
                  className="w-full px-3.5 py-2.5 text-left text-xs font-semibold text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-white/5 flex items-center gap-2.5"
                >
                  <UserMinus className="w-4 h-4 text-[#EF4444]" strokeWidth={1.75} />
                  <span>Remove from Group</span>
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* EDIT GROUP MODAL (Name + Logo)                                    */}
      {/* ================================================================= */}
      {editModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !editSaving && setEditModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[380px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 space-y-4 animate-scale-in"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold">Edit Group</h2>
              <button
                type="button"
                disabled={editSaving}
                onClick={() => setEditModalOpen(false)}
                aria-label="Close"
                className="w-8 h-8 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-[#F8F9FA] dark:hover:bg-[#242424]"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>

            <form onSubmit={handleSaveEditGroup} className="space-y-4">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => editLogoInputRef.current?.click()}
                  aria-label="Change group logo"
                  className="relative w-[52px] h-[52px] rounded-full overflow-hidden border border-[#E5E7EB] dark:border-[#27272A] shrink-0 group"
                >
                  <ResilientAvatar
                    src={editAvatarPreview}
                    name={editName || liveGroup.name}
                    className="w-full h-full"
                    textClassName="text-sm"
                  />
                  <span className="absolute inset-0 bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition">
                    <ImagePlus className="w-4 h-4 text-white" />
                  </span>
                </button>
                <input
                  type="text"
                  maxLength={80}
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  placeholder="Group Name"
                  className="flex-1 h-11 px-3.5 rounded-xl text-sm bg-[#F8F9FA] dark:bg-[#0F0F0F] border border-[#E5E7EB] dark:border-[#27272A] focus:outline-none focus:border-[#2563EB]"
                />
              </div>

              <button
                type="submit"
                disabled={editSaving || !editName.trim()}
                className="w-full h-11 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white text-sm font-semibold flex items-center justify-center gap-2"
              >
                {editSaving && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>Save</span>
              </button>
            </form>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* ALL MEMBERS FULL-SCREEN PICKER (Top selected ✓ + Block/Unblock)   */}
      {/* ================================================================= */}
      <AdminGroupStudentPickerModal
        isOpen={membersPickerOpen}
        students={students}
        classes={classes}
        initialSelectedIds={currentMemberIds}
        membersMode={true}
        blockedMembers={liveGroup.blocked_members || {}}
        onToggleBlockMember={handleToggleBlockMember}
        onClose={() => setMembersPickerOpen(false)}
        onConfirm={(ids) => void handleConfirmMembers(ids)}
      />

      {/* ================================================================= */}
      {/* FREEZE GROUP DURATION PICKER MODAL                                */}
      {/* ================================================================= */}
      {freezeModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !freezeBusy && setFreezeModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[360px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 space-y-4 animate-scale-in"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold">Freeze Group</h2>
              <button
                type="button"
                disabled={freezeBusy}
                onClick={() => setFreezeModalOpen(false)}
                aria-label="Close"
                className="w-8 h-8 rounded-full flex items-center justify-center text-[#64748B]"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>

            <p className="text-xs text-[#64748B] dark:text-[#AAAAAA]">
              Students can read messages but cannot send until the freeze ends.
            </p>

            <div className="grid grid-cols-3 gap-2">
              {[1, 3, 7].map((days) => (
                <button
                  key={days}
                  type="button"
                  disabled={freezeBusy}
                  onClick={() => void handleFreezeForDays(days)}
                  className="h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#0F0F0F] hover:border-[#2563EB] text-xs font-semibold active:scale-[0.97] transition"
                >
                  {days} Day{days > 1 ? 's' : ''}
                </button>
              ))}
            </div>

            <div className="pt-2 border-t border-[#E5E7EB] dark:border-[#27272A] space-y-2">
              <label className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA]">
                Custom Date
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="date"
                  value={customFreezeDate}
                  min={new Date().toISOString().slice(0, 10)}
                  onChange={(e) => setCustomFreezeDate(e.target.value)}
                  className="flex-1 h-10 px-3 rounded-xl text-xs bg-[#F8F9FA] dark:bg-[#0F0F0F] border border-[#E5E7EB] dark:border-[#27272A]"
                />
                <button
                  type="button"
                  disabled={freezeBusy || !customFreezeDate}
                  onClick={() => void handleFreezeCustomDate()}
                  className="h-10 px-4 rounded-xl bg-[#2563EB] disabled:opacity-50 text-white text-xs font-semibold"
                >
                  Freeze
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* DELETE GROUP CONFIRM POPUP                                        */}
      {/* ================================================================= */}
      {deleteConfirmOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !deletingGroup && setDeleteConfirmOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[350px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 space-y-4 animate-scale-in"
          >
            <div>
              <h3 className="text-base font-bold">Delete Group?</h3>
              <p className="text-xs text-[#64748B] dark:text-[#AAAAAA] mt-1.5 leading-relaxed">
                Delete &ldquo;{liveGroup.name}&rdquo; permanently from database and all students&apos;
                Chat Lists?
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={deletingGroup}
                onClick={() => setDeleteConfirmOpen(false)}
                className="h-10 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] text-sm font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingGroup}
                onClick={() => void handleConfirmDeleteGroup()}
                className="h-10 rounded-xl bg-[#EF4444] text-white text-sm font-semibold flex items-center justify-center gap-1.5"
              >
                {deletingGroup && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>Delete</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Upgrade A: Flagship Full-Screen Media Lightbox */}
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
