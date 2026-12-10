import React, { useEffect, useState } from 'react';
import { Lock, X } from 'lucide-react';
import type { SecurityConfig } from '../types';
import { verifySha256 } from '../lib/hash';
import { useNativeBackHandler } from '../lib/nativeBackHandler';
import { GoogleLogoSvg } from './Icons';

interface AuthGateModalProps {
  isOpen: boolean;
  siteName: string;
  securityConfig: SecurityConfig;
  loading: boolean;
  error: string | null;
  onClose: () => void;
  onContinueWithGoogle: () => void;
}

export const AuthGateModal: React.FC<AuthGateModalProps> = ({
  isOpen,
  siteName,
  securityConfig,
  loading,
  error,
  onClose,
  onContinueWithGoogle,
}) => {
  const [entryUnlocked, setEntryUnlocked] = useState(!securityConfig.entry_password_enabled);
  const [password, setPassword] = useState('');
  const [passError, setPassError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);

  useNativeBackHandler(isOpen, onClose, 'auth_gate_modal');

  useEffect(() => {
    if (isOpen) {
      setEntryUnlocked(!securityConfig.entry_password_enabled);
      setPassword('');
      setPassError(null);
    }
  }, [isOpen, securityConfig.entry_password_enabled]);

  if (!isOpen) return null;

  const needsPassword = securityConfig.entry_password_enabled && !entryUnlocked;

  const handleVerifyEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    setPassError(null);
    setVerifying(true);
    try {
      const ok = await verifySha256(password.trim(), securityConfig.entry_password_hash);
      if (!ok) {
        setPassError('Incorrect password');
        return;
      }
      setEntryUnlocked(true);
      setPassword('');
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-sm p-4 animate-fade-in"
      onClick={onClose}
    >
      <div
        className="relative w-[90%] max-w-[340px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-6 animate-scale-in"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="absolute top-3.5 right-3.5 w-9 h-9 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] transition-colors"
        >
          <X className="w-4 h-4" strokeWidth={1.75} />
        </button>

        {needsPassword ? (
          <form onSubmit={handleVerifyEntry} className="flex flex-col items-center text-center">
            <div className="w-12 h-12 rounded-full bg-blue-500/10 text-[#2563EB] dark:text-[#3B82F6] flex items-center justify-center mb-3.5">
              <Lock className="w-5 h-5" strokeWidth={1.75} />
            </div>
            <h2 className="text-lg font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1]">
              Entry Password
            </h2>
            <p className="text-xs text-[#64748B] dark:text-[#AAAAAA] mt-1 mb-5">
              Enter your coaching access password to continue
            </p>
            <input
              type="password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (passError) setPassError(null);
              }}
              placeholder="Enter password"
              autoFocus
              className="w-full h-12 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#0F0F0F] px-4 text-sm text-[#0F172A] dark:text-[#F1F1F1] placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-[#2563EB]"
            />
            {passError && (
              <p className="w-full text-left text-xs font-medium text-[#EF4444] mt-2">
                {passError}
              </p>
            )}
            <button
              type="submit"
              disabled={verifying || !password.trim()}
              className="mt-4 w-full h-11 rounded-xl bg-[#2563EB] hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-semibold active:scale-[0.97] transition-all duration-150"
            >
              {verifying ? 'Verifying...' : 'Verify'}
            </button>
          </form>
        ) : (
          <div className="flex flex-col items-center text-center">
            <h2 className="text-lg font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1]">
              {siteName}
            </h2>
            <p className="text-sm text-[#64748B] dark:text-[#AAAAAA] mt-1 mb-5">
              Sign in with Google to access classes, notes and chat
            </p>

            {error && (
              <p className="w-full text-xs font-medium text-[#EF4444] bg-red-500/10 rounded-xl px-3 py-2 mb-4">
                {error}
              </p>
            )}

            <button
              type="button"
              onClick={onContinueWithGoogle}
              disabled={loading}
              className="w-full h-12 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#242424] hover:bg-[#F8F9FA] dark:hover:bg-[#2E2E32] text-[#0F172A] dark:text-[#F1F1F1] text-sm font-medium flex items-center justify-center gap-3 active:scale-[0.97] transition-all duration-150 disabled:opacity-60"
            >
              <GoogleLogoSvg className="w-5 h-5" />
              <span>{loading ? 'Signing in...' : 'Continue with Google'}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
