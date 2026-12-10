import React, { useEffect, useRef, useState } from 'react';
import { Camera, Eye, EyeOff, Loader2, X } from 'lucide-react';
import type { StudentProfile } from '../types';
import { compressSquareAvatarWebP, uploadImageToCloudinary } from '../lib/cloudinary';
import { dataService } from '../lib/dataService';
import {
  isFilePickerActive,
  markFilePickerClosed,
  markFilePickerOpen,
  useNativeBackHandler,
} from '../lib/nativeBackHandler';
import { ResilientAvatar } from './UserAvatarWithBadges';
import { OfflineActionError, runWithOfflineRetryTimeout } from '../lib/offlineAction';

interface EditProfileModalProps {
  isOpen: boolean;
  student: StudentProfile;
  onClose: () => void;
  onProfileUpdated: (profile: StudentProfile) => void;
}

export const EditProfileModal: React.FC<EditProfileModalProps> = ({
  isOpen,
  student,
  onClose,
  onProfileUpdated,
}) => {
  const [fullName, setFullName] = useState(student.full_name);
  const [avatarUrl, setAvatarUrl] = useState(student.avatar_url);
  const [previewAvatarUrl, setPreviewAvatarUrl] = useState<string | null>(null);
  const [newChatPassword, setNewChatPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [uploadPct, setUploadPct] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const avatarFileInputRef = useRef<HTMLInputElement>(null);
  const isFilePickerOpenRef = useRef(false);
  const pickerResetTimerRef = useRef<number | null>(null);
  const previewObjectUrlRef = useRef<string | null>(null);

  const safeClose = () => {
    if (saving || uploadingPhoto || isFilePickerOpenRef.current || isFilePickerActive()) {
      return;
    }
    onClose();
  };

  useNativeBackHandler(isOpen, safeClose, 'edit_profile_modal');

  useEffect(() => {
    if (isOpen) {
      setFullName(student.full_name);
      setAvatarUrl(student.avatar_url);
      setPreviewAvatarUrl(null);
      setNewChatPassword('');
      setShowPassword(false);
      setUploadingPhoto(false);
      setUploadPct(0);
      setSaving(false);
      setError(null);
      isFilePickerOpenRef.current = false;
    }
    return () => {
      if (pickerResetTimerRef.current !== null) {
        window.clearTimeout(pickerResetTimerRef.current);
        pickerResetTimerRef.current = null;
      }
      if (previewObjectUrlRef.current) {
        URL.revokeObjectURL(previewObjectUrlRef.current);
        previewObjectUrlRef.current = null;
      }
    };
  }, [isOpen, student]);

  // Reset file-picker guard gracefully when Android/iOS returns focus from Gallery/Camera
  useEffect(() => {
    if (!isOpen) return;
    const handleFocusReturn = () => {
      if (!isFilePickerOpenRef.current) return;
      if (pickerResetTimerRef.current !== null) {
        window.clearTimeout(pickerResetTimerRef.current);
      }
      pickerResetTimerRef.current = window.setTimeout(() => {
        isFilePickerOpenRef.current = false;
        markFilePickerClosed(350);
        pickerResetTimerRef.current = null;
      }, 450);
    };
    window.addEventListener('focus', handleFocusReturn, true);
    return () => {
      window.removeEventListener('focus', handleFocusReturn, true);
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const handleOpenGalleryPicker = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (uploadingPhoto || saving) return;

    isFilePickerOpenRef.current = true;
    markFilePickerOpen(20_000);
    if (avatarFileInputRef.current) {
      avatarFileInputRef.current.value = '';
      avatarFileInputRef.current.click();
    }
  };

  const handlePhotoPicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    e.stopPropagation();
    const file = e.target.files?.[0];
    e.target.value = '';

    // Release file-picker guard shortly after picking so modal remains stably open
    if (pickerResetTimerRef.current !== null) {
      window.clearTimeout(pickerResetTimerRef.current);
    }
    pickerResetTimerRef.current = window.setTimeout(() => {
      isFilePickerOpenRef.current = false;
      markFilePickerClosed(350);
      pickerResetTimerRef.current = null;
    }, 350);

    if (!file) return;

    setError(null);
    setUploadingPhoto(true);
    setUploadPct(10);

    // Instant local preview immediately after picking from gallery
    if (previewObjectUrlRef.current) {
      URL.revokeObjectURL(previewObjectUrlRef.current);
      previewObjectUrlRef.current = null;
    }
    try {
      const localPreview = URL.createObjectURL(file);
      previewObjectUrlRef.current = localPreview;
      setPreviewAvatarUrl(localPreview);
    } catch {
      // ignore preview URL failure
    }

    try {
      const compressed = await compressSquareAvatarWebP(file, 400, 0.82);
      setUploadPct(28);
      const uploaded = await uploadImageToCloudinary(compressed.blob, (pct) =>
        setUploadPct(Math.max(28, pct))
      );
      setAvatarUrl(uploaded.secure_url);
      setPreviewAvatarUrl(null);
      if (previewObjectUrlRef.current) {
        URL.revokeObjectURL(previewObjectUrlRef.current);
        previewObjectUrlRef.current = null;
      }
    } catch (err) {
      setPreviewAvatarUrl(null);
      setError(err instanceof Error ? err.message : 'Photo upload failed. Please try again.');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || uploadingPhoto) return;

    const trimmedName = fullName.trim();
    if (trimmedName.length < 2) {
      setError('Full Name must be at least 2 characters.');
      return;
    }

    if (newChatPassword.length > 0 && (newChatPassword.length < 4 || newChatPassword.length > 8)) {
      setError('Chat Password must be 4 to 8 characters.');
      return;
    }

    setError(null);
    setSaving(true);
    try {
      const updated = await runWithOfflineRetryTimeout(
        () =>
          dataService.updateStudentProfile({
            student,
            fullName: trimmedName,
            avatarUrl,
            newChatPassword: newChatPassword.length > 0 ? newChatPassword : undefined,
          }),
        { timeoutMs: 2500 }
      );
      onProfileUpdated(updated);
      onClose();
    } catch (err) {
      if (err instanceof OfflineActionError) {
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Could not update profile.');
      }
    } finally {
      setSaving(false);
    }
  };

  const displayedAvatar = previewAvatarUrl || avatarUrl || student.avatar_url;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in"
      onClick={(e) => {
        if (e.target !== e.currentTarget) return;
        safeClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Edit Profile"
    >
      <div
        className="w-full max-w-[380px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] overflow-hidden animate-scale-in"
        onClick={(e) => e.stopPropagation()}
      >
        {/* File input strictly INSIDE stopPropagation container so synthetic click NEVER bubbles to backdrop */}
        <input
          ref={avatarFileInputRef}
          type="file"
          accept="image/*"
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => void handlePhotoPicked(e)}
          className="hidden"
        />

        {/* Header */}
        <div className="h-14 px-5 flex items-center justify-between border-b border-[#E5E7EB] dark:border-[#27272A]">
          <h2 className="text-[16px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1]">
            Edit Profile
          </h2>
          <button
            type="button"
            disabled={saving || uploadingPhoto}
            onClick={safeClose}
            aria-label="Close"
            className="w-8 h-8 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] disabled:opacity-40"
          >
            <X className="w-4 h-4" strokeWidth={1.75} />
          </button>
        </div>

        <form onSubmit={handleSave} className="p-5 space-y-4">
          {/* Avatar + Camera Overlay */}
          <div className="flex flex-col items-center">
            <button
              type="button"
              disabled={uploadingPhoto || saving}
              onClick={handleOpenGalleryPicker}
              className="relative group rounded-full focus:outline-none active:scale-[0.97] transition"
              aria-label="Change Profile Photo"
            >
              <ResilientAvatar
                src={displayedAvatar}
                name={fullName || student.full_name}
                className="w-20 h-20 border-2 border-[#E5E7EB] dark:border-[#27272A]"
                textClassName="text-xl"
              />
              <span className="absolute bottom-0 right-0 w-7 h-7 rounded-full bg-[#2563EB] text-white border-2 border-white dark:border-[#181818] flex items-center justify-center">
                {uploadingPhoto ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Camera className="w-3.5 h-3.5" strokeWidth={2} />
                )}
              </span>
              {uploadingPhoto && (
                <span className="absolute inset-0 rounded-full bg-black/55 flex items-center justify-center text-xs font-bold text-white tabular-nums">
                  {uploadPct}%
                </span>
              )}
            </button>
            <span className="text-[11px] font-medium text-[#64748B] dark:text-[#AAAAAA] mt-2">
              {uploadingPhoto ? `Uploading photo (${uploadPct}%)...` : 'Tap photo to change'}
            </span>
          </div>

          {/* Full Name */}
          <div>
            <label
              htmlFor="edit-profile-name"
              className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
            >
              Full Name
            </label>
            <input
              id="edit-profile-name"
              type="text"
              required
              maxLength={100}
              value={fullName}
              onChange={(e) => {
                setFullName(e.target.value);
                setError(null);
              }}
              className="w-full h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#0F0F0F] px-3.5 text-sm font-medium text-[#0F172A] dark:text-[#F1F1F1] focus:outline-none focus:border-[#2563EB] dark:focus:border-[#3B82F6]"
            />
          </div>

          {/* Optional New Chat Password */}
          <div>
            <label
              htmlFor="edit-profile-chat-pass"
              className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
            >
              New Chat Password (Optional)
            </label>
            <div className="relative">
              <input
                id="edit-profile-chat-pass"
                type={showPassword ? 'text' : 'password'}
                maxLength={8}
                value={newChatPassword}
                onChange={(e) => {
                  setNewChatPassword(e.target.value);
                  setError(null);
                }}
                placeholder="4 to 8 chars (leave blank to keep)"
                className="w-full h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#0F0F0F] pl-3.5 pr-11 text-sm text-[#0F172A] dark:text-[#F1F1F1] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#2563EB] dark:focus:border-[#3B82F6]"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-black/5 dark:hover:bg-white/10"
              >
                {showPassword ? (
                  <EyeOff className="w-4 h-4" strokeWidth={1.75} />
                ) : (
                  <Eye className="w-4 h-4" strokeWidth={1.75} />
                )}
              </button>
            </div>
          </div>

          {error && <p className="text-xs font-medium text-[#EF4444]">{error}</p>}

          <button
            type="submit"
            disabled={saving || uploadingPhoto}
            className="w-full h-11 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition"
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>{saving ? 'Saving...' : 'Save Changes'}</span>
          </button>
        </form>
      </div>
    </div>
  );
};
