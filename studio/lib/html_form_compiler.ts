import type { StudioSnapshot } from "./aidlc_reader";

/**
 * Compiles active AI-DLC 1.0.55 human stops (`*-questions.md`, `present-gate`, and 9 `ask` directives)
 * into:
 *   1. Native semantic HTML `<form>` documents (`<fieldset>`, `<legend>`, `<input>`, `<textarea>`)
 *      compatible 1:1 with `omp` / agent host `tools/html-form/parse.ts` and `/collab` `ui-request`.
 *   2. Mobile Swipe-Deck card payloads (`SwipeDeckPayload`) for one-thumb `/collab` guest review on phones.
 */

export interface SwipeCardFace {
  key: string;
  label: string;
  reply: string;
  impactSummary: string;
  recommended?: boolean;
  isOther?: boolean;
}

export interface SwipeDeckCard {
  id: string;
  kind: "question" | "gate" | "ask";
  stageSlug: string;
  badge: string;
  title: string;
  prompt: string;
  filePath?: string;
  currentAnswer?: string;
  sensorBadges: Array<{ name: string; status: string }>;
  faces: SwipeCardFace[];
}

export interface CompiledGuestUiPayload {
  intentId: string | null;
  scope: string;
  stageSlug: string;
  requiresHumanTurn: boolean;
  htmlForm: string;
  swipeDeck: {
    deckTitle: string;
    scope: string;
    intentId: string | null;
    secondReviewerRequired: boolean;
    secondReviewerApprovedBy: string | null;
    cards: SwipeDeckCard[];
  };
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function inferOptionImpact(questionTitle: string, optKey: string, optLabel: string): string {
  const lowerQ = questionTitle.toLowerCase();
  const lowerL = optLabel.toLowerCase();
  if (lowerQ.includes("jitter")) {
    if (lowerL.includes("full jitter")) {
      return "Lowest retry-storm collision probability under upstream 504 bursts (spreads retries across 0..cap).";
    }
    if (lowerL.includes("equal jitter")) {
      return "Guarantees minimum half-cap wait while randomizing upper half; moderate burst smoothing.";
    }
    if (lowerL.includes("fixed")) {
      return "Deterministic timestamps for unit assertions, higher synchronized retry spike risk.";
    }
  }
  if (lowerQ.includes("telemetry") || lowerQ.includes("metric")) {
    if (lowerL.includes("opentelemetry")) {
      return "Emits both structured JSON audit logs and OTel counters for SLO alerting.";
    }
    return "Keeps dependency footprint minimal with structured log lines only.";
  }
  if (optKey === "X" || lowerL.includes("other")) {
    return "Supply a custom domain constraint written directly to [Answer] before sending done.";
  }
  return `Selects option ${optKey} and updates the stage decision record.`;
}

export function compileGuestUiPayload(snap: StudioSnapshot): CompiledGuestUiPayload {
  const activeStageSlug =
    snap.activeDirective?.stage ||
    snap.currentStatus.currentStage ||
    snap.stages.find((s) => s.state === "awaiting_approval" || s.state === "active")?.slug ||
    "requirements-analysis";

  const activeStage = snap.stages.find((s) => s.slug === activeStageSlug);
  const sensorBadges = (activeStage?.sensors ?? []).map((s) => ({
    name: s.name,
    status: s.status,
  }));

  const cards: SwipeDeckCard[] = [];
  const fieldsets: string[] = [];

  // 1. Open or active stage `*-questions.md` items
  for (const qs of snap.questionSets) {
    for (const q of qs.questions) {
      const fieldName = `question_${qs.stageSlug}_${q.id}`;
      const faces: SwipeCardFace[] = q.options.map((opt, idx) => ({
        key: opt.key,
        label: `${opt.key}. ${opt.label}`,
        reply: opt.key,
        impactSummary: inferOptionImpact(q.title, opt.key, opt.label),
        recommended: idx === 0 && !opt.isOther,
        isOther: opt.isOther,
      }));

      cards.push({
        id: `${qs.relPath}::${q.id}`,
        kind: "question",
        stageSlug: qs.stageSlug,
        badge: `${qs.stageSlug} · Q${q.number}`,
        title: q.title,
        prompt: q.prompt,
        filePath: qs.absPath,
        currentAnswer: q.answerValue || undefined,
        sensorBadges,
        faces,
      });

      const inputsHtml = q.options
        .map((opt) => {
          const checkedAttr = q.selectedKeys.includes(opt.key) ? " checked" : "";
          const inputType = opt.isCheckbox ? "checkbox" : "radio";
          return `    <label><input type="${inputType}" name="${escapeHtml(fieldName)}" value="${escapeHtml(opt.key)}"${checkedAttr}> ${escapeHtml(opt.key)}. ${escapeHtml(opt.label)}</label>`;
        })
        .join("\n");

      const otherHtml = q.options.some((o) => o.isOther)
        ? `\n    <textarea name="${escapeHtml(fieldName)}_other" placeholder="If X / Other, specify constraint..."></textarea>`
        : "";

      fieldsets.push(
        [
          `  <fieldset data-kind="question" data-file="${escapeHtml(qs.relPath)}" data-qid="${escapeHtml(q.id)}">`,
          `    <legend>Q${escapeHtml(q.number)}: ${escapeHtml(q.title)} — ${escapeHtml(q.prompt)}</legend>`,
          inputsHtml + otherHtml,
          `  </fieldset>`,
        ].join("\n")
      );
    }
  }

  // 2. Active `present-gate` or `ask` directive
  const dir = snap.activeDirective;
  if (dir && !dir.settled && (dir.kind === "present-gate" || dir.kind === "ask")) {
    const isGate = dir.kind === "present-gate";
    const options =
      dir.options && dir.options.length > 0
        ? dir.options
        : snap.scope === "fix"
          ? [
              { id: "approve", label: "Approve Plan", reply: "Approve Plan" },
              { id: "changes", label: "Request Changes", reply: "Request Changes" },
              { id: "edit", label: "I'll edit the files", reply: "I'll edit the files" },
            ]
          : [
              {
                id: "accept-auto",
                label: "Accept and build on its own",
                reply: "Accept and build on its own",
              },
              {
                id: "accept-review",
                label: "Accept, review each Construction stage",
                reply: "Accept, but review each Construction stage",
              },
              {
                id: "change-auto",
                label: "Change it, then build on its own",
                reply: "Change it, then build on its own",
              },
            ];

    cards.push({
      id: `directive::${dir.kind}::${activeStageSlug}`,
      kind: isGate ? "gate" : "ask",
      stageSlug: activeStageSlug,
      badge: isGate ? `MANDATORY GATE · ${snap.scope.toUpperCase()}` : `ENGINE ASK · ${dir.askType || "prompt"}`,
      title: dir.title || (isGate ? "Settle Stage Approval Gate" : "Engine Decision Required"),
      prompt: dir.message || dir.prompt || "Select how the AI-DLC 1.0.55 engine should proceed.",
      sensorBadges,
      faces: options.map((opt, idx) => ({
        key: String(opt.id || idx + 1),
        label: opt.label,
        reply: opt.reply || opt.label,
        impactSummary:
          opt.description ||
          (idx === 0
            ? "Dispatches canonical approval HUMAN_TURN so Construction begins automatically."
            : "Dispatches gated reply into the bound agent session."),
        recommended: idx === 0,
      })),
    });

    const dirInputs = options
      .map((opt, idx) => {
        const checked = idx === 0 ? " checked" : "";
        const val = opt.reply || opt.label;
        return `    <label><input type="radio" name="directive_reply" value="${escapeHtml(val)}"${checked}> ${escapeHtml(opt.label)}</label>`;
      })
      .join("\n");

    fieldsets.push(
      [
        `  <fieldset data-kind="${escapeHtml(dir.kind)}" data-stage="${escapeHtml(activeStageSlug)}">`,
        `    <legend>${escapeHtml(dir.title || "Settle Gate")}: ${escapeHtml(dir.message || dir.prompt || "")}</legend>`,
        dirInputs,
        `    <textarea name="steer_note" placeholder="Optional Click-4 plain-English redirect or reviewer note..."></textarea>`,
        `  </fieldset>`,
      ].join("\n")
    );
  }

  if (fieldsets.length === 0) {
    fieldsets.push(
      [
        `  <fieldset data-kind="redirect">`,
        `    <legend>Mid-Run Plain-Words Redirect (Click 4)</legend>`,
        `    <textarea name="steer_note" placeholder="Describe an in-place change or guidance for the active run..."></textarea>`,
        `  </fieldset>`,
      ].join("\n")
    );
  }

  const htmlForm = [
    `<form data-aidlc-version="1.0.55" data-intent="${escapeHtml(snap.activeIntentId || "")}" data-scope="${escapeHtml(snap.scope)}" data-stage="${escapeHtml(activeStageSlug)}">`,
    ...fieldsets,
    `</form>`,
  ].join("\n");

  const unresolvedQuestions = snap.questionSets.some((qs) => qs.questions.some((q) => !q.resolved));
  const requiresHumanTurn =
    unresolvedQuestions ||
    Boolean(dir && !dir.settled && ["present-gate", "ask", "parked"].includes(dir.kind));

  return {
    intentId: snap.activeIntentId,
    scope: snap.scope,
    stageSlug: activeStageSlug,
    requiresHumanTurn,
    htmlForm,
    swipeDeck: {
      deckTitle: snap.intents.find((i) => i.id === snap.activeIntentId)?.title || snap.activeIntentId || "AI-DLC Run",
      scope: snap.scope,
      intentId: snap.activeIntentId,
      secondReviewerRequired: snap.teamGovernance.secondReviewerRequired,
      secondReviewerApprovedBy: snap.teamGovernance.secondReviewerApprovedBy,
      cards,
    },
  };
}
