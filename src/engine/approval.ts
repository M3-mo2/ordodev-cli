/** Approval policy: read is always allowed; write/exec prompt or obey --yolo/--approve. */

import type { Approver } from '../core/interfaces.js';
import type { ApprovalDecision, ApprovalRequest, Permission } from '../core/types.js';

export type ApprovalMode = 'interactive' | 'noninteractive';

export interface SessionApproverOptions {
  mode: ApprovalMode;
  yolo?: boolean;
  autoApprove?: Iterable<Permission>;
  prompt?: (request: ApprovalRequest) => Promise<ApprovalDecision>;
}

export class SessionApprover implements Approver {
  private readonly alwaysAllowed = new Set<string>();
  private readonly autoApprove: Set<Permission>;
  private readonly mode: ApprovalMode;
  private readonly yolo: boolean;
  private readonly prompt: ((request: ApprovalRequest) => Promise<ApprovalDecision>) | undefined;

  constructor(options: SessionApproverOptions) {
    this.mode = options.mode;
    this.yolo = options.yolo === true;
    this.autoApprove = new Set(options.autoApprove ?? []);
    this.prompt = options.prompt;
  }

  async requestApproval(request: ApprovalRequest): Promise<ApprovalDecision> {
    if (request.permission === 'read') return 'once';
    if (this.yolo) return 'once';
    if (this.alwaysAllowed.has(request.tool)) return 'once';
    if (this.autoApprove.has(request.permission)) return 'once';
    if (this.mode === 'noninteractive' || !this.prompt) return 'deny';

    const decision = await this.prompt(request);
    if (decision === 'always') this.alwaysAllowed.add(request.tool);
    return decision;
  }

  isAlwaysAllowed(tool: string): boolean {
    return this.alwaysAllowed.has(tool);
  }
}

export function parseApproveList(value: string | undefined): Permission[] {
  if (!value) return [];
  const allowed = new Set<Permission>();
  for (const part of value.split(',')) {
    const trimmed = part.trim().toLowerCase();
    if (trimmed === 'read' || trimmed === 'write' || trimmed === 'exec') allowed.add(trimmed);
  }
  return [...allowed];
}
