import { describe, expect, test } from "bun:test";
import { MaileryClient, MCP_TOOLS, callTool } from "@hasna/mailery-sdk-internal";
import { runCli } from "../src/program.js";
import { argv, makeHarness, parseJsonOut, routeFetch, type FetchCall } from "./support.js";

const filters = { group: "inbox", q: "hello", mailboxId: "mb1", direction: "inbound", limit: "5" };
const cliFilters = ["--group", "inbox", "--q", "hello", "--mailbox", "mb1", "--direction", "inbound", "--limit", "5"];

describe("inbox thread filter", () => {
  for (const threadId of [undefined, "thread_root"]) {
    test(`CLI forwards filters ${threadId ? "with" : "without"} a thread and cursor`, async () => {
      const h = makeHarness({ env: { MAILERY_API_KEY: "ml_key" }, route: () => ({ body: { data: [], next_cursor: null } }) });
      await runCli(argv("inbox", ...cliFilters, "--cursor", "page2", ...(threadId ? ["--thread-id", threadId] : []), "--json"), h.deps);
      expect(h.exitCode()).toBe(0);
      expect(h.calls).toHaveLength(1);
      expect(h.calls[0]!.path).toBe("/api/v1/messages");
      expect(h.calls[0]!.query).toEqual({ ...filters, cursor: "page2", ...(threadId ? { threadId } : {}) });
      expect(parseJsonOut(h.out()).ok).toBe(true);
    });

    test(`watch preserves filters ${threadId ? "with" : "without"} a thread on every poll`, async () => {
      let polls = 0;
      const h = makeHarness({ env: { MAILERY_API_KEY: "ml_key" }, route: () => ({ body: {
        data: ++polls === 1 ? [{ id: "m1" }] : [{ id: "m2" }, { id: "m1" }], next_cursor: null,
      } }) });
      let sleeps = 0;
      h.deps.sleep = async () => { if (++sleeps === 3) throw new Error("test watch complete"); };
      await runCli(argv("inbox", ...cliFilters, ...(threadId ? ["--thread-id", threadId] : []), "--watch", "--json"), h.deps);
      expect(h.calls).toHaveLength(3);
      for (const call of h.calls) expect(call.query).toEqual({ ...filters, ...(threadId ? { threadId } : {}) });
      // Repeated messages remain suppressed when polling the same filtered inbox.
      expect(h.out().match(/"id": "m2"/g)).toHaveLength(1);
      expect(h.out()).toContain("test watch complete");
    });

    test(`MCP forwards filters ${threadId ? "with" : "without"} a thread`, async () => {
      const calls: FetchCall[] = [];
      const client = new MaileryClient({ baseUrl: "http://mailery.test", apiKey: "ml_key", retries: 0,
        fetch: routeFetch(() => ({ body: { data: [], next_cursor: "page3" } }), calls) });
      const result = await callTool("list_inbox", { ...filters, limit: 5, cursor: "page2", ...(threadId ? { threadId } : {}) }, client);
      expect(result.isError).toBeUndefined();
      expect(calls).toHaveLength(1);
      expect(calls[0]!.query).toEqual({ ...filters, cursor: "page2", ...(threadId ? { threadId } : {}) });
      expect(JSON.parse(result.content[0]!.text)).toEqual({ data: [], nextCursor: "page3" });
    });
  }

  test("the thread option help uses the selected display language", async () => {
    const h = makeHarness({ env: { MAILERY_LANGUAGE: "ro" } });
    await runCli(argv("inbox", "--help"), h.deps);
    expect(h.out()).toContain("--thread-id <id>");
    expect(h.out().replace(/\s+/g, " ")).toContain("Limitează rezultatele la identificatorul unei conversații");
    expect(h.calls).toHaveLength(0);
  });

  test("MCP advertises an optional string threadId", () => {
    const schema = MCP_TOOLS.find((tool) => tool.name === "list_inbox")!.inputSchema;
    expect(schema.properties?.threadId).toEqual(expect.objectContaining({ type: "string" }));
    expect(schema.required ?? []).not.toContain("threadId");
  });
});
