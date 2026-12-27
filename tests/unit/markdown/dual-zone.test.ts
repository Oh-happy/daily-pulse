import { describe, expect, it } from 'vitest';
import {
  AI_ZONE_END,
  AI_ZONE_START,
  USER_ZONE_END,
  USER_ZONE_START
} from '@shared/constants/markers';
import {
  DualZoneIntegrityError,
  parseDualZoneMarkdown,
  replaceAiZone,
  replaceUserZone
} from '@main/markdown';

describe('Dual-Zone Markdown Engine', () => {
  it('creates standard Daily and Monthly documents from null', () => {
    const daily = replaceAiZone(null, '## 今日成果\n- 完成阶段 1 底座', {
      kind: 'daily',
      periodKey: '2026-12-27'
    });
    expect(daily.strategy).toBe('created_from_template');
    expect(daily.preservedUserBytes).toBe(true);
    expect(daily.content).toContain('type: daily');
    expect(daily.content).toContain('date: 2026-12-27');
    expect(daily.content).toContain('# 2026-12-27 每日总结');
    expect(daily.content).toContain(AI_ZONE_START);
    expect(daily.content).toContain(AI_ZONE_END);
    expect(daily.content).toContain(USER_ZONE_START);
    expect(daily.content).toContain('## ✍️ 今日反思与总结');
    expect(daily.content).toContain('## 🎯 未来计划增补');
    expect(daily.content).toContain('## 🌱 个人成长感悟');
    expect(daily.content).toContain(USER_ZONE_END);

    const monthly = replaceAiZone(null, '## 月度总览\n- 稳步推进', {
      kind: 'monthly',
      periodKey: '2026-12'
    });
    expect(monthly.strategy).toBe('created_from_template');
    expect(monthly.content).toContain('type: monthly');
    expect(monthly.content).toContain('month: 2026-12');
    expect(monthly.content).toContain('# 2026-12 月度成长大总结');
    expect(monthly.content).toContain('## ✍️ 本月自评与复盘');
    expect(monthly.content).toContain('## 🗺️ 下月重点计划调整');
  });

  it('preserves user bytes 100% verbatim across repeated replaceAiZone calls (BOM, CRLF, Emoji, $1/$&, code blocks)', () => {
    const prefix = '\uFEFF---\r\ntype: daily\r\ndate: 2026-12-27\r\n---\r\n\r\n# 我的自定义标题 🚀\r\n\r\n顶部手写备注 $1 $& $$\r\n\r\n';
    const suffix = [
      '',
      '',
      '---',
      '',
      '<!-- 用户写在标记之外的私密备注 -->',
      '',
      USER_ZONE_START,
      '## ✍️ 今日反思与总结',
      '今天收获巨大 💡，正则表达式替换符号 `$1` `$&` `$$` `$\'` 不能被吞掉！',
      '',
      '```markdown',
      '<!-- 示例注释: 不要被误解析 -->',
      'const price = "$& $1 $2";',
      '```',
      USER_ZONE_END,
      '',
      '尾部手写附注 ✨'
    ].join('\r\n');

    const initial = `${prefix}${AI_ZONE_START}\r\n第一版 AI 总结\r\n${AI_ZONE_END}${suffix}`;

    const pass1 = replaceAiZone(initial, '第二版 AI 总结：$1 $& $$\n- 新增要点 A', {
      kind: 'daily',
      periodKey: '2026-12-27'
    });
    expect(pass1.strategy).toBe('replaced_existing_zone');
    expect(pass1.content.startsWith(prefix)).toBe(true);
    expect(pass1.content.endsWith(suffix)).toBe(true);
    expect(pass1.content).toContain('第二版 AI 总结：$1 $& $$');

    const pass2 = replaceAiZone(pass1.content, '第三版 AI 总结：包含 `$\'` 与中文\n- 亮点 B 🔥', {
      kind: 'daily',
      periodKey: '2026-12-27'
    });
    expect(pass2.strategy).toBe('replaced_existing_zone');
    expect(pass2.content.startsWith(prefix)).toBe(true);
    expect(pass2.content.endsWith(suffix)).toBe(true);

    const parsed = parseDualZoneMarkdown(pass2.content);
    expect(parsed.aiContent).toBe("第三版 AI 总结：包含 `$'` 与中文\r\n- 亮点 B 🔥");
    expect(parsed.prefixBeforeAi).toBe(prefix);
    expect(parsed.suffixAfterAi).toBe(suffix);
  });

  it('inserts AI zone without modifying pre-existing unmarked content (with and without Frontmatter)', () => {
    const withFm = '---\r\ntitle: 手建笔记\r\ntags:\r\n  - journal\r\n---\r\n\r\n我的手写正文 $& 保留 100%';
    const resWithFm = replaceAiZone(withFm, 'AI 摘要', {
      kind: 'daily',
      periodKey: '2026-12-27'
    });
    expect(resWithFm.strategy).toBe('inserted_after_frontmatter');
    expect(resWithFm.content.startsWith('---\r\ntitle: 手建笔记\r\ntags:\r\n  - journal\r\n---\r\n')).toBe(true);
    expect(resWithFm.content.endsWith('\r\n我的手写正文 $& 保留 100%')).toBe(true);

    const withoutFm = '\uFEFF# 先在 Obsidian 写的笔记\n正文包含中文与 Emoji 🌱 和 $1';
    const resWithoutFm = replaceAiZone(withoutFm, 'AI 摘要', {
      kind: 'daily',
      periodKey: '2026-12-27'
    });
    expect(resWithoutFm.strategy).toBe('inserted_at_top');
    expect(resWithoutFm.content.startsWith('\uFEFF' + AI_ZONE_START)).toBe(true);
    expect(resWithoutFm.content.endsWith('# 先在 Obsidian 写的笔记\n正文包含中文与 Emoji 🌱 和 $1')).toBe(true);
  });

  it('throws DualZoneIntegrityError for all 4 corrupted marker cases', () => {
    const cases: Array<{ raw: string; expectedCode: DualZoneIntegrityError['code'] }> = [
      { raw: `${AI_ZONE_START}\n缺少结束标记`, expectedCode: 'UNMATCHED_START' },
      { raw: `缺少开始标记\n${AI_ZONE_END}`, expectedCode: 'UNMATCHED_END' },
      { raw: `${AI_ZONE_END}\n顺序颠倒\n${AI_ZONE_START}`, expectedCode: 'REVERSED_MARKERS' },
      {
        raw: `${AI_ZONE_START}\nA\n${AI_ZONE_END}\n${AI_ZONE_START}\nB\n${AI_ZONE_END}`,
        expectedCode: 'DUPLICATE_MARKERS'
      }
    ];

    for (const item of cases) {
      let caught: unknown;
      try {
        parseDualZoneMarkdown(item.raw);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(DualZoneIntegrityError);
      expect((caught as DualZoneIntegrityError).code).toBe(item.expectedCode);
    }
  });

  it('updates user zone via replaceUserZone while keeping Frontmatter and AI zone byte-identical', () => {
    const created = replaceAiZone(null, 'AI 原文 $1 $&\n- 不得变更', {
      kind: 'daily',
      periodKey: '2026-12-27'
    }).content;
    const beforeUser = created.slice(0, created.indexOf(USER_ZONE_START));
    const afterUser = created.slice(created.indexOf(USER_ZONE_END) + USER_ZONE_END.length);

    const updated = replaceUserZone(created, '## ✍️ 今日反思与总结\n新的用户反思 $& $1');
    expect(updated.slice(0, updated.indexOf(USER_ZONE_START))).toBe(beforeUser);
    expect(updated.slice(updated.indexOf(USER_ZONE_END) + USER_ZONE_END.length)).toBe(afterUser);
    expect(parseDualZoneMarkdown(updated).userContent).toBe('## ✍️ 今日反思与总结\n新的用户反思 $& $1');

    // Without USER markers but with AI markers
    const aiOnly = `---\ntype: daily\n---\n\n${AI_ZONE_START}\n固定 AI 内容\n${AI_ZONE_END}\n旧用户文本`;
    const aiPrefixEnd = aiOnly.indexOf(AI_ZONE_END) + AI_ZONE_END.length;
    const withUserAdded = replaceUserZone(aiOnly, '新增手写反思');
    expect(withUserAdded.slice(0, aiPrefixEnd)).toBe(aiOnly.slice(0, aiPrefixEnd));
    expect(parseDualZoneMarkdown(withUserAdded).hasUserMarkers).toBe(true);
    expect(parseDualZoneMarkdown(withUserAdded).userContent).toBe('新增手写反思');
  });

  it('neutralizes cross-zone markers in both replaceAiZone and replaceUserZone', () => {
    const aiWithCrossMarkers = [
      'AI 输出包含伪造标记：',
      AI_ZONE_START,
      AI_ZONE_END,
      USER_ZONE_START,
      USER_ZONE_END
    ].join('\n');

    const created = replaceAiZone(null, aiWithCrossMarkers, {
      kind: 'daily',
      periodKey: '2026-12-27'
    });
    expect(() => parseDualZoneMarkdown(created.content)).not.toThrow();
    const parsedCreated = parseDualZoneMarkdown(created.content);
    expect(parsedCreated.aiContent).toContain('<!-- ESCAPED:DAILYPULSE:AI:START -->');
    expect(parsedCreated.aiContent).toContain('<!-- ESCAPED:DAILYPULSE:AI:END -->');
    expect(parsedCreated.aiContent).toContain('<!-- ESCAPED:DAILYPULSE:USER:START -->');
    expect(parsedCreated.aiContent).toContain('<!-- ESCAPED:DAILYPULSE:USER:END -->');

    const replaced = replaceAiZone(created.content, `更新内容\n${USER_ZONE_START}\n${USER_ZONE_END}`, {
      kind: 'daily',
      periodKey: '2026-12-27'
    });
    expect(() => parseDualZoneMarkdown(replaced.content)).not.toThrow();
    expect(parseDualZoneMarkdown(replaced.content).aiContent).toContain(
      '<!-- ESCAPED:DAILYPULSE:USER:START -->'
    );

    const userWithCrossMarkers = [
      '用户手写误粘贴了 AI 标记：',
      AI_ZONE_START,
      AI_ZONE_END,
      USER_ZONE_START,
      USER_ZONE_END
    ].join('\n');
    const updatedUser = replaceUserZone(replaced.content, userWithCrossMarkers);
    expect(() => parseDualZoneMarkdown(updatedUser)).not.toThrow();
    const parsedUser = parseDualZoneMarkdown(updatedUser);
    expect(parsedUser.userContent).toContain('<!-- ESCAPED:DAILYPULSE:AI:START -->');
    expect(parsedUser.userContent).toContain('<!-- ESCAPED:DAILYPULSE:AI:END -->');
    expect(parsedUser.userContent).toContain('<!-- ESCAPED:DAILYPULSE:USER:START -->');
    expect(parsedUser.userContent).toContain('<!-- ESCAPED:DAILYPULSE:USER:END -->');
  });

  it('normalizes CRLF to LF when target document uses LF or is created from template', () => {
    const created = replaceAiZone(null, '第一行\r\n第二行\r\n第三行', {
      kind: 'daily',
      periodKey: '2026-12-27'
    });
    expect(created.content).not.toContain('\r\n');
    expect(parseDualZoneMarkdown(created.content).aiContent).toBe('第一行\n第二行\n第三行');

    const replaced = replaceAiZone(created.content, 'A\r\nB\nC', {
      kind: 'daily',
      periodKey: '2026-12-27'
    });
    expect(replaced.content).not.toContain('\r\n');
    expect(parseDualZoneMarkdown(replaced.content).aiContent).toBe('A\nB\nC');

    const updatedUser = replaceUserZone(replaced.content, '用户1\r\n用户2');
    expect(updatedUser).not.toContain('\r\n');
    expect(parseDualZoneMarkdown(updatedUser).userContent).toBe('用户1\n用户2');
  });
});
