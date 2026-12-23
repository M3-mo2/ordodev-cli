/** `ordo doctor`: cheap environment/compatibility probe (no network, no secrets printed). */

import { arch, platform, release } from 'node:os';
import { readEnv } from '../config/env.js';
import { Keychain } from '../credentials/keychain.js';
import { resolveShellCandidates } from '../system/nodeProcessRunner.js';
import { resolveTempDir } from '../tools/toolOutput.js';
import { resolveStickyFooter } from '../ui/terminalSupport.js';
import { displayModel } from '../core/modelLabel.js';
import type { CliServices } from './context.js';
import type { HandlerResult } from './commands/handlers.js';

export async function doctorHandler(services: CliServices): Promise<HandlerResult> {
  const env = readEnv();
  const prefix = process.env.PREFIX?.trim();
  const termux = platform() === 'android' || Boolean(prefix && /termux/i.test(prefix));
  const shells = resolveShellCandidates({ platform: process.platform, env: process.env }).map(
    (candidate) => candidate.command,
  );
  const keychain = await Keychain.open();
  const sticky = resolveStickyFooter({
    env: process.env,
    isTTY: Boolean(process.stdout.isTTY),
    platform: process.platform,
  });
  const out = [
    `OrdoDev ${services.version} · ${displayModel()}`,
    `platform: ${platform()} ${arch()} (${release()})${termux ? ' · Termux' : ''}`,
    `node: ${process.version}`,
    `term: ${process.env.TERM || '(unset)'} · tty: ${process.stdout.isTTY ? 'yes' : 'no'} · sticky footer: ${sticky ? 'on' : 'off'}`,
    `shell candidates: ${shells.join(' → ') || '(none)'}`,
    `keychain: ${keychain.available ? 'available' : 'unavailable (encrypted file fallback)'}`,
    `temp dir: ${resolveTempDir(process.env, process.platform)}`,
    `home: ${services.paths.home}`,
    `api base: ${services.config.apiBase}`,
    `tls pins: ${env.tlsPins && env.tlsPins.length > 0 ? `${env.tlsPins.length} configured` : 'off'}`,
  ];
  return { ok: true, out, err: [] };
}
