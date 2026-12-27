import { describe, expect, it } from 'vitest';
import {
  parseWeChatCsv,
  parseWeChatFileContent,
  parseWeChatHtml,
  parseWeChatJson,
  parseWeChatPastedText
} from '@main/collectors/wechat/parsers';
import { redactWeChatText, shouldIncludeChat } from '@main/collectors/wechat/redactor';

describe('WeChat multi-format parsers & redactor', () => {
  it('parses WeChat desktop multi-select format A with multiline messages containing colons and media placeholders', () => {
    const raw = [
      '「产品研发群的聊天记录」',
      '----- 2026-12-27 -----',
      '张三 2026-12-27 09:30:12',
      '早上同步一下进度：',
      '后端: 已完成接口联调',
      '前端: 下午开始验收',
      '',
      '李四 2026-12-27 09:35:00',
      '[图片]',
      '',
      '王五 2026-12-27 09:36:20',
      '[文件] 需求文档v2.pdf'
    ].join('\n');

    const out = parseWeChatPastedText(raw, { defaultDate: '2026-12-20' });
    expect(out.detectedChats).toEqual(['产品研发群']);
    expect(out.detectedDates).toEqual(['2026-12-27']);
    expect(out.messages).toHaveLength(3);
    expect(out.messages[0]).toMatchObject({
      chatName: '产品研发群',
      sender: '张三',
      localDate: '2026-12-27',
      localTime: '09:30:12',
      msgType: 'text'
    });
    expect(out.messages[0].content).toContain('后端: 已完成接口联调');
    expect(out.messages[0].content).toContain('前端: 下午开始验收');
    expect(out.messages[1].msgType).toBe('image');
    expect(out.messages[2].msgType).toBe('file');
  });

  it('parses format B, format C with date separator, format D, forceDate, and plain text fallback', () => {
    const fmtB = parseWeChatPastedText('[2026-12-27 10:00] 赵六: 记得更新周报', {
      defaultDate: '2026-12-01'
    });
    expect(fmtB.messages[0]).toMatchObject({
      sender: '赵六',
      localDate: '2026-12-27',
      localTime: '10:00',
      content: '记得更新周报'
    });

    const fmtC = parseWeChatPastedText(
      '2026年12月26日\n甲 14:20\n好的，下午核对\n乙 14:25\n[链接] 设计稿',
      { defaultDate: '2026-12-27', forceDate: true }
    );
    expect(fmtC.messages).toHaveLength(2);
    expect(fmtC.detectedDates).toEqual(['2026-12-27']);
    expect(fmtC.messages[1].msgType).toBe('link');

    const fmtD = parseWeChatPastedText('张三: 明天上午10点评审\n李四: 收到', {
      defaultDate: '2026-12-27'
    });
    expect(fmtD.messages).toHaveLength(2);
    expect(fmtD.messages[0]).toMatchObject({ sender: '张三', content: '明天上午10点评审' });

    const plain = parseWeChatPastedText('一段随手复制的无格式备忘内容', {
      defaultDate: '2026-12-27'
    });
    expect(plain.messages).toHaveLength(1);
    expect(plain.messages[0]).toMatchObject({ sender: '未知', localDate: '2026-12-27' });
    expect(plain.warnings.length).toBeGreaterThan(0);
  });

  it('parses JSON arrays, wrapped objects, seconds/ms timestamps, and handles invalid JSON safely', () => {
    const secTs = Math.floor(new Date(2026, 11, 27, 11, 0, 0).getTime() / 1000);
    const msTs = new Date(2026, 11, 27, 12, 30, 0).getTime();

    const wrapped = parseWeChatJson(
      JSON.stringify({
        talkerName: '核心项目群',
        messages: [
          { nickName: 'Alice', CreateTime: secTs, StrContent: '上午完成压测' },
          { sender: 'Bob', timestamp: msTs, content: '已修复内存泄漏' }
        ]
      }),
      { defaultDate: '2026-12-27' }
    );
    expect(wrapped.messages).toHaveLength(2);
    expect(wrapped.detectedChats).toEqual(['核心项目群']);
    expect(wrapped.messages[0].localDate).toBe('2026-12-27');
    expect(wrapped.messages[1].sender).toBe('Bob');

    const bad = parseWeChatJson('{not-valid-json', { defaultDate: '2026-12-27' });
    expect(bad.messages).toEqual([]);
    expect(bad.warnings.length).toBeGreaterThan(0);
  });

  it('parses RFC-4180 CSV with BOM, quoted commas, escaped quotes, and multiline content', () => {
    const csv =
      '\uFEFFStrTime,NickName,StrContent,Talker\r\n' +
      '2026-12-27 15:00:00,张三,"第一行,含逗号\n第二行 ""引用""",研发群\r\n';
    const out = parseWeChatCsv(csv, { defaultDate: '2026-12-20' });
    expect(out.messages).toHaveLength(1);
    expect(out.messages[0]).toMatchObject({
      chatName: '研发群',
      sender: '张三',
      localDate: '2026-12-27',
      localTime: '15:00:00'
    });
    expect(out.messages[0].content).toBe('第一行,含逗号\n第二行 "引用"');
  });

  it('parses HTML without DOM, strips script/style, extracts title, and decodes entities without double-unescaping', () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <title>架构讨论组</title>
          <style>.hidden { display: none; }</style>
        </head>
        <body>
          <script>alert("should be stripped")</script>
          <div>张三 2026-12-27 16:00:00<br/>检查 &lt;tag&gt; 与 &amp;lt;literal&amp;gt; &amp; &#x4F60;&#22909;</div>
        </body>
      </html>
    `;
    const out = parseWeChatHtml(html, { defaultDate: '2026-12-27' });
    expect(out.detectedChats).toEqual(['架构讨论组']);
    expect(out.messages).toHaveLength(1);
    expect(out.messages[0].content).not.toContain('alert(');
    expect(out.messages[0].content).not.toContain('display: none');
    expect(out.messages[0].content).toContain('<tag>');
    expect(out.messages[0].content).toContain('&lt;literal&gt;');
    expect(out.messages[0].content).toContain('你好');

    const routed = parseWeChatFileContent(html, 'chat.htm', { defaultDate: '2026-12-27' });
    expect(routed.messages).toHaveLength(1);
  });

  it('redacts built-in PII, tokens, and WeCom keys, honors blacklist priority, and bounds ReDoS custom patterns', () => {
    expect(
      shouldIncludeChat('私密家庭群', {
        allowedChats: ['私密家庭群', '研发群'],
        ignoredChats: ['私密家庭群']
      })
    ).toBe(false);
    expect(
      shouldIncludeChat('研发群', {
        allowedChats: ['研发群'],
        ignoredChats: []
      })
    ).toBe(true);
    expect(
      shouldIncludeChat('其他群', {
        allowedChats: ['研发群'],
        ignoredChats: []
      })
    ).toBe(false);

    const sample =
      '手机 13812345678 身份证 11010119900307123X 银行卡 6222021234567890123 token=secret_abc https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=my-wecom-key-123 内部号 PROJ-999';
    const redacted = redactWeChatText(sample, {
      redactBuiltInPii: true,
      redactPatterns: ['PROJ-\\d+', '(a+)+b']
    });
    expect(redacted).toContain('[PHONE]');
    expect(redacted).toContain('[ID_CARD]');
    expect(redacted).toContain('[BANK_CARD]');
    expect(redacted).toContain('key=[REDACTED]');
    expect(redacted).toContain('token=[REDACTED]');
    expect(redacted).toContain('[REDACTED]');
    expect(redacted).not.toContain('13812345678');
    expect(redacted).not.toContain('11010119900307123X');
    expect(redacted).not.toContain('6222021234567890123');
    expect(redacted).not.toContain('my-wecom-key-123');
    expect(redacted).not.toContain('PROJ-999');

    // Syntactically valid pattern that can cause heavy backtracking must terminate quickly.
    const start = Date.now();
    const evilInput = `${'a'.repeat(5000)}!`;
    const result = redactWeChatText(evilInput, {
      redactBuiltInPii: false,
      redactPatterns: ['a+a+a+a+a+b']
    });
    expect(Date.now() - start).toBeLessThan(1500);
    expect(result.length).toBe(evilInput.length);
  });
});
