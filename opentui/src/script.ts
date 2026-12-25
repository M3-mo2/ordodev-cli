import type { ApprovalRequest, JsonValue, SessionSummary } from '../../src/core/types.js';

export const SCRIPT_USER =
  'اعمل ملف hello.py يطبع تحية، ثم شغّله واشرح النتيجة بالعربي. Also add a summary table and a short code block.';

export const SCRIPT_REASONING =
  'أفكر في إنشاء ملف Python بسيط يحتوي دالة greeting() تطبع مرحباً، ثم تشغيله عبر run_command والتأكد من الخرج قبل كتابة الملخص بالعربي مع جدول ومقطع كود.';

export const WRITE_FILE_ARGS: JsonValue = {
  path: 'hello.py',
  content: [
    'def greeting(name: str) -> str:',
    '    return f"مرحباً {name}!"',
    '',
    'if __name__ == "__main__":',
    '    print(greeting("OrdoDev"))',
  ].join('\n'),
};

export const RUN_COMMAND_ARGS: JsonValue = { command: 'python hello.py' };

export const WRITE_FILE_RESULT = 'ok: wrote hello.py (5 lines)';

export const RUN_COMMAND_RESULT = 'ok: مرحباً OrdoDev!';

export const SCRIPT_ASSISTANT = [
  'تم إنشاء الملف وتشغيله بنجاح ✅',
  '',
  '### النتيجة',
  '',
  '| الملف | الحالة | المخرجات |',
  '| --- | :---: | --- |',
  '| `hello.py` | ✓ | مرحباً OrdoDev |',
  '| `python hello.py` | ✓ | 1 line |',
  '',
  '```python',
  'def greeting(name: str) -> str:',
  '    return f"مرحباً {name}!"',
  '',
  'print(greeting("OrdoDev"))',
  '```',
  '',
  'شغّل الملف مرة أخرى عبر `python hello.py` — كل شيء جاهز.',
].join('\n');

export const DEMO_SESSIONS: SessionSummary[] = [
  {
    id: 'cli-9f3a1c2b',
    title: 'إصلاح واجهة Cline والجدول العربي',
    updatedAt: new Date(Date.now() - 90_000).toISOString(),
    messageCount: 14,
    state: 'idle',
    balanceCredits: 18.5,
  },
  {
    id: 'cli-2af7c2f2',
    title: 'OpenTUI spike prototype',
    updatedAt: new Date(Date.now() - 7 * 60_000).toISOString(),
    messageCount: 8,
    state: 'running',
    balanceCredits: 18.5,
  },
  {
    id: 'cli-70b1e4aa',
    title: 'Termux proot feasibility notes',
    updatedAt: new Date(Date.now() - 26 * 60 * 60_000).toISOString(),
    messageCount: 23,
    state: 'error',
    balanceCredits: 16.2,
  },
];

export const MENTION_CANDIDATES = [
  'src/app.ts',
  'src/ui/palette.ts',
  'src/ui/entryLines.ts',
  'src/ui/textLayout.ts',
  'src/ui/components/EntryView.tsx',
  'opentui/src/demo.tsx',
  'opentui/src/App.tsx',
  'docs/UI-DESIGN.md',
  'docs/OPENTUI-SPIKE.md',
];

export const DEMO_APPROVAL_REQUEST: ApprovalRequest = {
  id: 'approval-demo-1',
  tool: 'run_command',
  permission: 'exec',
  target: 'python hello.py',
  arguments: RUN_COMMAND_ARGS,
};

export function mentionQuery(draft: string): string | null {
  const match = /(?:^|\s)@([^\s@]*)$/u.exec(draft);
  if (!match) return null;
  return match[1] ?? '';
}

export function mentionCandidates(query: string): string[] {
  const needle = query.toLowerCase();
  return MENTION_CANDIDATES.filter((candidate) => candidate.toLowerCase().includes(needle));
}

export function acceptMention(draft: string, path: string): string {
  return draft.replace(/(?:^|\s)@([^\s@]*)$/u, (full, _query: string) => {
    const prefix = full.startsWith(' ') ? ' ' : '';
    return `${prefix}@${path} `;
  });
}

export const FAKE_REPLY_PREFIX = 'تمام — استلمت رسالتك. هذا رد وهمي من عرض OpenTUI (بدون شبكة).';
