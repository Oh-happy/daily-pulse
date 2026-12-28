import { useEffect, useState } from 'react';
import type { AiLocalPaths, AiLocalSourceKey as Source, AiSessionsCollectorConfig } from '@shared/types/collector';
import { AI_SESSION_LOCAL_SOURCES } from '@shared/constants/ai-local-sources';
import { Action, api, ipc, Toggle } from './ui';

type Detection = AiLocalPaths | null | undefined;
type Patch = (config: Partial<AiSessionsCollectorConfig>) => void;

export const AI_CODING_SOURCES: Partial<Record<Source, string>> = {
  orca: 'Orca', claudeCode: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', cursor: 'Cursor',
  workbuddy: 'WorkBuddy / CodeBuddy', trae: 'Trae', windsurf: 'Windsurf',
  qwenCode: 'Qwen Code', geminiCli: 'Gemini CLI', opencode: 'OpenCode'
};
export const AI_DESKTOP_SOURCES: Partial<Record<Source, string>> = {
  doubao: '豆包', qianwen: '千问办公 / 通义', chatgpt: 'ChatGPT', claudeDesktop: 'Claude Desktop'
};

function SourceGroup({ title, labels, config, patch, paths }: {
  paths: Detection;
  title: string;
  labels: Partial<Record<Source, string>>;
  config: AiSessionsCollectorConfig;
  patch: Patch;
}) {
  const enabled = { ...AI_SESSION_LOCAL_SOURCES, ...config.localSources };
  return (
    <div>
      <h4>{title}</h4>
      {(Object.keys(labels) as Source[]).map((source) => {
        const label = labels[source]!;
        const customPath = config.customLogPaths?.[source];
        const detectedPath = paths?.[source]?.detectedPath;
        const title = '选择 ' + label + ' 日志目录';
        const setPath = (path: string) =>
          patch({ customLogPaths: { ...config.customLogPaths, [source]: path } });
        const description = customPath
          ? '自定义路径：' + customPath
          : detectedPath
            ? '已自动发现：' + detectedPath
            : paths?.[source]
              ? '未检测到默认目录（默认：' + paths[source].defaultPaths.join('、') + '）'
              : paths === null ? '探测失败，点击选择日志目录' : '正在探测日志目录…';
        return (
          <div className="row" key={source}>
            <Toggle
              label={label}
              value={enabled[source]}
              set={(checked) => patch({ localSources: { ...enabled, [source]: checked } })}
            />
            <Action
              className="grow"
              title={title}
              run={async () => {
                const path = await ipc(api.system.selectDirectory({
                  title, defaultPath: customPath || detectedPath || undefined
                }));
                if (path && path !== customPath) setPath(path);
              }}
            >
              <span style={{ overflowWrap: 'anywhere', textAlign: 'left', width: '100%' }}>
                {description}
              </span>
            </Action>
            <Action disabled={!customPath} title={label + ' 恢复自动发现'} run={() => setPath('')}>
              恢复自动
            </Action>
          </div>
        );
      })}
    </div>
  );
}

export function AiLocalSourceSettings({ config, patch }: { config: AiSessionsCollectorConfig; patch: Patch }) {
  const [paths, setPaths] = useState<Detection>();
  useEffect(() => {
    let active = true;
    ipc(api.collectors.detectAiLocalPaths()).then(
      (result) => { if (active) setPaths(result); },
      () => { if (active) setPaths(null); }
    );
    return () => { active = false; };
  }, []);
  return (
    <>
      <SourceGroup title="编程与 Agent 工具" labels={AI_CODING_SOURCES} config={config} patch={patch} paths={paths} />
      <SourceGroup title="桌面 AI 办公助手" labels={AI_DESKTOP_SOURCES} config={config} patch={patch} paths={paths} />
      <small>Antigravity 优先读取本地日志中有时间的当天会话内容；仅有会话索引时只记录活动时间，不导入历史标题、预览和累计步骤。</small>
      <small>纯云端加密会话的桌面端（如豆包、千问办公）若本地无明文日志，会自动通过『App 活动追踪』统计使用时长与窗口任务。</small>
    </>
  );
}
