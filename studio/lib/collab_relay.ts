import { randomBytes } from "node:crypto";
import { networkInterfaces } from "node:os";
import { compileGuestUiPayload, type CompiledGuestUiPayload } from "./html_form_compiler";
import { renderQrSvg } from "./qr_svg";
import type { StudioSnapshot } from "./aidlc_reader";

export type CollabRole =
  | "observer"
  | "product_approver"
  | "second_reviewer"
  | "release_manager"
  | "unit_pair";

export interface CollabInviteLink {
  role: CollabRole;
  roleLabel: string;
  canWrite: boolean;
  token: string;
  url: string;
  qrSvg: string;
  description: string;
}

export interface CollabParticipant {
  id: string;
  name: string;
  role: "host" | CollabRole;
  roleLabel: string;
  readOnly: boolean;
  joinedAt: string;
  lastSeenAt: string;
  unitId?: string;
}

export interface HostOmpCollabSession {
  instanceId: string;
  pid?: number;
  cwd?: string;
  access?: string;
  relayConnected?: boolean;
}

export interface CollabRoomState {
  roomId: string;
  encryptionCipher: "AES-256-GCM (#key fragment)";
  active: boolean;
  createdAt: string;
  observerLink: CollabInviteLink;
  approverLinks: CollabInviteLink[];
  participants: CollabParticipant[];
  externalHostSessions: HostOmpCollabSession[];
  guestUiPayload: CompiledGuestUiPayload;
}

interface TokenGrant {
  token: string;
  role: CollabRole;
  roleLabel: string;
  canWrite: boolean;
  unitId?: string;
}

const ROLE_META: Record<CollabRole, { label: string; canWrite: boolean; description: string }> = {
  observer: {
    label: "Executive Observer (--view)",
    canWrite: false,
    description: "Strictly read-only live view of stages, dynamic artifacts, and sensors. Cannot prompt or mutate the agent.",
  },
  product_approver: {
    label: "Product / BA Approver",
    canWrite: true,
    description: "Can answer *-questions.md cards, settle specification gates, and submit Click-4 artifact pins.",
  },
  second_reviewer: {
    label: "Second Reviewer (1.0.55 Formal Gate)",
    canWrite: true,
    description: "Co-signs shared-intent Draft PR formal gates (domain-design and delivery-planning) and pins review steers.",
  },
  release_manager: {
    label: "Release Manager (Deploy --yes)",
    canWrite: true,
    description: "Reviews release rehearsal artifacts and confirms protected --yes production deploy steps.",
  },
  unit_pair: {
    label: "Unit Swarm Pair",
    canWrite: true,
    description: "Pairs live on a leased Construction Unit (U1..Un) to inspect sensor blocks or accept a shift handoff.",
  },
};

function detectPreferredLanHost(): string {
  try {
    const nets = networkInterfaces();
    for (const entries of Object.values(nets)) {
      if (!entries) continue;
      for (const net of entries) {
        if (net.family === "IPv4" && !net.internal) {
          return net.address;
        }
      }
    }
  } catch {
    // Fallback to localhost
  }
  return "127.0.0.1";
}

export class CollabRelayManager {
  private roomId: string;
  private aesFragmentKey: string;
  private createdAt: string;
  private grants = new Map<string, TokenGrant>();
  private participants = new Map<string, CollabParticipant>();
  private cachedExternalSessions: HostOmpCollabSession[] = [];
  private lastExternalCheckMs = 0;

  constructor() {
    this.roomId = randomBytes(6).toString("hex");
    this.aesFragmentKey = randomBytes(32).toString("base64url");
    this.createdAt = new Date().toISOString();
    this.mintDefaultGrants();
    this.participants.set("host-local", {
      id: "host-local",
      name: "Workspace Host",
      role: "host",
      roleLabel: "Host Driver",
      readOnly: false,
      joinedAt: this.createdAt,
      lastSeenAt: this.createdAt,
    });
  }

  private mintDefaultGrants() {
    this.grants.clear();
    const roles: CollabRole[] = [
      "observer",
      "product_approver",
      "second_reviewer",
      "release_manager",
      "unit_pair",
    ];
    for (const role of roles) {
      const token = `${role.slice(0, 3)}_${randomBytes(10).toString("base64url")}`;
      const meta = ROLE_META[role];
      this.grants.set(token, {
        token,
        role,
        roleLabel: meta.label,
        canWrite: meta.canWrite,
      });
    }
  }

  public rotateRoom() {
    this.roomId = randomBytes(6).toString("hex");
    this.aesFragmentKey = randomBytes(32).toString("base64url");
    this.createdAt = new Date().toISOString();
    this.mintDefaultGrants();
    for (const key of [...this.participants.keys()]) {
      if (key !== "host-local") this.participants.delete(key);
    }
  }

  public verifyToken(token: string | null | undefined): TokenGrant | null {
    if (!token) return null;
    return this.grants.get(token.trim()) || null;
  }

  public registerGuestHeartbeat(opts: {
    guestId?: string;
    token: string;
    displayName?: string;
    unitId?: string;
  }): { grant: TokenGrant; participant: CollabParticipant } | null {
    const grant = this.verifyToken(opts.token);
    if (!grant) return null;
    const id = (opts.guestId && opts.guestId.trim()) || `guest-${grant.token.slice(0, 8)}`;
    const now = new Date().toISOString();
    const existing = this.participants.get(id);
    const participant: CollabParticipant = {
      id,
      name: (opts.displayName && opts.displayName.trim()) || existing?.name || grant.roleLabel,
      role: grant.role,
      roleLabel: grant.roleLabel,
      readOnly: !grant.canWrite,
      joinedAt: existing?.joinedAt || now,
      lastSeenAt: now,
      unitId: opts.unitId || existing?.unitId,
    };
    this.participants.set(id, participant);
    return { grant, participant };
  }

  public async refreshExternalOmpCollabSessions(): Promise<HostOmpCollabSession[]> {
    const now = Date.now();
    if (now - this.lastExternalCheckMs < 8_000) {
      return this.cachedExternalSessions;
    }
    this.lastExternalCheckMs = now;
    try {
      const proc = Bun.spawn(["omp", "collab", "list", "--json"], {
        stdout: "pipe",
        stderr: "ignore",
      });
      const out = await new Response(proc.stdout).text();
      await proc.exited;
      const parsed = JSON.parse(out);
      const rows = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>).sessions)
          ? ((parsed as Record<string, unknown>).sessions as unknown[])
          : [];
      this.cachedExternalSessions = rows
        .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
        .map((r) => ({
          instanceId: String(r.instanceId ?? r.id ?? "omp-host"),
          pid: typeof r.pid === "number" ? r.pid : undefined,
          cwd: typeof r.cwd === "string" ? r.cwd : undefined,
          access: typeof r.access === "string" ? r.access : "control",
          relayConnected: Boolean(r.relayConnected ?? true),
        }));
    } catch {
      this.cachedExternalSessions = [];
    }
    return this.cachedExternalSessions;
  }

  private buildInviteLink(grant: TokenGrant, baseOrigin: string): CollabInviteLink {
    const meta = ROLE_META[grant.role];
    const mode = grant.canWrite ? "control" : "view";
    // Keep URL compact (<175 bytes) so QR code stays crisp and easy to scan across a conference room
    const url = `${baseOrigin}/collab?r=${this.roomId}&m=${mode}&t=${grant.token}#k=${this.aesFragmentKey.slice(0, 22)}`;
    return {
      role: grant.role,
      roleLabel: grant.roleLabel,
      canWrite: grant.canWrite,
      token: grant.token,
      url,
      qrSvg: renderQrSvg(url, 176),
      description: meta.description,
    };
  }

  public async getState(snap: StudioSnapshot, baseOriginHint?: string): Promise<CollabRoomState> {
    const lanHost = detectPreferredLanHost();
    const fallbackPort = process.env.AIDLC_STUDIO_PORT || "4320";
    const origin = (baseOriginHint || `http://${lanHost}:${fallbackPort}`).replace(/\/+$/, "");

    // Prefer LAN IP in QR links when browser accesses via 127.0.0.1 so phones on the same Wi-Fi can scan
    const shareOrigin = origin.replace("//127.0.0.1:", `//${lanHost}:`).replace("//localhost:", `//${lanHost}:`);

    let observerLink: CollabInviteLink | null = null;
    const approverLinks: CollabInviteLink[] = [];
    for (const grant of this.grants.values()) {
      const link = this.buildInviteLink(grant, shareOrigin);
      if (grant.role === "observer") observerLink = link;
      else approverLinks.push(link);
    }

    const externalHostSessions = await this.refreshExternalOmpCollabSessions();
    const guestUiPayload = compileGuestUiPayload(snap);

    return {
      roomId: this.roomId,
      encryptionCipher: "AES-256-GCM (#key fragment)",
      active: true,
      createdAt: this.createdAt,
      observerLink: observerLink!,
      approverLinks,
      participants: [...this.participants.values()],
      externalHostSessions,
      guestUiPayload,
    };
  }
}
