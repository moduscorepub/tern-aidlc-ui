import type { StudioSnapshot } from "../lib/aidlc_reader";
import type { CollabParticipant } from "../lib/collab_relay";
import type { CompiledGuestUiPayload } from "../lib/html_form_compiler";

interface GuestJoinResponse {
  ok: boolean;
  error?: { code: string; message: string };
  grant: {
    role: string;
    roleLabel: string;
    canWrite: boolean;
  };
  participant: CollabParticipant;
  snapshot: StudioSnapshot;
  guestUiPayload: CompiledGuestUiPayload;
  participants: CollabParticipant[];
  roomId: string;
  encryptionCipher: string;
}

const params = new URLSearchParams(window.location.search);
const token = params.get("t") || "";
const hasAesKeyInFragment = window.location.hash.includes("k=");
const guestId = `guest_${Math.random().toString(36).slice(2, 9)}`;

const state = {
  joined: null as GuestJoinResponse | null,
  errorMsg: "",
  displayName: "",
  viewMode: "swipe" as "swipe" | "html-form",
  cardIndex: 0,
  draftSelections: new Map<string, string>(),
  steerNote: "",
  statusBanner: "",
};

function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function joinOrRefresh() {
  const res = await fetch("/api/collab/join", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      token,
      guestId,
      displayName: state.displayName || undefined,
    }),
  });
  const data = (await res.json()) as GuestJoinResponse;
  if (!data.ok) {
    state.errorMsg = data.error?.message || "Unable to join /collab session.";
    renderGuest();
    return;
  }
  state.joined = data;
  if (!state.displayName) {
    state.displayName = data.participant.name;
  }
  renderGuest();
}

function renderReadOnlyObserver(j: GuestJoinResponse): string {
  const snap = j.snapshot;
  const allSensors = snap.stages.flatMap((s) => s.sensors);
  const greenSensors = allSensors.filter((s) => s.status === "passed");

  const phasesHtml = snap.phases
    .map(
      (p) => `
      <div class="phase-pill-card ${p.status === "Verified" ? "verified" : p.status === "Active" ? "active" : ""}">
        <span class="eyebrow">${esc(p.label.split("·")[1]?.trim() || p.label)}</span>
        <strong>${esc(p.status)}</strong>
      </div>`
    )
    .join("");

  const auditHtml = snap.auditEvents
    .slice()
    .reverse()
    .slice(0, 8)
    .map(
      (ev) => `
      <div class="between" style="padding:6px 0;border-bottom:1px solid var(--hair);font-size:12px">
        <span><strong class="mono">${esc(ev.event)}</strong> · ${esc(ev.detail || "")}</span>
        <span class="mono" style="font-size:11px;color:var(--secondary)">${esc(ev.timestamp.slice(11, 19))}</span>
      </div>`
    )
    .join("");

  return `
    <section class="sheet banner-ok">
      <div class="between">
        <span class="tag green mono">READ-ONLY OBSERVER (--view)</span>
        <span class="tag mono">${hasAesKeyInFragment ? "AES-256-GCM #key Active" : "Room " + esc(j.roomId)}</span>
      </div>
      <h2 class="h2">${esc(j.guestUiPayload.swipeDeck.deckTitle)}</h2>
      <p class="muted-copy">
        Live executive feed from AI-DLC 1.0.55. Observer mode guarantees zero accidental prompts or state edits.
      </p>
      <div class="wrap-row">
        <span class="tag blue mono">${esc(snap.scope.toUpperCase())}</span>
        <span class="tag">${esc(snap.currentStatus.status)}</span>
        <span class="tag green mono">${greenSensors.length}/${allSensors.length} Sensors Passed</span>
        <span class="tag mono">${j.participants.length} Live in Room</span>
      </div>
    </section>

    <section class="sheet">
      <div class="eyebrow">5-Phase Delivery Progress</div>
      <div class="phase-strip">${phasesHtml}</div>
    </section>

    <section class="sheet">
      <div class="eyebrow">Current Stage &amp; Governance Status</div>
      <div class="between">
        <strong>Stage: <code>${esc(snap.currentStatus.currentStage || "requirements-analysis")}</code></strong>
        <span class="tag ${snap.turnOwner === "human" ? "amber" : "blue"}">
          Turn Owner: ${esc(snap.turnOwner)}
        </span>
      </div>
      ${
        snap.activeDirective
          ? `<p class="muted-copy"><strong>${esc(snap.activeDirective.title || snap.activeDirective.kind)}:</strong> ${esc(snap.activeDirective.message || snap.activeDirective.prompt || "")}</p>`
          : ""
      }
      ${
        snap.units.length > 0
          ? `<div class="wrap-row">${snap.units
              .map((u) => `<span class="tag mono">${esc(u.id)}: ${esc(u.owner || "Unassigned")}</span>`)
              .join("")}</div>`
          : ""
      }
    </section>

    <section class="sheet">
      <div class="eyebrow">Live Append-Only Audit Stream</div>
      <div>${auditHtml}</div>
    </section>
  `;
}

function renderApproverGuest(j: GuestJoinResponse): string {
  const deck = j.guestUiPayload.swipeDeck;
  const cards = deck.cards;
  const clampedIdx = Math.min(Math.max(0, state.cardIndex), Math.max(0, cards.length - 1));
  const curCard = cards[clampedIdx];

  const cardBody =
    state.viewMode === "html-form"
      ? `
        <section class="sheet">
          <div class="eyebrow">Native Agent HTML &lt;form&gt; Surface ({ t: "ui-request" })</div>
          <div id="rendered-native-form" class="subcard">${j.guestUiPayload.htmlForm}</div>
          <button type="button" class="btn btn-primary" id="btn-submit-native-form">
            Submit HTML &lt;form&gt; as Signed HUMAN_TURN
          </button>
        </section>
      `
      : curCard
        ? `
          <section class="sheet">
            <div class="between">
              <span class="tag ${curCard.kind === "gate" ? "red" : "blue"} mono">${esc(curCard.badge)}</span>
              <span class="mono" style="font-size:12px;color:var(--secondary)">
                Card ${clampedIdx + 1} of ${cards.length}
              </span>
            </div>
            <h2 class="h2">${esc(curCard.title)}</h2>
            <p class="muted-copy">${esc(curCard.prompt)}</p>
            ${
              curCard.sensorBadges.length > 0
                ? `<div class="wrap-row">${curCard.sensorBadges
                    .map((s) => `<span class="tag ${s.status === "passed" ? "green" : "red"} mono">${esc(s.name)}: ${esc(s.status)}</span>`)
                    .join("")}</div>`
                : ""
            }
            <div style="display:flex;flex-direction:column;gap:8px">
              ${curCard.faces
                .map((f) => {
                  const chosen = state.draftSelections.get(curCard.id) || (curCard.currentAnswer ? curCard.currentAnswer[0] : "");
                  const isSel = chosen === f.reply || chosen === f.key;
                  return `
                    <button
                      type="button"
                      class="opt-btn ${isSel ? "selected" : ""}"
                      data-swipe-card="${esc(curCard.id)}"
                      data-swipe-kind="${esc(curCard.kind)}"
                      data-swipe-file="${esc(curCard.filePath || "")}"
                      data-swipe-reply="${esc(f.reply)}"
                    >
                      <div class="between" style="width:100%">
                        <strong>${esc(f.label)}</strong>
                        ${f.recommended ? `<span class="tag green">Recommended</span>` : ""}
                      </div>
                      <span class="muted-copy" style="font-size:11.8px">${esc(f.impactSummary)}</span>
                    </button>
                  `;
                })
                .join("")}
            </div>
            <div class="between" style="margin-top:6px">
              <button type="button" class="btn" id="btn-prev-card" ${clampedIdx === 0 ? "disabled" : ""}>Previous</button>
              <button type="button" class="btn" id="btn-next-card" ${clampedIdx >= cards.length - 1 ? "disabled" : ""}>Next Card</button>
            </div>
          </section>
        `
        : `<section class="sheet"><p class="muted-copy">All open questions and gates are currently settled on this run.</p></section>`;

  return `
    <section class="sheet banner-ask">
      <div class="between">
        <span class="tag blue mono">WRITE-ENABLED · ${esc(j.grant.roleLabel.toUpperCase())}</span>
        <span class="tag green mono">${hasAesKeyInFragment ? "AES-256-GCM #key" : "Room " + esc(j.roomId)}</span>
      </div>
      <div class="between">
        <div style="flex:1;min-width:200px">
          <label class="eyebrow" for="guest-name-input">Your Attribution Name in Audit Log</label>
          <input id="guest-name-input" type="text" class="text-input" style="width:100%;margin-top:4px" value="${esc(state.displayName)}" />
        </div>
        <div class="segmented" style="margin-top:16px">
          <button type="button" class="seg-btn ${state.viewMode === "swipe" ? "active" : ""}" data-guest-mode="swipe">Swipe Deck</button>
          <button type="button" class="seg-btn ${state.viewMode === "html-form" ? "active" : ""}" data-guest-mode="html-form">HTML &lt;form&gt;</button>
        </div>
      </div>
    </section>

    ${cardBody}

    <section class="sheet">
      <div class="eyebrow">Remote Click-4 Plain-Words Redirect or Formal Co-Sign</div>
      <div class="row">
        <input
          type="text"
          id="guest-steer-input"
          class="text-input"
          style="flex:1"
          placeholder="Send a plain-English redirect or reviewer note into host session..."
          value="${esc(state.steerNote)}"
        />
        <button type="button" class="btn btn-primary" id="btn-guest-steer">Send Turn</button>
      </div>
      ${
        j.grant.role === "second_reviewer"
          ? `<button type="button" class="btn btn-success" id="btn-guest-cosign">
              Co-Sign 1.0.55 Formal Gate (Draft PR ${esc(j.snapshot.teamGovernance.draftPrNumber || "#184")})
            </button>`
          : ""
      }
      ${
        j.grant.role === "release_manager" && j.snapshot.scope === "deploy"
          ? `<button type="button" class="btn btn-primary" id="btn-guest-deploy-yes">
              Confirm Production Deploy (--yes) as Release Manager
            </button>`
          : ""
      }
    </section>
  `;
}

function renderGuest() {
  const root = document.getElementById("collab-root");
  if (!root) return;

  if (state.errorMsg) {
    root.innerHTML = `
      <div class="collab-guest-shell">
        <section class="sheet banner-gate">
          <div class="eyebrow">Collab Session Access Denied</div>
          <h2 class="h2">${esc(state.errorMsg)}</h2>
        </section>
      </div>
    `;
    return;
  }

  if (!state.joined) {
    root.innerHTML = `<div class="collab-guest-shell"><section class="sheet">Joining encrypted /collab room...</section></div>`;
    return;
  }

  const j = state.joined;
  root.innerHTML = `
    <div class="collab-guest-shell">
      <header class="between sheet" style="flex-direction:row;padding:10px 14px">
        <div class="row">
          <div class="tern-mark"><span></span><span></span></div>
          <span class="wordmark">AI-DLC /collab</span>
        </div>
        <span class="tag mono">${esc(j.snapshot.activeIntentId || "")}</span>
      </header>

      ${state.statusBanner ? `<div class="toast-banner"><span>${esc(state.statusBanner)}</span></div>` : ""}

      ${j.grant.canWrite ? renderApproverGuest(j) : renderReadOnlyObserver(j)}
    </div>
  `;

  bindGuestEvents();
}

function bindGuestEvents() {
  const nameInput = document.getElementById("guest-name-input") as HTMLInputElement | null;
  if (nameInput) {
    nameInput.onchange = () => {
      state.displayName = nameInput.value.trim() || state.displayName;
      void joinOrRefresh();
    };
  }

  document.querySelectorAll<HTMLElement>("[data-guest-mode]").forEach((el) => {
    el.onclick = () => {
      state.viewMode = el.dataset.guestMode as "swipe" | "html-form";
      renderGuest();
    };
  });

  const btnPrev = document.getElementById("btn-prev-card");
  if (btnPrev) {
    btnPrev.onclick = () => {
      state.cardIndex = Math.max(0, state.cardIndex - 1);
      renderGuest();
    };
  }
  const btnNext = document.getElementById("btn-next-card");
  if (btnNext) {
    btnNext.onclick = () => {
      state.cardIndex += 1;
      renderGuest();
    };
  }

  document.querySelectorAll<HTMLElement>("[data-swipe-card]").forEach((el) => {
    el.onclick = async () => {
      const cardId = el.dataset.swipeCard || "";
      const kind = el.dataset.swipeKind || "question";
      const filePath = el.dataset.swipeFile || "";
      const reply = el.dataset.swipeReply || "";
      state.draftSelections.set(cardId, reply);

      const payload: Record<string, unknown> = {
        token,
        guestId,
        displayName: state.displayName,
      };

      if (kind === "question" && filePath) {
        const qId = cardId.split("::")[1] || "q1";
        payload.answers = [{ questionFilePath: filePath, questionId: qId, optionKey: reply }];
      } else {
        payload.action = {
          kind: kind === "gate" ? "settle_gate" : "answer_ask",
          replyText: reply,
        };
      }

      const res = await fetch("/api/collab/submit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (data.ok && state.joined) {
        state.joined.snapshot = data.snapshot;
        state.joined.guestUiPayload = data.guestUiPayload;
        state.joined.participants = data.participants;
        state.statusBanner = data.receipts?.[data.receipts.length - 1]?.detail || "Submitted signed HUMAN_TURN to host!";
        renderGuest();
      }
    };
  });

  const btnSubmitForm = document.getElementById("btn-submit-native-form");
  if (btnSubmitForm) {
    btnSubmitForm.onclick = async () => {
      const container = document.getElementById("rendered-native-form");
      const formEl = container?.querySelector("form");
      if (!formEl || !state.joined) return;

      const answers: Array<{ questionFilePath: string; questionId: string; optionKey?: string; customText?: string }> = [];
      for (const qs of state.joined.snapshot.questionSets) {
        for (const q of qs.questions) {
          const fieldName = `question_${qs.stageSlug}_${q.id}`;
          const checked = formEl.querySelector<HTMLInputElement>(`input[name="${fieldName}"]:checked`);
          const otherArea = formEl.querySelector<HTMLTextAreaElement>(`textarea[name="${fieldName}_other"]`);
          if (checked) {
            answers.push({
              questionFilePath: qs.absPath,
              questionId: q.id,
              optionKey: checked.value,
              customText: otherArea?.value?.trim() || undefined,
            });
          }
        }
      }

      const gateRadio = formEl.querySelector<HTMLInputElement>('input[name="directive_reply"]:checked');
      const steerArea = formEl.querySelector<HTMLTextAreaElement>('textarea[name="steer_note"]');

      const action = gateRadio
        ? {
            kind:
              state.joined.snapshot.activeDirective?.kind === "present-gate"
                ? "settle_gate"
                : "answer_ask",
            replyText: gateRadio.value,
          }
        : steerArea?.value?.trim()
          ? { kind: "redirect_text", replyText: steerArea.value.trim() }
          : undefined;

      const res = await fetch("/api/collab/submit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          token,
          guestId,
          displayName: state.displayName,
          answers,
          action,
        }),
      });
      const data = await res.json();
      if (data.ok && state.joined) {
        state.joined.snapshot = data.snapshot;
        state.joined.guestUiPayload = data.guestUiPayload;
        state.statusBanner = "Submitted native HTML <form> payload to host agent session!";
        renderGuest();
      }
    };
  }

  const steerIn = document.getElementById("guest-steer-input") as HTMLInputElement | null;
  if (steerIn) {
    steerIn.oninput = () => {
      state.steerNote = steerIn.value;
    };
  }

  const btnSteer = document.getElementById("btn-guest-steer");
  if (btnSteer) {
    btnSteer.onclick = async () => {
      const note = state.steerNote.trim();
      if (!note) return;
      state.steerNote = "";
      const res = await fetch("/api/collab/submit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          token,
          guestId,
          displayName: state.displayName,
          action: { kind: "redirect_text", replyText: note },
        }),
      });
      const data = await res.json();
      if (data.ok && state.joined) {
        state.joined.snapshot = data.snapshot;
        state.joined.guestUiPayload = data.guestUiPayload;
        state.statusBanner = `Delivered remote Click-4 redirect as ${state.displayName}.`;
        renderGuest();
      }
    };
  }

  const btnCosign = document.getElementById("btn-guest-cosign");
  if (btnCosign) {
    btnCosign.onclick = async () => {
      const res = await fetch("/api/collab/submit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          token,
          guestId,
          displayName: state.displayName,
          action: { kind: "co_sign_formal_gate" },
        }),
      });
      const data = await res.json();
      if (data.ok && state.joined) {
        state.joined.snapshot = data.snapshot;
        state.statusBanner = "Co-signed 1.0.55 Formal Gate on Draft PR!";
        renderGuest();
      }
    };
  }

  const btnDeployYes = document.getElementById("btn-guest-deploy-yes");
  if (btnDeployYes) {
    btnDeployYes.onclick = async () => {
      const res = await fetch("/api/collab/submit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          token,
          guestId,
          displayName: state.displayName,
          action: { kind: "confirm_deploy_step", deployStep: "production-cutover-v2.4.0" },
        }),
      });
      const data = await res.json();
      if (data.ok && state.joined) {
        state.joined.snapshot = data.snapshot;
        state.statusBanner = "Confirmed production cutover (--yes) and appended to deploy-ledger.jsonl!";
        renderGuest();
      }
    };
  }
}

void (async () => {
  await joinOrRefresh();
  const es = new EventSource("/api/studio/stream");
  es.addEventListener("state", (ev) => {
    try {
      const env = JSON.parse((ev as MessageEvent).data) as {
        snapshot: StudioSnapshot;
        collab: { guestUiPayload: CompiledGuestUiPayload; participants: CollabParticipant[] };
      };
      if (state.joined) {
        state.joined.snapshot = env.snapshot;
        state.joined.guestUiPayload = env.collab.guestUiPayload;
        state.joined.participants = env.collab.participants;
        renderGuest();
      }
    } catch {
      // Ignore
    }
  });
})();
