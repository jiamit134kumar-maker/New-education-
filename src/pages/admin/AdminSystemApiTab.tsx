import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  ExternalLink,
  Eye,
  EyeOff,
  Filter,
  Loader2,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AiKeyRecord,
  AiProviderType,
  CloudinaryCleanItem,
  CloudinaryProfile,
  CloudinaryUsageStats,
  FirebaseCleanItem,
  FirebaseConfigFields,
  FirebaseProfile,
  FirebaseUsageStats,
  SystemRegistryDoc,
} from '../../types';
import {
  deleteCleanableFirebaseItems,
  getFirebaseUsageStats,
  listCleanableFirebaseItems,
  loadSystemRegistry,
  saveSystemRegistry,
  testFirebaseConnection,
} from '../../lib/firebaseManager';
import {
  deleteCleanableCloudinaryItems,
  getCloudinaryUsageStats,
  listCleanableCloudinaryItems,
  setActiveCloudinaryConfig,
  testCloudinaryPreset,
} from '../../lib/cloudinary';
import {
  detectEffectiveProvider,
  GROQ_CHAT_ENDPOINT,
  syncAiKeysToServer,
  testAiKey,
} from '../../lib/aiRouter';
import { sanitizeApiKey } from '../../lib/directAiClient';

interface AdminSystemApiTabProps {
  onToast: (message: string) => void;
}

const FIREBASE_QUOTA_BYTES = 1024 * 1024 * 1024; // 1 GB
const CLOUDINARY_QUOTA_BYTES = 25 * 1024 * 1024 * 1024; // 25 GB

const EMPTY_FIREBASE_DRAFT: FirebaseConfigFields = {
  apiKey: '',
  authDomain: '',
  databaseURL: '',
  projectId: '',
  storageBucket: '',
  messagingSenderId: '',
  appId: '',
};

const FIREBASE_FIELD_ROWS: Array<{
  key: keyof Omit<FirebaseConfigFields, 'firestoreDatabaseId'>;
  label: string;
  placeholder: string;
}> = [
  { key: 'apiKey', label: 'API Key', placeholder: 'AIzaSy...' },
  { key: 'authDomain', label: 'Auth Domain', placeholder: 'your-app.firebaseapp.com' },
  {
    key: 'databaseURL',
    label: 'Database URL',
    placeholder: 'https://your-app-default-rtdb.firebaseio.com',
  },
  { key: 'projectId', label: 'Project ID', placeholder: 'your-project-id' },
  { key: 'storageBucket', label: 'Storage Bucket', placeholder: 'your-app.appspot.com' },
  { key: 'messagingSenderId', label: 'Messaging Sender ID', placeholder: '123456789012' },
  { key: 'appId', label: 'App ID', placeholder: '1:123456789012:web:abcdef' },
];

function maskSecret(raw?: string): string {
  const clean = (raw || '').trim();
  if (!clean) return 'Not set';
  if (clean.length <= 8) {
    return `${clean.slice(0, 2)}•••••${clean.slice(-2)}`;
  }
  return `${clean.slice(0, 4)}•••••${clean.slice(-4)}`;
}

function formatStorageSize(bytes: number): string {
  const safe = Math.max(0, Number(bytes) || 0);
  if (safe === 0) return '0 MB';
  const mb = safe / (1024 * 1024);
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(2)} GB`;
  }
  if (mb >= 1) {
    return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
  }
  const kb = safe / 1024;
  return `${Math.max(0.1, kb).toFixed(1)} KB`;
}

function formatKb(bytes: number): string {
  const kb = Math.max(0, Number(bytes) || 0) / 1024;
  if (kb >= 1024) return `${(kb / 1024).toFixed(2)} MB`;
  return `${Math.max(0.1, kb).toFixed(1)} KB`;
}

function getHealthBarColor(percent: number): string {
  if (percent > 85) return 'bg-[#EF4444]';
  if (percent >= 60) return 'bg-[#64748B] dark:bg-[#F1F1F1]';
  return 'bg-[#10B981]';
}

function formatProviderName(provider: AiProviderType): string {
  if (provider === 'groq') return 'Groq';
  if (provider === 'openrouter') return 'OpenRouter';
  if (provider === 'other') return 'Other';
  return 'Gemini';
}

type DateQuickFilter = 'all' | '7d' | '15d' | '30d' | 'exact';

function matchesDateFilter(
  itemDate: string,
  itemTs: number,
  mode: DateQuickFilter,
  exactDate: string
): boolean {
  if (mode === 'all') return true;
  if (mode === 'exact' && exactDate) {
    return itemDate === exactDate;
  }
  const days = mode === '7d' ? 7 : mode === '15d' ? 15 : 30;
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  return itemTs <= cutoff;
}

export const AdminSystemApiTab: React.FC<AdminSystemApiTabProps> = ({ onToast }) => {
  // Core state
  const [loading, setLoading] = useState(true);
  const [registry, setRegistry] = useState<SystemRegistryDoc | null>(null);
  const [fbUsage, setFbUsage] = useState<FirebaseUsageStats>({
    firestore_bytes: 0,
    rtdb_bytes: 0,
    updated_at: 0,
  });
  const [cloudUsage, setCloudUsage] = useState<CloudinaryUsageStats>({
    storage_bytes: 0,
    bandwidth_bytes: 0,
    updated_at: 0,
  });

  // =========================================================================
  // POPUP 1A: FIREBASE INFORMATION MODAL STATE
  // =========================================================================
  const [fbInfoOpen, setFbInfoOpen] = useState(false);
  const [selectedFbTabId, setSelectedFbTabId] = useState('firebase_1');
  const [fbAddMode, setFbAddMode] = useState(false);
  const [fbDraft, setFbDraft] = useState<FirebaseConfigFields>(EMPTY_FIREBASE_DRAFT);
  const [fbRevealMap, setFbRevealMap] = useState<Record<string, boolean>>({});
  const [fbTesting, setFbTesting] = useState(false);
  const [fbSaving, setFbSaving] = useState(false);
  const [fbTestResult, setFbTestResult] = useState<{
    ok: boolean;
    line1: string;
    line2: string;
    checkedProfileId?: string;
  } | null>(null);

  // =========================================================================
  // POPUP 1B: CLEAN FIREBASE MODAL STATE
  // =========================================================================
  const [cleanFbOpen, setCleanFbOpen] = useState(false);
  const [cleanFbLoading, setCleanFbLoading] = useState(false);
  const [cleanFbItems, setCleanFbItems] = useState<FirebaseCleanItem[]>([]);
  const [cleanFbFilterOpen, setCleanFbFilterOpen] = useState(true);
  const [cleanFbDateMode, setCleanFbDateMode] = useState<DateQuickFilter>('all');
  const [cleanFbExactDate, setCleanFbExactDate] = useState('');
  const [cleanFbCategory, setCleanFbCategory] = useState<'all' | 'chat' | 'notes_hw' | 'activity'>(
    'all'
  );
  const [cleanFbSelectedIds, setCleanFbSelectedIds] = useState<Set<string>>(new Set());
  const [cleanFbConfirmOpen, setCleanFbConfirmOpen] = useState(false);
  const [cleanFbDeleting, setCleanFbDeleting] = useState(false);

  // =========================================================================
  // POPUP 2A: CLOUDINARY INFORMATION MODAL STATE
  // =========================================================================
  const [cloudInfoOpen, setCloudInfoOpen] = useState(false);
  const [selectedCloudTabId, setSelectedCloudTabId] = useState('cloudinary_1');
  const [cloudAddMode, setCloudAddMode] = useState(false);
  const [cloudDraft, setCloudDraft] = useState({
    cloudName: '',
    uploadPreset: '',
    apiKey: '',
  });
  const [cloudRevealMap, setCloudRevealMap] = useState<Record<string, boolean>>({});
  const [cloudTesting, setCloudTesting] = useState(false);
  const [cloudSaving, setCloudSaving] = useState(false);
  const [cloudTestResult, setCloudTestResult] = useState<{
    ok: boolean;
    line1: string;
    line2: string;
    checkedProfileId?: string;
  } | null>(null);

  // =========================================================================
  // POPUP 2B: CLEAN CLOUDINARY MODAL STATE
  // =========================================================================
  const [cleanCloudOpen, setCleanCloudOpen] = useState(false);
  const [cleanCloudLoading, setCleanCloudLoading] = useState(false);
  const [cleanCloudItems, setCleanCloudItems] = useState<CloudinaryCleanItem[]>([]);
  const [cleanCloudFilterOpen, setCleanCloudFilterOpen] = useState(true);
  const [cleanCloudDateMode, setCleanCloudDateMode] = useState<DateQuickFilter>('all');
  const [cleanCloudExactDate, setCleanCloudExactDate] = useState('');
  const [cleanCloudType, setCleanCloudType] = useState<
    'all' | 'profile_photo' | 'chat_image' | 'diagram_audio' | 'banner'
  >('all');
  const [cleanCloudSelectedIds, setCleanCloudSelectedIds] = useState<Set<string>>(new Set());
  const [cleanCloudConfirmOpen, setCleanCloudConfirmOpen] = useState(false);
  const [cleanCloudDeleting, setCleanCloudDeleting] = useState(false);

  // =========================================================================
  // POPUP 3A: API KEYS MODAL & ACTION MENU STATE
  // =========================================================================
  const [keyModalOpen, setKeyModalOpen] = useState(false);
  const [editingKeyRecord, setEditingKeyRecord] = useState<AiKeyRecord | null>(null);
  const [keyProvider, setKeyProvider] = useState<AiProviderType>('gemini');
  const [keyBaseUrl, setKeyBaseUrl] = useState('');
  const [keySecretInput, setKeySecretInput] = useState('');
  const [keyTesting, setKeyTesting] = useState(false);
  const [keySaving, setKeySaving] = useState(false);
  const [keyTestResult, setKeyTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [selectedKeyForMenu, setSelectedKeyForMenu] = useState<AiKeyRecord | null>(null);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<AiKeyRecord | null>(null);
  const [deletingKey, setDeletingKey] = useState(false);

  // =========================================================================
  // INITIAL HYDRATION
  // =========================================================================
  const refreshAll = useCallback(async () => {
    setLoading(true);
    try {
      const [reg, fStats, cStats] = await Promise.all([
        loadSystemRegistry(),
        getFirebaseUsageStats(),
        getCloudinaryUsageStats(),
      ]);
      setRegistry(reg);
      setFbUsage(fStats);
      setCloudUsage(cStats);
      setSelectedFbTabId(reg.active_firebase_id);
      setSelectedCloudTabId(reg.active_cloudinary_id);
      if (reg.ai_keys.length > 0) {
        void syncAiKeysToServer(reg.ai_keys);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  // Computed Storage Metrics
  const fbTotalBytes = Math.max(0, fbUsage.firestore_bytes + fbUsage.rtdb_bytes);
  const fbUsagePct = fbTotalBytes > 0 ? Math.min(100, (fbTotalBytes / FIREBASE_QUOTA_BYTES) * 100) : 0;

  const cloudTotalBytes = Math.max(0, cloudUsage.storage_bytes + cloudUsage.bandwidth_bytes);
  const cloudUsagePct =
    cloudTotalBytes > 0 ? Math.min(100, (cloudTotalBytes / CLOUDINARY_QUOTA_BYTES) * 100) : 0;

  // =========================================================================
  // BOX 1 HANDLERS: FIREBASE INFORMATION & CLEANER
  // =========================================================================
  const openFirebaseInfoModal = () => {
    if (!registry) return;
    setSelectedFbTabId(registry.active_firebase_id);
    setFbAddMode(false);
    setFbDraft(EMPTY_FIREBASE_DRAFT);
    setFbRevealMap({});
    setFbTestResult(null);
    setFbInfoOpen(true);
  };

  const selectedFbProfile: FirebaseProfile | null = useMemo(() => {
    if (!registry) return null;
    return (
      registry.firebase_profiles.find((p) => p.id === selectedFbTabId) ||
      registry.firebase_profiles[0] ||
      null
    );
  }, [registry, selectedFbTabId]);

  const handleTestNewFirebase = async () => {
    if (fbTesting) return;
    setFbTesting(true);
    setFbTestResult(null);
    try {
      const res = await testFirebaseConnection(fbDraft);
      setFbTestResult(res);
    } finally {
      setFbTesting(false);
    }
  };

  const handleSaveNewFirebase = async () => {
    if (!registry || fbSaving || !fbTestResult?.ok) return;
    setFbSaving(true);
    try {
      const nextIndex = registry.firebase_profiles.length + 1;
      const newProfile: FirebaseProfile = {
        id: `firebase_${nextIndex}_${Date.now().toString(36)}`,
        label: `Firebase ${nextIndex}`,
        isPrimary: false,
        createdAt: Date.now(),
        config: {
          apiKey: fbDraft.apiKey.trim(),
          authDomain: fbDraft.authDomain.trim(),
          databaseURL: fbDraft.databaseURL.trim(),
          projectId: fbDraft.projectId.trim(),
          storageBucket: fbDraft.storageBucket.trim(),
          messagingSenderId: fbDraft.messagingSenderId.trim(),
          appId: fbDraft.appId.trim(),
        },
      };

      const saved = await saveSystemRegistry({
        ...registry,
        firebase_profiles: [...registry.firebase_profiles, newProfile],
        active_firebase_id: newProfile.id,
      });
      setRegistry(saved);
      setSelectedFbTabId(newProfile.id);
      setFbAddMode(false);
      setFbTestResult(null);
      setFbInfoOpen(false);
      const freshUsage = await getFirebaseUsageStats();
      setFbUsage(freshUsage);
      onToast('Saved Successfully!');
    } catch (err) {
      setFbTestResult({
        ok: false,
        line1: 'Failed to save Firebase profile.',
        line2: err instanceof Error ? err.message : 'Please try again.',
      });
    } finally {
      setFbSaving(false);
    }
  };

  const handleCheckInactiveFirebase = async () => {
    if (!selectedFbProfile || fbTesting) return;
    setFbTesting(true);
    setFbTestResult(null);
    try {
      const res = await testFirebaseConnection(selectedFbProfile.config);
      setFbTestResult({ ...res, checkedProfileId: selectedFbProfile.id });
    } finally {
      setFbTesting(false);
    }
  };

  const handleSwitchFirebase = async () => {
    if (!registry || !selectedFbProfile || fbSaving) return;
    setFbSaving(true);
    try {
      const saved = await saveSystemRegistry({
        ...registry,
        active_firebase_id: selectedFbProfile.id,
      });
      setRegistry(saved);
      setFbTestResult(null);
      setFbInfoOpen(false);
      const freshUsage = await getFirebaseUsageStats();
      setFbUsage(freshUsage);
      onToast(`Switched active writes to ${selectedFbProfile.label}`);
    } finally {
      setFbSaving(false);
    }
  };

  // Clean Firebase Modal
  const openCleanFirebaseModal = async () => {
    setCleanFbOpen(true);
    setCleanFbLoading(true);
    setCleanFbDateMode('all');
    setCleanFbExactDate('');
    setCleanFbCategory('all');
    setCleanFbSelectedIds(new Set());
    try {
      const list = await listCleanableFirebaseItems();
      setCleanFbItems(list);
    } finally {
      setCleanFbLoading(false);
    }
  };

  const filteredCleanFbItems = useMemo(() => {
    return cleanFbItems.filter((item) => {
      if (cleanFbCategory !== 'all' && item.category !== cleanFbCategory) return false;
      return matchesDateFilter(item.date, item.timestamp, cleanFbDateMode, cleanFbExactDate);
    });
  }, [cleanFbItems, cleanFbCategory, cleanFbDateMode, cleanFbExactDate]);

  const allFilteredFbSelected =
    filteredCleanFbItems.length > 0 &&
    filteredCleanFbItems.every((i) => cleanFbSelectedIds.has(i.id));

  const selectedFbItemsList = useMemo(
    () => cleanFbItems.filter((i) => cleanFbSelectedIds.has(i.id)),
    [cleanFbItems, cleanFbSelectedIds]
  );

  const selectedFbBytesTotal = useMemo(
    () => selectedFbItemsList.reduce((sum, i) => sum + i.bytes, 0),
    [selectedFbItemsList]
  );

  const handleToggleSelectAllFb = () => {
    if (allFilteredFbSelected) {
      setCleanFbSelectedIds((prev) => {
        const next = new Set(prev);
        for (const item of filteredCleanFbItems) next.delete(item.id);
        return next;
      });
    } else {
      setCleanFbSelectedIds((prev) => {
        const next = new Set(prev);
        for (const item of filteredCleanFbItems) next.add(item.id);
        return next;
      });
    }
  };

  const handleConfirmCleanFirebase = async () => {
    if (cleanFbDeleting || selectedFbItemsList.length === 0) return;
    setCleanFbDeleting(true);
    try {
      const updatedStats = await deleteCleanableFirebaseItems(selectedFbItemsList);
      setFbUsage(updatedStats);
      const deletedSet = new Set(selectedFbItemsList.map((i) => i.id));
      setCleanFbItems((prev) => prev.filter((i) => !deletedSet.has(i.id)));
      setCleanFbSelectedIds(new Set());
      setCleanFbConfirmOpen(false);
      onToast(`Cleaned ${selectedFbItemsList.length} items`);
    } finally {
      setCleanFbDeleting(false);
    }
  };

  // =========================================================================
  // BOX 2 HANDLERS: CLOUDINARY INFORMATION & CLEANER
  // =========================================================================
  const openCloudinaryInfoModal = () => {
    if (!registry) return;
    setSelectedCloudTabId(registry.active_cloudinary_id);
    setCloudAddMode(false);
    setCloudDraft({ cloudName: '', uploadPreset: '', apiKey: '' });
    setCloudRevealMap({});
    setCloudTestResult(null);
    setCloudInfoOpen(true);
  };

  const selectedCloudProfile: CloudinaryProfile | null = useMemo(() => {
    if (!registry) return null;
    return (
      registry.cloudinary_profiles.find((c) => c.id === selectedCloudTabId) ||
      registry.cloudinary_profiles[0] ||
      null
    );
  }, [registry, selectedCloudTabId]);

  const handleTestNewCloudinary = async () => {
    if (cloudTesting) return;
    setCloudTesting(true);
    setCloudTestResult(null);
    try {
      const res = await testCloudinaryPreset(cloudDraft.cloudName, cloudDraft.uploadPreset);
      setCloudTestResult(res);
    } finally {
      setCloudTesting(false);
    }
  };

  const handleSaveNewCloudinary = async () => {
    if (!registry || cloudSaving || !cloudTestResult?.ok) return;
    setCloudSaving(true);
    try {
      const hasFirstEmpty =
        registry.cloudinary_profiles.length === 1 &&
        !registry.cloudinary_profiles[0].cloudName &&
        !registry.cloudinary_profiles[0].uploadPreset;

      let nextProfiles: CloudinaryProfile[];
      let nextActiveId: string;

      if (hasFirstEmpty) {
        const updatedFirst: CloudinaryProfile = {
          ...registry.cloudinary_profiles[0],
          cloudName: cloudDraft.cloudName.trim(),
          uploadPreset: cloudDraft.uploadPreset.trim(),
          apiKey: cloudDraft.apiKey.trim(),
          createdAt: Date.now(),
        };
        nextProfiles = [updatedFirst];
        nextActiveId = updatedFirst.id;
      } else {
        const nextIndex = registry.cloudinary_profiles.length + 1;
        const created: CloudinaryProfile = {
          id: `cloudinary_${nextIndex}_${Date.now().toString(36)}`,
          label: `Cloudinary ${nextIndex}`,
          cloudName: cloudDraft.cloudName.trim(),
          uploadPreset: cloudDraft.uploadPreset.trim(),
          apiKey: cloudDraft.apiKey.trim(),
          createdAt: Date.now(),
        };
        nextProfiles = [...registry.cloudinary_profiles, created];
        nextActiveId = created.id;
      }

      const saved = await saveSystemRegistry({
        ...registry,
        cloudinary_profiles: nextProfiles,
        active_cloudinary_id: nextActiveId,
      });
      setActiveCloudinaryConfig(cloudDraft.cloudName.trim(), cloudDraft.uploadPreset.trim());
      setRegistry(saved);
      setSelectedCloudTabId(nextActiveId);
      setCloudAddMode(false);
      setCloudTestResult(null);
      setCloudInfoOpen(false);
      const freshStats = await getCloudinaryUsageStats();
      setCloudUsage(freshStats);
      onToast('Saved Successfully!');
    } finally {
      setCloudSaving(false);
    }
  };

  const handleCheckInactiveCloudinary = async () => {
    if (!selectedCloudProfile || cloudTesting) return;
    setCloudTesting(true);
    setCloudTestResult(null);
    try {
      const res = await testCloudinaryPreset(
        selectedCloudProfile.cloudName,
        selectedCloudProfile.uploadPreset
      );
      setCloudTestResult({ ...res, checkedProfileId: selectedCloudProfile.id });
    } finally {
      setCloudTesting(false);
    }
  };

  const handleSwitchCloudinary = async () => {
    if (!registry || !selectedCloudProfile || cloudSaving) return;
    setCloudSaving(true);
    try {
      const saved = await saveSystemRegistry({
        ...registry,
        active_cloudinary_id: selectedCloudProfile.id,
      });
      setActiveCloudinaryConfig(
        selectedCloudProfile.cloudName,
        selectedCloudProfile.uploadPreset
      );
      setRegistry(saved);
      setCloudTestResult(null);
      setCloudInfoOpen(false);
      const freshStats = await getCloudinaryUsageStats();
      setCloudUsage(freshStats);
      onToast(`Switched uploads to ${selectedCloudProfile.label}`);
    } finally {
      setCloudSaving(false);
    }
  };

  // Clean Cloudinary Modal
  const openCleanCloudinaryModal = async () => {
    setCleanCloudOpen(true);
    setCleanCloudLoading(true);
    setCleanCloudDateMode('all');
    setCleanCloudExactDate('');
    setCleanCloudType('all');
    setCleanCloudSelectedIds(new Set());
    try {
      const list = await listCleanableCloudinaryItems();
      setCleanCloudItems(list);
    } finally {
      setCleanCloudLoading(false);
    }
  };

  const filteredCleanCloudItems = useMemo(() => {
    return cleanCloudItems.filter((item) => {
      if (cleanCloudType !== 'all' && item.mediaType !== cleanCloudType) return false;
      return matchesDateFilter(item.date, item.timestamp, cleanCloudDateMode, cleanCloudExactDate);
    });
  }, [cleanCloudItems, cleanCloudType, cleanCloudDateMode, cleanCloudExactDate]);

  const allFilteredCloudSelected =
    filteredCleanCloudItems.length > 0 &&
    filteredCleanCloudItems.every((i) => cleanCloudSelectedIds.has(i.id));

  const selectedCloudItemsList = useMemo(
    () => cleanCloudItems.filter((i) => cleanCloudSelectedIds.has(i.id)),
    [cleanCloudItems, cleanCloudSelectedIds]
  );

  const selectedCloudBytesTotal = useMemo(
    () => selectedCloudItemsList.reduce((sum, i) => sum + i.bytes, 0),
    [selectedCloudItemsList]
  );

  // Lifecycle audit counts for Replaced Profile Photos (>24h), Chat Images (>30d), and Studio Audio (>30d)
  const cloudLifecycleCounts = useMemo(() => {
    const now = Date.now();
    const cutoff24h = now - 24 * 60 * 60 * 1000;
    const cutoff30d = now - 30 * 24 * 60 * 60 * 1000;
    const expiredProfileIds: string[] = [];
    const expiredChatIds: string[] = [];
    const expiredAudioIds: string[] = [];

    for (const item of cleanCloudItems) {
      if (item.mediaType === 'profile_photo' && item.timestamp <= cutoff24h) {
        expiredProfileIds.push(item.id);
      } else if (item.mediaType === 'chat_image' && item.timestamp <= cutoff30d) {
        expiredChatIds.push(item.id);
      } else if (item.mediaType === 'diagram_audio' && item.timestamp <= cutoff30d) {
        expiredAudioIds.push(item.id);
      }
    }

    return {
      expiredProfileIds,
      expiredChatIds,
      expiredAudioIds,
    };
  }, [cleanCloudItems]);

  const handleToggleSelectAllCloud = () => {
    if (allFilteredCloudSelected) {
      setCleanCloudSelectedIds((prev) => {
        const next = new Set(prev);
        for (const item of filteredCleanCloudItems) next.delete(item.id);
        return next;
      });
    } else {
      setCleanCloudSelectedIds((prev) => {
        const next = new Set(prev);
        for (const item of filteredCleanCloudItems) next.add(item.id);
        return next;
      });
    }
  };

  const handleConfirmCleanCloudinary = async () => {
    if (cleanCloudDeleting || selectedCloudItemsList.length === 0) return;
    setCleanCloudDeleting(true);
    try {
      const updatedStats = await deleteCleanableCloudinaryItems(selectedCloudItemsList);
      setCloudUsage(updatedStats);
      const deletedSet = new Set(selectedCloudItemsList.map((i) => i.id));
      setCleanCloudItems((prev) => prev.filter((i) => !deletedSet.has(i.id)));
      setCleanCloudSelectedIds(new Set());
      setCleanCloudConfirmOpen(false);
      onToast(`Cleaned ${selectedCloudItemsList.length} media items`);
    } finally {
      setCleanCloudDeleting(false);
    }
  };

  // =========================================================================
  // BOX 3 HANDLERS: API KEYS POOL
  // =========================================================================
  const openAddApiKeyModal = (existing?: AiKeyRecord | null) => {
    setSelectedKeyForMenu(null);
    setEditingKeyRecord(existing || null);
    setKeyProvider(existing?.provider || 'gemini');
    setKeyBaseUrl(existing?.baseUrl || '');
    setKeySecretInput(existing?.apiKey || '');
    setKeyTestResult(null);
    setKeyModalOpen(true);
  };

  const handleTestApiKey = async () => {
    if (keyTesting) return;
    setKeyTesting(true);
    setKeyTestResult(null);
    try {
      const cleanKey = sanitizeApiKey(keySecretInput);
      const res = await testAiKey(keyProvider, keyBaseUrl, cleanKey);
      setKeyTestResult(res);
    } finally {
      setKeyTesting(false);
    }
  };

  const handleSaveApiKey = async () => {
    if (!registry || keySaving || !keyTestResult?.ok) return;
    setKeySaving(true);
    try {
      const now = Date.now();
      const cleanKey = sanitizeApiKey(keySecretInput);
      const resolved = detectEffectiveProvider(keyProvider, keyBaseUrl, cleanKey);
      const nextKeys: AiKeyRecord[] = editingKeyRecord
        ? registry.ai_keys.map((k) =>
            k.id === editingKeyRecord.id
              ? {
                  ...k,
                  provider: resolved.provider,
                  baseUrl: resolved.baseUrl,
                  apiKey: cleanKey,
                  status: 'active',
                  limitHitDate: '',
                }
              : k
          )
        : [
            ...registry.ai_keys,
            {
              id: `ai_${now.toString(36)}_${Math.floor(Math.random() * 1000)}`,
              provider: resolved.provider,
              baseUrl: resolved.baseUrl,
              apiKey: cleanKey,
              status: 'active',
              limitHitDate: '',
              createdAt: now,
            },
          ];

      const saved = await saveSystemRegistry({ ...registry, ai_keys: nextKeys });
      setRegistry(saved);
      void syncAiKeysToServer(saved.ai_keys);
      setKeyModalOpen(false);
      setEditingKeyRecord(null);
      setKeyTestResult(null);
      onToast(editingKeyRecord ? 'API Key updated!' : 'API Key saved!');
    } finally {
      setKeySaving(false);
    }
  };

  const handleConfirmDeleteKey = async () => {
    if (!registry || !confirmDeleteKey || deletingKey) return;
    setDeletingKey(true);
    try {
      const nextKeys = registry.ai_keys.filter((k) => k.id !== confirmDeleteKey.id);
      const saved = await saveSystemRegistry({ ...registry, ai_keys: nextKeys });
      setRegistry(saved);
      void syncAiKeysToServer(saved.ai_keys);
      setConfirmDeleteKey(null);
      onToast('API Key removed');
    } finally {
      setDeletingKey(false);
    }
  };

  // =========================================================================
  // RENDER
  // =========================================================================
  if (loading || !registry) {
    return (
      <section className="px-4 py-4 space-y-4 max-w-3xl mx-auto pb-16">
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="h-44 rounded-2xl skeleton-shimmer border border-[#E5E7EB] dark:border-[#27272A]"
          />
        ))}
      </section>
    );
  }

  const aiKeys = registry.ai_keys;
  const isViewingActiveFb =
    !fbAddMode && selectedFbProfile?.id === registry.active_firebase_id;
  const isViewingActiveCloud =
    !cloudAddMode && selectedCloudProfile?.id === registry.active_cloudinary_id;

  return (
    <section className="px-4 py-4 space-y-4 max-w-3xl mx-auto pb-16">
      {/* ================================================================= */}
      {/* BOX 1 — FIREBASE CARD                                             */}
      {/* ================================================================= */}
      <div className="rounded-2xl p-4 border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] space-y-3">
        {/* Row 1: Header */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-[15px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1]">
              Firebase
            </h2>
            <button
              type="button"
              onClick={openFirebaseInfoModal}
              aria-label="Firebase Information"
              className="w-7 h-7 rounded-full border border-[#E5E7EB] dark:border-[#27272A] flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#222222] active:scale-[0.97] transition"
            >
              <Plus className="w-4 h-4" strokeWidth={1.75} />
            </button>
          </div>
          <span className="text-sm font-bold tabular-nums text-[#0F172A] dark:text-[#F1F1F1]">
            1 GB
          </span>
        </div>

        {/* Row 2: Firestore filled */}
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-[#64748B] dark:text-[#AAAAAA]">
            Total Filled Data (Firestore)
          </span>
          <span className="text-xs font-semibold tabular-nums text-[#0F172A] dark:text-[#F1F1F1]">
            {formatStorageSize(fbUsage.firestore_bytes)}
          </span>
        </div>

        {/* Row 3: Realtime DB filled */}
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-[#64748B] dark:text-[#AAAAAA]">
            Total Filled Realtime Data
          </span>
          <span className="text-xs font-semibold tabular-nums text-[#0F172A] dark:text-[#F1F1F1]">
            {formatStorageSize(fbUsage.rtdb_bytes)}
          </span>
        </div>

        {/* Row 4: Full-Width 6px Health Progress Bar (0% completely empty when 0) */}
        <div className="w-full h-1.5 rounded-full bg-[#E5E7EB] dark:bg-[#27272A] overflow-hidden">
          {fbTotalBytes > 0 && (
            <div
              className={`h-full rounded-full transition-all duration-300 ${getHealthBarColor(fbUsagePct)}`}
              style={{ width: `${Math.max(0.5, fbUsagePct)}%` }}
            />
          )}
        </div>

        {/* Row 5: Bottom-Center Clean Pill Button */}
        <div className="pt-1 flex justify-center">
          <button
            type="button"
            onClick={() => void openCleanFirebaseModal()}
            className="mx-auto px-6 h-9 rounded-full border border-rose-500/30 bg-rose-500/10 text-rose-500 text-xs font-semibold hover:bg-rose-500/20 active:scale-[0.97] transition"
          >
            Clean
          </button>
        </div>
      </div>

      {/* ================================================================= */}
      {/* BOX 2 — CLOUDINARY CARD                                           */}
      {/* ================================================================= */}
      <div className="rounded-2xl p-4 border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] space-y-3">
        {/* Row 1: Header */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-[15px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1]">
              Cloudinary
            </h2>
            <button
              type="button"
              onClick={openCloudinaryInfoModal}
              aria-label="Cloudinary Information"
              className="w-7 h-7 rounded-full border border-[#E5E7EB] dark:border-[#27272A] flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#222222] active:scale-[0.97] transition"
            >
              <Plus className="w-4 h-4" strokeWidth={1.75} />
            </button>
          </div>
          <span className="text-sm font-bold tabular-nums text-[#0F172A] dark:text-[#F1F1F1]">
            25 GB
          </span>
        </div>

        {/* Row 2: Filled Storage */}
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-[#64748B] dark:text-[#AAAAAA]">
            Total Filled Storage
          </span>
          <span className="text-xs font-semibold tabular-nums text-[#0F172A] dark:text-[#F1F1F1]">
            {formatStorageSize(cloudUsage.storage_bytes)}
          </span>
        </div>

        {/* Row 3: Bandwidth Used */}
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-[#64748B] dark:text-[#AAAAAA]">
            Total Bandwidth Used
          </span>
          <span className="text-xs font-semibold tabular-nums text-[#0F172A] dark:text-[#F1F1F1]">
            {formatStorageSize(cloudUsage.bandwidth_bytes)}
          </span>
        </div>

        {/* Row 4: Full-Width 6px Health Progress Bar (0% completely empty when 0) */}
        <div className="w-full h-1.5 rounded-full bg-[#E5E7EB] dark:bg-[#27272A] overflow-hidden">
          {cloudTotalBytes > 0 && (
            <div
              className={`h-full rounded-full transition-all duration-300 ${getHealthBarColor(cloudUsagePct)}`}
              style={{ width: `${Math.max(0.5, cloudUsagePct)}%` }}
            />
          )}
        </div>

        {/* Row 5: Bottom-Center Clean Pill Button */}
        <div className="pt-1 flex justify-center">
          <button
            type="button"
            onClick={() => void openCleanCloudinaryModal()}
            className="mx-auto px-6 h-9 rounded-full border border-rose-500/30 bg-rose-500/10 text-rose-500 text-xs font-semibold hover:bg-rose-500/20 active:scale-[0.97] transition"
          >
            Clean
          </button>
        </div>
      </div>

      {/* ================================================================= */}
      {/* BOX 3 — API KEYS CARD                                             */}
      {/* ================================================================= */}
      <div className="rounded-2xl p-4 border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] space-y-3">
        {/* Row 1: Header */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-[15px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1]">
              API Keys
            </h2>
            <button
              type="button"
              onClick={() => openAddApiKeyModal(null)}
              aria-label="Add API Key"
              className="w-7 h-7 rounded-full border border-[#E5E7EB] dark:border-[#27272A] flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#222222] active:scale-[0.97] transition"
            >
              <Plus className="w-4 h-4" strokeWidth={1.75} />
            </button>
          </div>
          <span className="text-xs font-semibold tabular-nums px-2.5 py-1 rounded-full bg-[#F8F9FA] dark:bg-[#222222] border border-[#E5E7EB] dark:border-[#27272A] text-[#64748B] dark:text-[#AAAAAA]">
            {aiKeys.length} {aiKeys.length === 1 ? 'Key' : 'Keys'}
          </span>
        </div>

        {/* Saved Keys List */}
        {aiKeys.length === 0 ? (
          <div className="py-5 text-center">
            <p className="text-xs text-[#64748B] dark:text-[#AAAAAA]">No API keys added yet</p>
          </div>
        ) : (
          <div className="divide-y divide-[#E5E7EB] dark:divide-[#27272A]">
            {aiKeys.map((item, idx) => {
              const isLimitHit = item.status === 'limit_hit';
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedKeyForMenu(item)}
                  className="w-full py-3 flex items-center justify-between gap-2 hover:bg-[#F8F9FA] dark:hover:bg-[#222222] rounded-lg px-2 cursor-pointer text-left active:scale-[0.99] transition"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1] tabular-nums truncate">
                      {idx + 1}. {formatProviderName(item.provider)}
                    </span>
                    <span
                      className="inline-flex items-center gap-1 text-[11px] font-medium shrink-0"
                      title={isLimitHit ? 'Limit Hit today' : 'Active'}
                    >
                      <span
                        className={`w-2 h-2 rounded-full ${
                          isLimitHit ? 'bg-[#F59E0B]' : 'bg-[#10B981]'
                        }`}
                      />
                      <span
                        className={
                          isLimitHit
                            ? 'text-[#D97706] dark:text-[#F59E0B]'
                            : 'text-[#059669] dark:text-[#10B981]'
                        }
                      >
                        {isLimitHit ? 'Limit Hit' : 'Active'}
                      </span>
                    </span>
                  </div>
                  <span className="font-mono text-xs text-[#64748B] dark:text-[#AAAAAA] shrink-0">
                    {maskSecret(item.apiKey)}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* ================================================================= */}
      {/* POPUP 1A — FULL-SCREEN "Firebase Information" MODAL               */}
      {/* ================================================================= */}
      {fbInfoOpen && (
        <div className="fixed inset-0 z-50 bg-[#FFFFFF] dark:bg-[#0F0F0F] flex flex-col">
          {/* Sticky 56px Header */}
          <header className="sticky top-0 z-10 h-14 px-4 flex items-center justify-between border-b border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF]/95 dark:bg-[#0F0F0F]/95 backdrop-blur-md shrink-0">
            <h2 className="text-[16px] font-bold tracking-tight">Firebase Information</h2>
            <button
              type="button"
              onClick={() => !fbSaving && !fbTesting && setFbInfoOpen(false)}
              aria-label="Close"
              className="w-10 h-10 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#181818] active:scale-[0.97] transition"
            >
              <X className="w-5 h-5" strokeWidth={1.75} />
            </button>
          </header>

          {/* Multi-Firebase Tabs (ONLY when 2+ configs saved) */}
          {registry.firebase_profiles.length >= 2 && (
            <div className="border-b border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] px-4 py-2.5 overflow-x-auto no-scrollbar shrink-0">
              <div className="max-w-3xl mx-auto flex items-center gap-2">
                {registry.firebase_profiles.map((prof) => {
                  const isActiveLive = prof.id === registry.active_firebase_id;
                  const isSelected = !fbAddMode && prof.id === selectedFbTabId;
                  return (
                    <button
                      key={prof.id}
                      type="button"
                      onClick={() => {
                        setFbAddMode(false);
                        setSelectedFbTabId(prof.id);
                        setFbTestResult(null);
                        setFbRevealMap({});
                      }}
                      className={`shrink-0 h-9 px-3.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 border transition active:scale-[0.97] ${
                        isSelected
                          ? 'bg-[#2563EB] text-white border-[#2563EB]'
                          : 'bg-[#FFFFFF] dark:bg-[#0F0F0F] text-[#0F172A] dark:text-[#F1F1F1] border-[#E5E7EB] dark:border-[#27272A]'
                      }`}
                    >
                      {isActiveLive && (
                        <span
                          className={`w-2 h-2 rounded-full ${
                            isSelected ? 'bg-emerald-300' : 'bg-[#10B981]'
                          }`}
                        />
                      )}
                      <span>{prof.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Body: Key-Value Details List */}
          <div className="flex-1 overflow-y-auto px-4 py-4">
            <div className="max-w-3xl mx-auto rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] divide-y divide-[#E5E7EB] dark:divide-[#27272A]">
              {FIREBASE_FIELD_ROWS.map((field) => {
                const rawVal = fbAddMode
                  ? fbDraft[field.key]
                  : selectedFbProfile?.config[field.key] || '';
                const revealed = Boolean(fbRevealMap[field.key]);

                return (
                  <div
                    key={field.key}
                    className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <span className="text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA] sm:w-44 shrink-0">
                      {field.label}
                    </span>

                    {fbAddMode ? (
                      <input
                        type="text"
                        value={fbDraft[field.key]}
                        onChange={(e) => {
                          setFbDraft((prev) => ({ ...prev, [field.key]: e.target.value }));
                          setFbTestResult(null);
                        }}
                        placeholder={field.placeholder}
                        autoComplete="off"
                        className="flex-1 h-10 px-3 rounded-xl text-xs font-mono bg-[#F8F9FA] dark:bg-[#0F0F0F] border border-[#E5E7EB] dark:border-[#27272A] text-[#0F172A] dark:text-[#F1F1F1] focus:outline-none focus:border-[#2563EB] dark:focus:border-[#3B82F6]"
                      />
                    ) : (
                      <div className="flex items-center justify-between sm:justify-end gap-2 min-w-0 flex-1">
                        <span className="font-mono text-xs text-[#0F172A] dark:text-[#F1F1F1] break-all text-left sm:text-right">
                          {revealed ? rawVal || 'Not set' : maskSecret(rawVal)}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setFbRevealMap((prev) => ({
                              ...prev,
                              [field.key]: !prev[field.key],
                            }))
                          }
                          aria-label={revealed ? `Hide ${field.label}` : `Show ${field.label}`}
                          className="w-8 h-8 rounded-lg shrink-0 flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-[#F8F9FA] dark:hover:bg-[#222222] active:scale-[0.97] transition"
                        >
                          {revealed ? (
                            <EyeOff className="w-4 h-4" strokeWidth={1.75} />
                          ) : (
                            <Eye className="w-4 h-4" strokeWidth={1.75} />
                          )}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Bottom Sticky Action Area */}
          <div className="border-t border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] px-4 py-3.5 shrink-0">
            <div className="max-w-3xl mx-auto space-y-3">
              {fbTestResult && (
                <div
                  className={`rounded-xl px-3.5 py-2.5 text-xs leading-relaxed border ${
                    fbTestResult.ok
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                      : 'border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400'
                  }`}
                >
                  <p className="font-semibold">{fbTestResult.line1}</p>
                  <p className="opacity-90 mt-0.5">{fbTestResult.line2}</p>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={fbTesting || fbSaving}
                  onClick={() => {
                    if (fbAddMode) {
                      setFbAddMode(false);
                      setFbDraft(EMPTY_FIREBASE_DRAFT);
                      setFbTestResult(null);
                    } else {
                      setFbInfoOpen(false);
                    }
                  }}
                  className="h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#222222] text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1] active:scale-[0.97] transition disabled:opacity-50"
                >
                  Cancel
                </button>

                {fbAddMode ? (
                  fbTestResult?.ok ? (
                    <button
                      type="button"
                      disabled={fbSaving}
                      onClick={() => void handleSaveNewFirebase()}
                      className="h-11 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.97] transition disabled:opacity-60"
                    >
                      {fbSaving && <Loader2 className="w-4 h-4 animate-spin" />}
                      <span>{fbSaving ? 'Saving...' : 'Save'}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={fbTesting}
                      onClick={() => void handleTestNewFirebase()}
                      className="h-11 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.97] transition disabled:opacity-60"
                    >
                      {fbTesting && <Loader2 className="w-4 h-4 animate-spin" />}
                      <span>{fbTesting ? 'Testing...' : 'Test'}</span>
                    </button>
                  )
                ) : isViewingActiveFb ? (
                  <button
                    type="button"
                    onClick={() => {
                      setFbAddMode(true);
                      setFbDraft(EMPTY_FIREBASE_DRAFT);
                      setFbTestResult(null);
                    }}
                    className="h-11 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold active:scale-[0.97] transition"
                  >
                    New
                  </button>
                ) : fbTestResult?.ok && fbTestResult.checkedProfileId === selectedFbProfile?.id ? (
                  <button
                    type="button"
                    disabled={fbSaving}
                    onClick={() => void handleSwitchFirebase()}
                    className="h-11 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.97] transition disabled:opacity-60"
                  >
                    {fbSaving && <Loader2 className="w-4 h-4 animate-spin" />}
                    <span>{fbSaving ? 'Switching...' : 'Switch'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={fbTesting}
                    onClick={() => void handleCheckInactiveFirebase()}
                    className="h-11 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.97] transition disabled:opacity-60"
                  >
                    {fbTesting && <Loader2 className="w-4 h-4 animate-spin" />}
                    <span>{fbTesting ? 'Checking...' : 'Check'}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* POPUP 1B — FULL-SCREEN "Clean Firebase" MODAL                     */}
      {/* ================================================================= */}
      {cleanFbOpen && (
        <div className="fixed inset-0 z-50 bg-[#FFFFFF] dark:bg-[#0F0F0F] flex flex-col">
          {/* Header */}
          <header className="sticky top-0 z-10 h-14 px-3 flex items-center justify-between border-b border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF]/95 dark:bg-[#0F0F0F]/95 backdrop-blur-md shrink-0">
            <button
              type="button"
              onClick={() => !cleanFbDeleting && setCleanFbOpen(false)}
              aria-label="Close"
              className="w-10 h-10 rounded-full flex items-center justify-center hover:bg-[#F8F9FA] dark:hover:bg-[#181818] active:scale-[0.97] transition"
            >
              <X className="w-5 h-5" strokeWidth={1.75} />
            </button>
            <h2 className="text-[16px] font-bold tracking-tight">Clean Firebase</h2>
            <button
              type="button"
              onClick={() => setCleanFbFilterOpen((v) => !v)}
              aria-label="Filter by date"
              className={`w-10 h-10 rounded-full flex items-center justify-center active:scale-[0.97] transition ${
                cleanFbFilterOpen
                  ? 'bg-[#2563EB]/10 text-[#2563EB] dark:text-[#3B82F6]'
                  : 'hover:bg-[#F8F9FA] dark:hover:bg-[#181818]'
              }`}
            >
              <Filter className="w-5 h-5" strokeWidth={1.75} />
            </button>
          </header>

          {/* Filter Controls Bar */}
          {cleanFbFilterOpen && (
            <div className="border-b border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] px-4 py-3 shrink-0">
              <div className="max-w-3xl mx-auto space-y-2.5">
                {/* Date Filter Row */}
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="date"
                    value={cleanFbExactDate}
                    onChange={(e) => {
                      const val = e.target.value;
                      setCleanFbExactDate(val);
                      setCleanFbDateMode(val ? 'exact' : 'all');
                    }}
                    className="h-9 px-2.5 rounded-lg text-xs bg-[#FFFFFF] dark:bg-[#0F0F0F] border border-[#E5E7EB] dark:border-[#27272A] text-[#0F172A] dark:text-[#F1F1F1]"
                  />
                  {(
                    [
                      { id: '7d', label: 'Older 7d' },
                      { id: '15d', label: 'Older 15d' },
                      { id: '30d', label: 'Older 30d' },
                      { id: 'all', label: 'All' },
                    ] as const
                  ).map((chip) => {
                    const active = cleanFbDateMode === chip.id;
                    return (
                      <button
                        key={chip.id}
                        type="button"
                        onClick={() => {
                          setCleanFbDateMode(chip.id);
                          if (chip.id !== 'all') setCleanFbExactDate('');
                          if (chip.id === 'all') setCleanFbExactDate('');
                        }}
                        className={`h-8 px-3 rounded-full text-xs font-semibold border transition active:scale-[0.97] ${
                          active
                            ? 'bg-[#2563EB] text-white border-[#2563EB]'
                            : 'bg-[#FFFFFF] dark:bg-[#0F0F0F] text-[#64748B] dark:text-[#AAAAAA] border-[#E5E7EB] dark:border-[#27272A]'
                        }`}
                      >
                        {chip.label}
                      </button>
                    );
                  })}
                </div>

                {/* Category Chips + Select All */}
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {(
                      [
                        { id: 'all', label: 'All' },
                        { id: 'chat', label: 'Chat Messages' },
                        { id: 'notes_hw', label: 'Notes & HW' },
                        { id: 'activity', label: 'Activity Logs' },
                      ] as const
                    ).map((cat) => {
                      const active = cleanFbCategory === cat.id;
                      return (
                        <button
                          key={cat.id}
                          type="button"
                          onClick={() => setCleanFbCategory(cat.id)}
                          className={`h-8 px-3 rounded-full text-xs font-semibold border transition active:scale-[0.97] ${
                            active
                              ? 'bg-[#0F172A] dark:bg-[#F1F1F1] text-white dark:text-[#0F0F0F] border-transparent'
                              : 'bg-[#FFFFFF] dark:bg-[#0F0F0F] text-[#64748B] dark:text-[#AAAAAA] border-[#E5E7EB] dark:border-[#27272A]'
                          }`}
                        >
                          {cat.label}
                        </button>
                      );
                    })}
                  </div>

                  <button
                    type="button"
                    onClick={handleToggleSelectAllFb}
                    disabled={filteredCleanFbItems.length === 0}
                    className="h-8 px-3 rounded-lg text-xs font-semibold text-[#2563EB] dark:text-[#3B82F6] hover:bg-[#2563EB]/10 disabled:opacity-40 transition"
                  >
                    {allFilteredFbSelected ? 'Unselect All' : 'Select All'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Data Preview List */}
          <div className="flex-1 overflow-y-auto">
            <div className="max-w-3xl mx-auto">
              {cleanFbLoading ? (
                <div className="p-4 space-y-2.5">
                  {[0, 1, 2, 3].map((i) => (
                    <div
                      key={i}
                      className="h-14 rounded-xl skeleton-shimmer border border-[#E5E7EB] dark:border-[#27272A]"
                    />
                  ))}
                </div>
              ) : filteredCleanFbItems.length === 0 ? (
                <div className="p-10 text-center">
                  <p className="text-sm text-[#64748B] dark:text-[#AAAAAA]">
                    No matching Firebase records found.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-[#E5E7EB] dark:divide-[#27272A]">
                  {filteredCleanFbItems.map((item) => {
                    const checked = cleanFbSelectedIds.has(item.id);
                    const catLabel =
                      item.category === 'chat'
                        ? 'Chat'
                        : item.category === 'notes_hw'
                          ? 'Notes & HW'
                          : 'Activity';
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() =>
                          setCleanFbSelectedIds((prev) => {
                            const next = new Set(prev);
                            if (next.has(item.id)) next.delete(item.id);
                            else next.add(item.id);
                            return next;
                          })
                        }
                        className="w-full px-4 py-3 flex items-center gap-3 text-left hover:bg-[#F8F9FA] dark:hover:bg-[#181818] transition"
                      >
                        <span
                          className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition ${
                            checked
                              ? 'bg-[#2563EB] border-[#2563EB] text-white'
                              : 'border-[#CBD5E1] dark:border-[#3F3F46]'
                          }`}
                        >
                          {checked && <Check className="w-3.5 h-3.5" strokeWidth={2.5} />}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[#F1F5F9] dark:bg-[#27272A] text-[#475569] dark:text-[#D4D4D8] shrink-0">
                              {catLabel}
                            </span>
                            <p className="text-sm font-medium truncate text-[#0F172A] dark:text-[#F1F1F1]">
                              {item.title}
                            </p>
                          </div>
                          <p className="text-[11px] text-[#64748B] dark:text-[#AAAAAA] truncate mt-0.5">
                            {item.subtitle} · {item.date}
                          </p>
                        </div>
                        <span className="text-xs font-semibold tabular-nums text-[#64748B] dark:text-[#AAAAAA] shrink-0">
                          {formatKb(item.bytes)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Bottom Sticky Action Bar */}
          <div className="border-t border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] px-4 py-3 shrink-0">
            <div className="max-w-3xl mx-auto flex items-center justify-between gap-3">
              <div className="text-xs font-semibold tabular-nums text-[#64748B] dark:text-[#AAAAAA]">
                {selectedFbItemsList.length} items · {formatStorageSize(selectedFbBytesTotal)}
              </div>
              <button
                type="button"
                disabled={selectedFbItemsList.length === 0 || cleanFbDeleting}
                onClick={() => setCleanFbConfirmOpen(true)}
                className="h-10 px-6 rounded-xl bg-[#EF4444] hover:bg-[#DC2626] disabled:opacity-40 text-white text-sm font-semibold active:scale-[0.97] transition"
              >
                Clean
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Clean Firebase Confirm Popup */}
      {cleanFbConfirmOpen && (
        <div
          className="fixed inset-0 z-[60] bg-black/55 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !cleanFbDeleting && setCleanFbConfirmOpen(false)}
        >
          <div
            className="w-full max-w-[340px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1.5">
              <h3 className="text-base font-bold">Clean Firebase Data?</h3>
              <p className="text-xs text-[#64748B] dark:text-[#AAAAAA] leading-relaxed">
                This will permanently delete{' '}
                <span className="font-semibold text-[#0F172A] dark:text-[#F1F1F1] tabular-nums">
                  {selectedFbItemsList.length} items ({formatStorageSize(selectedFbBytesTotal)})
                </span>{' '}
                from live Firebase and the Student Website.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={cleanFbDeleting}
                onClick={() => setCleanFbConfirmOpen(false)}
                className="h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#222222] text-sm font-semibold active:scale-[0.97] transition"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={cleanFbDeleting}
                onClick={() => void handleConfirmCleanFirebase()}
                className="h-11 rounded-xl bg-[#EF4444] hover:bg-[#DC2626] text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.97] transition"
              >
                {cleanFbDeleting && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{cleanFbDeleting ? 'Cleaning...' : 'Delete'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* POPUP 2A — FULL-SCREEN "Cloudinary Information" MODAL             */}
      {/* ================================================================= */}
      {cloudInfoOpen && (
        <div className="fixed inset-0 z-50 bg-[#FFFFFF] dark:bg-[#0F0F0F] flex flex-col">
          <header className="sticky top-0 z-10 h-14 px-4 flex items-center justify-between border-b border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF]/95 dark:bg-[#0F0F0F]/95 backdrop-blur-md shrink-0">
            <h2 className="text-[16px] font-bold tracking-tight">Cloudinary Information</h2>
            <button
              type="button"
              onClick={() => !cloudSaving && !cloudTesting && setCloudInfoOpen(false)}
              aria-label="Close"
              className="w-10 h-10 rounded-full flex items-center justify-center hover:bg-[#F8F9FA] dark:hover:bg-[#181818] active:scale-[0.97] transition"
            >
              <X className="w-5 h-5" strokeWidth={1.75} />
            </button>
          </header>

          {/* Multi-Cloudinary Tabs (ONLY when 2+ configs exist) */}
          {registry.cloudinary_profiles.length >= 2 && (
            <div className="border-b border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] px-4 py-2.5 overflow-x-auto no-scrollbar shrink-0">
              <div className="max-w-3xl mx-auto flex items-center gap-2">
                {registry.cloudinary_profiles.map((prof) => {
                  const isActiveLive = prof.id === registry.active_cloudinary_id;
                  const isSelected = !cloudAddMode && prof.id === selectedCloudTabId;
                  return (
                    <button
                      key={prof.id}
                      type="button"
                      onClick={() => {
                        setCloudAddMode(false);
                        setSelectedCloudTabId(prof.id);
                        setCloudTestResult(null);
                        setCloudRevealMap({});
                      }}
                      className={`shrink-0 h-9 px-3.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 border transition active:scale-[0.97] ${
                        isSelected
                          ? 'bg-[#2563EB] text-white border-[#2563EB]'
                          : 'bg-[#FFFFFF] dark:bg-[#0F0F0F] text-[#0F172A] dark:text-[#F1F1F1] border-[#E5E7EB] dark:border-[#27272A]'
                      }`}
                    >
                      {isActiveLive && (
                        <span
                          className={`w-2 h-2 rounded-full ${
                            isSelected ? 'bg-emerald-300' : 'bg-[#10B981]'
                          }`}
                        />
                      )}
                      <span>{prof.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Body: Key-Value Details */}
          <div className="flex-1 overflow-y-auto px-4 py-4">
            <div className="max-w-3xl mx-auto rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] divide-y divide-[#E5E7EB] dark:divide-[#27272A]">
              {(
                [
                  {
                    key: 'cloudName',
                    label: 'Cloud Name',
                    placeholder: 'e.g. dxyz123abc',
                  },
                  {
                    key: 'uploadPreset',
                    label: 'Upload Preset',
                    placeholder: 'e.g. coaching_unsigned',
                  },
                  {
                    key: 'apiKey',
                    label: 'API Key (Optional)',
                    placeholder: 'Optional Cloudinary API Key',
                  },
                ] as const
              ).map((field) => {
                const rawVal = cloudAddMode
                  ? cloudDraft[field.key]
                  : selectedCloudProfile?.[field.key] || '';
                const revealed = Boolean(cloudRevealMap[field.key]);

                return (
                  <div
                    key={field.key}
                    className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <span className="text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA] sm:w-44 shrink-0">
                      {field.label}
                    </span>

                    {cloudAddMode ? (
                      <input
                        type="text"
                        value={cloudDraft[field.key]}
                        onChange={(e) => {
                          setCloudDraft((prev) => ({ ...prev, [field.key]: e.target.value }));
                          setCloudTestResult(null);
                        }}
                        placeholder={field.placeholder}
                        autoComplete="off"
                        className="flex-1 h-10 px-3 rounded-xl text-xs font-mono bg-[#F8F9FA] dark:bg-[#0F0F0F] border border-[#E5E7EB] dark:border-[#27272A] text-[#0F172A] dark:text-[#F1F1F1] focus:outline-none focus:border-[#2563EB] dark:focus:border-[#3B82F6]"
                      />
                    ) : (
                      <div className="flex items-center justify-between sm:justify-end gap-2 min-w-0 flex-1">
                        <span className="font-mono text-xs text-[#0F172A] dark:text-[#F1F1F1] break-all">
                          {revealed ? rawVal || 'Not set' : maskSecret(rawVal)}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setCloudRevealMap((prev) => ({
                              ...prev,
                              [field.key]: !prev[field.key],
                            }))
                          }
                          aria-label={revealed ? `Hide ${field.label}` : `Show ${field.label}`}
                          className="w-8 h-8 rounded-lg shrink-0 flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-[#F8F9FA] dark:hover:bg-[#222222] active:scale-[0.97] transition"
                        >
                          {revealed ? (
                            <EyeOff className="w-4 h-4" strokeWidth={1.75} />
                          ) : (
                            <Eye className="w-4 h-4" strokeWidth={1.75} />
                          )}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Bottom Sticky Actions */}
          <div className="border-t border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] px-4 py-3.5 shrink-0">
            <div className="max-w-3xl mx-auto space-y-3">
              {cloudTestResult && (
                <div
                  className={`rounded-xl px-3.5 py-2.5 text-xs leading-relaxed border ${
                    cloudTestResult.ok
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                      : 'border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400'
                  }`}
                >
                  <p className="font-semibold">{cloudTestResult.line1}</p>
                  <p className="opacity-90 mt-0.5">{cloudTestResult.line2}</p>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={cloudTesting || cloudSaving}
                  onClick={() => {
                    if (cloudAddMode) {
                      setCloudAddMode(false);
                      setCloudDraft({ cloudName: '', uploadPreset: '', apiKey: '' });
                      setCloudTestResult(null);
                    } else {
                      setCloudInfoOpen(false);
                    }
                  }}
                  className="h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#222222] text-sm font-semibold active:scale-[0.97] transition disabled:opacity-50"
                >
                  Cancel
                </button>

                {cloudAddMode ? (
                  cloudTestResult?.ok ? (
                    <button
                      type="button"
                      disabled={cloudSaving}
                      onClick={() => void handleSaveNewCloudinary()}
                      className="h-11 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.97] transition disabled:opacity-60"
                    >
                      {cloudSaving && <Loader2 className="w-4 h-4 animate-spin" />}
                      <span>{cloudSaving ? 'Saving...' : 'Save'}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={cloudTesting}
                      onClick={() => void handleTestNewCloudinary()}
                      className="h-11 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.97] transition disabled:opacity-60"
                    >
                      {cloudTesting && <Loader2 className="w-4 h-4 animate-spin" />}
                      <span>{cloudTesting ? 'Testing...' : 'Test'}</span>
                    </button>
                  )
                ) : isViewingActiveCloud ? (
                  <button
                    type="button"
                    onClick={() => {
                      setCloudAddMode(true);
                      setCloudDraft({ cloudName: '', uploadPreset: '', apiKey: '' });
                      setCloudTestResult(null);
                    }}
                    className="h-11 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold active:scale-[0.97] transition"
                  >
                    New
                  </button>
                ) : cloudTestResult?.ok &&
                  cloudTestResult.checkedProfileId === selectedCloudProfile?.id ? (
                  <button
                    type="button"
                    disabled={cloudSaving}
                    onClick={() => void handleSwitchCloudinary()}
                    className="h-11 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.97] transition disabled:opacity-60"
                  >
                    {cloudSaving && <Loader2 className="w-4 h-4 animate-spin" />}
                    <span>{cloudSaving ? 'Switching...' : 'Switch'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={cloudTesting}
                    onClick={() => void handleCheckInactiveCloudinary()}
                    className="h-11 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.97] transition disabled:opacity-60"
                  >
                    {cloudTesting && <Loader2 className="w-4 h-4 animate-spin" />}
                    <span>{cloudTesting ? 'Checking...' : 'Check'}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* POPUP 2B — FULL-SCREEN "Clean Cloudinary" MODAL                   */}
      {/* ================================================================= */}
      {cleanCloudOpen && (
        <div className="fixed inset-0 z-50 bg-[#FFFFFF] dark:bg-[#0F0F0F] flex flex-col">
          <header className="sticky top-0 z-10 h-14 px-3 flex items-center justify-between border-b border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF]/95 dark:bg-[#0F0F0F]/95 backdrop-blur-md shrink-0">
            <button
              type="button"
              onClick={() => !cleanCloudDeleting && setCleanCloudOpen(false)}
              aria-label="Close"
              className="w-10 h-10 rounded-full flex items-center justify-center hover:bg-[#F8F9FA] dark:hover:bg-[#181818] active:scale-[0.97] transition"
            >
              <X className="w-5 h-5" strokeWidth={1.75} />
            </button>
            <h2 className="text-[16px] font-bold tracking-tight">Clean Cloudinary</h2>
            <button
              type="button"
              onClick={() => setCleanCloudFilterOpen((v) => !v)}
              aria-label="Filter media"
              className={`w-10 h-10 rounded-full flex items-center justify-center active:scale-[0.97] transition ${
                cleanCloudFilterOpen
                  ? 'bg-[#2563EB]/10 text-[#2563EB] dark:text-[#3B82F6]'
                  : 'hover:bg-[#F8F9FA] dark:hover:bg-[#181818]'
              }`}
            >
              <Filter className="w-5 h-5" strokeWidth={1.75} />
            </button>
          </header>

          {cleanCloudFilterOpen && (
            <div className="border-b border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] px-4 py-3 shrink-0">
              <div className="max-w-3xl mx-auto space-y-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="date"
                    value={cleanCloudExactDate}
                    onChange={(e) => {
                      const val = e.target.value;
                      setCleanCloudExactDate(val);
                      setCleanCloudDateMode(val ? 'exact' : 'all');
                    }}
                    className="h-9 px-2.5 rounded-lg text-xs bg-[#FFFFFF] dark:bg-[#0F0F0F] border border-[#E5E7EB] dark:border-[#27272A] text-[#0F172A] dark:text-[#F1F1F1]"
                  />
                  {(
                    [
                      { id: '7d', label: 'Older 7d' },
                      { id: '15d', label: 'Older 15d' },
                      { id: '30d', label: 'Older 30d' },
                      { id: 'all', label: 'All' },
                    ] as const
                  ).map((chip) => {
                    const active = cleanCloudDateMode === chip.id;
                    return (
                      <button
                        key={chip.id}
                        type="button"
                        onClick={() => {
                          setCleanCloudDateMode(chip.id);
                          setCleanCloudExactDate('');
                        }}
                        className={`h-8 px-3 rounded-full text-xs font-semibold border transition active:scale-[0.97] ${
                          active
                            ? 'bg-[#2563EB] text-white border-[#2563EB]'
                            : 'bg-[#FFFFFF] dark:bg-[#0F0F0F] text-[#64748B] dark:text-[#AAAAAA] border-[#E5E7EB] dark:border-[#27272A]'
                        }`}
                      >
                        {chip.label}
                      </button>
                    );
                  })}
                </div>

                {/* Storage Lifecycle Audit Strip: 24h Replaced Profile Photos + 30d Chat Images & Audio */}
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setCleanCloudType('profile_photo');
                      setCleanCloudDateMode('all');
                      if (cloudLifecycleCounts.expiredProfileIds.length > 0) {
                        setCleanCloudSelectedIds(new Set(cloudLifecycleCounts.expiredProfileIds));
                      }
                    }}
                    className="rounded-xl px-2.5 py-2 border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#0F0F0F] text-left hover:border-[#2563EB] transition"
                  >
                    <p className="text-[10px] font-semibold text-[#64748B] dark:text-[#AAAAAA] leading-tight">
                      Replaced Profile Photos (&gt;24h)
                    </p>
                    <p className="text-sm font-bold tabular-nums text-[#0F172A] dark:text-[#F1F1F1] mt-0.5">
                      {cloudLifecycleCounts.expiredProfileIds.length}
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setCleanCloudType('chat_image');
                      setCleanCloudDateMode('30d');
                      if (cloudLifecycleCounts.expiredChatIds.length > 0) {
                        setCleanCloudSelectedIds(new Set(cloudLifecycleCounts.expiredChatIds));
                      }
                    }}
                    className="rounded-xl px-2.5 py-2 border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#0F0F0F] text-left hover:border-[#2563EB] transition"
                  >
                    <p className="text-[10px] font-semibold text-[#64748B] dark:text-[#AAAAAA] leading-tight">
                      Chat Images (&gt;30d)
                    </p>
                    <p className="text-sm font-bold tabular-nums text-[#0F172A] dark:text-[#F1F1F1] mt-0.5">
                      {cloudLifecycleCounts.expiredChatIds.length}
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setCleanCloudType('diagram_audio');
                      setCleanCloudDateMode('30d');
                      if (cloudLifecycleCounts.expiredAudioIds.length > 0) {
                        setCleanCloudSelectedIds(new Set(cloudLifecycleCounts.expiredAudioIds));
                      }
                    }}
                    className="rounded-xl px-2.5 py-2 border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#0F0F0F] text-left hover:border-[#2563EB] transition"
                  >
                    <p className="text-[10px] font-semibold text-[#64748B] dark:text-[#AAAAAA] leading-tight">
                      Studio Audio (&gt;30d)
                    </p>
                    <p className="text-sm font-bold tabular-nums text-[#0F172A] dark:text-[#F1F1F1] mt-0.5">
                      {cloudLifecycleCounts.expiredAudioIds.length}
                    </p>
                  </button>
                </div>

                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {(
                      [
                        { id: 'all', label: 'All' },
                        { id: 'profile_photo', label: 'Profile Photos' },
                        { id: 'chat_image', label: 'Chat Images' },
                        { id: 'diagram_audio', label: 'Studio Audio' },
                        { id: 'banner', label: 'Banners' },
                      ] as const
                    ).map((cat) => {
                      const active = cleanCloudType === cat.id;
                      return (
                        <button
                          key={cat.id}
                          type="button"
                          onClick={() => setCleanCloudType(cat.id)}
                          className={`h-8 px-3 rounded-full text-xs font-semibold border transition active:scale-[0.97] ${
                            active
                              ? 'bg-[#0F172A] dark:bg-[#F1F1F1] text-white dark:text-[#0F0F0F] border-transparent'
                              : 'bg-[#FFFFFF] dark:bg-[#0F0F0F] text-[#64748B] dark:text-[#AAAAAA] border-[#E5E7EB] dark:border-[#27272A]'
                          }`}
                        >
                          {cat.label}
                        </button>
                      );
                    })}
                  </div>

                  <button
                    type="button"
                    onClick={handleToggleSelectAllCloud}
                    disabled={filteredCleanCloudItems.length === 0}
                    className="h-8 px-3 rounded-lg text-xs font-semibold text-[#2563EB] dark:text-[#3B82F6] hover:bg-[#2563EB]/10 disabled:opacity-40 transition"
                  >
                    {allFilteredCloudSelected ? 'Unselect All' : 'Select All'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Media List */}
          <div className="flex-1 min-h-0 overflow-y-auto touch-pan-y">
            <div className="max-w-3xl mx-auto">
              {cleanCloudLoading ? (
                <div className="p-4 space-y-2.5">
                  {[0, 1, 2, 3].map((i) => (
                    <div
                      key={i}
                      className="h-16 rounded-xl skeleton-shimmer border border-[#E5E7EB] dark:border-[#27272A]"
                    />
                  ))}
                </div>
              ) : filteredCleanCloudItems.length === 0 ? (
                <div className="p-10 text-center">
                  <p className="text-sm text-[#64748B] dark:text-[#AAAAAA]">
                    No matching Cloudinary media references found.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-[#E5E7EB] dark:divide-[#27272A]">
                  {filteredCleanCloudItems.map((item) => {
                    const checked = cleanCloudSelectedIds.has(item.id);
                    const badgeLabel =
                      item.mediaType === 'banner'
                        ? 'Banner'
                        : item.mediaType === 'profile_photo'
                          ? 'Profile Photo'
                          : item.mediaType === 'diagram_audio'
                            ? 'Studio Audio'
                            : 'Chat Image';
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() =>
                          setCleanCloudSelectedIds((prev) => {
                            const next = new Set(prev);
                            if (next.has(item.id)) next.delete(item.id);
                            else next.add(item.id);
                            return next;
                          })
                        }
                        className="w-full px-4 py-3 flex items-center gap-3 text-left hover:bg-[#F8F9FA] dark:hover:bg-[#181818] transition"
                      >
                        <span
                          className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition ${
                            checked
                              ? 'bg-[#2563EB] border-[#2563EB] text-white'
                              : 'border-[#CBD5E1] dark:border-[#3F3F46]'
                          }`}
                        >
                          {checked && <Check className="w-3.5 h-3.5" strokeWidth={2.5} />}
                        </span>
                        {item.mediaType === 'diagram_audio' ? (
                          <div className="w-11 h-11 rounded-lg bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-500/20 flex items-center justify-center text-[10px] font-bold shrink-0">
                            MP3
                          </div>
                        ) : (
                          <img
                            src={item.imageUrl}
                            alt={item.title}
                            loading="lazy"
                            className="w-11 h-11 rounded-lg object-cover bg-[#F1F5F9] dark:bg-[#222222] border border-[#E5E7EB] dark:border-[#27272A] shrink-0"
                          />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[#F1F5F9] dark:bg-[#27272A] text-[#475569] dark:text-[#D4D4D8] shrink-0">
                              {badgeLabel}
                            </span>
                            <p className="text-sm font-medium truncate text-[#0F172A] dark:text-[#F1F1F1]">
                              {item.title}
                            </p>
                          </div>
                          <p className="text-[11px] text-[#64748B] dark:text-[#AAAAAA] mt-0.5">
                            {item.date}
                          </p>
                        </div>
                        <span className="text-xs font-semibold tabular-nums text-[#64748B] dark:text-[#AAAAAA] shrink-0">
                          {formatKb(item.bytes)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Bottom Sticky Bar + Open Cloudinary Media Link */}
          <div className="border-t border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] px-4 py-3 shrink-0">
            <div className="max-w-3xl mx-auto space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold tabular-nums text-[#64748B] dark:text-[#AAAAAA]">
                  {selectedCloudItemsList.length} items · {formatStorageSize(selectedCloudBytesTotal)}
                </span>
                <a
                  href="https://console.cloudinary.com/console/media_library"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#2563EB] dark:text-[#3B82F6] hover:underline"
                >
                  <span>Open Cloudinary Media</span>
                  <ExternalLink className="w-3.5 h-3.5" strokeWidth={1.75} />
                </a>
              </div>
              <button
                type="button"
                disabled={selectedCloudItemsList.length === 0 || cleanCloudDeleting}
                onClick={() => setCleanCloudConfirmOpen(true)}
                className="w-full h-11 rounded-xl bg-[#EF4444] hover:bg-[#DC2626] disabled:opacity-40 text-white text-sm font-semibold active:scale-[0.97] transition"
              >
                Clean Selected Media
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Clean Cloudinary Confirm Popup */}
      {cleanCloudConfirmOpen && (
        <div
          className="fixed inset-0 z-[60] bg-black/55 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !cleanCloudDeleting && setCleanCloudConfirmOpen(false)}
        >
          <div
            className="w-full max-w-[340px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1.5">
              <h3 className="text-base font-bold">Clean Cloudinary Media?</h3>
              <p className="text-xs text-[#64748B] dark:text-[#AAAAAA] leading-relaxed">
                This will immediately remove{' '}
                <span className="font-semibold text-[#0F172A] dark:text-[#F1F1F1] tabular-nums">
                  {selectedCloudItemsList.length} media references (
                  {formatStorageSize(selectedCloudBytesTotal)})
                </span>{' '}
                from live Firebase and the Student Website so bandwidth usage stops.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={cleanCloudDeleting}
                onClick={() => setCleanCloudConfirmOpen(false)}
                className="h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#222222] text-sm font-semibold active:scale-[0.97] transition"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={cleanCloudDeleting}
                onClick={() => void handleConfirmCleanCloudinary()}
                className="h-11 rounded-xl bg-[#EF4444] hover:bg-[#DC2626] text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.97] transition"
              >
                {cleanCloudDeleting && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{cleanCloudDeleting ? 'Cleaning...' : 'Delete'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* POPUP 3A — "Add API Key" / "Edit API Key" MODAL                   */}
      {/* ================================================================= */}
      {keyModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !keyTesting && !keySaving && setKeyModalOpen(false)}
        >
          <div
            className="w-full max-w-[420px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="h-14 px-4 flex items-center justify-between border-b border-[#E5E7EB] dark:border-[#27272A]">
              <h3 className="text-[15px] font-bold">
                {editingKeyRecord ? 'Edit API Key' : 'Add API Key'}
              </h3>
              <button
                type="button"
                disabled={keyTesting || keySaving}
                onClick={() => setKeyModalOpen(false)}
                aria-label="Close"
                className="w-9 h-9 rounded-full flex items-center justify-center hover:bg-[#F8F9FA] dark:hover:bg-[#222222] active:scale-[0.97] transition"
              >
                <X className="w-5 h-5" strokeWidth={1.75} />
              </button>
            </div>

            <div className="p-4 space-y-4">
              {/* 4 Provider Pills in 1 Row: Gemini | Groq | OpenRouter | Other */}
              <div className="grid grid-cols-4 gap-1.5">
                {(
                  [
                    { id: 'gemini', label: 'Gemini' },
                    { id: 'groq', label: 'Groq' },
                    { id: 'openrouter', label: 'OpenRouter' },
                    { id: 'other', label: 'Other' },
                  ] as const
                ).map((p) => {
                  const active = keyProvider === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        setKeyProvider(p.id);
                        setKeyBaseUrl(p.id === 'groq' ? GROQ_CHAT_ENDPOINT : '');
                        setKeyTestResult(null);
                      }}
                      className={`h-10 rounded-full text-[11px] font-semibold border transition active:scale-[0.97] px-1 truncate ${
                        active
                          ? 'bg-[#2563EB] text-white border-[#2563EB]'
                          : 'bg-[#F8F9FA] dark:bg-[#0F0F0F] text-[#0F172A] dark:text-[#F1F1F1] border-[#E5E7EB] dark:border-[#27272A]'
                      }`}
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>

              {/* Conditional Provider Base URL input for "Other" */}
              {keyProvider === 'other' && (
                <div>
                  <label
                    htmlFor="ai-provider-base-url"
                    className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
                  >
                    Provider Base URL
                  </label>
                  <input
                    id="ai-provider-base-url"
                    type="url"
                    value={keyBaseUrl}
                    onChange={(e) => {
                      const val = e.target.value;
                      setKeyBaseUrl(val);
                      if (val.toLowerCase().includes('api.groq.com')) {
                        setKeyProvider('groq');
                        setKeyBaseUrl(GROQ_CHAT_ENDPOINT);
                      }
                      setKeyTestResult(null);
                    }}
                    placeholder="https://api.example.com/v1/chat/completions"
                    autoComplete="off"
                    className="w-full h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#0F0F0F] px-3.5 text-sm focus:outline-none focus:border-[#2563EB] dark:focus:border-[#3B82F6]"
                  />
                </div>
              )}

              {/* Full-Width API Key Input */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label
                    htmlFor="ai-api-key-input"
                    className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA]"
                  >
                    {formatProviderName(keyProvider)} API Key
                  </label>
                  {keyProvider !== 'other' && (
                    <a
                      href={
                        keyProvider === 'groq'
                          ? 'https://console.groq.com/keys'
                          : keyProvider === 'openrouter'
                            ? 'https://openrouter.ai/keys'
                            : 'https://aistudio.google.com/app/apikey'
                      }
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#2563EB] dark:text-[#3B82F6] hover:underline"
                    >
                      <span>Get API Key</span>
                      <ExternalLink className="w-3 h-3" strokeWidth={1.75} />
                    </a>
                  )}
                </div>
                <input
                  id="ai-api-key-input"
                  type="text"
                  value={keySecretInput}
                  onChange={(e) => {
                    const val = e.target.value;
                    setKeySecretInput(val);
                    if (keyProvider === 'other' && val.trim().startsWith('gsk_')) {
                      setKeyProvider('groq');
                      setKeyBaseUrl(GROQ_CHAT_ENDPOINT);
                    }
                    setKeyTestResult(null);
                  }}
                  placeholder={
                    keyProvider === 'gemini'
                      ? 'AIzaSy...'
                      : keyProvider === 'groq'
                        ? 'gsk_...'
                        : keyProvider === 'openrouter'
                          ? 'sk-or-v1-...'
                          : 'sk-...'
                  }
                  autoComplete="off"
                  className="w-full h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#0F0F0F] px-3.5 text-sm font-mono focus:outline-none focus:border-[#2563EB] dark:focus:border-[#3B82F6]"
                />
              </div>

              {/* Crisp 1-Line Test Status */}
              {keyTestResult && (
                <p
                  className={`text-xs font-semibold ${
                    keyTestResult.ok
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  {keyTestResult.message}
                </p>
              )}

              {/* Bottom 2 Buttons */}
              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={keyTesting || keySaving}
                  onClick={() => setKeyModalOpen(false)}
                  className="h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#222222] text-sm font-semibold active:scale-[0.97] transition"
                >
                  Cancel
                </button>

                {keyTestResult?.ok ? (
                  <button
                    type="button"
                    disabled={keySaving}
                    onClick={() => void handleSaveApiKey()}
                    className="h-11 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.97] transition disabled:opacity-60"
                  >
                    {keySaving && <Loader2 className="w-4 h-4 animate-spin" />}
                    <span>{keySaving ? 'Saving...' : 'Save'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={keyTesting || !keySecretInput.trim()}
                    onClick={() => void handleTestApiKey()}
                    className="h-11 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.97] transition disabled:opacity-50"
                  >
                    {keyTesting && <Loader2 className="w-4 h-4 animate-spin" />}
                    <span>{keyTesting ? 'Testing...' : 'Test'}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Key Row Action Menu (Edit / Delete) */}
      {selectedKeyForMenu && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setSelectedKeyForMenu(null)}
        >
          <div
            className="w-full max-w-[320px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-4 space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div>
              <p className="text-sm font-bold">{formatProviderName(selectedKeyForMenu.provider)}</p>
              <p className="font-mono text-xs text-[#64748B] dark:text-[#AAAAAA] mt-0.5">
                {maskSecret(selectedKeyForMenu.apiKey)}
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => openAddApiKeyModal(selectedKeyForMenu)}
                className="h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#222222] text-sm font-semibold inline-flex items-center justify-center gap-1.5 active:scale-[0.97] transition"
              >
                <Pencil className="w-4 h-4" strokeWidth={1.75} />
                <span>Edit</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = selectedKeyForMenu;
                  setSelectedKeyForMenu(null);
                  setConfirmDeleteKey(target);
                }}
                className="h-11 rounded-xl bg-rose-500/10 text-rose-500 text-sm font-semibold inline-flex items-center justify-center gap-1.5 active:scale-[0.97] transition"
              >
                <Trash2 className="w-4 h-4" strokeWidth={1.75} />
                <span>Delete</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Key Confirm Popup */}
      {confirmDeleteKey && (
        <div
          className="fixed inset-0 z-[60] bg-black/55 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !deletingKey && setConfirmDeleteKey(null)}
        >
          <div
            className="w-full max-w-[340px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1.5">
              <h3 className="text-base font-bold">Delete API Key?</h3>
              <p className="text-xs text-[#64748B] dark:text-[#AAAAAA]">
                Permanently remove this {formatProviderName(confirmDeleteKey.provider)} key (
                <span className="font-mono">{maskSecret(confirmDeleteKey.apiKey)}</span>) from the
                failover pool?
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={deletingKey}
                onClick={() => setConfirmDeleteKey(null)}
                className="h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#222222] text-sm font-semibold active:scale-[0.97] transition"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingKey}
                onClick={() => void handleConfirmDeleteKey()}
                className="h-11 rounded-xl bg-[#EF4444] hover:bg-[#DC2626] text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.97] transition"
              >
                {deletingKey && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{deletingKey ? 'Deleting...' : 'Delete'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
