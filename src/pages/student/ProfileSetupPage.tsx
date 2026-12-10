import React, { useEffect, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import type { ClassDoc, StudentProfile } from '../../types';
import { dataService, type AuthUserBasic } from '../../lib/dataService';
import { CustomSelect } from '../../components/CustomSelect';

interface ProfileSetupPageProps {
  siteName: string;
  authUser: AuthUserBasic;
  onComplete: (profile: StudentProfile) => void;
}

export const ProfileSetupPage: React.FC<ProfileSetupPageProps> = ({
  siteName,
  authUser,
  onComplete,
}) => {
  const [classes, setClasses] = useState<ClassDoc[]>([]);
  const [fullName, setFullName] = useState(authUser.displayName || '');
  const [classId, setClassId] = useState('');
  const [mobile, setMobile] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    void dataService.getClassesList().then((list) => {
      setClasses(list);
      if (list.length > 0 && !classId) {
        setClassId(list[0].id);
      }
    });
  }, []);

  const handleMobileChange = (val: string) => {
    const digitsOnly = val.replace(/\D/g, '').slice(0, 10);
    setMobile(digitsOnly);
    if (error) setError(null);
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (submitting) return;

    const trimmedName = fullName.trim();
    if (trimmedName.length < 2) {
      setError('Please enter your full name.');
      return;
    }
    if (!classId) {
      setError('Please select your class.');
      return;
    }
    if (!/^[6-9]\d{9}$/.test(mobile)) {
      setError('Please enter a valid 10-digit mobile number.');
      return;
    }

    setError(null);
    setSubmitting(true);
    try {
      const profile = await dataService.completeStudentProfile({
        authUser,
        fullName: trimmedName,
        classId,
        mobileNumber: mobile,
      });
      onComplete(profile);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save profile.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#FFFFFF] dark:bg-[#0F0F0F]">
      {/* Sticky 56px Minimal Header */}
      <header className="sticky top-0 z-20 h-14 px-4 md:px-6 flex items-center bg-[#FFFFFF]/85 dark:bg-[#0F0F0F]/85 backdrop-blur-md border-b border-[#E5E7EB] dark:border-[#27272A]">
        <span className="text-[19px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1] truncate">
          {siteName}
        </span>
      </header>

      {/* Single Sub-header line directly under header */}
      <div className="w-full max-w-md mx-auto px-4 pt-4 pb-2">
        <p className="text-sm text-[#64748B] dark:text-[#AAAAAA]">
          Fill all information to complete your profile
        </p>
      </div>

      {/* Vertically stacked form fields */}
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md mx-auto px-4 pt-3 pb-28 space-y-4 flex-1"
      >
        <div>
          <label
            htmlFor="setup-full-name"
            className="block text-xs font-medium text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
          >
            Full Name
          </label>
          <input
            id="setup-full-name"
            type="text"
            value={fullName}
            onChange={(e) => {
              setFullName(e.target.value);
              if (error) setError(null);
            }}
            placeholder="Enter your full name"
            required
            className="w-full h-[50px] rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] px-4 text-[15px] text-[#0F172A] dark:text-[#F1F1F1] placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-[#2563EB] transition-colors"
          />
        </div>

        <div>
          <label
            htmlFor="setup-class"
            className="block text-xs font-medium text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
          >
            Class
          </label>
          <CustomSelect
            id="setup-class"
            title="Select Your Class"
            value={classId}
            placeholder={classes.length === 0 ? 'Loading classes...' : 'Select your class'}
            disabled={classes.length === 0}
            onChange={(val) => {
              setClassId(val);
              if (error) setError(null);
            }}
            triggerClassName="w-full h-[50px] rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] px-4 text-[15px] text-[#0F172A] dark:text-[#F1F1F1] focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-[#2563EB] transition-colors flex items-center justify-between gap-2 text-left cursor-pointer"
            options={classes.map((c) => ({ value: c.id, label: c.name }))}
          />
        </div>

        <div>
          <label
            htmlFor="setup-mobile"
            className="block text-xs font-medium text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
          >
            Mobile Number
          </label>
          <div className="flex items-center h-[50px] rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] focus-within:ring-2 focus-within:ring-blue-500/30 focus-within:border-[#2563EB] transition-colors overflow-hidden">
            <span className="pl-4 pr-2.5 text-[15px] font-medium text-[#64748B] dark:text-[#AAAAAA] tabular-nums select-none border-r border-[#E5E7EB] dark:border-[#27272A]">
              +91
            </span>
            <input
              id="setup-mobile"
              type="tel"
              inputMode="numeric"
              maxLength={10}
              value={mobile}
              onChange={(e) => handleMobileChange(e.target.value)}
              placeholder="10-digit mobile number"
              required
              className="flex-1 h-full bg-transparent px-3 text-[15px] tabular-nums text-[#0F172A] dark:text-[#F1F1F1] placeholder:text-[#94A3B8] focus:outline-none"
            />
          </div>
        </div>

        {error && (
          <p className="text-xs font-medium text-[#EF4444] pt-1">{error}</p>
        )}
      </form>

      {/* Bottom-Right Corner Next Arrow Button */}
      <button
        type="button"
        onClick={() => void handleSubmit()}
        disabled={submitting}
        aria-label="Complete profile and continue"
        className="fixed bottom-6 right-5 md:bottom-8 md:right-8 w-[52px] h-[52px] rounded-full bg-[#0F172A] dark:bg-white text-white dark:text-[#0F0F0F] shadow-md flex items-center justify-center active:scale-[0.94] transition-all duration-150 disabled:opacity-50"
      >
        <ArrowRight className="w-5 h-5" strokeWidth={2} />
      </button>
    </div>
  );
};
