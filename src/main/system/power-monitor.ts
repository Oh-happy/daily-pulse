import { powerMonitor } from 'electron';
import { formatSafeError } from '@shared/types';

export interface PowerMonitorServiceOptions {
  resumeDelayMs?: number;
  onResumeCatchUp: () => Promise<unknown> | unknown;
  onSuspendOrLock?: (event: 'suspend' | 'lock-screen') => void;
  onResumeOrUnlock?: (event: 'resume' | 'unlock-screen') => void;
}

const DEFAULT_RESUME_DELAY_MS = 5_000;

export class PowerMonitorService {
  private readonly resumeDelayMs: number;
  private readonly onResumeCatchUp: () => Promise<unknown> | unknown;
  private readonly onSuspendOrLock?: (event: 'suspend' | 'lock-screen') => void;
  private readonly onResumeOrUnlock?: (event: 'resume' | 'unlock-screen') => void;
  private resumeTimer: ReturnType<typeof setTimeout> | null = null;
  private started = false;

  private readonly handleSuspend = () => {
    this.clearResumeTimer();
    this.onSuspendOrLock?.('suspend');
  };

  private readonly handleLockScreen = () => {
    this.clearResumeTimer();
    this.onSuspendOrLock?.('lock-screen');
  };

  private readonly handleResume = () => {
    this.onResumeOrUnlock?.('resume');
    this.scheduleCatchUp();
  };

  private readonly handleUnlockScreen = () => {
    this.onResumeOrUnlock?.('unlock-screen');
    this.scheduleCatchUp();
  };

  constructor(options: PowerMonitorServiceOptions) {
    this.resumeDelayMs = options.resumeDelayMs ?? DEFAULT_RESUME_DELAY_MS;
    this.onResumeCatchUp = options.onResumeCatchUp;
    this.onSuspendOrLock = options.onSuspendOrLock;
    this.onResumeOrUnlock = options.onResumeOrUnlock;
  }

  start(): void {
    if (this.started) {
      return;
    }
    this.started = true;
    powerMonitor.on('suspend', this.handleSuspend);
    powerMonitor.on('resume', this.handleResume);
    powerMonitor.on('lock-screen', this.handleLockScreen);
    powerMonitor.on('unlock-screen', this.handleUnlockScreen);
  }

  stop(): void {
    if (!this.started) {
      this.clearResumeTimer();
      return;
    }
    this.started = false;
    this.clearResumeTimer();
    powerMonitor.removeListener('suspend', this.handleSuspend);
    powerMonitor.removeListener('resume', this.handleResume);
    powerMonitor.removeListener('lock-screen', this.handleLockScreen);
    powerMonitor.removeListener('unlock-screen', this.handleUnlockScreen);
  }

  private scheduleCatchUp(): void {
    this.clearResumeTimer();
    this.resumeTimer = setTimeout(() => {
      this.resumeTimer = null;
      Promise.resolve(this.onResumeCatchUp()).catch((error) => {
        console.error(
          '[PowerMonitorService] Catch-up after resume failed:',
          formatSafeError(error)
        );
      });
    }, this.resumeDelayMs);
  }

  private clearResumeTimer(): void {
    if (this.resumeTimer !== null) {
      clearTimeout(this.resumeTimer);
      this.resumeTimer = null;
    }
  }
}
