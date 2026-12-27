import type { DailyPulseApi } from '@shared/ipc/contract';

declare global {
  interface Window {
    dailyPulse: DailyPulseApi;
  }
}

export {};
