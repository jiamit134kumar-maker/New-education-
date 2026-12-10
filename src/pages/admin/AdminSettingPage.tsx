import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  ExternalLink,
  ImagePlus,
  Link2,
  Loader2,
  Lock,
  Menu,
  Pencil,
  Play,
  Plus,
  Square,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import type {
  AdminToolId,
  AdminUserSession,
  BannerTimingSlot,
  ClassDoc,
  LiveBanner,
  PromoBanner,
  StudioVoiceId,
  SubjectVoiceMap,
  TeacherRecord,
} from '../../types';
import { ADMIN_EMAIL } from '../../config';
import { dataService } from '../../lib/dataService';
import { compressImageFile, uploadImageToCloudinary } from '../../lib/cloudinary';
import {
  DEFAULT_SUBJECT_VOICES,
  FALLBACK_SUBJECT_LIST,
  normalizeStudioVoiceId,
  normalizeSubjectVoiceMap,
  resolveVoiceForSubject,
  STUDIO_VOICES,
} from '../../lib/subjectVoices';
import {
  stopStudioVoiceTestSample,
  testStudioVoiceSample,
} from '../../lib/studioVoiceEngine';
import { initVoiceEngine } from '../../lib/voiceNarrator';
import { MainBannerCard, resolveBannerSlots } from '../../components/MainBannerCard';
import { CustomSelect } from '../../components/CustomSelect';
import { AdminSystemApiTab } from './AdminSystemApiTab';
import { runWithOfflineRetryTimeout } from '../../lib/offlineAction';

interface AdminSettingPageProps {
  session: AdminUserSession;
  onOpenMenu: () => void;
  onClassesChanged?: () => Promise<void> | void;
  onSiteNameChanged?: (newSiteName: string) => void;
}

type SettingTabId = 'banner' | 'ownership' | 'web' | 'main_banner' | 'system_api';

const ALL_TOOL_OPTIONS: Array<{ id: AdminToolId; label: string }> = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'students', label: 'Student Management' },
  { id: 'upload', label: 'Upload Page' },
  { id: 'class_subject', label: 'Class & Subject Manager' },
  { id: 'group_chat', label: 'Group Chat Manager' },
  { id: 'setting', label: 'Setting' },
];

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const AdminSettingPage: React.FC<AdminSettingPageProps> = ({
  session,
  onOpenMenu,
  onClassesChanged,
  onSiteNameChanged,
}) => {
  const isMasterAdmin = session.role === 'master_admin';

  const visibleTabs = useMemo<Array<{ id: SettingTabId; label: string }>>(() => {
    if (isMasterAdmin) {
      return [
        { id: 'banner', label: 'Banner' },
        { id: 'ownership', label: 'Ownership' },
        { id: 'web', label: 'Web Setting' },
        { id: 'main_banner', label: 'Main Banner' },
        { id: 'system_api', label: 'System & API' },
      ];
    }
    // Hard Master-Admin Lock: Normal Teachers can ONLY see Banner and Main Banner
    return [
      { id: 'banner', label: 'Banner' },
      { id: 'main_banner', label: 'Main Banner' },
    ];
  }, [isMasterAdmin]);

  const [activeTab, setActiveTab] = useState<SettingTabId>('banner');
  const [toast, setToast] = useState<string | null>(null);

  // Enforce Master-Admin tab lock dynamically
  useEffect(() => {
    if (
      !isMasterAdmin &&
      (activeTab === 'ownership' || activeTab === 'web' || activeTab === 'system_api')
    ) {
      setActiveTab('banner');
    }
  }, [isMasterAdmin, activeTab]);

  const showToast = (msg: string) => {
    setToast(msg);
  };

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(t);
  }, [toast]);

  // =========================================================================
  // TAB 1: PROMO BANNERS STATE
  // =========================================================================
  const [promoBanners, setPromoBanners] = useState<PromoBanner[]>([]);
  const [bannersLoading, setBannersLoading] = useState(true);
  const bannerFileInputRef = useRef<HTMLInputElement | null>(null);
  const replaceBannerFileInputRef = useRef<HTMLInputElement | null>(null);

  // Full-Screen Banner Setup Popup (create or edit)
  const [bannerModalOpen, setBannerModalOpen] = useState(false);
  const [editingBanner, setEditingBanner] = useState<PromoBanner | null>(null);
  const [pickedFile, setPickedFile] = useState<File | null>(null);
  const [pickedPreviewUrl, setPickedPreviewUrl] = useState<string>('');
  const [bannerLinkInput, setBannerLinkInput] = useState('');
  const [bannerSaving, setBannerSaving] = useState(false);
  const [bannerUploadPct, setBannerUploadPct] = useState(0);
  const [bannerModalError, setBannerModalError] = useState<string | null>(null);

  // Saved Banner Action / Delete Confirm Modals
  const [selectedBannerForAction, setSelectedBannerForAction] = useState<PromoBanner | null>(null);
  const [confirmDeleteBanner, setConfirmDeleteBanner] = useState<PromoBanner | null>(null);
  const [deletingBanner, setDeletingBanner] = useState(false);

  // =========================================================================
  // TAB 2: OWNERSHIP (TEACHERS) STATE — MASTER ADMIN ONLY
  // =========================================================================
  const [teachers, setTeachers] = useState<TeacherRecord[]>([]);
  const [teachersLoading, setTeachersLoading] = useState(false);
  const [allClasses, setAllClasses] = useState<ClassDoc[]>([]);
  const [mailInput, setMailInput] = useState('');

  // Teacher Access Setup Popup
  const [teacherModalOpen, setTeacherModalOpen] = useState(false);
  const [editingTeacherRecord, setEditingTeacherRecord] = useState<TeacherRecord | null>(null);
  const [teacherEmailDraft, setTeacherEmailDraft] = useState('');
  const [teacherNameDraft, setTeacherNameDraft] = useState('');
  const [selectedClassIds, setSelectedClassIds] = useState<string[]>([]);
  const [selectedSubjectId, setSelectedSubjectId] = useState<string>('');
  const [selectedTools, setSelectedTools] = useState<AdminToolId[]>(['upload']);
  const [draftCheckedTools, setDraftCheckedTools] = useState<AdminToolId[]>(['upload']);

  // Collapsible dropdowns inside Teacher Access Setup Popup
  const [classDropdownOpen, setClassDropdownOpen] = useState(false);
  const [subjectDropdownOpen, setSubjectDropdownOpen] = useState(false);
  const [toolsDropdownOpen, setToolsDropdownOpen] = useState(false);

  // Inline + Add Class / + Add Subject inputs
  const [newClassName, setNewClassName] = useState('');
  const [addingClass, setAddingClass] = useState(false);
  const [newSubjectName, setNewSubjectName] = useState('');
  const [addingSubject, setAddingSubject] = useState(false);

  const [teacherSaving, setTeacherSaving] = useState(false);
  const [teacherModalError, setTeacherModalError] = useState<string | null>(null);

  // Added Teacher Action / Delete Confirm Modals
  const [selectedTeacherForAction, setSelectedTeacherForAction] = useState<TeacherRecord | null>(
    null
  );
  const [confirmDeleteTeacher, setConfirmDeleteTeacher] = useState<TeacherRecord | null>(null);
  const [deletingTeacher, setDeletingTeacher] = useState(false);

  // =========================================================================
  // TAB 3: WEB SETTING STATE — MASTER ADMIN ONLY
  // =========================================================================
  const [webLoading, setWebLoading] = useState(false);
  const [siteNameInput, setSiteNameInput] = useState('');
  const [newAdminPassword, setNewAdminPassword] = useState('');
  const [newWebsitePassword, setNewWebsitePassword] = useState('');
  const [showAdminPass, setShowAdminPass] = useState(false);
  const [showWebPass, setShowWebPass] = useState(false);
  const [openAdmission, setOpenAdmission] = useState(true);
  const [importantPassword, setImportantPassword] = useState(false);
  const [subjectVoices, setSubjectVoices] = useState<SubjectVoiceMap>({
    ...DEFAULT_SUBJECT_VOICES,
  });
  const [selectedVoiceSubject, setSelectedVoiceSubject] = useState<string>('Maths');
  const [selectedVoiceId, setSelectedVoiceId] = useState<StudioVoiceId>('Aoede');
  const [voiceSaving, setVoiceSaving] = useState(false);
  const [testingVoice, setTestingVoice] = useState(false);
  const [savedVoiceNotice, setSavedVoiceNotice] = useState<string | null>(null);
  const [webSaving, setWebSaving] = useState(false);
  const [webError, setWebError] = useState<string | null>(null);

  const voiceSubjectOptions = useMemo<string[]>(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    const canonicalSubjectKey = (raw: string): string => {
      const s = raw.toLowerCase().trim().replace(/[^a-z0-9\u0900-\u097f]+/g, ' ');
      if (/^(math|maths|mathematics|ganit|गणित)$/.test(s)) return 'maths';
      if (/^(science|sci|vigyan|विज्ञान)$/.test(s)) return 'science';
      if (/^(social science|social studies|sst|samajik|सामाजिक विज्ञान|सामाजिक)$/.test(s)) return 'social_science';
      if (/^(english|eng|अंग्रेजी|अंग्रेज़ी)$/.test(s)) return 'english';
      if (/^(hindi|हिन्दी|हिंदी)$/.test(s)) return 'hindi';
      if (/^(physics|phy|भौतिक|भौतिकी)$/.test(s)) return 'physics';
      if (/^(chemistry|chem|रसायन)$/.test(s)) return 'chemistry';
      if (/^(biology|bio|जीव विज्ञान|जीव)$/.test(s)) return 'biology';
      if (/^(sanskrit|संस्कृत)$/.test(s)) return 'sanskrit';
      if (/^(computer|comp|cs|it|कंप्यूटर)$/.test(s)) return 'computer';
      return s;
    };
    const pushUnique = (name?: string) => {
      const clean = (name || '').trim();
      if (!clean) return;
      const key = canonicalSubjectKey(clean);
      if (!key) return;
      if (!seen.has(key)) {
        seen.add(key);
        // Prefer crisp canonical label "Maths" over "Math"
        list.push(key === 'maths' && /^math$/i.test(clean) ? 'Maths' : clean);
      }
    };
    allClasses.forEach((cls) => {
      cls.subjects.forEach((sub) => pushUnique(sub.name));
    });
    FALLBACK_SUBJECT_LIST.forEach((sub) => pushUnique(sub));
    Object.keys(subjectVoices).forEach((sub) => pushUnique(sub));
    return list;
  }, [allClasses, subjectVoices]);

  useEffect(() => {
    if (voiceSubjectOptions.length > 0 && !voiceSubjectOptions.includes(selectedVoiceSubject)) {
      const first = voiceSubjectOptions[0];
      setSelectedVoiceSubject(first);
      setSelectedVoiceId(resolveVoiceForSubject(first, subjectVoices));
    }
  }, [voiceSubjectOptions, selectedVoiceSubject, subjectVoices]);

  // =========================================================================
  // TAB 4: MAIN BANNER STATE
  // =========================================================================
  const [liveBanner, setLiveBanner] = useState<LiveBanner | null>(null);
  const [mainBannerLoading, setMainBannerLoading] = useState(true);
  const [mainBannerModalOpen, setMainBannerModalOpen] = useState(false);
  const [draftTodayOpen, setDraftTodayOpen] = useState(true);
  const [draftSlots, setDraftSlots] = useState<BannerTimingSlot[]>([]);
  const [draftNotice, setDraftNotice] = useState('');
  const [mainBannerSaving, setMainBannerSaving] = useState(false);
  const [mainBannerError, setMainBannerError] = useState<string | null>(null);

  // =========================================================================
  // INITIAL DATA LOADS
  // =========================================================================
  useEffect(() => {
    let active = true;
    const loadCore = async () => {
      setBannersLoading(true);
      setMainBannerLoading(true);
      try {
        const [bannersList, bannerDoc] = await Promise.all([
          dataService.getPromoBanners(),
          dataService.getLiveBanner(),
        ]);
        if (!active) return;
        setPromoBanners(bannersList);
        setLiveBanner(bannerDoc);
      } finally {
        if (active) {
          setBannersLoading(false);
          setMainBannerLoading(false);
        }
      }
    };
    void loadCore();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!isMasterAdmin) return;
    let active = true;
    const loadMasterData = async () => {
      setTeachersLoading(true);
      setWebLoading(true);
      try {
        const [teacherList, classList, secCfg, bannerDoc] = await Promise.all([
          dataService.getTeachers(),
          dataService.getClassesList(),
          dataService.getSecurityConfig(),
          dataService.getLiveBanner(),
        ]);
        if (!active) return;
        setTeachers(teacherList);
        setAllClasses(classList);
        setSiteNameInput(secCfg.site_name || bannerDoc.site_name || 'Sankalp Coaching');
        setOpenAdmission(secCfg.open_admission !== false);
        setImportantPassword(Boolean(secCfg.entry_password_enabled));
        const normalizedVoices = normalizeSubjectVoiceMap(secCfg.subject_voices);
        setSubjectVoices(normalizedVoices);
        setSelectedVoiceId(resolveVoiceForSubject('Maths', normalizedVoices));
      } finally {
        if (active) {
          setTeachersLoading(false);
          setWebLoading(false);
        }
      }
    };
    initVoiceEngine();

    void loadMasterData();
    return () => {
      active = false;
      stopStudioVoiceTestSample();
    };
  }, [isMasterAdmin]);

  // Clean up object URL when modal closes or file changes
  useEffect(() => {
    return () => {
      if (pickedPreviewUrl && pickedPreviewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(pickedPreviewUrl);
      }
    };
  }, [pickedPreviewUrl]);

  // =========================================================================
  // TAB 1 HANDLERS: BANNER
  // =========================================================================
  const openNewBannerFromFile = (file: File) => {
    if (pickedPreviewUrl && pickedPreviewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(pickedPreviewUrl);
    }
    const objUrl = URL.createObjectURL(file);
    setEditingBanner(null);
    setPickedFile(file);
    setPickedPreviewUrl(objUrl);
    setBannerLinkInput('');
    setBannerUploadPct(0);
    setBannerModalError(null);
    setBannerModalOpen(true);
  };

  const handleBannerFilePicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    openNewBannerFromFile(file);
  };

  const handleReplaceBannerFilePicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (pickedPreviewUrl && pickedPreviewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(pickedPreviewUrl);
    }
    setPickedFile(file);
    setPickedPreviewUrl(URL.createObjectURL(file));
    setBannerModalError(null);
  };

  const openEditBannerModal = (banner: PromoBanner) => {
    setSelectedBannerForAction(null);
    setEditingBanner(banner);
    setPickedFile(null);
    setPickedPreviewUrl(banner.image_url);
    setBannerLinkInput(banner.link_url || '');
    setBannerUploadPct(0);
    setBannerModalError(null);
    setBannerModalOpen(true);
  };

  const closeBannerModal = () => {
    if (bannerSaving) return;
    setBannerModalOpen(false);
    setEditingBanner(null);
    setPickedFile(null);
    setBannerUploadPct(0);
    setBannerModalError(null);
  };

  const handleSaveBanner = async () => {
    if (bannerSaving) return;
    setBannerModalError(null);

    const trimmedLink = bannerLinkInput.trim();
    if (trimmedLink) {
      const normalized = dataService.normalizeOptionalLinkUrl(trimmedLink);
      if (!normalized) {
        setBannerModalError('Please enter a valid web link (e.g., youtube.com/...).');
        return;
      }
    }

    if (!pickedFile && !editingBanner?.image_url) {
      setBannerModalError('Please select a banner image.');
      return;
    }

    setBannerSaving(true);
    try {
      let imageUrl = editingBanner?.image_url || '';
      let publicId = editingBanner?.public_id;

      if (pickedFile) {
        setBannerUploadPct(8);
        const compressed = await compressImageFile(pickedFile, 1280, 0.78);
        setBannerUploadPct(18);
        const uploaded = await uploadImageToCloudinary(compressed.blob, (pct) => {
          setBannerUploadPct(Math.max(18, pct));
        });
        imageUrl = uploaded.secure_url;
        publicId = uploaded.public_id;
      }

      const saved = await dataService.savePromoBanner({
        id: editingBanner?.id,
        image_url: imageUrl,
        public_id: publicId,
        link_url: trimmedLink,
        created_at: editingBanner?.created_at,
      });

      setPromoBanners((prev) => {
        const next = [...prev.filter((b) => b.id !== saved.id), saved];
        return next.sort((a, b) => a.created_at - b.created_at);
      });

      setBannerModalOpen(false);
      setEditingBanner(null);
      setPickedFile(null);
      showToast(editingBanner ? 'Banner updated!' : 'Banner saved!');
    } catch (err) {
      setBannerModalError(err instanceof Error ? err.message : 'Failed to save banner.');
    } finally {
      setBannerSaving(false);
      setBannerUploadPct(0);
    }
  };

  const handleConfirmDeleteBanner = async () => {
    if (!confirmDeleteBanner || deletingBanner) return;
    setDeletingBanner(true);
    try {
      await dataService.deletePromoBanner(confirmDeleteBanner.id);
      setPromoBanners((prev) => prev.filter((b) => b.id !== confirmDeleteBanner.id));
      setConfirmDeleteBanner(null);
      showToast('Banner deleted');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to delete banner');
    } finally {
      setDeletingBanner(false);
    }
  };

  // =========================================================================
  // TAB 2 HANDLERS: OWNERSHIP (MASTER ADMIN ONLY)
  // =========================================================================
  const normalizedMailInput = mailInput.trim().toLowerCase();
  const isMailValidFormat = EMAIL_REGEX.test(normalizedMailInput);
  const isMailMasterAdmin =
    normalizedMailInput.length > 0 && normalizedMailInput === ADMIN_EMAIL.toLowerCase();

  // Unique subjects available across selected classes (or all classes if none selected yet)
  const availableSubjects = useMemo(() => {
    const sourceClasses =
      selectedClassIds.length > 0
        ? allClasses.filter((c) => selectedClassIds.includes(c.id))
        : allClasses;
    const map = new Map<string, { id: string; name: string }>();
    for (const cls of sourceClasses) {
      for (const s of cls.subjects) {
        if (!map.has(s.id)) {
          map.set(s.id, { id: s.id, name: s.name });
        }
      }
    }
    // Also preserve currently selected subject if newly created or existing
    if (selectedSubjectId && !map.has(selectedSubjectId)) {
      for (const cls of allClasses) {
        const found = cls.subjects.find((s) => s.id === selectedSubjectId);
        if (found) {
          map.set(found.id, { id: found.id, name: found.name });
          break;
        }
      }
    }
    return Array.from(map.values());
  }, [allClasses, selectedClassIds, selectedSubjectId]);

  const subjectNameLookup = useMemo(() => {
    const map = new Map<string, string>();
    for (const cls of allClasses) {
      for (const s of cls.subjects) {
        if (!map.has(s.id)) map.set(s.id, s.name);
      }
    }
    return map;
  }, [allClasses]);

  const classNameLookup = useMemo(() => {
    const map = new Map<string, string>();
    for (const cls of allClasses) {
      map.set(cls.id, cls.name);
    }
    return map;
  }, [allClasses]);

  const openTeacherModalForEmail = (rawEmail: string, existingRecord?: TeacherRecord | null) => {
    const cleanEmail = rawEmail.trim().toLowerCase();
    if (!EMAIL_REGEX.test(cleanEmail)) return;
    if (cleanEmail === ADMIN_EMAIL.toLowerCase()) return;

    const existing =
      existingRecord || teachers.find((t) => t.email.toLowerCase() === cleanEmail) || null;

    setEditingTeacherRecord(existing);
    setTeacherEmailDraft(cleanEmail);
    setTeacherNameDraft(existing?.name || '');
    setSelectedClassIds(existing?.allowedClasses || []);
    setSelectedSubjectId(existing?.assignedSubject || '');
    const initTools: AdminToolId[] =
      existing?.allowedTools && existing.allowedTools.length > 0
        ? existing.allowedTools
        : ['upload'];
    setSelectedTools(initTools);
    setDraftCheckedTools(initTools);
    setClassDropdownOpen(false);
    setSubjectDropdownOpen(false);
    setToolsDropdownOpen(false);
    setNewClassName('');
    setNewSubjectName('');
    setTeacherModalError(null);
    setSelectedTeacherForAction(null);
    setTeacherModalOpen(true);
  };

  const handleToggleClassId = (classId: string) => {
    setSelectedClassIds((prev) =>
      prev.includes(classId) ? prev.filter((id) => id !== classId) : [...prev, classId]
    );
  };

  const handleAddClassInline = async () => {
    const clean = newClassName.trim();
    if (!clean || addingClass) return;
    setAddingClass(true);
    setTeacherModalError(null);
    try {
      const created = await dataService.addClassLive(clean);
      setAllClasses((prev) => [...prev, created]);
      setSelectedClassIds((prev) => (prev.includes(created.id) ? prev : [...prev, created.id]));
      setNewClassName('');
      await onClassesChanged?.();
      showToast(`Added ${created.name}`);
    } catch (err) {
      setTeacherModalError(err instanceof Error ? err.message : 'Failed to add class.');
    } finally {
      setAddingClass(false);
    }
  };

  const handleAddSubjectInline = async () => {
    const clean = newSubjectName.trim();
    if (!clean || addingSubject) return;
    const targetClassIds =
      selectedClassIds.length > 0 ? selectedClassIds : allClasses.map((c) => c.id);
    if (targetClassIds.length === 0) {
      setTeacherModalError('Please add or select at least one class first.');
      return;
    }
    setAddingSubject(true);
    setTeacherModalError(null);
    try {
      const created = await dataService.addSubjectToClassesLive(targetClassIds, clean);
      const refreshedClasses = await dataService.getClassesList();
      setAllClasses(refreshedClasses);
      // STRICT SINGLE-SELECT: auto-select newly created subject as the 1 assigned subject
      setSelectedSubjectId(created.id);
      setNewSubjectName('');
      await onClassesChanged?.();
      showToast(`Added ${created.name}`);
    } catch (err) {
      setTeacherModalError(err instanceof Error ? err.message : 'Failed to add subject.');
    } finally {
      setAddingSubject(false);
    }
  };

  const handleToggleDraftTool = (toolId: AdminToolId) => {
    setDraftCheckedTools((prev) =>
      prev.includes(toolId) ? prev.filter((t) => t !== toolId) : [...prev, toolId]
    );
  };

  const handleConfirmAddTools = () => {
    setSelectedTools(draftCheckedTools);
    setToolsDropdownOpen(false);
  };

  const handleRemoveToolPill = (toolId: AdminToolId) => {
    setSelectedTools((prev) => prev.filter((t) => t !== toolId));
    setDraftCheckedTools((prev) => prev.filter((t) => t !== toolId));
  };

  const handleSaveTeacher = async () => {
    if (teacherSaving) return;
    setTeacherModalError(null);

    if (teacherNameDraft.trim().length < 2) {
      setTeacherModalError('Please enter the teacher name.');
      return;
    }
    if (selectedClassIds.length === 0) {
      setTeacherModalError('Please select at least one class.');
      return;
    }
    if (!selectedSubjectId) {
      setTeacherModalError('Please select one assigned subject.');
      return;
    }
    if (selectedTools.length === 0) {
      setTeacherModalError('Please add at least one Admin tool.');
      return;
    }

    setTeacherSaving(true);
    try {
      const saved = await dataService.saveTeacher({
        email: teacherEmailDraft,
        name: teacherNameDraft,
        allowedClasses: selectedClassIds,
        assignedSubject: selectedSubjectId,
        allowedTools: selectedTools,
        firstLoginDone: editingTeacherRecord?.firstLoginDone ?? false,
        createdAt: editingTeacherRecord?.createdAt,
      });

      setTeachers((prev) => {
        const filtered = prev.filter((t) => t.id !== saved.id);
        return [saved, ...filtered];
      });
      setMailInput('');
      setTeacherModalOpen(false);
      setEditingTeacherRecord(null);
      showToast(editingTeacherRecord ? 'Teacher access updated!' : 'Teacher added!');
    } catch (err) {
      setTeacherModalError(err instanceof Error ? err.message : 'Failed to save teacher.');
    } finally {
      setTeacherSaving(false);
    }
  };

  const handleConfirmDeleteTeacher = async () => {
    if (!confirmDeleteTeacher || deletingTeacher) return;
    setDeletingTeacher(true);
    try {
      await dataService.deleteTeacher(confirmDeleteTeacher.id);
      setTeachers((prev) => prev.filter((t) => t.id !== confirmDeleteTeacher.id));
      setConfirmDeleteTeacher(null);
      showToast('Teacher removed');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to remove teacher');
    } finally {
      setDeletingTeacher(false);
    }
  };

  // =========================================================================
  // TAB 3 HANDLERS: WEB SETTING (MASTER ADMIN ONLY)
  // =========================================================================
  const handleSaveWebSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (webSaving || !isMasterAdmin) return;
    setWebError(null);

    if (!siteNameInput.trim()) {
      setWebError('Website Name cannot be empty.');
      return;
    }
    if (newAdminPassword.trim() && newAdminPassword.trim().length < 4) {
      setWebError('Admin Password must be at least 4 characters.');
      return;
    }
    if (newWebsitePassword.trim() && newWebsitePassword.trim().length < 4) {
      setWebError('Website Password must be at least 4 characters.');
      return;
    }

    setWebSaving(true);
    try {
      const res = await runWithOfflineRetryTimeout(
        () =>
          dataService.saveWebSettings({
            siteName: siteNameInput,
            newAdminPassword: newAdminPassword.trim() || undefined,
            newWebsitePassword: newWebsitePassword.trim() || undefined,
            openAdmission,
            importantPassword,
            subjectVoices,
          }),
        { timeoutMs: 2500 }
      );
      setLiveBanner(res.banner);
      setSiteNameInput(res.banner.site_name);
      const nextVoices = normalizeSubjectVoiceMap(res.security.subject_voices);
      setSubjectVoices(nextVoices);
      setSelectedVoiceId(resolveVoiceForSubject(selectedVoiceSubject, nextVoices));
      setNewAdminPassword('');
      setNewWebsitePassword('');
      onSiteNameChanged?.(res.banner.site_name);
      showToast('Settings saved!');
    } catch (err) {
      setWebError(err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setWebSaving(false);
    }
  };

  const handleSelectVoiceSubject = (nextSubject: string) => {
    setSelectedVoiceSubject(nextSubject);
    setSelectedVoiceId(resolveVoiceForSubject(nextSubject, subjectVoices));
    setSavedVoiceNotice(null);
  };

  const handleSaveSubjectVoice = async () => {
    if (!isMasterAdmin || voiceSaving) return;
    const cleanVoice = normalizeStudioVoiceId(selectedVoiceId, 'Aoede');
    setVoiceSaving(true);
    setWebError(null);
    setSavedVoiceNotice(null);
    try {
      const updatedSec = await runWithOfflineRetryTimeout(
        () => dataService.saveSubjectVoice(selectedVoiceSubject, cleanVoice),
        { timeoutMs: 2500 }
      );
      const nextVoices = normalizeSubjectVoiceMap(updatedSec.subject_voices);
      setSubjectVoices(nextVoices);
      setSelectedVoiceId(resolveVoiceForSubject(selectedVoiceSubject, nextVoices));
      const msg = `Saved for ${selectedVoiceSubject}`;
      setSavedVoiceNotice(msg);
      showToast(msg);
    } catch (err) {
      setWebError(err instanceof Error ? err.message : 'Failed to save subject voice.');
    } finally {
      setVoiceSaving(false);
    }
  };

  const handleTestSubjectVoice = () => {
    if (testingVoice) {
      stopStudioVoiceTestSample();
      setTestingVoice(false);
      return;
    }
    setTestingVoice(true);
    void testStudioVoiceSample(selectedVoiceId, () => {
      setTestingVoice(false);
    });
  };

  // =========================================================================
  // TAB 4 HANDLERS: MAIN BANNER
  // =========================================================================
  const openEditMainBanner = () => {
    if (!liveBanner) return;
    setDraftTodayOpen(liveBanner.today_status === 'Open');
    setDraftSlots(resolveBannerSlots(liveBanner).map((s) => ({ ...s })));
    setDraftNotice(liveBanner.today_notice || '');
    setMainBannerError(null);
    setMainBannerModalOpen(true);
  };

  const handleUpdateSlot = (slotId: string, patch: Partial<BannerTimingSlot>) => {
    setDraftSlots((prev) => prev.map((s) => (s.id === slotId ? { ...s, ...patch } : s)));
  };

  const handleAddCustomSlot = () => {
    if (draftSlots.length >= 4) return;
    const defaultLabel = draftSlots.length === 2 ? 'Afternoon Class' : 'Night Class';
    const defaultTime = draftSlots.length === 2 ? '1:00 PM - 3:00 PM' : '7:30 PM - 9:00 PM';
    setDraftSlots((prev) => [
      ...prev,
      {
        id: `custom_${Date.now()}`,
        label: defaultLabel,
        enabled: true,
        timing: defaultTime,
        is_default: false,
      },
    ]);
  };

  const handleRemoveCustomSlot = (slotId: string) => {
    setDraftSlots((prev) => prev.filter((s) => s.id !== slotId));
  };

  const handleSaveMainBanner = async () => {
    if (!liveBanner || mainBannerSaving) return;
    setMainBannerError(null);

    const cleanedSlots = draftSlots.slice(0, 4).map((slot, idx) => ({
      ...slot,
      label: slot.label.trim() || `Class Slot ${idx + 1}`,
      timing: slot.timing.trim(),
    }));

    setMainBannerSaving(true);
    try {
      const updated = await runWithOfflineRetryTimeout(
        () =>
          dataService.saveLiveBanner({
            ...liveBanner,
            today_status: draftTodayOpen ? 'Open' : 'Closed',
            slots: cleanedSlots,
            today_notice: draftNotice.trim(),
            updated_at: Date.now(),
          }),
        { timeoutMs: 2500 }
      );
      setLiveBanner(updated);
      setMainBannerModalOpen(false);
      showToast('Main banner updated!');
    } catch (err) {
      setMainBannerError(err instanceof Error ? err.message : 'Failed to update main banner.');
    } finally {
      setMainBannerSaving(false);
    }
  };

  // =========================================================================
  // RENDER
  // =========================================================================
  return (
    <div className="min-h-screen bg-[#FFFFFF] dark:bg-[#0F0F0F] text-[#0F172A] dark:text-[#F1F1F1]">
      {/* Sticky 56px Frosted Header */}
      <header className="sticky top-0 z-30 h-14 px-3 flex items-center justify-between bg-[#FFFFFF]/90 dark:bg-[#0F0F0F]/90 backdrop-blur-md border-b border-[#E5E7EB] dark:border-[#27272A]">
        <button
          type="button"
          onClick={onOpenMenu}
          aria-label="Open menu"
          className="w-10 h-10 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#181818] active:scale-[0.97] transition"
        >
          <Menu className="w-5 h-5" strokeWidth={1.75} />
        </button>
        <h1 className="text-[16px] font-bold tracking-tight">Setting</h1>
        <div className="w-10" />
      </header>

      {/* Horizontal Scrollable Sub-Navigation Bar */}
      <nav
        aria-label="Setting sections"
        className="sticky top-14 z-20 flex overflow-x-auto no-scrollbar border-b border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] px-2"
      >
        <div className="w-full max-w-3xl mx-auto flex items-center gap-1">
          {visibleTabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`relative shrink-0 h-11 px-4 text-sm transition-colors whitespace-nowrap ${
                  active
                    ? 'text-[#2563EB] dark:text-[#3B82F6] font-semibold'
                    : 'text-[#64748B] dark:text-[#AAAAAA] font-medium hover:text-[#0F172A] dark:hover:text-[#F1F1F1]'
                }`}
              >
                {tab.label}
                {active && (
                  <span className="absolute left-3 right-3 bottom-0 h-[2.5px] rounded-t-full bg-[#2563EB] dark:bg-[#3B82F6]" />
                )}
              </button>
            );
          })}
        </div>
      </nav>

      {/* Main Content Container */}
      <main className="max-w-3xl mx-auto">
        {/* =============================================================== */}
        {/* TAB 1: BANNER                                                   */}
        {/* =============================================================== */}
        {activeTab === 'banner' && (
          <section className="pb-12">
            {/* Hidden Gallery File Pickers */}
            <input
              ref={bannerFileInputRef}
              type="file"
              accept="image/*"
              onChange={handleBannerFilePicked}
              className="hidden"
            />
            <input
              ref={replaceBannerFileInputRef}
              type="file"
              accept="image/*"
              onChange={handleReplaceBannerFilePicked}
              className="hidden"
            />

            {/* Full-Width + Upload Dropzone */}
            <div className="px-4 pt-4">
              <button
                type="button"
                onClick={() => bannerFileInputRef.current?.click()}
                className="w-full h-32 rounded-2xl border-2 border-dashed border-[#CBD5E1] dark:border-[#3F3F46] bg-[#F8F9FA] dark:bg-[#181818] hover:border-[#2563EB] dark:hover:border-[#3B82F6] flex flex-col items-center justify-center gap-2 transition active:scale-[0.98]"
              >
                <span className="w-11 h-11 rounded-full bg-[#2563EB]/10 dark:bg-[#3B82F6]/15 text-[#2563EB] dark:text-[#3B82F6] flex items-center justify-center">
                  <Plus className="w-6 h-6" strokeWidth={2} />
                </span>
                <span className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
                  Add Promotional Banner
                </span>
                <span className="text-xs text-[#64748B] dark:text-[#AAAAAA]">
                  Tap to choose an image from gallery
                </span>
              </button>
            </div>

            {/* Saved Banners Grid */}
            <div className="px-4 mt-5">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-[#64748B] dark:text-[#AAAAAA]">
                  Saved Banners
                </h2>
                <span className="text-xs font-medium tabular-nums text-[#64748B] dark:text-[#AAAAAA]">
                  {promoBanners.length}
                </span>
              </div>

              {bannersLoading ? (
                <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                  {[0, 1, 2].map((i) => (
                    <div
                      key={i}
                      className="h-28 rounded-2xl skeleton-shimmer border border-[#E5E7EB] dark:border-[#27272A]"
                    />
                  ))}
                </div>
              ) : promoBanners.length === 0 ? (
                <div className="rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] p-6 text-center">
                  <p className="text-sm font-medium text-[#64748B] dark:text-[#AAAAAA]">
                    No promotional banners added yet.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                  {promoBanners.map((banner) => (
                    <button
                      key={banner.id}
                      type="button"
                      onClick={() => setSelectedBannerForAction(banner)}
                      className="group relative rounded-2xl overflow-hidden border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] text-left active:scale-[0.98] transition"
                    >
                      <div className="aspect-[16/9] w-full overflow-hidden bg-[#F1F5F9] dark:bg-[#141416]">
                        <img
                          src={banner.image_url}
                          alt="Saved banner"
                          loading="lazy"
                          className="w-full h-full object-cover"
                        />
                      </div>
                      {banner.link_url && (
                        <div className="px-2.5 py-1.5 flex items-center gap-1.5 border-t border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818]">
                          <Link2 className="w-3.5 h-3.5 text-[#2563EB] dark:text-[#3B82F6] shrink-0" />
                          <span className="text-[11px] text-[#64748B] dark:text-[#AAAAAA] truncate">
                            {banner.link_url.replace(/^https?:\/\//i, '')}
                          </span>
                        </div>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </section>
        )}

        {/* =============================================================== */}
        {/* TAB 2: OWNERSHIP (MASTER ADMIN ONLY)                            */}
        {/* =============================================================== */}
        {activeTab === 'ownership' && isMasterAdmin && (
          <section className="pb-12">
            {/* Top Email Entry Card */}
            <div className="mx-4 mt-4 rounded-2xl p-4 border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] space-y-3">
              <div className="flex items-center gap-2">
                <UserPlus className="w-4 h-4 text-[#2563EB] dark:text-[#3B82F6]" strokeWidth={1.75} />
                <h2 className="text-sm font-semibold">Add Teacher Access</h2>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (isMailValidFormat && !isMailMasterAdmin) {
                    openTeacherModalForEmail(normalizedMailInput);
                  }
                }}
                className="space-y-3"
              >
                <input
                  type="email"
                  value={mailInput}
                  onChange={(e) => setMailInput(e.target.value)}
                  placeholder="Enter Mail ID"
                  autoComplete="off"
                  className="w-full h-11 px-3.5 rounded-xl text-sm bg-[#F8F9FA] dark:bg-[#0F0F0F] border border-[#E5E7EB] dark:border-[#27272A] text-[#0F172A] dark:text-[#F1F1F1] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#2563EB] dark:focus:border-[#3B82F6]"
                />

                {isMailMasterAdmin && (
                  <p className="text-xs font-medium text-[#EF4444]">
                    Master Admin already has full access
                  </p>
                )}

                {isMailValidFormat && !isMailMasterAdmin && (
                  <button
                    type="submit"
                    className="w-full h-11 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold active:scale-[0.98] transition"
                  >
                    Proceed
                  </button>
                )}
              </form>
            </div>

            {/* Added Teachers List */}
            <div className="px-4 mt-5">
              <div className="flex items-center justify-between mb-2.5">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-[#64748B] dark:text-[#AAAAAA]">
                  Added Teachers
                </h2>
                <span className="text-xs font-medium tabular-nums text-[#64748B] dark:text-[#AAAAAA]">
                  {teachers.length}
                </span>
              </div>

              {teachersLoading ? (
                <div className="space-y-2.5">
                  {[0, 1].map((i) => (
                    <div
                      key={i}
                      className="h-16 rounded-2xl skeleton-shimmer border border-[#E5E7EB] dark:border-[#27272A]"
                    />
                  ))}
                </div>
              ) : teachers.length === 0 ? (
                <div className="rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] p-6 text-center">
                  <p className="text-sm text-[#64748B] dark:text-[#AAAAAA]">
                    No teachers added yet. Enter a teacher&apos;s Gmail above to assign access.
                  </p>
                </div>
              ) : (
                <div className="rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] divide-y divide-[#E5E7EB] dark:divide-[#27272A] overflow-hidden">
                  {teachers.map((teacher) => {
                    const subjLabel =
                      subjectNameLookup.get(teacher.assignedSubject) || teacher.assignedSubject;
                    const clsSummary = teacher.allowedClasses
                      .map((id) => classNameLookup.get(id) || id)
                      .join(', ');
                    return (
                      <button
                        key={teacher.id}
                        type="button"
                        onClick={() => setSelectedTeacherForAction(teacher)}
                        className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-[#F8F9FA] dark:hover:bg-[#202020] active:scale-[0.99] transition"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1] truncate">
                              {teacher.name}
                            </span>
                            <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-[#2563EB]/10 dark:bg-[#3B82F6]/15 text-[#2563EB] dark:text-[#3B82F6]">
                              {subjLabel}
                            </span>
                          </div>
                          <p className="text-xs text-[#64748B] dark:text-[#AAAAAA] truncate mt-0.5">
                            {teacher.email}
                          </p>
                          {clsSummary && (
                            <p className="text-[11px] text-[#64748B] dark:text-[#AAAAAA] truncate mt-0.5">
                              {clsSummary}
                            </p>
                          )}
                        </div>
                        <Pencil
                          className="w-4 h-4 text-[#64748B] dark:text-[#AAAAAA] shrink-0"
                          strokeWidth={1.75}
                        />
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        )}

        {/* =============================================================== */}
        {/* TAB 3: WEB SETTING (MASTER ADMIN ONLY)                          */}
        {/* =============================================================== */}
        {activeTab === 'web' && isMasterAdmin && (
          <section className="px-4 py-4 pb-12">
            {webLoading ? (
              <div className="space-y-3">
                {[0, 1, 2, 3].map((i) => (
                  <div
                    key={i}
                    className="h-14 rounded-2xl skeleton-shimmer border border-[#E5E7EB] dark:border-[#27272A]"
                  />
                ))}
              </div>
            ) : (
              <form onSubmit={handleSaveWebSettings} className="space-y-4">
                <div className="rounded-2xl p-4 border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] space-y-4">
                  {/* Website Name */}
                  <div>
                    <label
                      htmlFor="web-site-name"
                      className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
                    >
                      Website Name
                    </label>
                    <input
                      id="web-site-name"
                      type="text"
                      value={siteNameInput}
                      onChange={(e) => setSiteNameInput(e.target.value)}
                      maxLength={80}
                      placeholder="Enter coaching website name"
                      className="w-full h-11 px-3.5 rounded-xl text-sm bg-[#F8F9FA] dark:bg-[#0F0F0F] border border-[#E5E7EB] dark:border-[#27272A] focus:outline-none focus:border-[#2563EB] dark:focus:border-[#3B82F6]"
                    />
                  </div>

                  {/* Admin Password */}
                  <div>
                    <label
                      htmlFor="web-admin-pass"
                      className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
                    >
                      Admin Password
                    </label>
                    <div className="relative">
                      <input
                        id="web-admin-pass"
                        type={showAdminPass ? 'text' : 'password'}
                        value={newAdminPassword}
                        onChange={(e) => setNewAdminPassword(e.target.value)}
                        autoComplete="new-password"
                        placeholder="Enter new Admin Password (leave blank to keep current)"
                        className="w-full h-11 pl-3.5 pr-11 rounded-xl text-sm bg-[#F8F9FA] dark:bg-[#0F0F0F] border border-[#E5E7EB] dark:border-[#27272A] focus:outline-none focus:border-[#2563EB] dark:focus:border-[#3B82F6]"
                      />
                      <button
                        type="button"
                        onClick={() => setShowAdminPass((v) => !v)}
                        aria-label={showAdminPass ? 'Hide password' : 'Show password'}
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 w-9 h-9 rounded-lg flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA]"
                      >
                        {showAdminPass ? (
                          <EyeOff className="w-4 h-4" strokeWidth={1.75} />
                        ) : (
                          <Eye className="w-4 h-4" strokeWidth={1.75} />
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Website Password */}
                  <div>
                    <label
                      htmlFor="web-site-pass"
                      className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
                    >
                      Website Password
                    </label>
                    <div className="relative">
                      <input
                        id="web-site-pass"
                        type={showWebPass ? 'text' : 'password'}
                        value={newWebsitePassword}
                        onChange={(e) => setNewWebsitePassword(e.target.value)}
                        autoComplete="new-password"
                        placeholder="Enter new Website Password (leave blank to keep current)"
                        className="w-full h-11 pl-3.5 pr-11 rounded-xl text-sm bg-[#F8F9FA] dark:bg-[#0F0F0F] border border-[#E5E7EB] dark:border-[#27272A] focus:outline-none focus:border-[#2563EB] dark:focus:border-[#3B82F6]"
                      />
                      <button
                        type="button"
                        onClick={() => setShowWebPass((v) => !v)}
                        aria-label={showWebPass ? 'Hide password' : 'Show password'}
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 w-9 h-9 rounded-lg flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA]"
                      >
                        {showWebPass ? (
                          <EyeOff className="w-4 h-4" strokeWidth={1.75} />
                        ) : (
                          <Eye className="w-4 h-4" strokeWidth={1.75} />
                        )}
                      </button>
                    </div>
                  </div>
                </div>

                {/* Toggle Controls Card */}
                <div className="rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] divide-y divide-[#E5E7EB] dark:divide-[#27272A]">
                  {/* Toggle 1: Open Admission */}
                  <div className="p-4 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
                        Open Admission
                      </p>
                      <p className="text-xs text-[#64748B] dark:text-[#AAAAAA] mt-0.5">
                        Allow new students to register via Google Sign-In
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={openAdmission}
                      onClick={() => setOpenAdmission((v) => !v)}
                      className={`relative shrink-0 w-12 h-7 rounded-full transition-colors ${
                        openAdmission
                          ? 'bg-[#2563EB] dark:bg-[#3B82F6]'
                          : 'bg-[#CBD5E1] dark:bg-[#3F3F46]'
                      }`}
                    >
                      <span
                        className={`block w-5 h-5 rounded-full bg-white shadow-sm transform transition-transform ${
                          openAdmission ? 'translate-x-6' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>

                  {/* Toggle 2: Important Password */}
                  <div className="p-4 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
                        Important Password
                      </p>
                      <p className="text-xs text-[#64748B] dark:text-[#AAAAAA] mt-0.5">
                        Require Website Password before Google Sign-In
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={importantPassword}
                      onClick={() => setImportantPassword((v) => !v)}
                      className={`relative shrink-0 w-12 h-7 rounded-full transition-colors ${
                        importantPassword
                          ? 'bg-[#2563EB] dark:bg-[#3B82F6]'
                          : 'bg-[#CBD5E1] dark:bg-[#3F3F46]'
                      }`}
                    >
                      <span
                        className={`block w-5 h-5 rounded-full bg-white shadow-sm transform transition-transform ${
                          importantPassword ? 'translate-x-6' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>
                </div>

                {/* Full-Width Horizontal Divider */}
                <div className="w-full border-t border-[#E5E7EB] dark:border-white/10 my-5" />

                {/* Choose Your Subject Voice (Subject-Wise 6-Voice Studio Mapper) */}
                <div className="space-y-3">
                  <div>
                    <h3 className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
                      Choose Your Subject Voice
                    </h3>
                    <p className="text-xs text-[#64748B] dark:text-[#AAAAAA] mt-0.5">
                      Assign a Female or Male Gemini Studio narrator voice per subject. Automatically pairs the matching 3D Hologram AI Teacher in the Diagram Studio.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {/* Left Dropdown: Subject */}
                    <div>
                      <label
                        htmlFor="web-voice-subject"
                        className="block text-[11px] font-semibold uppercase tracking-wide text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
                      >
                        Subject
                      </label>
                      <CustomSelect
                        id="web-voice-subject"
                        title="Choose Subject"
                        value={selectedVoiceSubject}
                        disabled={voiceSaving}
                        onChange={(val) => handleSelectVoiceSubject(val)}
                        options={voiceSubjectOptions.map((sub) => ({
                          value: sub,
                          label: sub,
                        }))}
                      />
                    </div>

                    {/* Right Dropdown: Voice */}
                    <div>
                      <label
                        htmlFor="web-voice-studio-id"
                        className="block text-[11px] font-semibold uppercase tracking-wide text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
                      >
                        Voice
                      </label>
                      <CustomSelect
                        id="web-voice-studio-id"
                        title="Choose Studio Voice"
                        value={selectedVoiceId}
                        disabled={voiceSaving}
                        onChange={(val) => {
                          setSelectedVoiceId(val as StudioVoiceId);
                          setSavedVoiceNotice(null);
                        }}
                        options={STUDIO_VOICES.map((voice) => ({
                          value: voice.id,
                          label: voice.label,
                        }))}
                      />
                    </div>
                  </div>

                  {/* Test + Save Actions */}
                  <div className="flex flex-wrap items-center gap-2.5 pt-1">
                    <button
                      type="button"
                      onClick={handleTestSubjectVoice}
                      className="h-10 px-4 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] hover:border-[#2563EB]/60 hover:text-[#2563EB] dark:hover:text-[#60A5FA] text-xs font-semibold inline-flex items-center gap-1.5 active:scale-[0.98] transition"
                    >
                      {testingVoice ? (
                        <>
                          <Square className="w-3 h-3 fill-current" strokeWidth={2} />
                          <span>Stop</span>
                        </>
                      ) : (
                        <>
                          <Play className="w-3 h-3 fill-current" strokeWidth={2} />
                          <span>Test</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      disabled={voiceSaving}
                      onClick={() => void handleSaveSubjectVoice()}
                      className="h-10 px-4 rounded-xl bg-[#0F172A] dark:bg-[#F1F1F1] text-white dark:text-[#0F172A] hover:opacity-90 disabled:opacity-60 text-xs font-semibold inline-flex items-center gap-1.5 active:scale-[0.98] transition"
                    >
                      {voiceSaving ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Check className="w-3.5 h-3.5" strokeWidth={2.25} />
                      )}
                      <span>{voiceSaving ? 'Saving...' : 'Save'}</span>
                    </button>

                    {savedVoiceNotice && (
                      <span className="text-xs font-semibold text-[#16A34A] dark:text-[#4ADE80] inline-flex items-center gap-1">
                        <Check className="w-3.5 h-3.5" strokeWidth={2.25} />
                        {savedVoiceNotice}
                      </span>
                    )}
                  </div>
                </div>

                {webError && <p className="text-xs font-medium text-[#EF4444] px-1">{webError}</p>}

                <button
                  type="submit"
                  disabled={webSaving}
                  className="w-full h-11 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition"
                >
                  {webSaving && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>{webSaving ? 'Saving...' : 'Save Settings'}</span>
                </button>
              </form>
            )}
          </section>
        )}

        {/* =============================================================== */}
        {/* TAB 4: MAIN BANNER                                              */}
        {/* =============================================================== */}
        {activeTab === 'main_banner' && (
          <section className="px-4 py-4 pb-12">
            {mainBannerLoading || !liveBanner ? (
              <div className="h-40 rounded-2xl skeleton-shimmer border border-[#E5E7EB] dark:border-[#27272A]" />
            ) : (
              <>
                <MainBannerCard banner={liveBanner} />

                <button
                  type="button"
                  onClick={openEditMainBanner}
                  className="mt-3.5 h-10 px-4 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] hover:bg-[#F8F9FA] dark:hover:bg-[#222222] text-sm font-semibold inline-flex items-center gap-2 active:scale-[0.97] transition"
                >
                  <Pencil className="w-4 h-4 text-[#2563EB] dark:text-[#3B82F6]" strokeWidth={1.75} />
                  <span>Edit</span>
                </button>
              </>
            )}
          </section>
        )}

        {/* =============================================================== */}
        {/* TAB 5: SYSTEM & API (MASTER ADMIN ONLY)                         */}
        {/* =============================================================== */}
        {activeTab === 'system_api' && isMasterAdmin && (
          <AdminSystemApiTab onToast={showToast} />
        )}
      </main>

      {/* ================================================================= */}
      {/* FULL-SCREEN BANNER SETUP POPUP (ADD / EDIT)                       */}
      {/* ================================================================= */}
      {bannerModalOpen && (
        <div className="fixed inset-0 z-50 bg-[#FFFFFF] dark:bg-[#0F0F0F] flex flex-col">
          <header className="h-14 px-3 flex items-center justify-between border-b border-[#E5E7EB] dark:border-[#27272A] shrink-0">
            <button
              type="button"
              onClick={closeBannerModal}
              disabled={bannerSaving}
              aria-label="Close"
              className="w-10 h-10 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#181818]"
            >
              <X className="w-5 h-5" strokeWidth={1.75} />
            </button>
            <h2 className="text-[15px] font-bold">
              {editingBanner ? 'Edit Banner' : 'Banner Setup'}
            </h2>
            <div className="w-10" />
          </header>

          <div className="flex-1 overflow-y-auto px-4 py-5 max-w-xl w-full mx-auto space-y-4">
            {/* Natural Aspect Ratio Image Preview */}
            <div className="rounded-2xl overflow-hidden border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] flex items-center justify-center">
              {pickedPreviewUrl ? (
                <img
                  src={pickedPreviewUrl}
                  alt="Banner preview"
                  className="w-full max-h-[48vh] object-contain"
                />
              ) : (
                <div className="h-44 flex items-center justify-center text-sm text-[#64748B]">
                  No image selected
                </div>
              )}
            </div>

            {/* Optional Change Image button */}
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => replaceBannerFileInputRef.current?.click()}
                disabled={bannerSaving}
                className="h-9 px-3.5 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] text-xs font-semibold inline-flex items-center gap-1.5 active:scale-[0.97] transition"
              >
                <ImagePlus className="w-4 h-4 text-[#2563EB] dark:text-[#3B82F6]" strokeWidth={1.75} />
                <span>Change Image</span>
              </button>
            </div>

            {/* Optional Link Input */}
            <div>
              <label
                htmlFor="banner-link-url"
                className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
              >
                Optional Link
              </label>
              <input
                id="banner-link-url"
                type="text"
                value={bannerLinkInput}
                onChange={(e) => setBannerLinkInput(e.target.value)}
                disabled={bannerSaving}
                placeholder="Optional link (e.g., youtube.com/...)"
                className="w-full h-11 px-3.5 rounded-xl text-sm bg-[#F8F9FA] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] focus:outline-none focus:border-[#2563EB] dark:focus:border-[#3B82F6]"
              />
            </div>

            {/* Upload Progress Bar */}
            {bannerSaving && bannerUploadPct > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs font-medium tabular-nums text-[#64748B] dark:text-[#AAAAAA]">
                  <span>Compressing &amp; uploading...</span>
                  <span>{bannerUploadPct}%</span>
                </div>
                <div className="h-2 w-full rounded-full bg-[#E5E7EB] dark:bg-[#27272A] overflow-hidden">
                  <div
                    className="h-full bg-[#2563EB] dark:bg-[#3B82F6] transition-all duration-150"
                    style={{ width: `${bannerUploadPct}%` }}
                  />
                </div>
              </div>
            )}

            {bannerModalError && (
              <p className="text-xs font-medium text-[#EF4444]">{bannerModalError}</p>
            )}

            <button
              type="button"
              onClick={handleSaveBanner}
              disabled={bannerSaving}
              className="w-full h-11 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition"
            >
              {bannerSaving && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{bannerSaving ? 'Saving...' : 'Save'}</span>
            </button>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* SAVED BANNER ACTION POPUP (EDIT / DELETE)                         */}
      {/* ================================================================= */}
      {selectedBannerForAction && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setSelectedBannerForAction(null)}
        >
          <div
            className="w-full max-w-[340px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-4 space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="aspect-[16/9] rounded-xl overflow-hidden bg-[#F8F9FA] dark:bg-[#141416] border border-[#E5E7EB] dark:border-[#27272A]">
              <img
                src={selectedBannerForAction.image_url}
                alt="Selected banner"
                className="w-full h-full object-cover"
              />
            </div>

            {selectedBannerForAction.link_url && (
              <a
                href={selectedBannerForAction.link_url}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1.5 text-xs text-[#2563EB] dark:text-[#3B82F6] truncate hover:underline"
              >
                <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{selectedBannerForAction.link_url}</span>
              </a>
            )}

            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => openEditBannerModal(selectedBannerForAction)}
                className="h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#222222] text-sm font-semibold inline-flex items-center justify-center gap-1.5 active:scale-[0.97] transition"
              >
                <Pencil className="w-4 h-4" strokeWidth={1.75} />
                <span>Edit</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = selectedBannerForAction;
                  setSelectedBannerForAction(null);
                  setConfirmDeleteBanner(target);
                }}
                className="h-11 rounded-xl bg-[#EF4444]/10 text-[#EF4444] text-sm font-semibold inline-flex items-center justify-center gap-1.5 active:scale-[0.97] transition"
              >
                <Trash2 className="w-4 h-4" strokeWidth={1.75} />
                <span>Delete</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* DELETE BANNER CONFIRM POPUP                                       */}
      {/* ================================================================= */}
      {confirmDeleteBanner && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !deletingBanner && setConfirmDeleteBanner(null)}
        >
          <div
            className="w-full max-w-[340px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div>
              <h3 className="text-base font-bold">Delete Banner?</h3>
              <p className="text-xs text-[#64748B] dark:text-[#AAAAAA] mt-1 leading-relaxed">
                This banner will be removed from the Student Home carousel immediately.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={deletingBanner}
                onClick={() => setConfirmDeleteBanner(null)}
                className="h-10 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] text-sm font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingBanner}
                onClick={handleConfirmDeleteBanner}
                className="h-10 rounded-xl bg-[#EF4444] text-white text-sm font-semibold flex items-center justify-center gap-1.5"
              >
                {deletingBanner && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>Delete</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TEACHER ACCESS SETUP POPUP (MASTER ADMIN ONLY)                    */}
      {/* ================================================================= */}
      {teacherModalOpen && isMasterAdmin && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-3"
          onClick={() => !teacherSaving && setTeacherModalOpen(false)}
        >
          <div
            className="w-[94%] max-w-[400px] max-h-[85vh] overflow-y-auto rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-[#0F172A] dark:text-[#F1F1F1]">
                  Select access permissions for this teacher
                </h3>
                <p className="text-xs text-[#64748B] dark:text-[#AAAAAA] truncate mt-0.5">
                  {teacherEmailDraft}
                </p>
              </div>
              <button
                type="button"
                disabled={teacherSaving}
                onClick={() => setTeacherModalOpen(false)}
                aria-label="Close"
                className="w-8 h-8 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] shrink-0"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>

            {/* Row 1: Enter Teacher Name */}
            <div>
              <label className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA] mb-1.5">
                Enter Teacher Name
              </label>
              <input
                type="text"
                value={teacherNameDraft}
                onChange={(e) => setTeacherNameDraft(e.target.value)}
                placeholder="e.g., Rahul Verma"
                maxLength={100}
                className="w-full h-11 px-3.5 rounded-xl text-sm bg-[#F8F9FA] dark:bg-[#0F0F0F] border border-[#E5E7EB] dark:border-[#27272A] focus:outline-none focus:border-[#2563EB] dark:focus:border-[#3B82F6]"
              />
            </div>

            {/* Row 2: Choose Class (Multi-Select + inline + Add Class) */}
            <div className="space-y-2">
              <label className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA]">
                Choose Class
              </label>
              <button
                type="button"
                onClick={() => {
                  setClassDropdownOpen((v) => !v);
                  setSubjectDropdownOpen(false);
                  setToolsDropdownOpen(false);
                }}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl text-sm bg-[#F8F9FA] dark:bg-[#0F0F0F] border border-[#E5E7EB] dark:border-[#27272A] flex items-center justify-between gap-2 text-left"
              >
                <span className="truncate text-[#0F172A] dark:text-[#F1F1F1]">
                  {selectedClassIds.length === 0
                    ? 'Select classes...'
                    : `${selectedClassIds.length} class${selectedClassIds.length > 1 ? 'es' : ''} selected`}
                </span>
                {classDropdownOpen ? (
                  <ChevronUp className="w-4 h-4 text-[#64748B] shrink-0" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-[#64748B] shrink-0" />
                )}
              </button>

              {selectedClassIds.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {selectedClassIds.map((cid) => (
                    <span
                      key={cid}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-[#2563EB]/10 dark:bg-[#3B82F6]/15 text-[#2563EB] dark:text-[#3B82F6]"
                    >
                      <span>{classNameLookup.get(cid) || cid}</span>
                      <button
                        type="button"
                        onClick={() => handleToggleClassId(cid)}
                        aria-label="Remove class"
                        className="hover:opacity-75"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              {classDropdownOpen && (
                <div className="rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#121212] p-2 space-y-1">
                  <div className="max-h-36 overflow-y-auto space-y-1">
                    {allClasses.map((cls) => {
                      const checked = selectedClassIds.includes(cls.id);
                      return (
                        <button
                          key={cls.id}
                          type="button"
                          onClick={() => handleToggleClassId(cls.id)}
                          className={`w-full h-9 px-2.5 rounded-lg flex items-center justify-between text-xs font-medium transition ${
                            checked
                              ? 'bg-[#2563EB]/10 text-[#2563EB] dark:text-[#3B82F6]'
                              : 'hover:bg-[#F8F9FA] dark:hover:bg-[#1E1E1E]'
                          }`}
                        >
                          <span>{cls.name}</span>
                          {checked && <Check className="w-3.5 h-3.5" strokeWidth={2.25} />}
                        </button>
                      );
                    })}
                  </div>

                  {/* Inline + Add Class */}
                  <div className="pt-2 mt-1 border-t border-[#E5E7EB] dark:border-[#27272A] flex items-center gap-1.5">
                    <input
                      type="text"
                      value={newClassName}
                      onChange={(e) => setNewClassName(e.target.value)}
                      placeholder="New class name (e.g., Class 12)"
                      className="flex-1 h-9 px-2.5 rounded-lg text-xs bg-[#F8F9FA] dark:bg-[#0F0F0F] border border-[#E5E7EB] dark:border-[#27272A] focus:outline-none focus:border-[#2563EB]"
                    />
                    <button
                      type="button"
                      disabled={addingClass || !newClassName.trim()}
                      onClick={handleAddClassInline}
                      className="h-9 px-2.5 rounded-lg bg-[#2563EB] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1 shrink-0"
                    >
                      {addingClass ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Plus className="w-3.5 h-3.5" />
                      )}
                      <span>Add Class</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Row 3: Choose Subject (STRICT SINGLE-SELECT + inline + Add Subject) */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA]">
                  Choose Subject
                </label>
                <span className="inline-flex items-center gap-1 text-[11px] text-[#64748B] dark:text-[#AAAAAA]">
                  <Lock className="w-3 h-3" /> Single subject only
                </span>
              </div>

              <button
                type="button"
                onClick={() => {
                  setSubjectDropdownOpen((v) => !v);
                  setClassDropdownOpen(false);
                  setToolsDropdownOpen(false);
                }}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl text-sm bg-[#F8F9FA] dark:bg-[#0F0F0F] border border-[#E5E7EB] dark:border-[#27272A] flex items-center justify-between gap-2 text-left"
              >
                <span className="truncate text-[#0F172A] dark:text-[#F1F1F1]">
                  {selectedSubjectId
                    ? subjectNameLookup.get(selectedSubjectId) || selectedSubjectId
                    : 'Select one subject...'}
                </span>
                {subjectDropdownOpen ? (
                  <ChevronUp className="w-4 h-4 text-[#64748B] shrink-0" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-[#64748B] shrink-0" />
                )}
              </button>

              {subjectDropdownOpen && (
                <div className="rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#121212] p-2 space-y-1">
                  <div className="max-h-36 overflow-y-auto space-y-1">
                    {availableSubjects.map((subj) => {
                      const active = selectedSubjectId === subj.id;
                      return (
                        <button
                          key={subj.id}
                          type="button"
                          onClick={() => {
                            setSelectedSubjectId(subj.id);
                            setSubjectDropdownOpen(false);
                          }}
                          className={`w-full h-9 px-2.5 rounded-lg flex items-center justify-between text-xs font-medium transition ${
                            active
                              ? 'bg-[#2563EB]/10 text-[#2563EB] dark:text-[#3B82F6]'
                              : 'hover:bg-[#F8F9FA] dark:hover:bg-[#1E1E1E]'
                          }`}
                        >
                          <span>{subj.name}</span>
                          {active && <Check className="w-3.5 h-3.5" strokeWidth={2.25} />}
                        </button>
                      );
                    })}
                    {availableSubjects.length === 0 && (
                      <p className="text-xs text-[#64748B] px-2 py-2">
                        No subjects in selected classes yet. Add one below.
                      </p>
                    )}
                  </div>

                  {/* Inline + Add Subject */}
                  <div className="pt-2 mt-1 border-t border-[#E5E7EB] dark:border-[#27272A] flex items-center gap-1.5">
                    <input
                      type="text"
                      value={newSubjectName}
                      onChange={(e) => setNewSubjectName(e.target.value)}
                      placeholder="New subject (e.g., Physics)"
                      className="flex-1 h-9 px-2.5 rounded-lg text-xs bg-[#F8F9FA] dark:bg-[#0F0F0F] border border-[#E5E7EB] dark:border-[#27272A] focus:outline-none focus:border-[#2563EB]"
                    />
                    <button
                      type="button"
                      disabled={addingSubject || !newSubjectName.trim()}
                      onClick={handleAddSubjectInline}
                      className="h-9 px-2.5 rounded-lg bg-[#2563EB] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1 shrink-0"
                    >
                      {addingSubject ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Plus className="w-3.5 h-3.5" />
                      )}
                      <span>Add Subject</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Row 4: Choose Tools (Multi-Select + Add button) */}
            <div className="space-y-2">
              <label className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA]">
                Choose Tools
              </label>

              <button
                type="button"
                onClick={() => {
                  setDraftCheckedTools(selectedTools);
                  setToolsDropdownOpen((v) => !v);
                  setClassDropdownOpen(false);
                  setSubjectDropdownOpen(false);
                }}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl text-sm bg-[#F8F9FA] dark:bg-[#0F0F0F] border border-[#E5E7EB] dark:border-[#27272A] flex items-center justify-between gap-2 text-left"
              >
                <span className="truncate text-[#0F172A] dark:text-[#F1F1F1]">
                  {selectedTools.length === 0
                    ? 'Select admin tools...'
                    : `${selectedTools.length} tool${selectedTools.length > 1 ? 's' : ''} added`}
                </span>
                {toolsDropdownOpen ? (
                  <ChevronUp className="w-4 h-4 text-[#64748B] shrink-0" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-[#64748B] shrink-0" />
                )}
              </button>

              {selectedTools.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {selectedTools.map((tid) => {
                    const toolLabel = ALL_TOOL_OPTIONS.find((o) => o.id === tid)?.label || tid;
                    return (
                      <span
                        key={tid}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-[#F1F5F9] dark:bg-[#242424] text-[#0F172A] dark:text-[#F1F1F1]"
                      >
                        <span>{toolLabel}</span>
                        <button
                          type="button"
                          onClick={() => handleRemoveToolPill(tid)}
                          aria-label={`Remove ${toolLabel}`}
                          className="text-[#64748B] hover:text-[#EF4444]"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    );
                  })}
                </div>
              )}

              {toolsDropdownOpen && (
                <div className="rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#121212] p-2 space-y-1">
                  {ALL_TOOL_OPTIONS.map((tool) => {
                    const checked = draftCheckedTools.includes(tool.id);
                    return (
                      <button
                        key={tool.id}
                        type="button"
                        onClick={() => handleToggleDraftTool(tool.id)}
                        className={`w-full h-9 px-2.5 rounded-lg flex items-center justify-between text-xs font-medium transition ${
                          checked
                            ? 'bg-[#2563EB]/10 text-[#2563EB] dark:text-[#3B82F6]'
                            : 'hover:bg-[#F8F9FA] dark:hover:bg-[#1E1E1E]'
                        }`}
                      >
                        <span>{tool.label}</span>
                        <span
                          className={`w-4 h-4 rounded border flex items-center justify-center ${
                            checked
                              ? 'bg-[#2563EB] border-[#2563EB] text-white'
                              : 'border-[#CBD5E1] dark:border-[#3F3F46]'
                          }`}
                        >
                          {checked && <Check className="w-3 h-3" strokeWidth={2.5} />}
                        </span>
                      </button>
                    );
                  })}

                  <div className="pt-2 mt-1 border-t border-[#E5E7EB] dark:border-[#27272A] flex justify-end">
                    <button
                      type="button"
                      onClick={handleConfirmAddTools}
                      className="h-8 px-4 rounded-lg bg-[#2563EB] text-white text-xs font-semibold active:scale-[0.97] transition"
                    >
                      Add
                    </button>
                  </div>
                </div>
              )}
            </div>

            {teacherModalError && (
              <p className="text-xs font-medium text-[#EF4444]">{teacherModalError}</p>
            )}

            <button
              type="button"
              disabled={teacherSaving}
              onClick={handleSaveTeacher}
              className="w-full h-11 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition"
            >
              {teacherSaving && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{teacherSaving ? 'Saving...' : 'Save'}</span>
            </button>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* ADDED TEACHER ACTION POPUP (EDIT / DELETE)                        */}
      {/* ================================================================= */}
      {selectedTeacherForAction && isMasterAdmin && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setSelectedTeacherForAction(null)}
        >
          <div
            className="w-full max-w-[340px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div>
              <h3 className="text-base font-bold">{selectedTeacherForAction.name}</h3>
              <p className="text-xs text-[#64748B] dark:text-[#AAAAAA] mt-0.5 truncate">
                {selectedTeacherForAction.email}
              </p>
              <p className="text-xs text-[#64748B] dark:text-[#AAAAAA] mt-2">
                Subject:{' '}
                <span className="font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
                  {subjectNameLookup.get(selectedTeacherForAction.assignedSubject) ||
                    selectedTeacherForAction.assignedSubject}
                </span>
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() =>
                  openTeacherModalForEmail(selectedTeacherForAction.email, selectedTeacherForAction)
                }
                className="h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#222222] text-sm font-semibold inline-flex items-center justify-center gap-1.5"
              >
                <Pencil className="w-4 h-4" strokeWidth={1.75} />
                <span>Edit</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = selectedTeacherForAction;
                  setSelectedTeacherForAction(null);
                  setConfirmDeleteTeacher(target);
                }}
                className="h-11 rounded-xl bg-[#EF4444]/10 text-[#EF4444] text-sm font-semibold inline-flex items-center justify-center gap-1.5"
              >
                <Trash2 className="w-4 h-4" strokeWidth={1.75} />
                <span>Delete</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* DELETE TEACHER CONFIRM POPUP                                      */}
      {/* ================================================================= */}
      {confirmDeleteTeacher && isMasterAdmin && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !deletingTeacher && setConfirmDeleteTeacher(null)}
        >
          <div
            className="w-full max-w-[340px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div>
              <h3 className="text-base font-bold">Remove Teacher?</h3>
              <p className="text-xs text-[#64748B] dark:text-[#AAAAAA] mt-1 leading-relaxed">
                {confirmDeleteTeacher.name} ({confirmDeleteTeacher.email}) will immediately lose
                Admin Panel access.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={deletingTeacher}
                onClick={() => setConfirmDeleteTeacher(null)}
                className="h-10 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] text-sm font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingTeacher}
                onClick={handleConfirmDeleteTeacher}
                className="h-10 rounded-xl bg-[#EF4444] text-white text-sm font-semibold flex items-center justify-center gap-1.5"
              >
                {deletingTeacher && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>Delete</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* EDIT MAIN BANNER POPUP                                            */}
      {/* ================================================================= */}
      {mainBannerModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-3"
          onClick={() => !mainBannerSaving && setMainBannerModalOpen(false)}
        >
          <div
            className="w-[94%] max-w-[380px] max-h-[85vh] overflow-y-auto rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold">Edit Main Banner</h3>
              <button
                type="button"
                disabled={mainBannerSaving}
                onClick={() => setMainBannerModalOpen(false)}
                aria-label="Close"
                className="w-8 h-8 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-[#F8F9FA] dark:hover:bg-[#242424]"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>

            {/* Today Open Yes/No */}
            <div className="flex items-center justify-between p-3 rounded-xl bg-[#F8F9FA] dark:bg-[#0F0F0F] border border-[#E5E7EB] dark:border-[#27272A]">
              <span className="text-sm font-semibold">Today Open</span>
              <div className="inline-flex rounded-lg p-0.5 bg-[#E5E7EB] dark:bg-[#27272A]">
                <button
                  type="button"
                  onClick={() => setDraftTodayOpen(true)}
                  className={`px-3 py-1 rounded-md text-xs font-semibold transition ${
                    draftTodayOpen
                      ? 'bg-[#10B981] text-white'
                      : 'text-[#64748B] dark:text-[#AAAAAA]'
                  }`}
                >
                  Yes
                </button>
                <button
                  type="button"
                  onClick={() => setDraftTodayOpen(false)}
                  className={`px-3 py-1 rounded-md text-xs font-semibold transition ${
                    !draftTodayOpen
                      ? 'bg-[#EF4444] text-white'
                      : 'text-[#64748B] dark:text-[#AAAAAA]'
                  }`}
                >
                  No
                </button>
              </div>
            </div>

            {/* Timing Slots (Up to 4 max) */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-[#64748B] dark:text-[#AAAAAA]">
                  Class Timings
                </span>
                {draftSlots.length < 4 && (
                  <button
                    type="button"
                    onClick={handleAddCustomSlot}
                    className="h-7 px-2.5 rounded-lg bg-[#2563EB]/10 dark:bg-[#3B82F6]/15 text-[#2563EB] dark:text-[#3B82F6] text-xs font-semibold inline-flex items-center gap-1 active:scale-[0.97] transition"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add</span>
                  </button>
                )}
              </div>

              {draftSlots.map((slot) => (
                <div
                  key={slot.id}
                  className="p-3 rounded-xl bg-[#F8F9FA] dark:bg-[#0F0F0F] border border-[#E5E7EB] dark:border-[#27272A] space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    {slot.is_default ? (
                      <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
                        {slot.label}
                      </span>
                    ) : (
                      <input
                        type="text"
                        value={slot.label}
                        onChange={(e) => handleUpdateSlot(slot.id, { label: e.target.value })}
                        placeholder="Slot name"
                        maxLength={32}
                        className="flex-1 h-8 px-2.5 rounded-lg text-xs font-semibold bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] focus:outline-none focus:border-[#2563EB]"
                      />
                    )}

                    <div className="flex items-center gap-1.5 shrink-0">
                      <div className="inline-flex rounded-lg p-0.5 bg-[#E5E7EB] dark:bg-[#27272A]">
                        <button
                          type="button"
                          onClick={() => handleUpdateSlot(slot.id, { enabled: true })}
                          className={`px-2.5 py-0.5 rounded-md text-[11px] font-semibold transition ${
                            slot.enabled
                              ? 'bg-[#2563EB] text-white'
                              : 'text-[#64748B] dark:text-[#AAAAAA]'
                          }`}
                        >
                          Yes
                        </button>
                        <button
                          type="button"
                          onClick={() => handleUpdateSlot(slot.id, { enabled: false })}
                          className={`px-2.5 py-0.5 rounded-md text-[11px] font-semibold transition ${
                            !slot.enabled
                              ? 'bg-[#64748B] text-white'
                              : 'text-[#64748B] dark:text-[#AAAAAA]'
                          }`}
                        >
                          No
                        </button>
                      </div>

                      {!slot.is_default && (
                        <button
                          type="button"
                          onClick={() => handleRemoveCustomSlot(slot.id)}
                          aria-label="Remove slot"
                          className="w-7 h-7 rounded-lg flex items-center justify-center text-[#64748B] hover:text-[#EF4444] hover:bg-[#EF4444]/10"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {slot.enabled && (
                    <input
                      type="text"
                      value={slot.timing}
                      onChange={(e) => handleUpdateSlot(slot.id, { timing: e.target.value })}
                      placeholder="e.g., 6:00 AM - 9:00 AM"
                      maxLength={40}
                      className="w-full h-9 px-3 rounded-lg text-xs tabular-nums bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] focus:outline-none focus:border-[#2563EB]"
                    />
                  )}
                </div>
              ))}
            </div>

            {/* Optional Today's Notice */}
            <div>
              <label
                htmlFor="main-banner-notice"
                className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
              >
                Today&apos;s Notice (Optional)
              </label>
              <input
                id="main-banner-notice"
                type="text"
                value={draftNotice}
                onChange={(e) => setDraftNotice(e.target.value)}
                placeholder="Leave blank to hide notice strip"
                maxLength={160}
                className="w-full h-11 px-3.5 rounded-xl text-sm font-hindi bg-[#F8F9FA] dark:bg-[#0F0F0F] border border-[#E5E7EB] dark:border-[#27272A] focus:outline-none focus:border-[#2563EB]"
              />
            </div>

            {mainBannerError && (
              <p className="text-xs font-medium text-[#EF4444]">{mainBannerError}</p>
            )}

            <button
              type="button"
              disabled={mainBannerSaving}
              onClick={handleSaveMainBanner}
              className="w-full h-11 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition"
            >
              {mainBannerSaving && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{mainBannerSaving ? 'Saving...' : 'Save'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Subtle Floating Toast */}
      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl bg-[#0F172A] dark:bg-[#F1F1F1] text-white dark:text-[#0F172A] text-xs font-semibold shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
};
