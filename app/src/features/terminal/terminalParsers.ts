export const OUTSIDE_WORKSPACE_MSG = "Journeyman's terminal works inside your workspace; ~ is your workspace.";

export interface RedirectionParseResult {
  baseCmd: string;
  redirect: {
    targetFile: string;
    append: boolean;
  } | null;
}

export function parseRedirection(rawCmd: string): RedirectionParseResult {
  const match = /\s*(>>|>)\s*(\S+)\s*$/.exec(rawCmd.trim());
  if (!match) {
    return { baseCmd: rawCmd.trim(), redirect: null };
  }
  const op = match[1];
  const targetFile = match[2];
  const baseCmd = rawCmd.trim().slice(0, match.index).trim();
  return {
    baseCmd,
    redirect: {
      targetFile,
      append: op === ">>",
    },
  };
}

export const REFUSED_OPERATOR_MSG = "Journeyman's terminal runs one command at a time; && chains them";
/** Said for pipes and semicolons, and for stream redirection like `2>&1`. Output of both kinds is already on screen. */
export const STREAM_OPERATOR_UNSUPPORTED_MSG =
  "Pipes (|), semicolons and stream redirection such as 2>&1 are not supported in Journeyman's terminal. A command's standard output and standard error are both shown already. You can still send output to a file with > or >>, and chain commands with &&.";
export const TERMINAL_PURPOSE_MSG =
  "Journeyman's terminal offers only the commands this course needs. It is a workspace for following the book, not a general shell.";
export const ECHO_UNSUPPORTED_MSG = "command not found: echo. To create a file, touch it and write it in the editor.";

export const HEREDOC_UNSUPPORTED_MSG =
  "Heredocs (<<) are not supported in Journeyman's terminal. To create a file, touch it and write it in the editor.";

export function appendOutput(
  setLines: React.Dispatch<React.SetStateAction<string[]>>,
  cmdLine: string,
  output?: string | string[],
) {
  const lines = Array.isArray(output) ? output : output !== undefined ? [output] : [];
  setLines((prev) => [...prev, cmdLine, ...lines, ""]);
}

/** The book's rustup installer line (`curl ... sh.rustup.rs ... | sh`), which the terminal rehearses as a
 * transcript. It contains a pipe, but it is one command the course expects verbatim, so the operator refusal
 * must not stop it: chapter 1's first step advances on exactly this line. */
export function isRustupInstallLine(cmd: string): boolean {
  return /^curl\b.*sh\.rustup\.rs.*\|\s*sh$/.test(cmd.trim()) || cmd.trim() === "rustup-init";
}

export function hasRefusedOperator(input: string): boolean {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === ";") return true;
      if (ch === "|" && (i === input.length - 1 || input[i + 1] !== "|")) return true;
      if (ch === "|" && input[i + 1] === "|") return true;
    }
  }
  return false;
}

/** True for `2>&1`, `>&2`, `&>file`, `2>file`: a redirection that names a stream, which this terminal does not do. */
export function hasStreamRedirection(input: string): boolean {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === ">" && input[i + 1] === "&") return true;
      if (ch === "&" && input[i + 1] === ">") return true;
      if (ch === ">" && i > 0 && /\d/.test(input[i - 1]) && (i === 1 || /\s/.test(input[i - 2]))) return true;
    }
  }
  return false;
}

export function hasHeredoc(input: string): boolean {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < input.length - 1; i++) {
    const ch = input[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble && ch === "<" && input[i + 1] === "<") {
      return true;
    }
  }
  return false;
}

export function splitChainedCommands(input: string): string[] {
  const result: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      current += ch;
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      current += ch;
    } else if (!inSingle && !inDouble && ch === "&" && input[i + 1] === "&") {
      if (current.trim()) result.push(current.trim());
      current = "";
      i++;
    } else {
      current += ch;
    }
  }
  if (current.trim()) result.push(current.trim());
  return result;
}

export const HEAD_TAIL_DEFAULT_LINES = 10;
export const HEAD_TAIL_MAX_LINES = 10000;

/** Reads `head`/`tail` arguments: FILE, `-n N`, `-nN`, or the `-N` shorthand. Returns the file and line count, or the message to show. */
export function parseHeadTailArgs(
  mainCommand: string,
  parts: string[],
): { file: string; lines: number } | { error: string } {
  let lines = HEAD_TAIL_DEFAULT_LINES;
  const files: string[] = [];
  const badCount = (v: string) => ({
    error: `${mainCommand}: invalid number of lines: '${v}' (use a whole number from 1 to ${HEAD_TAIL_MAX_LINES})`,
  });
  const asCount = (v: string): number | null => {
    if (!/^\d+$/.test(v)) return null;
    const n = Number(v);
    return n >= 1 && n <= HEAD_TAIL_MAX_LINES ? n : null;
  };
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i];
    if (p === "-n") {
      if (i + 1 >= parts.length) return { error: `${mainCommand}: option requires an argument -- 'n'` };
      const n = asCount(parts[i + 1]);
      if (n === null) return badCount(parts[i + 1]);
      lines = n;
      i++;
    } else if (/^-n.+/.test(p)) {
      const n = asCount(p.slice(2));
      if (n === null) return badCount(p.slice(2));
      lines = n;
    } else if (/^-\d+$/.test(p)) {
      const n = asCount(p.slice(1));
      if (n === null) return badCount(p.slice(1));
      lines = n;
    } else if (p.startsWith("-")) {
      return { error: `${mainCommand}: unsupported option '${p}' (only -n N is available)` };
    } else {
      files.push(p);
    }
  }
  if (files.length === 0) return { error: `${mainCommand}: missing file operand` };
  if (files.length > 1) return { error: `${mainCommand}: too many arguments` };
  return { file: files[0], lines };
}

/** The first or last `count` lines of `text`; a final newline does not make an extra empty line. */
export function sliceLines(text: string, count: number, from: "head" | "tail"): string {
  const body = text.endsWith("\n") ? text.slice(0, -1) : text;
  if (body === "") return "";
  const all = body.split("\n");
  return (from === "head" ? all.slice(0, count) : all.slice(-count)).join("\n");
}

export function validateBuiltInArgs(mainCommand: string, parts: string[]): string | null {
  const positionals = parts.slice(1).filter((p) => !p.startsWith("-"));

  switch (mainCommand) {
    case "pwd":
    case "clear":
      if (parts.length > 1) return `${mainCommand}: too many arguments`;
      return null;
    case "cd":
      if (parts.length > 2) return "cd: too many arguments";
      return null;
    case "ls":
      if (parts.length > 2) return "ls: too many arguments";
      return null;
    case "mkdir":
      if (positionals.length === 0) return "mkdir: missing operand";
      if (positionals.length > 1) return "mkdir: too many arguments";
      return null;
    case "touch":
      if (positionals.length === 0) return "touch: missing file operand";
      if (positionals.length > 1) return "touch: too many arguments";
      return null;
    case "cat":
      if (positionals.length === 0) return "cat: missing file operand";
      if (positionals.length > 1) return "cat: too many arguments";
      return null;
    case "head":
    case "tail": {
      const parsed = parseHeadTailArgs(mainCommand, parts);
      return "error" in parsed ? parsed.error : null;
    }
    case "mv":
      if (positionals.length < 2) return "mv: missing file operand";
      if (positionals.length > 2) return "mv: too many arguments";
      return null;
    case "rm":
      if (positionals.length === 0) return "rm: missing operand";
      if (positionals.length > 1) return "rm: too many arguments";
      return null;
    default:
      return null;
  }
}

export function formatPrompt(cwd: string): string {
  return `${cwd ? `~/${cwd}` : "~"} $`;
}

export function resolvePathFrontend(cwd: string, targetPath: string): { valid: boolean; path: string; error?: string } {
  let pathStr = targetPath.trim();
  if (!pathStr || pathStr === "~" || pathStr === "~/") {
    return { valid: true, path: "" };
  }
  if (pathStr.startsWith("~/")) {
    pathStr = pathStr.slice(2);
    cwd = "";
  } else if (pathStr.startsWith("/")) {
    pathStr = pathStr.slice(1);
    cwd = "";
  }

  const currentSegments = cwd ? cwd.split("/").filter(Boolean) : [];
  const targetSegments = pathStr.split("/").filter(Boolean);

  const resultSegments: string[] = [...currentSegments];
  for (const seg of targetSegments) {
    if (seg === ".") continue;
    if (seg === "..") {
      if (resultSegments.length === 0) {
        return { valid: false, path: "", error: OUTSIDE_WORKSPACE_MSG };
      }
      resultSegments.pop();
    } else {
      resultSegments.push(seg);
    }
  }
  return { valid: true, path: resultSegments.join("/") };
}

/** The rustup transcript the installation chapter rehearses. The last line says what this is. */
export const RUSTUP_TRANSCRIPT = [
  "info: downloading installer",
  "",
  "Welcome to Rust!",
  "",
  "This will download and install the official compiler for the Rust",
  "programming language, and its package manager, Cargo.",
  "",
  "  default host triple: aarch64-unknown-linux-gnu",
  "  default toolchain: stable (default)",
  "  profile: default",
  "",
  "1) Proceed with standard installation (default - just press enter)",
  "2) Customize installation",
  "3) Cancel installation",
  ">1",
  "",
  "info: profile set to 'default'",
  "info: default host triple is aarch64-unknown-linux-gnu",
  "info: installing component 'cargo'",
  "info: installing component 'rustc'",
  "info: installing component 'rust-std'",
  "",
  "Rust is installed now. Great!",
  "",
  "[journeyman] Rehearsal complete — this environment already ships the toolchain, so nothing",
  "[journeyman] was downloaded. On your own machine, this exact command performs the install.",
];
