import React from 'react';
import type { BannerTimingSlot, LiveBanner } from '../types';

interface MainBannerCardProps {
  banner: LiveBanner;
  className?: string;
}

export function resolveBannerSlots(banner: LiveBanner): BannerTimingSlot[] {
  if (Array.isArray(banner.slots) && banner.slots.length > 0) {
    return banner.slots.slice(0, 4);
  }
  return [
    {
      id: 'morning',
      label: 'Morning Class',
      enabled: Boolean(banner.morning_timing && banner.morning_timing !== 'No'),
      timing:
        banner.morning_timing && banner.morning_timing !== 'No'
          ? banner.morning_timing
          : '6:00 AM - 9:00 AM',
      is_default: true,
    },
    {
      id: 'evening',
      label: 'Evening Class',
      enabled: Boolean(banner.evening_timing && banner.evening_timing !== 'No'),
      timing:
        banner.evening_timing && banner.evening_timing !== 'No'
          ? banner.evening_timing
          : '4:00 PM - 7:00 PM',
      is_default: true,
    },
  ];
}

export const MainBannerCard: React.FC<MainBannerCardProps> = ({ banner, className = '' }) => {
  const formattedToday = new Intl.DateTimeFormat('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(new Date());

  const isOpen = banner.today_status === 'Open';
  const slots = resolveBannerSlots(banner);

  return (
    <div
      className={`rounded-2xl p-4 border border-[#E5E7EB] dark:border-[#27272A] bg-gradient-to-br from-[#F8F9FA] to-[#FFFFFF] dark:from-[#1A1A1D] dark:to-[#141416] ${className}`}
    >
      {/* Row 1: Today + Date | Open/Closed live status */}
      <div className="flex items-center justify-between pb-2.5 border-b border-[#E5E7EB] dark:border-[#27272A]">
        <div className="flex items-center gap-2">
          <span className="text-[15px] font-bold text-[#0F172A] dark:text-[#F1F1F1]">
            Today
          </span>
          <span className="text-xs font-medium tabular-nums text-[#64748B] dark:text-[#AAAAAA]">
            · {formattedToday}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <span
            className={`w-2 h-2 rounded-full ${
              isOpen ? 'bg-[#10B981] animate-pulse' : 'bg-[#EF4444]'
            }`}
          />
          <span
            className={`text-xs font-semibold ${
              isOpen ? 'text-[#10B981]' : 'text-[#EF4444]'
            }`}
          >
            {banner.today_status}
          </span>
        </div>
      </div>

      {/* Dynamic Timing Slots (Default Morning/Evening + up to 2 custom slots = 4 max) */}
      <div className="pt-2.5 space-y-1.5">
        {slots.map((slot) => (
          <div key={slot.id} className="flex items-center justify-between gap-2 text-sm">
            <span className="text-[#64748B] dark:text-[#AAAAAA] truncate">{slot.label}</span>
            <span className="font-semibold tabular-nums text-[#0F172A] dark:text-[#F1F1F1] shrink-0">
              {slot.enabled ? slot.timing || 'Yes' : 'No'}
            </span>
          </div>
        ))}
      </div>

      {/* Optional Notice Line — rendered ONLY if non-empty */}
      {banner.today_notice && banner.today_notice.trim().length > 0 && (
        <div className="mt-3 pt-2.5 border-t border-[#E5E7EB] dark:border-[#27272A] text-xs font-medium text-[#0F172A] dark:text-[#E2E8F0] font-hindi leading-relaxed">
          {banner.today_notice}
        </div>
      )}
    </div>
  );
};
