import React, { useEffect, useState } from 'react';
import type { AdminUserSession } from '../../types';
import { dataService } from '../../lib/dataService';
import { verifySha256 } from '../../lib/hash';
import { GoogleLogoSvg } from '../../components/Icons';

interface AdminLoginPageProps {
  onSuccess: (session: AdminUserSession) => void;
}

/**
 * Stealth Admin Login (/admin):
 * ZERO header, ZERO footer, ZERO logo, ZERO extra text.
 * Reveals "Continue with Google" ONLY upon exact SHA-256 passcode match.
 */
export const AdminLoginPage: React.FC<AdminLoginPageProps> = ({ onSuccess }) => {
  const [passcode, setPasscode] = useState('');
  const [isFocused, setIsFocused] = useState(false);
  const [expectedHash, setExpectedHash] = useState<string>('');
  const [unlocked, setUnlocked] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    void dataService.getSecurityConfig().then((cfg) => {
      setExpectedHash(cfg.admin_passcode_hash);
    });
  }, []);

  // Debounced 200ms SHA-256 passcode check
  useEffect(() => {
    if (!passcode || !expectedHash) {
      setUnlocked(false);
      return;
    }

    const timer = window.setTimeout(() => {
      void verifySha256(passcode, expectedHash).then((matched) => {
        setUnlocked(matched);
      });
    }, 200);

    return () => window.clearTimeout(timer);
  }, [passcode, expectedHash]);

  const handleContinueGoogle = async () => {
    if (signingIn) return;
    setAuthError(null);
    setSigningIn(true);
    try {
      const session = await dataService.signInAdminWithGoogle();
      onSuccess(session);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Access Denied');
    } finally {
      setSigningIn(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col items-center justify-center px-6 bg-[#FFFFFF] dark:bg-[#0F0F0F]">
      <input
        type="password"
        value={passcode}
        onFocus={() => setIsFocused(true)}
        onBlur={() => setIsFocused(false)}
        onChange={(e) => {
          setPasscode(e.target.value);
          if (authError) setAuthError(null);
        }}
        placeholder={isFocused ? '' : 'Enter Your Password'}
        aria-label="Enter Your Password"
        autoComplete="off"
        className="w-full max-w-[300px] h-12 rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] px-4 text-center text-[15px] tracking-widest text-[#0F172A] dark:text-[#F1F1F1] placeholder:tracking-normal placeholder:text-[#94A3B8] focus:outline-none focus:border-[#2563EB] focus:ring-2 focus:ring-blue-500/20 transition-all"
      />

      {unlocked && (
        <div className="w-full max-w-[300px] mt-4 animate-scale-in">
          <button
            type="button"
            disabled={signingIn}
            onClick={() => void handleContinueGoogle()}
            className="w-full h-12 rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] text-sm font-medium text-[#0F172A] dark:text-[#F1F1F1] shadow-sm flex items-center justify-center gap-2.5 active:scale-[0.97] transition-all disabled:opacity-60"
          >
            <GoogleLogoSvg className="w-5 h-5" />
            <span>{signingIn ? 'Verifying...' : 'Continue with Google'}</span>
          </button>

          {authError && (
            <p className="mt-3 text-center text-xs font-medium text-[#EF4444]">
              {authError}
            </p>
          )}
        </div>
      )}
    </div>
  );
};
