import React from 'react';
import { SettingsPanel } from '@/components/SettingsPanel';
import { Skeleton } from '@/components/ui/skeleton';
import { useVodShell } from '@/context/VodShellContext';

export const SettingsPage: React.FC = () => {
  const { feed, selectedDevice, setSelectedDevice, navigateToCategory } =
    useVodShell();

  if (!feed) {
    return (
      <div className="pt-24 pb-16 px-[clamp(20px,4vw,56px)] max-w-5xl mx-auto space-y-6">
        <Skeleton className="h-9 w-64 rounded-[8px] bg-[#14151B]" />
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <Skeleton className="h-32 rounded-[12px] bg-[#14151B]" />
          <Skeleton className="h-32 rounded-[12px] bg-[#14151B]" />
          <Skeleton className="h-32 rounded-[12px] bg-[#14151B]" />
        </div>
        <Skeleton className="h-44 rounded-[12px] bg-[#14151B]" />
        <Skeleton className="h-48 rounded-[12px] bg-[#14151B]" />
      </div>
    );
  }

  return (
    <SettingsPanel
      feed={feed}
      selectedDevice={selectedDevice}
      onSelectDevice={setSelectedDevice}
      onClose={() => navigateToCategory('home')}
    />
  );
};
