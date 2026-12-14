import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, expect } from "vitest";
import { backendFor } from "../../server/backends/index";
import { shellQuote, type ContainerTarget, type ContainerPolicy } from "../../server/container";
import { writeWrapper } from "../../server/wrapper";
import { engineImage } from "./images";

const setup = await engineImage("microsandbox");
test.skipIf(!setup)("microsandbox delivers agent replies before stdin closes", async () => {
  const state = await mkdtemp(path.join(tmpdir(), "sandbox-stream-"));
  const workspace = path.join(state, "project");
  const target: ContainerTarget = {
    container: "paseo-sandbox-e2e-" + randomBytes(4).toString("hex"),
    label: "e2e=1",
    image: setup!.image,
    workspace,
    workdir: workspace,
    claude: { mode: "none" },
  };
  const policy: ContainerPolicy = {
    engine: "microsandbox",
    cli: setup!.cli,
    network: "none",
    extraMounts: "",
    extraRunArgs: "",
    user: "host",
    agentState: "off",
  };
  const backend = backendFor("microsandbox");
  try {
    await mkdir(workspace);
    const wrapper = await writeWrapper(state);
    await mkdir(path.join(state, "workspaces"), { recursive: true });
    await writeFile(
      path.join(state, "workspaces", "wks_e2e.sh"),
      ["sandbox_workdir=" + shellQuote(workspace), await backend.spec(target, policy), ""].join(
        "\n",
      ),
    );
    await backend.start(target, policy);
    // A buffered exec cannot answer the first request while waiting for the second.
    const child = spawn(wrapper, ["agent", "cat"], {
      cwd: workspace,
      env: { ...process.env, PASEO_SANDBOX_WORKSPACE_ID: "wks_e2e" },
      timeout: 15000,
      stdio: ["pipe", "pipe", "inherit"],
    });
    const closed = once(child, "close");
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    try {
      for (const request of ["initialize", "next"]) {
        child.stdin.write(request + "\n");
        expect((await lines.next()).value).toBe(request);
      }
    } finally {
      child.stdin.end();
      await closed;
    }
    expect(child.exitCode).toBe(0);
  } finally {
    await backend.remove(target, policy).catch(() => undefined);
    await rm(state, { recursive: true, force: true });
  }
});
