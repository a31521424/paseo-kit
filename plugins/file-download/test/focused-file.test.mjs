import assert from "node:assert/strict";
import { test } from "node:test";
import { focusedFile } from "../client/focused-file.ts";

const tabs = [
  { id: "left", panelId: "paseo/file", params: { path: "report.md" } },
  { id: "right", panelId: "paseo/file", params: { path: "/tmp/result.csv" } },
  { id: "tree", panelId: "paseo/files", params: { path: "report.md" } },
  { id: "bad", panelId: "paseo/file", params: { path: 1 } },
];

test("selects only the focused file across splits, preserving the tab's path", () => {
  assert.equal(focusedFile({ tabs, focusedTabId: "right" }), "/tmp/result.csv");
  assert.equal(focusedFile({ tabs, focusedTabId: "left" }), "report.md");
});

test("does not fall back to another tab when focus is missing or invalid", () => {
  for (const focusedTabId of [null, "closed", "tree", "bad"]) {
    assert.equal(focusedFile({ tabs, focusedTabId }), null);
  }
});
