export interface LearnerEnvResult {
  valid: boolean;
  error?: string;
  env: Record<string, string>;
  command: string;
}

function formatAllowedValues(vals: string[]): string {
  if (vals.length === 1) return vals[0];
  if (vals.length === 2) return `${vals[0]} or ${vals[1]}`;
  return `${vals.slice(0, -1).join(", ")}, or ${vals[vals.length - 1]}`;
}

/**
 * Parse and validate leading NAME=value prefixes from a terminal command line.
 * Keeps the remaining command exactly as typed, preserving quoted inner whitespace.
 */
export function parseAndValidateLearnerEnv(
  rawCmd: string,
  learnerEnvSpec?: Record<string, string[]> | null,
): LearnerEnvResult {
  const env: Record<string, string> = {};
  let rem = rawCmd.trimStart();

  while (rem.length > 0) {
    const envMatch = /^([A-Za-z_][A-Za-z0-9_]*)=([^\s]+)(?:\s+|$)/.exec(rem);
    if (!envMatch) {
      break;
    }
    const name = envMatch[1];
    const value = envMatch[2];

    const allowedVals = learnerEnvSpec?.[name];
    if (!allowedVals) {
      return {
        valid: false,
        error: `${name} environment variable is not allowed here`,
        env: {},
        command: rawCmd.trim(),
      };
    }

    if (!allowedVals.includes(value)) {
      return {
        valid: false,
        error: `${name} can be ${formatAllowedValues(allowedVals)} here`,
        env: {},
        command: rawCmd.trim(),
      };
    }

    env[name] = value;
    rem = rem.slice(envMatch[0].length);
  }

  return {
    valid: true,
    env,
    command: rem.trimEnd(),
  };
}
