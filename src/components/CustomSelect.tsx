import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, X } from 'lucide-react';
import { useNativeBackHandler } from '../lib/nativeBackHandler';
import { triggerHaptic } from '../lib/haptics';

export interface CustomSelectOption {
  value: string;
  label: string;
  sublabel?: string;
  disabled?: boolean;
}

interface CustomSelectProps {
  id?: string;
  value: string;
  options: CustomSelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  title?: string;
  disabled?: boolean;
  className?: string;
  triggerClassName?: string;
  ariaLabel?: string;
}

/**
 * Global Flagship Dark-Glass <CustomSelect />
 * - Completely replaces native Android/iOS browser `<select>` radio popups.
 * - Mobile: sleek 60fps dark-glass Bottom Sheet (`bg-[#14171F]/98 backdrop-blur-xl rounded-t-3xl`)
 *   with generous touch targets (`py-3 px-4`), blue checkmark on active item, tap-outside dismiss,
 *   and hardware Android Back-button close support.
 * - Desktop (`sm:`): crisp floating popover anchored neatly below/above trigger or centered modal.
 */
export const CustomSelect: React.FC<CustomSelectProps> = ({
  id,
  value,
  options,
  onChange,
  placeholder = 'Select an option',
  title,
  disabled = false,
  className = '',
  triggerClassName = '',
  ariaLabel,
}) => {
  const [open, setOpen] = useState(false);
  const reactId = useId();
  const listRef = useRef<HTMLDivElement>(null);

  useNativeBackHandler(open, () => setOpen(false), `custom_select_${reactId}`);

  const activeOption = useMemo(
    () => options.find((opt) => opt.value === value) || null,
    [options, value]
  );

  // Close on Escape key & lock background scroll gently while open
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  // Auto-scroll active item into view when sheet opens
  useEffect(() => {
    if (!open) return;
    const raf = window.requestAnimationFrame(() => {
      const activeEl = listRef.current?.querySelector<HTMLElement>('[data-selected="true"]');
      activeEl?.scrollIntoView({ block: 'nearest' });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open]);

  const handleToggle = () => {
    if (disabled) return;
    triggerHaptic(8);
    setOpen((prev) => !prev);
  };

  const handlePick = (opt: CustomSelectOption) => {
    if (opt.disabled) return;
    triggerHaptic(10);
    onChange(opt.value);
    setOpen(false);
  };

  const defaultTriggerClasses =
    'w-full h-11 px-3.5 rounded-xl text-sm font-medium bg-[#F8F9FA] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] text-[#0F172A] dark:text-[#F1F1F1] hover:border-[#2563EB]/50 dark:hover:border-white/25 focus:outline-none focus:border-[#2563EB] dark:focus:border-[#3B82F6] disabled:opacity-55 disabled:cursor-not-allowed transition-colors flex items-center justify-between gap-2 text-left cursor-pointer';

  return (
    <div className={`relative ${className}`}>
      <button
        id={id}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel || title || placeholder}
        onClick={handleToggle}
        className={triggerClassName || defaultTriggerClasses}
      >
        <span className={`truncate ${activeOption ? '' : 'text-[#94A3B8] dark:text-[#71717A]'}`}>
          {activeOption ? activeOption.label : placeholder}
        </span>
        <ChevronDown
          className={`w-4 h-4 text-[#64748B] dark:text-[#AAAAAA] shrink-0 transition-transform duration-200 ${
            open ? 'rotate-180 text-[#2563EB] dark:text-[#60A5FA]' : ''
          }`}
          strokeWidth={1.85}
        />
      </button>

      {open && (
        <div
          className="fixed inset-0 z-[1100] bg-black/60 backdrop-blur-[2px] flex items-end sm:items-center justify-center sm:p-4 animate-fade-in"
          onClick={() => setOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label={title || ariaLabel || placeholder}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-[380px] max-h-[75dvh] flex flex-col bg-[#14171F]/98 backdrop-blur-xl border-t sm:border border-white/15 rounded-t-3xl sm:rounded-2xl shadow-2xl text-white overflow-hidden animate-slide-up sm:animate-scale-in"
          >
            {/* Mobile Drag Handle */}
            <div className="sm:hidden flex justify-center pt-2.5 pb-1 shrink-0">
              <span className="w-10 h-1 rounded-full bg-white/20" />
            </div>

            {/* Header */}
            <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between gap-2 shrink-0">
              <p className="text-[14px] font-bold tracking-tight text-white truncate">
                {title || placeholder}
              </p>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close options"
                className="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/10 transition-colors shrink-0"
              >
                <X className="w-4 h-4" strokeWidth={2} />
              </button>
            </div>

            {/* Options List */}
            <div
              ref={listRef}
              role="listbox"
              className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain touch-pan-y py-1.5 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
            >
              {options.length === 0 ? (
                <p className="px-4 py-6 text-center text-xs text-slate-400">
                  No options available
                </p>
              ) : (
                options.map((opt) => {
                  const isSelected = opt.value === value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      data-selected={isSelected ? 'true' : 'false'}
                      disabled={opt.disabled}
                      onClick={() => handlePick(opt)}
                      className={`w-full px-4 py-3 text-left flex items-center justify-between gap-3 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                        isSelected
                          ? 'bg-blue-500/15 text-blue-300'
                          : 'text-slate-100 hover:bg-white/[0.07] active:bg-white/10'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <p className={`text-[14px] truncate ${isSelected ? 'font-bold text-white' : 'font-medium'}`}>
                          {opt.label}
                        </p>
                        {opt.sublabel && (
                          <p className="text-[11px] text-slate-400 truncate mt-0.5">
                            {opt.sublabel}
                          </p>
                        )}
                      </div>
                      {isSelected && (
                        <span className="w-5 h-5 rounded-full bg-blue-500/25 flex items-center justify-center shrink-0">
                          <Check className="w-3.5 h-3.5 text-blue-400" strokeWidth={2.6} />
                        </span>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
