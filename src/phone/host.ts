import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  ConnectView,
  PhoneApproval,
  PhoneEntry,
  PhoneStatus,
  UiEvent,
} from '../app/shared/ipc.js';
import { inloopHome } from '../core/config.js';
import { readPhoneFirsts } from '../core/phone-firsts.js';
import { PhoneBridge } from './bridge.js';
import type { ConnectMac, VerifiedClaim } from './cloud.js';
import { type ConnectInvite, INVITE_TTL_MS, inviteParams } from './cloud-model.js';
import { type PhoneCaller, PhoneHub, type PhoneService } from './hub.js';
import {
  addPhone,
  forgetLabel,
  type PairedPhone,
  PHONE_PORT,
  pairedPhones,
  pairingLink,
  phoneLabel,
  prunePending,
  removePhone,
  renameOnMac,
  setNickname,
  shownName,
  updatePhone,
} from './pairing.js';
import type { PhoneIntro, PhoneWelcome } from './protocol.js';

/**
 * `PhoneHost`: the companion phone, run by the Mac app's own service (stdio.ts) rather than a
 * terminal. It owns the hub, the LAN bridge and Connect, and is what Settings › Your phone talks
 * to through the service (`phone:*`, `connect:*`):
 *
 * - **The bridge** runs whenever a phone is paired (or a pairing code is on screen), and stops
 *   when the last one is unpaired. Which phones have a stream open is "connected".
 * - **Pairing** (`pair`): a LAN secret made for the code on screen, hidden from the list until a
 *   phone uses it, and gone if the code expires or is cancelled unused. With Connect on, the code
 *   also carries a ten-minute invite; a phone's claim on it waits for the person's Approve on the
 *   Mac (`approve`), which replaces the CLI's y/n. Deny removes the LAN secret as well, since the
 *   phone that claimed scanned the same code.
 * - **Connect** (`setConnect`): `ConnectMac.enable` + `start`, or `disable` (deletes everything the
 *   Mac kept in the relay). A start that fails (offline) is retried with a growing wait.
 *
 * Every change is pushed to the window as a `phone-status` event.
 */

/** What the host needs from Connect: `ConnectMac`, or a fake in tests. */
export type ConnectPort = Pick<
  ConnectMac,
  | 'enabled'
  | 'enable'
  | 'disable'
  | 'start'
  | 'stop'
  | 'status'
  | 'createInvite'
  | 'claims'
  | 'approve'
  | 'withdraw'
  | 'revoke'
  | 'lastSync'
>;

export interface PhoneHostService extends PhoneService {
  liveMeeting():
    | { project: string; startedAt: string; channel?: string; title?: string }
    | undefined;
}

export interface PhoneHostOptions {
  service: PhoneHostService;
  /** Events for the window only (the phone gets the hub's). */
  emit: (e: UiEvent) => void;
  /** `always`: serve even with no phone paired (INLOOP_PHONE=1). `off`: never (INLOOP_PHONE=0). */
  mode?: 'auto' | 'always' | 'off';
  hub?: PhoneHub;
  /** Where and how the bridge listens. Default: the LAN, port 47930, advertised with Bonjour. */
  bridge?: { host?: string; port?: number; advertise?: boolean };
  /**
   * Makes Connect for this hub: `ConnectMac` in the app (loaded only when Connect is used, since
   * the Firebase SDK is large), a fake in tests. Without one, Connect isn't offered.
   */
  connect?: (hub: PhoneHub) => ConnectPort | Promise<ConnectPort>;
  /** Whether Connect is on, without the network (default: connect.json says so). */
  connectOn?: () => boolean;
  log?: (line: string) => void;
  now?: () => number;
  /** How often an open invite is checked for a claim. */
  claimPollMs?: number;
  /** How long a pairing code works. */
  pairTtlMs?: number;
}

type CloudPhone = ReturnType<ConnectPort['status']>['phones'][number];

interface Pairing {
  phone: PairedPhone;
  port: number;
  expiresAt: number;
  invite?: ConnectInvite;
  done: boolean;
  name?: string;
  problem?: string;
  /** The person closed it; it keeps waiting in the background for a claim already on its way. */
  dismissed?: boolean;
  timer?: NodeJS.Timeout;
  poll?: NodeJS.Timeout;
}

/** How often a phone's "last seen" is written to phone.json at most. */
const SEEN_WRITE_MS = 5 * 60_000;
/** Connect's retry waits after a start fails (offline): 1, 2, 5, then every 10 minutes. */
const RETRY_MS = [60_000, 120_000, 300_000, 600_000];

export class PhoneHost {
  readonly hub: PhoneHub;
  private bridge?: PhoneBridge;
  private starting?: Promise<PhoneBridge>;
  private bridgeProblem?: string;
  private cloud?: ConnectPort;
  private connectRunning = false;
  private connectBusy?: 'on' | 'off';
  private connectProblem?: string;
  private retries = 0;
  private retryTimer?: NodeJS.Timeout;
  private pairing?: Pairing;
  private approval?: PhoneApproval;
  private seenWritten = new Map<string, number>();
  private stopped = false;

  constructor(private opts: PhoneHostOptions) {
    this.hub =
      opts.hub ?? new PhoneHub({ service: opts.service, ...(opts.log && { log: opts.log }) });
    this.hub.onLeave((caller) => this.leave(caller));
    this.hub.onHello((caller, intro, ts) => this.hello(caller, intro, ts));
    // ADR-086: each phone's log lines say which phone (its name here).
    this.hub.onPhoneName((caller) => {
      const id = this.callerId(caller);
      if (!id) return undefined;
      const lan = this.paired().find((p) => p.id === id);
      const names = lan ?? phoneLabel(id);
      return names?.macName || names?.nickname || lan?.name || undefined;
    });
  }

  private get mode() {
    return this.opts.mode ?? 'auto';
  }
  private now() {
    return this.opts.now?.() ?? Date.now();
  }
  private log(line: string) {
    this.opts.log?.(`[phone] ${line}`);
  }
  private get ttl() {
    return this.opts.pairTtlMs ?? INVITE_TTL_MS;
  }

  /** Every event the window gets: the phone's share goes through the hub (and v1 streams). */
  publish(e: UiEvent): void {
    this.hub.publish(e);
    this.bridge?.publish(e);
  }

  /** At service start: serve if a phone is paired, and relay if Connect is on. */
  async start(): Promise<void> {
    if (this.mode === 'off') return;
    prunePending(this.ttl, this.now());
    if (this.mode === 'always' || this.paired().length) {
      await this.ensureBridge().catch((err: Error) => this.log(`not started: ${err.message}`));
    }
    if (this.connectOn()) await this.startConnect();
  }

  async stop(): Promise<void> {
    // ADR-074: phones on the Wi-Fi hear that In the Loop quit, before their stream ends.
    if (!this.stopped) this.hub.goingAway('quit');
    this.stopped = true;
    clearTimeout(this.retryTimer);
    this.clearPairingTimers();
    this.hub.close();
    await this.bridge?.stop().catch(() => {});
    this.bridge = undefined;
    if (this.cloud && this.connectRunning) await this.cloud.stop().catch(() => {});
  }

  /**
   * The Mac is going to sleep, or woke (the shell's `mac:power`, ADR-074). Going: phones on the
   * Wi-Fi hear so now, and Connect marks the Mac asleep rather than waiting out its heartbeats.
   * Woke: Connect says it's awake again at once.
   */
  async power(state: 'sleep' | 'wake'): Promise<void> {
    if (this.stopped) return;
    if (state === 'sleep') this.hub.goingAway('sleep');
    if (!this.cloud || !this.connectRunning) return;
    const c = this.cloud as Partial<Pick<ConnectMac, 'sleeping' | 'woke'>>;
    await (state === 'sleep' ? c.sleeping?.() : c.woke?.())?.catch((err: Error) =>
      this.log(`connect ${state}: ${err.message}`),
    );
  }

  // ── status ─────────────────────────────────────────────────────────────────────────────

  private paired(): PairedPhone[] {
    return pairedPhones().filter((p) => !p.pending);
  }

  private connectOn(): boolean {
    if (this.cloud) return this.cloud.enabled;
    if (!this.opts.connect) return false;
    return (this.opts.connectOn ?? connectFileOn)();
  }

  /** Connect, once loaded (`loadConnect`): Connect is on, or being turned on. */
  private connect(): ConnectPort {
    if (!this.cloud) throw new Error('Connect is not available here.');
    return this.cloud;
  }

  private async loadConnect(): Promise<ConnectPort> {
    if (!this.cloud) {
      if (!this.opts.connect) throw new Error('Connect is not available here.');
      this.cloud = await this.opts.connect(this.hub);
    }
    return this.cloud;
  }

  /** The Connect phones that can still reach this Mac, by uid. */
  private cloudPhones(): Map<string, CloudPhone> {
    const out = new Map<string, CloudPhone>();
    if (!this.connectOn()) return out;
    if (!this.cloud) return out;
    try {
      for (const p of this.cloud.status().phones) if (!p.revokedAt) out.set(p.uid, p);
    } catch (err) {
      this.log(`connect status: ${(err as Error).message}`);
    }
    return out;
  }

  connectView(): ConnectView {
    const on = this.connectOn();
    const last = this.cloud?.lastSync;
    return {
      on,
      running: on && this.connectRunning,
      ...(this.connectBusy && { busy: this.connectBusy }),
      ...(on && last && { lastSync: new Date(last).toISOString() }),
      ...(on && this.connectProblem && { problem: this.connectProblem }),
    };
  }

  status(): PhoneStatus {
    const connected = new Set(this.bridge?.connected() ?? []);
    const cloud = this.cloudPhones();
    const lan = this.paired();
    const linked = new Set(lan.map((p) => p.connect).filter(Boolean));
    const phones: PhoneEntry[] = [
      ...lan.map((p) => ({
        id: p.id,
        name: shownName(p),
        ...(p.macName && p.nickname && { nickname: p.nickname }),
        ...(p.macName && { renamed: true }),
        pairedAt: p.pairedAt,
        ...(p.lastSeen && { lastSeen: p.lastSeen }),
        connected: connected.has(p.id),
        away: Boolean(p.connect && cloud.has(p.connect)),
      })),
      ...[...cloud.values()]
        .filter((c) => !linked.has(c.uid))
        .map((c) => {
          const names = phoneLabel(`c:${c.uid}`);
          const nickname = names?.nickname || c.label;
          return {
            id: `c:${c.uid}`,
            name: names?.macName || nickname,
            ...(names?.macName && { nickname, renamed: true }),
            pairedAt: c.pairedAt,
            connected: false,
            away: true,
          };
        }),
    ];
    const p = this.pairing;
    const live = this.opts.service.liveMeeting();
    return {
      serving: Boolean(this.bridge),
      ...(this.bridgeProblem && { problem: this.bridgeProblem }),
      phones,
      ...(p &&
        !p.dismissed && {
          pairing: {
            link: this.link(p),
            expiresAt: p.expiresAt,
            connect: Boolean(p.invite),
            done: p.done,
            ...(p.name && { name: this.macNameOf(p.phone.id) ?? p.name }),
            ...(p.problem && { problem: p.problem }),
          },
        }),
      ...(this.approval && {
        // The phone asking is the one that scanned this code: if it's been given a nickname here
        // already, the card says that.
        approval: { ...this.approval, label: this.macNameOf(p?.phone.id) ?? this.approval.label },
      }),
      connect: this.connectView(),
      ...(live?.channel === 'phone' && {
        live: { project: live.project, ...(live.title && { title: live.title }) },
      }),
      firsts: readPhoneFirsts(),
    };
  }

  /** A phone's name on this Mac, if it was given one. */
  private macNameOf(id: string | undefined): string | undefined {
    return id ? pairedPhones().find((x) => x.id === id)?.macName : undefined;
  }

  private changed(): void {
    if (!this.stopped) this.opts.emit({ type: 'phone-status', status: this.status() });
  }

  // ── the LAN bridge ─────────────────────────────────────────────────────────────────────

  private async ensureBridge(): Promise<PhoneBridge> {
    if (this.bridge) return this.bridge;
    if (this.starting) return this.starting;
    const bridge = new PhoneBridge({
      call: (m, a) => this.opts.service.call(m, a),
      hub: this.hub,
      advertise: this.opts.bridge?.advertise ?? true,
      ...(this.opts.bridge?.host && { host: this.opts.bridge.host }),
      ...(this.opts.bridge?.port !== undefined && { port: this.opts.bridge.port }),
      ...(this.opts.log && { log: this.opts.log }),
      onSeen: (phone, device) => this.seen(phone, device),
      onStreams: () => this.changed(),
    });
    this.starting = bridge
      .start()
      .then(() => {
        this.bridge = bridge;
        this.bridgeProblem = undefined;
        return bridge;
      })
      .catch((err: NodeJS.ErrnoException) => {
        this.bridgeProblem =
          err.code === 'EADDRINUSE'
            ? `Something else on this Mac is using the phone’s connection (port ${this.opts.bridge?.port ?? PHONE_PORT}). Quit \`inloop phone\` if it’s running in a terminal.`
            : `The phone’s connection couldn’t start: ${err.message}`;
        throw new Error(this.bridgeProblem);
      })
      .finally(() => {
        this.starting = undefined;
        this.changed();
      });
    return this.starting;
  }

  /** No phones and no code on screen: nothing to serve, so no open port. */
  private async maybeStopBridge(): Promise<void> {
    if (this.mode === 'always' || this.pairing || this.paired().length || !this.bridge) return;
    const b = this.bridge;
    this.bridge = undefined;
    await b.stop().catch(() => {});
    this.log('no phones paired; stopped serving');
  }

  /** A paired phone reached the bridge. A pending one is now paired (it used the code). */
  private seen(phone: PairedPhone, device?: string): void {
    const now = this.now();
    if (phone.pending) {
      updatePhone(phone.id, { pending: false, lastSeen: new Date(now).toISOString() });
      // What it calls itself at pairing; its `phone:hello` (a higher revision) wins after.
      if (device) setNickname(phone.id, device, 0);
      const name = device ?? phone.name;
      this.seenWritten.set(phone.id, now);
      const p = this.pairing;
      if (p && p.phone.id === phone.id) {
        p.done = true;
        p.name = name;
      }
      this.log(`paired ${name}`);
      this.changed();
      return;
    }
    if (now - (this.seenWritten.get(phone.id) ?? 0) < SEEN_WRITE_MS) return;
    this.seenWritten.set(phone.id, now);
    updatePhone(phone.id, { lastSeen: new Date(now).toISOString() });
    // A phone paired before nicknames (ADR-067): the name it has is its nickname, unless it's
    // the default and the phone has said a better one.
    if (phone.nickname === undefined) {
      const was = phone.name && phone.name !== 'iPhone' ? phone.name : device;
      if (was && setNickname(phone.id, was, 0)) this.changed();
    }
  }

  // ── names (ADR-067) ────────────────────────────────────────────────────────────────────

  /** The phone's id here: its Wi-Fi pairing's, or `c:<uid>` when it's paired only through Connect. */
  private callerId(caller: PhoneCaller): string | undefined {
    if (caller.lan) return this.paired().some((p) => p.id === caller.lan) ? caller.lan : undefined;
    if (!caller.connect) return undefined;
    const lan = this.paired().find((p) => p.connect === caller.connect);
    return lan ? lan.id : `c:${caller.connect}`;
  }

  /** A phone said what it calls itself (`phone:hello`): kept, unless an older revision. */
  async hello(caller: PhoneCaller, intro: PhoneIntro, ts: number): Promise<PhoneWelcome> {
    const id = this.callerId(caller);
    if (!id) throw new Error('Only a paired phone can say hello.');
    if (setNickname(id, intro.name, intro.rev ?? ts)) this.changed();
    const lan = this.paired().find((p) => p.id === id);
    const names = lan ?? phoneLabel(id) ?? {};
    const nickname = names.nickname ?? intro.name;
    return {
      id,
      name: (names.macName || nickname).slice(0, 40),
      nickname: nickname.slice(0, 40),
      renamedOnMac: Boolean(names.macName),
    };
  }

  /** Renames a phone on this Mac; '' goes back to the phone's own nickname. */
  async rename(id: string, name: string): Promise<PhoneStatus> {
    const known = this.status().phones.some((p) => p.id === id);
    if (!known || !renameOnMac(id, name)) throw new Error('That phone isn’t paired with this Mac.');
    this.changed();
    return this.status();
  }

  // ── pairing ────────────────────────────────────────────────────────────────────────────

  private link(p: Pairing): string {
    const lan = pairingLink(p.phone, p.port);
    return p.invite ? `${lan}&${new URLSearchParams(inviteParams(p.invite))}` : lan;
  }

  /** Shows a pairing code: the one on screen while it's good for another minute, else a new one. */
  async pair(): Promise<PhoneStatus> {
    if (this.mode === 'off') throw new Error('The phone is turned off on this Mac.');
    const now = this.now();
    const p = this.pairing;
    if (p && !p.done && p.expiresAt > now + 60_000) {
      p.dismissed = false;
      if (this.connectOn() && !p.invite) await this.addInvite(p);
      this.changed();
      return this.status();
    }
    this.endPairing();
    prunePending(this.ttl, now);
    const bridge = await this.ensureBridge();
    const phone = addPhone('iPhone', { pending: true });
    const pairing: Pairing = { phone, port: bridge.port, expiresAt: now + this.ttl, done: false };
    this.pairing = pairing;
    pairing.timer = setTimeout(() => void this.expire(pairing), this.ttl);
    pairing.timer.unref?.();
    if (this.connectOn()) await this.addInvite(pairing);
    this.changed();
    return this.status();
  }

  /** Adds Connect's invite to a code. If the relay can't be reached, the code is Wi-Fi only. */
  private async addInvite(p: Pairing): Promise<void> {
    try {
      const invite = await withTimeout((await this.loadConnect()).createInvite(), 15_000);
      if (this.pairing !== p) {
        await this.connect()
          .withdraw(invite.invite)
          .catch(() => {});
        return;
      }
      p.invite = invite;
      p.problem = undefined;
      p.expiresAt = Math.min(p.expiresAt, invite.expiresAt);
      this.pollClaims(p);
    } catch (err) {
      this.log(`invite: ${(err as Error).message}`);
      p.problem =
        'Connect couldn’t reach the relay just now, so this code works on your Wi-Fi only.';
    }
  }

  private pollClaims(p: Pairing): void {
    let busy = false;
    p.poll = setInterval(() => {
      if (busy || !p.invite || this.approval || this.pairing !== p) return;
      busy = true;
      this.connect()
        .claims(p.invite.invite)
        .then((claims: VerifiedClaim[]) => {
          const c = claims[0];
          if (!c || this.pairing !== p || !p.invite) return;
          clearInterval(p.poll);
          this.approval = { invite: p.invite.invite, phone: c.phone, label: c.label };
          this.log(`${c.label} asks to connect`);
          this.changed();
        })
        .catch((err: Error) => this.log(`claims: ${err.message}`))
        .finally(() => {
          busy = false;
        });
    }, this.opts.claimPollMs ?? 2000);
    p.poll.unref?.();
  }

  /**
   * The person closed the code. Unused, it stops working at once (its LAN secret is removed and
   * the invite withdrawn); a phone that already used it, or whose claim is waiting, carries on.
   */
  async cancelPair(): Promise<PhoneStatus> {
    const p = this.pairing;
    if (!p) return this.status();
    if (p.done || (this.approval && this.approval.invite === p.invite?.invite)) {
      p.dismissed = true;
      if (p.done && !p.invite) this.endPairing();
    } else {
      this.endPairing();
    }
    await this.maybeStopBridge();
    this.changed();
    return this.status();
  }

  private clearPairingTimers(): void {
    clearTimeout(this.pairing?.timer);
    clearInterval(this.pairing?.poll);
  }

  /** Ends the pairing: an unused LAN secret is removed and an unclaimed invite withdrawn. */
  private endPairing(): void {
    const p = this.pairing;
    if (!p) return;
    this.clearPairingTimers();
    this.pairing = undefined;
    if (!p.done) {
      removePhone(p.phone.id);
      this.bridge?.drop(p.phone.id);
    }
    if (p.invite && this.approval?.invite === p.invite.invite) this.approval = undefined;
    if (p.invite && this.connectOn()) {
      const I = p.invite.invite;
      void this.connect()
        .withdraw(I)
        .catch((err: Error) => this.log(`withdraw: ${err.message}`));
    }
  }

  private async expire(p: Pairing): Promise<void> {
    if (this.pairing !== p) return;
    this.endPairing();
    await this.maybeStopBridge();
    this.changed();
  }

  /**
   * Approve or Deny on the Mac, for a phone that claimed this Mac's invite. Approve admits it to
   * Connect (one transaction, ADR-041) and ties it to the code's LAN pairing; Deny withdraws the
   * invite and removes that LAN secret too.
   */
  async approve(invite: string, phone: string, yes: boolean): Promise<PhoneStatus> {
    const a = this.approval;
    if (!a || a.invite !== invite || a.phone !== phone)
      throw new Error('That request is no longer waiting. Pair the phone again.');
    this.approval = undefined;
    const p = this.pairing?.invite?.invite === invite ? this.pairing : undefined;
    if (yes) {
      let claim: VerifiedClaim;
      try {
        claim = await this.connect().approve(invite, phone);
      } catch (err) {
        // Still waiting: the card stays, so Approve can be tried again (or Deny) (Codex review).
        if (!this.approval) this.approval = a;
        this.changed();
        throw new Error(friendly(err, 'Couldn’t approve the phone'));
      }
      if (p) {
        updatePhone(p.phone.id, { pending: false, connect: phone });
        setNickname(p.phone.id, claim.label, 0);
        p.done = true;
        p.name = claim.label;
        // The invite is used: nothing left to withdraw or wait for.
        p.invite = undefined;
        this.clearPairingTimers();
        if (p.dismissed) this.pairing = undefined;
      }
    } else {
      await this.connect()
        .withdraw(invite)
        .catch((err: Error) => this.log(`withdraw: ${err.message}`));
      if (p) {
        this.clearPairingTimers();
        this.pairing = undefined;
        removePhone(p.phone.id);
        this.bridge?.drop(p.phone.id);
      }
      await this.maybeStopBridge();
    }
    this.changed();
    return this.status();
  }

  /** Unpairs a phone everywhere: its LAN secret, its open streams, and its Connect membership. */
  async unpair(id: string): Promise<PhoneStatus> {
    const cloudOnly = id.startsWith('c:') ? id.slice(2) : undefined;
    const lan = cloudOnly ? undefined : this.paired().find((p) => p.id === id);
    if (!cloudOnly && !lan) throw new Error('That phone isn’t paired with this Mac.');
    const uid = cloudOnly ?? lan?.connect;
    if (uid && this.connectOn() && this.cloudPhones().has(uid)) {
      try {
        await this.connect().revoke(uid);
      } catch (err) {
        throw new Error(friendly(err, 'Couldn’t unpair it from Connect'));
      }
    } else if (cloudOnly) {
      throw new Error('That phone isn’t paired with this Mac.');
    }
    if (lan) {
      removePhone(lan.id);
      this.bridge?.drop(lan.id);
      this.seenWritten.delete(lan.id);
    }
    if (cloudOnly) forgetLabel(id);
    await this.maybeStopBridge();
    this.changed();
    return this.status();
  }

  /**
   * A phone unpaired itself (`phone:leave`, over the Wi-Fi or through Connect's mailbox): it goes
   * as if unpaired here. Best effort, since the phone has already wiped itself. The Wi-Fi pairing
   * goes first, without waiting on the relay (a Mac on the Wi-Fi with no internet can leave a
   * Firestore write pending for a long time); then Connect, bounded. If the relay can't be
   * reached, the membership stays in the list for an Unpair here.
   */
  async leave(caller: PhoneCaller): Promise<void> {
    const lan = this.paired().find(
      (p) =>
        (caller.lan && p.id === caller.lan) || (caller.connect && p.connect === caller.connect),
    );
    if (lan) {
      removePhone(lan.id);
      this.bridge?.drop(lan.id);
      this.seenWritten.delete(lan.id);
    }
    this.log(`${lan?.name ?? 'a phone'} unpaired itself`);
    await this.maybeStopBridge();
    this.changed();
    const uid = caller.connect ?? lan?.connect;
    if (uid && this.connectOn() && this.cloudPhones().has(uid)) {
      await withTimeout(this.connect().revoke(uid), 30_000).catch((err: Error) =>
        this.log(`leave: Connect: ${err.message}`),
      );
      this.changed();
    }
  }

  // ── Connect ────────────────────────────────────────────────────────────────────────────

  private async startConnect(): Promise<void> {
    clearTimeout(this.retryTimer);
    if (this.stopped || !this.connectOn()) return;
    try {
      await (await this.loadConnect()).start();
      this.connectRunning = true;
      this.connectProblem = undefined;
      this.retries = 0;
    } catch (err) {
      this.connectRunning = false;
      const wait = RETRY_MS[Math.min(this.retries++, RETRY_MS.length - 1)]!;
      this.connectProblem = 'Can’t reach the relay right now. Trying again in a few minutes.';
      this.log(`connect: ${(err as Error).message}; again in ${wait / 1000}s`);
      this.retryTimer = setTimeout(() => void this.startConnect(), wait);
      this.retryTimer.unref?.();
    }
    this.changed();
  }

  /** Connect on (signs in, creates this Mac in the relay, starts relaying) or off (deletes it). */
  async setConnect(on: boolean): Promise<PhoneStatus> {
    if (this.connectBusy) throw new Error(`Connect is already turning ${this.connectBusy}.`);
    if (on === this.connectOn() && (!on || this.connectRunning)) return this.status();
    this.connectBusy = on ? 'on' : 'off';
    this.changed();
    try {
      if (on) {
        await (await this.loadConnect()).enable();
        this.retries = 0;
        await this.startConnect();
        const p = this.pairing;
        if (p && !p.done && !p.invite) await this.addInvite(p);
      } else {
        await this.loadConnect();
        clearTimeout(this.retryTimer);
        const p = this.pairing;
        if (p) {
          // The relay is about to delete the invite; the code on screen goes back to Wi-Fi only.
          clearInterval(p.poll);
          p.invite = undefined;
        }
        this.approval = undefined;
        await this.connect().disable();
        this.connectRunning = false;
        this.connectProblem = undefined;
        for (const ph of pairedPhones()) if (ph.connect) updatePhone(ph.id, { connect: '' });
      }
    } catch (err) {
      throw new Error(friendly(err, on ? 'Couldn’t turn Connect on' : 'Couldn’t turn Connect off'));
    } finally {
      this.connectBusy = undefined;
      this.changed();
    }
    return this.status();
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      t = setTimeout(() => reject(new Error('timed out')), ms);
    }),
  ]).finally(() => clearTimeout(t));
}

/** A Firebase error in the person's words. */
function friendly(err: unknown, what: string): string {
  const m = (err as Error)?.message ?? String(err);
  if (/network|offline|unavailable|timed out|ENOTFOUND|ECONNREFUSED/i.test(m))
    return `${what}: the relay can’t be reached. Check this Mac is online, then try again.`;
  if (/expired/i.test(m)) return `${what}: the code expired. Pair the phone again.`;
  return `${what}: ${m.replace(/^Firebase:\s*/, '')}`;
}

/** Whether connect.json says Connect is on, without loading Firebase (cloud.ts). */
function connectFileOn(): boolean {
  const f = join(inloopHome(), 'connect.json');
  if (!existsSync(f)) return false;
  try {
    return (JSON.parse(readFileSync(f, 'utf8')) as { enabled?: unknown }).enabled === true;
  } catch {
    return false;
  }
}
