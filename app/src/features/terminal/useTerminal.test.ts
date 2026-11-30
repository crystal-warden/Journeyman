import { describe, it, expect } from "vitest";
import {
  resolvePathFrontend,
  formatPrompt,
  OUTSIDE_WORKSPACE_MSG,
  parseRedirection,
  hasRefusedOperator,
  splitChainedCommands,
  hasHeredoc,
  validateBuiltInArgs,
} from "./useTerminal";

describe("resolvePathFrontend — workspace path confinement", () => {
  it("resolves empty target or ~ or ~/ to workspace root", () => {
    expect(resolvePathFrontend("", "")).toEqual({ valid: true, path: "" });
    expect(resolvePathFrontend("projects", "~")).toEqual({ valid: true, path: "" });
    expect(resolvePathFrontend("projects", "~/\n")).toEqual({ valid: true, path: "" });
  });

  it("handles relative path navigation inside workspace", () => {
    expect(resolvePathFrontend("", "projects")).toEqual({ valid: true, path: "projects" });
    expect(resolvePathFrontend("projects", "hello")).toEqual({ valid: true, path: "projects/hello" });
    expect(resolvePathFrontend("projects/hello", "..")).toEqual({ valid: true, path: "projects" });
    expect(resolvePathFrontend("projects", "./hello")).toEqual({ valid: true, path: "projects/hello" });
  });

  it("handles absolute workspace paths (starting with / or ~/)", () => {
    expect(resolvePathFrontend("projects", "/src/main.rs")).toEqual({ valid: true, path: "src/main.rs" });
    expect(resolvePathFrontend("projects", "~/projects/foo")).toEqual({ valid: true, path: "projects/foo" });
  });

  it("refuses escape attempts that climb above workspace root", () => {
    expect(resolvePathFrontend("", "..")).toEqual({ valid: false, path: "", error: OUTSIDE_WORKSPACE_MSG });
    expect(resolvePathFrontend("projects", "../..")).toEqual({ valid: false, path: "", error: OUTSIDE_WORKSPACE_MSG });
    expect(resolvePathFrontend("", "../../etc/passwd")).toEqual({
      valid: false,
      path: "",
      error: OUTSIDE_WORKSPACE_MSG,
    });
    expect(resolvePathFrontend("projects", "~/../../outside")).toEqual({
      valid: false,
      path: "",
      error: OUTSIDE_WORKSPACE_MSG,
    });
  });
});

describe("formatPrompt — current directory prompt display", () => {
  it("formats workspace root as ~ $", () => {
    expect(formatPrompt("")).toBe("~ $");
  });

  it("formats subdirectories as ~/dir $", () => {
    expect(formatPrompt("projects/hello_world")).toBe("~/projects/hello_world $");
  });
});

describe("executable path resolution from subdirectories", () => {
  it("resolves targetRel for ./main from a subdirectory without doubling cwd", () => {
    const cwd = "projects/hello_world";
    const mainCommand = "./main";
    const targetRel = mainCommand.slice(2);
    expect(targetRel).toBe("main");
    const resolved = resolvePathFrontend(cwd, targetRel);
    expect(resolved).toEqual({ valid: true, path: "projects/hello_world/main" });
    expect(targetRel).not.toContain(cwd);
  });
});

describe("parseRedirection — terminal output redirection operators", () => {
  it("parses overwrite redirection (>)", () => {
    const res = parseRedirection("cargo run -- to poem.txt > output.txt");
    expect(res.baseCmd).toBe("cargo run -- to poem.txt");
    expect(res.redirect).toEqual({ targetFile: "output.txt", append: false });
  });

  it("parses append redirection (>>)", () => {
    const res = parseRedirection("cargo run >> output.txt");
    expect(res.baseCmd).toBe("cargo run");
    expect(res.redirect).toEqual({ targetFile: "output.txt", append: true });
  });

  it("parses ./program redirection", () => {
    const res = parseRedirection("./receive > output.txt");
    expect(res.baseCmd).toBe("./receive");
    expect(res.redirect).toEqual({ targetFile: "output.txt", append: false });
  });

  it("returns null redirect when no redirection operator is present", () => {
    const res = parseRedirection("cargo run -- to poem.txt");
    expect(res.baseCmd).toBe("cargo run -- to poem.txt");
    expect(res.redirect).toBeNull();
  });
});

describe("operator and syntax validation — &&, ;, ||, |, heredocs, echo, built-ins", () => {
  it("detects refused operators (; || |)", () => {
    expect(hasRefusedOperator("cd x ; cargo run")).toBe(true);
    expect(hasRefusedOperator("cd x || cargo run")).toBe(true);
    expect(hasRefusedOperator("cd x | cargo run")).toBe(true);
    expect(hasRefusedOperator("cd x && cargo run")).toBe(false);
    expect(hasRefusedOperator('echo "foo;bar"')).toBe(false);
  });

  it("splits chained commands by &&", () => {
    expect(splitChainedCommands("cd x && cargo run")).toEqual(["cd x", "cargo run"]);
    expect(splitChainedCommands("a && b && c")).toEqual(["a", "b", "c"]);
    expect(splitChainedCommands('echo "a && b" && cargo test')).toEqual(['echo "a && b"', "cargo test"]);
  });

  it("verifies chained command execution flow stops on non-zero exit", async () => {
    const executed: string[] = [];
    const runCmd = async (cmd: string) => {
      executed.push(cmd);
      if (cmd === "fail") return { success: false, newCwd: "" };
      return { success: true, newCwd: "" };
    };

    const commands = splitChainedCommands("pass && fail && after");
    for (const cmd of commands) {
      const res = await runCmd(cmd);
      if (!res.success) break;
    }

    expect(executed).toEqual(["pass", "fail"]);
  });

  it("detects heredocs (<<)", () => {
    expect(hasHeredoc("cat << EOF > file")).toBe(true);
    expect(hasHeredoc("cargo run << EOF")).toBe(true);
    expect(hasHeredoc("cargo run < file")).toBe(false);
    expect(hasHeredoc('echo "<<"')).toBe(false);
  });

  it("audits built-in commands for extra arguments", () => {
    expect(validateBuiltInArgs("cd", ["cd", "a", "b"])).toBe("cd: too many arguments");
    expect(validateBuiltInArgs("cd", ["cd", "a"])).toBeNull();

    expect(validateBuiltInArgs("mkdir", ["mkdir", "a", "b"])).toBe("mkdir: too many arguments");
    expect(validateBuiltInArgs("mkdir", ["mkdir", "-p", "a"])).toBeNull();
    expect(validateBuiltInArgs("mkdir", ["mkdir"])).toBe("mkdir: missing operand");

    expect(validateBuiltInArgs("touch", ["touch", "a", "b"])).toBe("touch: too many arguments");
    expect(validateBuiltInArgs("touch", ["touch"])).toBe("touch: missing file operand");

    expect(validateBuiltInArgs("cat", ["cat", "a", "b"])).toBe("cat: too many arguments");
    expect(validateBuiltInArgs("cat", ["cat"])).toBe("cat: missing file operand");

    expect(validateBuiltInArgs("head", ["head"])).toBe("head: missing file operand");
    expect(validateBuiltInArgs("tail", ["tail", "a", "b"])).toBe("tail: too many arguments");
    expect(validateBuiltInArgs("head", ["head", "-n", "5", "a"])).toBeNull();
    expect(validateBuiltInArgs("tail", ["tail", "-n", "0", "a"])).toContain("invalid number of lines");

    expect(validateBuiltInArgs("mv", ["mv", "a"])).toBe("mv: missing file operand");
    expect(validateBuiltInArgs("mv", ["mv", "a", "b", "c"])).toBe("mv: too many arguments");
    expect(validateBuiltInArgs("mv", ["mv", "a", "b"])).toBeNull();

    expect(validateBuiltInArgs("rm", ["rm", "a", "b"])).toBe("rm: too many arguments");
    expect(validateBuiltInArgs("rm", ["rm", "-r", "a"])).toBeNull();

    expect(validateBuiltInArgs("pwd", ["pwd", "extra"])).toBe("pwd: too many arguments");
    expect(validateBuiltInArgs("clear", ["clear", "extra"])).toBe("clear: too many arguments");
  });
});
