import { createInterface } from 'node:readline/promises';
import { ConnectMac, type PhoneHubPort } from './cloud.js';
import { inviteParams } from './cloud-model.js';
import { emulatorsFromEnv } from './firebase.js';
import { addPhone, PHONE_PORT, pairingLink, removePhone } from './pairing.js';

/**
 * `inloop connect on|off|status|pair|revoke` (ADR-041). The logic for the CLI's thin command;
 * `inloop phone --connect` runs the relay itself alongside the LAN bridge.
 */

export interface ConnectCliOptions {
  hub: PhoneHubPort;
  /** pair: approve the first valid claim without asking. */
  yes?: boolean;
  /** pair: a name for the phone on the LAN side. */
  name?: string;
  port?: number;
  print?: (line: string) => void;
}

/** A Connect for this Mac, on the emulators when FIRESTORE_EMULATOR_HOST etc. are set. */
export function macConnect(hub: PhoneHubPort, log?: (l: string) => void): ConnectMac {
  const emulators = emulatorsFromEnv();
  return new ConnectMac({ hub, ...(emulators && { emulators }), ...(log && { log }) });
}

export async function runConnect(
  action: string,
  arg: string | undefined,
  o: ConnectCliOptions,
): Promise<void> {
  const print = o.print ?? ((l: string) => console.log(l));
  const c = macConnect(o.hub);
  try {
    switch (action) {
      case 'on':
        await c.enable();
        print('Connect is on. Pair a phone with `inloop connect pair`.');
        break;
      case 'off':
        await c.disable();
        print('Connect is off. Everything this Mac kept in the cloud is deleted.');
        break;
      case 'status':
        print(JSON.stringify(c.status(), null, 2));
        break;
      case 'pair': {
        const invite = await c.createInvite();
        const lan = addPhone(o.name ?? 'iPhone');
        const link = `${pairingLink(lan, o.port ?? PHONE_PORT)}&${new URLSearchParams(inviteParams(invite))}`;
        print('Scan or open this on the phone (it works for ten minutes, once):');
        print(link);
        const until = invite.expiresAt;
        let paired = false;
        try {
          for (;;) {
            if (Date.now() > until) throw new Error('The invite expired. Run pair again.');
            const [claim] = await c.claims(invite.invite);
            if (claim) {
              let ok = o.yes === true;
              if (!ok) {
                const rl = createInterface({ input: process.stdin, output: process.stdout });
                ok = /^y/i.test(await rl.question(`Let "${claim.label}" in? (y/n) `));
                rl.close();
              }
              if (!ok) {
                await c.withdraw(invite.invite);
                print('Not paired.');
                return;
              }
              await c.approve(invite.invite, claim.phone);
              paired = true;
              print(`Paired ${claim.label}.`);
              return;
            }
            await new Promise((r) => setTimeout(r, 2000));
          }
        } finally {
          // A denied, expired or failed pairing must not leave the code's Wi-Fi secret working:
          // the phone that scanned it already has it (Codex review).
          if (!paired) removePhone(lan.id);
        }
      }
      case 'revoke':
        if (!arg) throw new Error('Which phone? See `inloop connect status`.');
        await c.revoke(arg);
        print('Revoked. That phone can no longer read or send anything.');
        break;
      default:
        throw new Error(`Unknown action ${action}: on, off, status, pair, revoke.`);
    }
  } finally {
    await c.stop().catch(() => {});
  }
}
