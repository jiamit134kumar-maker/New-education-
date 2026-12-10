import React from 'react';
import { Ban, Snowflake } from 'lucide-react';
import type { StudentProfile } from '../types';

interface AccountStatusScreenProps {
  mode: 'frozen' | 'exited';
  profile: StudentProfile;
  onBack: () => void;
}

export const AccountStatusScreen: React.FC<AccountStatusScreenProps> = ({
  mode,
  profile,
  onBack,
}) => {
  const formattedUnfreeze = profile.frozen_until
    ? new Intl.DateTimeFormat('en-IN', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      }).format(new Date(profile.frozen_until))
    : '';

  return (
    <div className="min-h-screen flex items-center justify-center px-5 bg-[#FFFFFF] dark:bg-[#0F0F0F]">
      <div className="w-full max-w-[360px] rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] p-6 text-center">
        <div
          className={`w-14 h-14 mx-auto rounded-full flex items-center justify-center mb-4 ${
            mode === 'frozen'
              ? 'bg-amber-500/12 text-[#F59E0B]'
              : 'bg-red-500/12 text-[#EF4444]'
          }`}
        >
          {mode === 'frozen' ? (
            <Snowflake className="w-6 h-6" strokeWidth={1.75} />
          ) : (
            <Ban className="w-6 h-6" strokeWidth={1.75} />
          )}
        </div>

        <h1 className="text-xl font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1]">
          {mode === 'frozen' ? 'Account Frozen' : 'Account Deleted'}
        </h1>

        <p className="text-sm text-[#64748B] dark:text-[#AAAAAA] mt-2 leading-relaxed">
          {mode === 'frozen'
            ? 'Your account has been temporarily frozen by the coaching administrator.'
            : 'Your student account has been removed from active classes.'}
        </p>

        {mode === 'frozen' && formattedUnfreeze && (
          <div className="mt-4 rounded-xl bg-[#F8F9FA] dark:bg-[#0F0F0F] border border-[#E5E7EB] dark:border-[#27272A] px-4 py-3">
            <p className="text-xs text-[#64748B] dark:text-[#AAAAAA]">Auto-unfreeze on</p>
            <p className="text-sm font-semibold tabular-nums text-[#0F172A] dark:text-[#F1F1F1] mt-0.5">
              {formattedUnfreeze}
            </p>
          </div>
        )}

        <button
          type="button"
          onClick={onBack}
          className="mt-5 w-full h-11 rounded-xl bg-[#0F172A] dark:bg-white text-white dark:text-[#0F0F0F] text-sm font-semibold active:scale-[0.97] transition-all duration-150"
        >
          Back to Home
        </button>
      </div>
    </div>
  );
};
