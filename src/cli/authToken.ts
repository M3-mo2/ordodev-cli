/** Authenticated token lookup with the shared friendly first-run message. */

import type { CliServices } from './context.js';

export async function requireToken(services: CliServices): Promise<string | null> {
  const token = await services.credentials.getToken();
  if (!token) {
    services.io.errLine('You are not logged in. Run `ordo login` to sign in.');
    return null;
  }
  return token;
}
