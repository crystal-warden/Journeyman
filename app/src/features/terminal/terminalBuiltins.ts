import { invoke } from "@tauri-apps/api/core";
import {
  resolvePathFrontend,
  OUTSIDE_WORKSPACE_MSG,
  validateBuiltInArgs,
  appendOutput,
  parseHeadTailArgs,
  sliceLines,
} from "./useTerminal";

export interface BuiltInExecParams {
  mainCommand: string;
  parts: string[];
  cmd: string;
  currentPrompt: string;
  currentCwd: string;
  isTauri: boolean;
  setCwd: (cwd: string) => void;
  setTerminalLines: React.Dispatch<React.SetStateAction<string[]>>;
  refreshFiles: () => void;
}

export async function executeBuiltInCommand(params: BuiltInExecParams): Promise<{ success: boolean; newCwd: string }> {
  const { mainCommand, parts, cmd, currentPrompt, currentCwd, isTauri, setCwd, setTerminalLines, refreshFiles } =
    params;

  const echo = `${currentPrompt} ${cmd}`;
  const succeed = (output?: string, newCwd = currentCwd) => {
    appendOutput(setTerminalLines, echo, output);
    return { success: true, newCwd };
  };
  const fail = (message: string) => {
    appendOutput(setTerminalLines, echo, message);
    return { success: false, newCwd: currentCwd };
  };
  /**
   * Run a built-in that reaches the workspace through a backend command. `call` returns the text to show, if any. A
   * failure naming the workspace is the fixed outside-the-workspace message, and any other failure is `errorText` of
   * the backend's message. The browser preview has no backend, so there the command only echoes.
   */
  const viaBackend = async (
    call: () => Promise<string | undefined>,
    opts: { refresh?: boolean; errorText?: (err: string) => string } = {},
  ) => {
    if (!isTauri) return succeed();
    try {
      const output = await call();
      if (opts.refresh) refreshFiles();
      return succeed(output);
    } catch (err) {
      const errStr = String(err);
      return fail(errStr.includes("workspace") ? OUTSIDE_WORKSPACE_MSG : (opts.errorText?.(errStr) ?? errStr));
    }
  };

  const argErr = validateBuiltInArgs(mainCommand, parts);
  if (argErr) return fail(argErr);

  if (mainCommand === "pwd") return succeed(currentCwd ? `~/${currentCwd}` : "~");

  if (mainCommand === "cd") {
    const target = parts[1];
    if (!target || target === "~" || target === "~/") {
      setCwd("");
      return succeed(undefined, "");
    }
    const pathRes = resolvePathFrontend(currentCwd, target);
    if (!pathRes.valid) return fail(pathRes.error || OUTSIDE_WORKSPACE_MSG);
    if (!pathRes.path) {
      setCwd("");
      return succeed(undefined, "");
    }
    if (isTauri) {
      try {
        await invoke<string[]>("list_workspace_dir", { relativePath: pathRes.path, cwd: "" });
      } catch (err) {
        const errStr = String(err);
        return fail(errStr.includes("workspace") ? OUTSIDE_WORKSPACE_MSG : `cd: ${target}: No such file or directory`);
      }
    }
    setCwd(pathRes.path);
    return succeed(undefined, pathRes.path);
  }

  if (mainCommand === "ls") {
    const pathArg = parts[1];
    let targetRel = currentCwd;
    if (pathArg) {
      const pathRes = resolvePathFrontend(currentCwd, pathArg);
      if (!pathRes.valid) return fail(pathRes.error || OUTSIDE_WORKSPACE_MSG);
      targetRel = pathRes.path;
    }
    return viaBackend(async () => {
      const items = await invoke<string[]>("list_workspace_dir", { relativePath: targetRel || null, cwd: "" });
      return items.join("  ");
    });
  }

  if (mainCommand === "mkdir") {
    let hasP = false;
    let pathArg = "";
    for (let i = 1; i < parts.length; i++) {
      if (parts[i] === "-p") hasP = true;
      else if (!pathArg && !parts[i].startsWith("-")) pathArg = parts[i];
    }
    const pathRes = resolvePathFrontend(currentCwd, pathArg);
    if (!pathRes.valid) return fail(pathRes.error || OUTSIDE_WORKSPACE_MSG);
    return viaBackend(
      async () => {
        await invoke("create_workspace_dir_cwd", {
          relativePath: pathArg,
          cwd: currentCwd || null,
          createParents: hasP,
        });
        return undefined;
      },
      { refresh: true },
    );
  }

  if (mainCommand === "touch") {
    const pathArg = parts.slice(1).find((p) => !p.startsWith("-")) || parts[1];
    const pathRes = resolvePathFrontend(currentCwd, pathArg);
    if (!pathRes.valid) return fail(pathRes.error || OUTSIDE_WORKSPACE_MSG);
    return viaBackend(
      async () => {
        await invoke("touch_workspace_file", { relativePath: pathArg, cwd: currentCwd || null });
        return undefined;
      },
      { refresh: true },
    );
  }

  if (mainCommand === "cat") {
    const pathArg = parts.slice(1).find((p) => !p.startsWith("-")) || parts[1];
    const pathRes = resolvePathFrontend(currentCwd, pathArg);
    if (!pathRes.valid) return fail(pathRes.error || OUTSIDE_WORKSPACE_MSG);
    return viaBackend(() => invoke<string>("cat_workspace_file", { relativePath: pathArg, cwd: currentCwd || null }));
  }

  if (mainCommand === "head" || mainCommand === "tail") {
    // Reads through the same fenced, capped command as cat (cat_workspace_file) and slices the lines here.
    const parsed = parseHeadTailArgs(mainCommand, parts);
    if ("error" in parsed) return fail(parsed.error);
    const pathRes = resolvePathFrontend(currentCwd, parsed.file);
    if (!pathRes.valid) return fail(pathRes.error || OUTSIDE_WORKSPACE_MSG);
    return viaBackend(
      async () => {
        const content = await invoke<string>("cat_workspace_file", {
          relativePath: parsed.file,
          cwd: currentCwd || null,
        });
        return sliceLines(content, parsed.lines, mainCommand);
      },
      { errorText: (err) => err.replace(/^cat:/, `${mainCommand}:`) },
    );
  }

  if (mainCommand === "mv") {
    const positionals = parts.slice(1).filter((p) => !p.startsWith("-"));
    const from = positionals[0];
    const to = positionals[1];
    const fromRes = resolvePathFrontend(currentCwd, from);
    const toRes = resolvePathFrontend(currentCwd, to);
    if (!fromRes.valid || !toRes.valid) return fail(fromRes.error || toRes.error || OUTSIDE_WORKSPACE_MSG);
    return viaBackend(
      async () => {
        await invoke("mv_workspace_file", { from, to, cwd: currentCwd || null });
        return undefined;
      },
      { refresh: true },
    );
  }

  if (mainCommand === "rm") {
    let recursive = false;
    let pathArg = "";
    for (let i = 1; i < parts.length; i++) {
      if (parts[i].startsWith("-") && parts[i].includes("r")) recursive = true;
      else if (!parts[i].startsWith("-") && !pathArg) pathArg = parts[i];
    }
    const pathRes = resolvePathFrontend(currentCwd, pathArg);
    if (!pathRes.valid) return fail(pathRes.error || OUTSIDE_WORKSPACE_MSG);
    return viaBackend(
      () => invoke<string>("rm_workspace_file", { relativePath: pathArg, recursive, cwd: currentCwd || null }),
      { refresh: true },
    );
  }

  return { success: false, newCwd: currentCwd };
}
