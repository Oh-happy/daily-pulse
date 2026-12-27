import {
  AppError,
  ERROR_CODES,
  type JobExecutionContext,
  type JobExecutionResult,
  type JobExecutor,
  type JobRunnerHandler,
  type ScheduledJobType
} from '@shared/types';

function toHandler(runner: JobRunnerHandler | JobExecutor): JobRunnerHandler {
  if (typeof runner === 'function') {
    return runner;
  }
  return (ctx) => runner.execute(ctx);
}

export class RunnerRegistry {
  private readonly handlers = new Map<ScheduledJobType, JobRunnerHandler>();

  register(jobType: ScheduledJobType, runner: JobRunnerHandler | JobExecutor): void {
    this.handlers.set(jobType, toHandler(runner));
  }

  unregister(jobType: ScheduledJobType): boolean {
    return this.handlers.delete(jobType);
  }

  has(jobType: ScheduledJobType): boolean {
    return this.handlers.has(jobType);
  }

  get(jobType: ScheduledJobType): JobRunnerHandler | undefined {
    return this.handlers.get(jobType);
  }

  listRegisteredTypes(): ScheduledJobType[] {
    return Array.from(this.handlers.keys());
  }

  async execute(ctx: JobExecutionContext): Promise<JobExecutionResult> {
    const handler = this.handlers.get(ctx.job.jobType);
    if (!handler) {
      throw new AppError(
        ERROR_CODES.RUNNER_NOT_REGISTERED,
        `任务类型 "${ctx.job.jobType}" 尚未注册执行器。`,
        { jobType: ctx.job.jobType, jobId: ctx.job.id }
      );
    }
    return handler(ctx);
  }
}
