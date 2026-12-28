import { useEffect, useState } from 'react';
import type { SummaryKind } from '@shared/types';
import { workReportPath } from '@shared/work-report';
import { readWorkReport, type WorkReport } from '../lib/work-report';
import { api, failure, ipc, useSpace } from './ui';

export function useWorkReport(kind: SummaryKind, period: string, fileVersion = 0): WorkReport {
  const { version, vault, storageMode } = useSpace();
  const [report, setReport] = useState<WorkReport>();
  const path = workReportPath(kind, period);
  useEffect(() => {
    if (!vault.exists || storageMode === 'feishu') return;
    return readWorkReport(kind, period, p => ipc(api.markdown.readRawFile(p)), setReport, failure);
  }, [kind, period, version, fileVersion, vault.exists, vault.vaultPath, storageMode]);
  return report?.path === path ? report : { path };
}
