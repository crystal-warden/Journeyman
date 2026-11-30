export interface Diagnostic {
  file: string;
  line: number;
  column: number;
  severity: "error" | "warning";
  code?: string;
  message: string;
}

/**
 * Strip ANSI escape codes from compiler output.
 */
function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;]*[mK]/g, "");
}

/**
 * Normalize paths to workspace-relative paths with forward slashes.
 * Returns null if the path is absolute or refers to an outside path (starts with ..).
 */
function normalizeRelativePath(rawPath: string): string | null {
  const normalized = rawPath.replace(/\\/g, "/");
  // Drop absolute paths (e.g. /home/..., C:/...)
  if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) {
    return null;
  }
  // Drop paths starting with ..
  if (normalized === ".." || normalized.startsWith("../") || normalized.startsWith("./..")) {
    return null;
  }
  // Strip leading ./
  return normalized.startsWith("./") ? normalized.slice(2) : normalized;
}

/**
 * Parse output into structured diagnostics according to the specified format.
 * Currently supports format "rustc". Returns an empty array if format is missing or unsupported.
 */
interface PendingDiagnostic {
  severity: "error" | "warning";
  code?: string;
  message: string;
  foundLocation: boolean;
}

const headerRegex = /^(error|warning)(?:\[([A-Za-z0-9_-]+)\])?: (.*)$/;
const locationRegex = /^\s*-->\s*(.+?):(\d+):(\d+)/;
const panicRegex = /thread '([^']+)' panicked at ([^:\n]+):(\d+):(\d+):?(?:\s*(.*))?/;

function handlePanic(line: string, i: number, lines: string[], diagnostics: Diagnostic[]): void {
  const panicMatch = panicRegex.exec(line);
  if (!panicMatch) return;

  const threadName = panicMatch[1];
  const rawPath = panicMatch[2];
  const lineNum = parseInt(panicMatch[3], 10);
  const colNum = parseInt(panicMatch[4], 10);
  let panicText = panicMatch[5]?.trim() || "";

  // If panicText is empty on this line, check if the next line has the panic message
  if (!panicText && i + 1 < lines.length) {
    const nextLine = lines[i + 1].trim();
    if (
      nextLine &&
      !headerRegex.test(nextLine) &&
      !locationRegex.test(nextLine) &&
      !panicRegex.test(nextLine) &&
      !nextLine.startsWith("note:") &&
      !nextLine.startsWith("stack backtrace:")
    ) {
      panicText = nextLine;
    }
  }

  const file = normalizeRelativePath(rawPath);
  if (file) {
    const message = panicText
      ? `thread '${threadName}' panicked at ${file}:${lineNum}:${colNum}: ${panicText}`
      : `thread '${threadName}' panicked at ${file}:${lineNum}:${colNum}:`;
    diagnostics.push({
      file,
      line: lineNum,
      column: colNum,
      severity: "error",
      message,
    });
  }
}

function handleCompilerHeader(line: string): PendingDiagnostic | null {
  const headerMatch = headerRegex.exec(line);
  if (!headerMatch) return null;

  return {
    severity: headerMatch[1] as "error" | "warning",
    code: headerMatch[2],
    message: headerMatch[3].trim(),
    foundLocation: false,
  };
}

function handleCompilerLocation(line: string, pending: PendingDiagnostic, diagnostics: Diagnostic[]): boolean {
  const locMatch = locationRegex.exec(line);
  if (!locMatch) return false;

  const rawPath = locMatch[1];
  const lineNum = parseInt(locMatch[2], 10);
  const colNum = parseInt(locMatch[3], 10);
  const file = normalizeRelativePath(rawPath);

  if (file) {
    diagnostics.push({
      file,
      line: lineNum,
      column: colNum,
      severity: pending.severity,
      ...(pending.code ? { code: pending.code } : {}),
      message: pending.message,
    });
  }
  return true;
}

export function parseDiagnostics(output: string, format?: string | null): Diagnostic[] {
  if (format !== "rustc" || !output) {
    return [];
  }

  const cleanOutput = stripAnsi(output);
  const lines = cleanOutput.split(/\r?\n/);
  const diagnostics: Diagnostic[] = [];
  let pending: PendingDiagnostic | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Check for test or program panic
    if (panicRegex.test(line)) {
      pending = null; // Reset any active compiler block
      handlePanic(line, i, lines, diagnostics);
      continue;
    }

    // Check for rustc error/warning header
    const header = handleCompilerHeader(line);
    if (header) {
      pending = header;
      continue;
    }

    // Check for location line if we are in a block and haven't found primary location yet
    if (pending && !pending.foundLocation) {
      if (handleCompilerLocation(line, pending, diagnostics)) {
        pending.foundLocation = true; // Primary location found!
      }
    }
  }

  return diagnostics;
}
