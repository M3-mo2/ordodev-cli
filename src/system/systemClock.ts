/** Real wall-clock implementation of the core Clock port. */

import type { Clock } from '../core/interfaces.js';

export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }

  async sleep(ms: number): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, ms));
  }
}
