import { useState, type ReactNode } from 'react';
import { DEFAULT_FEISHU_WORKSPACE_CONFIG } from '@shared/constants/defaults';
import type {
  FeishuWorkspaceTestResult,
  StorageBackendMode,
  FeishuWorkspaceConfig
} from '@shared/types';
import { Action, api, Field, ipc, notify, Num, Pick, Secret, useRead, useSpace } from './ui';

const modes = [
  ['local', '本地 Markdown 知识库', '本地留底，支持 Obsidian 与 Git 同步'],
  ['feishu', '纯飞书基底', '文档和计划保存在飞书，无需本地目录'],
  ['hybrid', '本地 + 飞书双写', '先保存到本地，再同步生成的文档、计划和里程碑']
] as const;
export function FeishuWorkspaceSettings({ children }: { children: ReactNode }) {
  const { settings, refresh, go } = useSpace();
  const vault = settings['vault.config'],
    collector = settings['collectors.config'].feishu;
  const [mode, setMode] = useState<StorageBackendMode>(vault.storageMode ?? 'local');
  const [draft, set] = useState({ ...DEFAULT_FEISHU_WORKSPACE_CONFIG, ...vault.feishuBase });
  const [result, show] = useState<FeishuWorkspaceTestResult>();
  const [init, message] = useState('');
  const user = collector.authMode === 'user_token';
  const has = useRead(
    () => api.settings.hasSecret(user ? collector.userTokenRef : collector.appSecretRef),
    [collector.authMode, collector.userTokenRef, collector.appSecretRef]
  );
  const patch = (v: Partial<FeishuWorkspaceConfig>) => {
    set((d) => ({ ...d, ...v }));
    show(undefined);
    message('');
  };
  const field = (key: keyof FeishuWorkspaceConfig, label: string, hint?: string) => (
    <Field label={label} hint={hint} value={String(draft[key])} set={(v) => patch({ [key]: v })} />
  );
  const wiki = draft.docContainerMode === 'wiki';
  const secret = draft.authMode === 'user_token' ? draft.userTokenRef : draft.appSecretRef;
  return (
    <>
      <section className="stack">
        <h2>知识库与存储基底</h2>
        <div className="row">
          {modes.map(([key, title, info]) => (
            <button
              type="button"
              className="grow"
              key={key}
              aria-pressed={mode === key}
              onClick={() => setMode(key)}
              style={{
                height: 'auto',
                padding: 14,
                flex: 1,
                whiteSpace: 'normal',
                display: 'grid',
                textAlign: 'left'
              }}
            >
              <b>{title}</b>
              <small>{info}</small>
            </button>
          ))}
        </div>
        {mode !== 'local' && (
          <>
            <Pick
              label="认证凭据"
              value={draft.credentialSource}
              set={(credentialSource) => patch({ credentialSource })}
              options={{
                reuse_collector: '复用飞书采集器凭据（推荐）',
                dedicated: '独立飞书基底凭据'
              }}
            />
            {draft.credentialSource === 'reuse_collector' ? (
              has && (user || (collector.authMode === 'app_credentials' && collector.appId)) ? (
                <small>
                  已复用 {user ? '用户 Token' : 'App ID ' + collector.appId} ·
                  密钥已保存，无需启用采集
                </small>
              ) : (
                <div className="notice warn">
                  需先配置应用凭据或用户 Token，免应用和群机器人模式无法读写文档。
                  <button onClick={() => go(4)}>采集与追踪</button>
                </div>
              )
            ) : (
              <div className="cols">
                {field('baseUrl', '开放平台 HTTPS 地址')}
                <Pick
                  label="认证方式"
                  value={draft.authMode}
                  set={(authMode) => patch({ authMode })}
                  options={{ app_credentials: '应用凭据', user_token: '用户 Token' }}
                />
                {draft.authMode === 'app_credentials' && field('appId', 'App ID')}
                <Secret
                  key={secret}
                  id={secret}
                  name={draft.authMode === 'user_token' ? '用户 Token' : 'App Secret'}
                />
              </div>
            )}
            <h2>日报与月报云文档</h2>
            <div className="cols">
              <Pick
                label="存放位置"
                value={draft.docContainerMode}
                options={{ folder: '云空间文件夹', wiki: '知识库空间' }}
                set={(docContainerMode) => patch({ docContainerMode })}
              />
              {wiki ? (
                <>
                  {field('wikiSpaceId', '知识库空间 ID')}
                  {field('wikiParentNodeToken', '父节点 Token（可选）')}
                </>
              ) : (
                field('folderToken', '文件夹 Token', 'feishu.cn/drive/folder/<FolderToken>')
              )}
              {field('docTitlePrefix', '文档标题前缀')}
              <Num
                label="请求超时（毫秒）"
                value={draft.timeoutMs}
                min={3000}
                max={30000}
                set={(timeoutMs) => patch({ timeoutMs })}
              />
            </div>
            <h2>未来计划与成长里程碑</h2>
            {field('bitableAppToken', '多维表格 App Token', 'feishu.cn/base/<AppToken>')}
            <div className="cols">
              {field('plansTableId', '未来计划表 ID')}
              {field('milestonesTableId', '成长里程碑表 ID')}
            </div>
            <div className="notice">
              请开通 docx:document、drive:drive、bitable:app{wiki ? '、wiki:wiki' : ''}
              。企业自建应用需将应用机器人添加为目标目录和多维表格的可编辑协作者。连接测试仅读取，初始化会创建缺失的表和字段并保存表标识。
            </div>
            <div className="row">
              <Action
                run={async () => {
                  const r = await ipc(api.feishuWorkspace.initBitableTables(draft));
                  patch({
                    plansTableId: r.plansTable.tableId,
                    milestonesTableId: r.milestonesTable.tableId
                  });
                  message(
                    [r.plansTable, r.milestonesTable]
                      .map(
                        (t) =>
                          t.tableName +
                          (t.action === 'created' ? ' 已创建' : ' 已复用') +
                          '，新增 ' +
                          t.addedFields.length +
                          ' 列'
                      )
                      .join(' · ')
                  );
                  refresh();
                }}
              >
                一键初始化 / 检测多维表格结构
              </Action>
              <Action run={async () => show(await ipc(api.feishuWorkspace.testConnection(draft)))}>
                测试连接与权限诊断
              </Action>
            </div>
            {init && <small>{init}</small>}
            {result?.checks.map((c) => (
              <div key={c.key} className={c.ok ? 'entry' : 'notice warn'}>
                {c.label} · {c.message} {c.missingScopes?.join('、')}
              </div>
            ))}
          </>
        )}
        <div>
          <Action
            className="primary"
            run={async () => {
              await ipc(
                api.settings.updateSection('vault.config', {
                  ...vault,
                  storageMode: mode,
                  feishuBase: draft
                })
              );
              refresh();
              notify('存储基底配置已保存');
            }}
          >
            保存存储基底配置
          </Action>
        </div>
      </section>
      {mode !== 'feishu' && children}
    </>
  );
}
