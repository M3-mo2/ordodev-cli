/** Deterministic fake controller harness for OpenTUI PTY/e2e runs (no network/daemon). */
import { runOpenTuiApp } from '../../dist/opentui/app.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const speed = Math.max(0.1, Number(process.env.FAKE_SPEED ?? '1') || 1);

const SCRIPT_USER =
  'اعمل ملف hello.py يطبع تحية، ثم شغّله واشرح النتيجة بالعربي. Also add a summary table and a short code block.';
const SCRIPT_REASONING =
  'أفكر في إنشاء ملف Python بسيط يحتوي دالة greeting() تطبع مرحباً، ثم تشغيله والتأكد من الخرج قبل كتابة الملخص بالعربي مع جدول ومقطع كود.';
const SCRIPT_ASSISTANT = [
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

function initialState() {
  return {
    status: 'idle',
    sessionId: 'cli-fake-1a2b',
    cwd: process.env.FAKE_CWD ?? process.cwd(),
    model: 'Ordo',
    balanceCredits: 18.5,
    costCredits: 0,
    promptTokens: 1200,
    completionTokens: 86,
    lastPromptTokens: 1200,
    lastCompletionTokens: 86,
    contextWindow: 128000,
    transcript: [],
    pendingApproval: null,
    error: null,
    todos: [],
  };
}

const TODO_PLAN = [
  { content: 'Design todo schema', status: 'completed' },
  { content: 'Render live todo panel', status: 'in_progress' },
  { content: 'Write tests', status: 'pending' },
  { content: 'راجع الخطة العربية', status: 'cancelled' },
];

class FakeController {
  constructor() {
    this.state = initialState();
    this.listeners = new Set();
    this.approvalResolver = null;
    this.entrySeq = 0;
  }
  getState() {
    return this.state;
  }
  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(patch) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state);
  }
  append(entry) {
    this.emit({ transcript: [...this.state.transcript, entry] });
  }
  updateEntry(id, patch) {
    this.emit({
      transcript: this.state.transcript.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)),
    });
  }
  async stream(id, kind, text, chunk = 3, delay = 18) {
    const graphemes = Array.from(text);
    let acc = '';
    for (let index = 0; index < graphemes.length; index += chunk) {
      acc += graphemes.slice(index, index + chunk).join('');
      this.updateEntry(id, { text: acc });
      await sleep(delay / speed);
    }
    this.updateEntry(id, { text });
  }
  async submit(text, options = {}) {
    const clientMessageId = options?.clientMessageId ?? `c-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    this.entrySeq += 1;
    this.append({ id: `u-${this.entrySeq}`, kind: 'user', text, clientMessageId });
    if (text.includes('fail')) {
      this.emit({ status: 'error', error: 'تعذر الاتصال مؤقتاً — حاول مرة أخرى' });
      this.append({ id: `err-${this.entrySeq}`, kind: 'error', text: 'تعذر تنفيذ الأمر مؤقتاً — تمت إعادة المحاولة تلقائياً.' });
      return;
    }
    if (text.trim() === '/usage' || text.trim() === '/help') return;
    if (process.env.FAKE_SELECTION_STREAM === '1') {
      this.emit({ status: 'streaming', error: null });
      const streamId = `stream-${this.entrySeq}`;
      this.append({ id: streamId, kind: 'assistant', text: '' });
      await this.stream(
        streamId,
        'assistant',
        'STREAM_SELECT_ALPHA streaming words stay selectable mid-turn STREAM_SELECT_OMEGA',
        2,
        90,
      );
      await sleep(400);
      this.emit({ status: 'idle', lastPromptTokens: 1200, lastCompletionTokens: 40 });
      return;
    }
    if (text.toLowerCase().includes('todo')) {
      this.emit({ status: 'streaming', error: null });
      const todoId = `t-todo-${this.entrySeq}`;
      this.append({
        id: todoId,
        kind: 'tool',
        text: '',
        tool: { name: 'todowrite', arguments: { todos: TODO_PLAN }, status: 'running' },
      });
      this.emit({ todos: TODO_PLAN });
      await sleep(140 / speed);
      const updated = [
        { content: 'Design todo schema', status: 'completed' },
        { content: 'Render live todo panel', status: 'completed' },
        { content: 'Write tests', status: 'in_progress' },
        { content: 'راجع الخطة العربية', status: 'cancelled' },
      ];
      this.updateEntry(todoId, {
        tool: {
          ...this.state.transcript.find((entry) => entry.id === todoId).tool,
          arguments: { todos: updated },
          status: 'done',
          result: 'ok: Todos updated: 2/4 completed, 1 in progress, 1 cancelled. In progress: "Write tests"',
        },
      });
      this.emit({ todos: updated });
      await sleep(100 / speed);
      const assistantId = `a-${this.entrySeq}`;
      this.append({ id: assistantId, kind: 'assistant', text: '' });
      await this.stream(
        assistantId,
        'assistant',
        'تم تحديث قائمة المهام: اكتملت خطوتان والمهمة التالية قيد التنفيذ.',
        3,
        14,
      );
      this.emit({ status: 'idle', lastPromptTokens: 1400, lastCompletionTokens: 120 });
      return;
    }
    this.emit({ status: 'streaming', error: null });
    const reasoningId = `r-${this.entrySeq}`;
    this.append({ id: reasoningId, kind: 'reasoning', text: '' });
    await this.stream(reasoningId, 'reasoning', SCRIPT_REASONING, 2, 14);
    const writeId = `t-write-${this.entrySeq}`;
    this.append({
      id: writeId,
      kind: 'tool',
      text: '',
      tool: {
        name: 'write_file',
        arguments: {
          path: 'hello.py',
          content: 'def greeting(name: str) -> str:\n    return f"مرحباً {name}!"\n',
        },
        status: 'running',
      },
    });
    await sleep(160 / speed);
    this.updateEntry(writeId, {
      tool: {
        ...this.state.transcript.find((entry) => entry.id === writeId).tool,
        status: 'done',
        result: 'ok: wrote hello.py (5 lines)',
      },
    });
    const runId = `t-run-${this.entrySeq}`;
    const request = {
      id: `approval-${this.entrySeq}`,
      tool: 'run_command',
      permission: 'exec',
      target: 'python hello.py',
      arguments: { command: 'python hello.py' },
    };
    this.append({
      id: runId,
      kind: 'tool',
      text: '',
      tool: {
        name: 'run_command',
        arguments: { command: 'python hello.py' },
        status: 'awaiting_approval',
      },
    });
    this.emit({ status: 'awaiting_approval', pendingApproval: request });
    const decision = await new Promise((resolve) => {
      this.approvalResolver = resolve;
    });
    this.emit({ pendingApproval: null, status: 'streaming' });
    if (decision === 'deny') {
      this.updateEntry(runId, {
        tool: {
          ...this.state.transcript.find((entry) => entry.id === runId).tool,
          status: 'denied',
          result: 'ok: denied by user',
        },
      });
    } else {
      await sleep(160 / speed);
      this.updateEntry(runId, {
        tool: {
          ...this.state.transcript.find((entry) => entry.id === runId).tool,
          status: 'done',
          result: 'ok: مرحباً OrdoDev!\nline 2 of output\nline 3 of output\nline 4 of output\nline 5 of output',
        },
      });
    }
    const assistantId = `a-${this.entrySeq}`;
    this.append({ id: assistantId, kind: 'assistant', text: '' });
    await this.stream(assistantId, 'assistant', SCRIPT_ASSISTANT, 3, 14);
    this.emit({ status: 'idle', lastPromptTokens: 1400, lastCompletionTokens: 120 });
  }
  approve(id, decision) {
    if (!this.state.pendingApproval || this.state.pendingApproval.id !== id) return;
    const resolver = this.approvalResolver;
    this.approvalResolver = null;
    resolver?.(decision);
  }
  interrupt() {
    if (this.state.status === 'streaming' || this.state.status === 'awaiting_approval') {
      this.emit({ status: 'idle', pendingApproval: null });
      this.approvalResolver?.('deny');
      this.approvalResolver = null;
    }
  }
  async newSession() {
    this.emit({ ...initialState(), sessionId: `cli-fake-${Date.now()}` });
  }
  quit() {
    this.emit({ status: 'exited' });
  }
  async shutdown() {}
}

class FakeDispatcher {
  async dispatch(invocation) {
    if (invocation.name === 'help') return { lines: ['Commands:', '  /help  Show commands and keybindings'] };
    if (invocation.name === 'usage') return { lines: ['Balance   18.50 cr', 'Session   1200 in / 86 out tokens'] };
    if (invocation.name === 'clear') return { lines: ['Transcript cleared (session continues).'], effect: { type: 'clear' } };
    if (invocation.name === 'new') return { lines: [], effect: { type: 'new' } };
    if (invocation.name === 'quit') return { lines: [], effect: { type: 'quit' } };
    if (invocation.name === 'sessions') {
      return {
        lines: [],
        effect: {
          type: 'show-sessions',
          sessions: [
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
              title: 'OpenTUI real wiring',
              updatedAt: new Date(Date.now() - 7 * 60_000).toISOString(),
              messageCount: 8,
              state: 'running',
              balanceCredits: 18.5,
            },
          ],
        },
      };
    }
    if (invocation.name === 'resume') return { lines: [`Resumed ${invocation.args[0] ?? ''}`] };
    if (invocation.name === 'auto') {
      const arg = (invocation.args[0] ?? 'on').toLowerCase();
      const enabled = arg !== 'off';
      return { lines: [`Auto-approve ${enabled ? 'on' : 'off'}`], effect: { type: 'auto-approve', enabled } };
    }
    return { lines: [`/${invocation.name}: ok`] };
  }
}

const controller = new FakeController();
if (process.env.FAKE_PREFILL === '1') {
  controller.emit({
    transcript: [
      { id: 'u-pre', kind: 'user', text: 'اعمل ملف hello.py واختبره' },
      { id: 'a-pre', kind: 'assistant', text: 'تم إنشاء الملف بنجاح.\n\n| الملف | الحالة |\n| --- | --- |\n| hello.py | ✓ |\n\n```python\nprint("مرحباً")\n```' },
    ],
  });
}
if (process.env.FAKE_TODO_PREFILL === '1') {
  controller.emit({
    todos: TODO_PLAN,
    transcript: [
      { id: 'u-todo-pre', kind: 'user', text: 'رتّب خطة العمل' },
      {
        id: 't-todo-pre',
        kind: 'tool',
        text: '',
        tool: {
          name: 'todowrite',
          arguments: { todos: TODO_PLAN },
          status: 'done',
          result: 'ok: Todos updated: 1/4 completed, 1 in progress, 1 pending, 1 cancelled. In progress: "Render live todo panel"',
        },
      },
      { id: 'a-todo-pre', kind: 'assistant', text: 'تم تحديث قائمة المهام.' },
    ],
  });
}
if (process.env.FAKE_SELECTION_PREFILL === '1') {
  controller.emit({
    transcript: [
      { id: 'u-sel', kind: 'user', text: 'SELECT_USER_LINE' },
      {
        id: 'a-sel',
        kind: 'assistant',
        text: [
          'SELECT_WRAP one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty END_WRAP',
          '',
          'SELECT_ARABIC_START عربي ✅ SELECT_ARABIC_END',
          '',
          '```ts',
          'const SELECT_CODE = "SELECT_CODE_VALUE";',
          '```',
        ].join('\n'),
      },
    ],
  });
}
if (process.env.FAKE_SELECTION_SCROLL === '1') {
  controller.emit({
    transcript: [
      {
        id: 'u-scroll',
        kind: 'user',
        text: Array.from({ length: 30 }, (_, index) => `SCROLL_LINE_${String(index + 1).padStart(2, '0')}`).join('\n'),
      },
      { id: 'a-scroll', kind: 'assistant', text: 'SELECT_SCROLL_TAIL' },
    ],
  });
}
if (process.env.FAKE_TOOL_PREFILL === '1') {
  controller.emit({
    transcript: [
      { id: 'u-tool-pre', kind: 'user', text: 'run hello.py' },
      {
        id: 't-tool-pre',
        kind: 'tool',
        text: '',
        tool: {
          name: 'run_command',
          arguments: { command: 'python hello.py' },
          status: 'done',
          result: 'ok: line 1\nline 2\nline 3\nline 4\nline 5',
        },
      },
    ],
  });
}
const dispatcher = new FakeDispatcher();
const outcome = await runOpenTuiApp({
  controller,
  dispatcher,
  version: '0.20.3',
  env: process.env,
});
process.stdout.write(`OUTCOME ${outcome.type}\n`);
