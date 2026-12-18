/**
 * Lossless Markdown `*-questions.md` parser and `[Answer]:` patcher for AI-DLC 1.0.55.
 * 1:1 TypeScript mirror of `plugin/lib/markdown_patcher.luau`.
 * Preserves comments, blank lines, code fences, and untouched answers byte-for-byte.
 */

export interface ParsedOption {
  id: string;
  key: string;
  label: string;
  lineIndex: number;
  checked: boolean;
  isCheckbox: boolean;
  isOther: boolean;
}

export interface ParsedQuestion {
  id: string;
  number: string;
  title: string;
  prompt: string;
  headingLine: number;
  answerLine: number | null;
  answerValue: string;
  options: ParsedOption[];
  selectedKeys: string[];
  resolved: boolean;
}

function splitLines(src: string): { lines: string[]; eol: string } {
  const eol = src.includes("\r\n") ? "\r\n" : "\n";
  const normalized = src.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  return { lines, eol };
}

function matchQuestionHeading(line: string): { num: string; title: string } | null {
  let m = line.match(/^##+\s+Question\s+(\d+)[:.)\-]?\s*(.*)$/i);
  if (m) return { num: m[1]!, title: m[2] ?? "" };
  m = line.match(/^##+\s+Q(\d+)[:.)\-]?\s*(.*)$/i);
  if (m) return { num: m[1]!, title: m[2] ?? "" };
  m = line.match(/^##+\s+(\d+)[.):]\s+(.+)$/);
  if (m) return { num: m[1]!, title: m[2] ?? "" };
  return null;
}

function matchOptionLine(line: string): {
  key: string | null;
  label: string;
  checked: boolean;
  isCheckbox: boolean;
} | null {
  const cb = line.match(/^\s*-\s*\[([ xX])\]\s*(.+)$/);
  if (cb) {
    const checked = cb[1]!.toLowerCase() === "x";
    const rest = cb[2]!.trim();
    const lettered = rest.match(/^\*{0,2}([A-Za-z])\*{0,2}[:.)]\s+(.+)$/);
    if (lettered) {
      return {
        key: lettered[1]!.toUpperCase(),
        label: lettered[2]!.trim(),
        checked,
        isCheckbox: true,
      };
    }
    return { key: null, label: rest, checked, isCheckbox: true };
  }

  let opt = line.match(/^\s*-?\s*\*{0,2}([A-Za-z])\*{0,2}[.)]\s+(.+)$/);
  if (opt) {
    return {
      key: opt[1]!.toUpperCase(),
      label: opt[2]!.trim(),
      checked: false,
      isCheckbox: false,
    };
  }
  opt = line.match(/^\s*-?\s*\*{0,2}([A-Za-z])\*{0,2}:\s+(.+)$/);
  if (opt) {
    return {
      key: opt[1]!.toUpperCase(),
      label: opt[2]!.trim(),
      checked: false,
      isCheckbox: false,
    };
  }
  return null;
}

function isOtherLabel(key: string, label: string): boolean {
  return key === "X" || label.toLowerCase().includes("other");
}

export function parseQuestions(src: string): ParsedQuestion[] {
  const { lines } = splitLines(src);
  const questions: ParsedQuestion[] = [];
  let current: ParsedQuestion | null = null;
  let inFence = false;

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx]!;
    if (line.startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const qHead = matchQuestionHeading(line);
    if (qHead) {
      const cleanTitle = qHead.title.trim() || `Question ${qHead.num}`;
      current = {
        id: `q${qHead.num}`,
        number: qHead.num,
        title: cleanTitle,
        prompt: "",
        headingLine: idx,
        answerLine: null,
        answerValue: "",
        options: [],
        selectedKeys: [],
        resolved: false,
      };
      questions.push(current);
      continue;
    }

    if (!current) continue;
    if (/^#\s+/.test(line)) {
      current = null;
      continue;
    }

    const ansMatch = line.match(/^\s*\*{0,2}\[Answer\]\*{0,2}:\s*(.*)$/);
    if (ansMatch) {
      current.answerLine = idx;
      current.answerValue = ansMatch[1]!.trim();
      continue;
    }

    const opt = matchOptionLine(line);
    if (opt) {
      const optIdx = current.options.length + 1;
      const optKey = opt.key || String.fromCharCode(64 + Math.min(optIdx, 26));
      current.options.push({
        id: `${current.id}_${optKey}`,
        key: optKey,
        label: opt.label,
        lineIndex: idx,
        checked: opt.checked,
        isCheckbox: opt.isCheckbox,
        isOther: isOtherLabel(optKey, opt.label),
      });
      if (opt.checked) {
        current.selectedKeys.push(optKey);
      }
    } else if (current.options.length === 0 && current.answerLine === null) {
      const t = line.trim();
      if (t !== "" && !t.startsWith("<!--") && !t.startsWith("---")) {
        current.prompt = current.prompt ? `${current.prompt} ${t}` : t;
      }
    }
  }

  for (const q of questions) {
    if (q.answerValue !== "" && q.selectedKeys.length === 0) {
      const lead = q.answerValue.match(/^([A-Za-z])(?:\s*[:.)\-]|\s|$)/);
      const upperLead = lead ? lead[1]!.toUpperCase() : null;
      for (const opt of q.options) {
        if ((upperLead && opt.key === upperLead) || opt.label === q.answerValue) {
          q.selectedKeys.push(opt.key);
          opt.checked = true;
        }
      }
    }
    q.resolved = q.answerValue !== "" || q.selectedKeys.length > 0;
    if (!q.prompt) q.prompt = q.title;
  }

  return questions;
}

export function patchAnswer(
  src: string,
  questionId: string,
  optionKey?: string | null,
  customText?: string | null
): { patched: string | null; error: string | null } {
  const { lines, eol } = splitLines(src);
  const questions = parseQuestions(src);
  const target = questions.find((q) => q.id === questionId);
  if (!target) {
    return { patched: null, error: `Question not found: ${questionId}` };
  }

  const wantKey = optionKey ? optionKey.trim().toUpperCase() : null;
  let chosenOpt: ParsedOption | null = null;
  for (const opt of target.options) {
    const isSelected = wantKey !== null && opt.key === wantKey;
    if (isSelected) chosenOpt = opt;
    if (opt.isCheckbox && lines[opt.lineIndex] !== undefined) {
      lines[opt.lineIndex] = lines[opt.lineIndex]!.replace(
        /^(\s*-\s*\[)[ xX](\])/,
        `$1${isSelected ? "x" : " "}$2`
      );
    }
  }

  const cleanCustom = customText ? customText.trim() : "";
  let answerText = "";
  if (chosenOpt) {
    if (cleanCustom !== "") {
      answerText = `${chosenOpt.key} - ${cleanCustom}`;
    } else {
      answerText = `${chosenOpt.key} - ${chosenOpt.label}`;
    }
  } else if (cleanCustom !== "") {
    answerText = cleanCustom;
  }

  if (target.answerLine !== null && lines[target.answerLine] !== undefined) {
    const existing = lines[target.answerLine]!;
    const prefixMatch = existing.match(/^(\s*\*{0,2}\[Answer\]\*{0,2}:)/);
    const prefix = prefixMatch ? prefixMatch[1]! : "[Answer]:";
    lines[target.answerLine] = answerText !== "" ? `${prefix} ${answerText}` : prefix;
  } else {
    let insertAt = target.headingLine + 1;
    if (target.options.length > 0) {
      insertAt = target.options[target.options.length - 1]!.lineIndex + 1;
    }
    lines.splice(insertAt, 0, answerText !== "" ? `[Answer]: ${answerText}` : "[Answer]:");
  }

  return { patched: lines.join(eol), error: null };
}
