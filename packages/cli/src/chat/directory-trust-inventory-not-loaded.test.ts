/**
 * Project MCP servers are read for the trust list but never started (`mergeChatConfigs` drops them), so the list
 * names them under their own heading and the "Loads from this folder" count leaves them out.
 */
import { describe, expect, it } from "vitest";
import {
  TRUST_INVENTORY_MCP_NOTE,
  TRUST_INVENTORY_NOT_LOADED_HEADING,
  directoryTrustInventoryLines,
  type DirectoryTrustInventory,
  type DirectoryTrustInventoryGroup,
} from "./directory-trust-inventory.js";

function inventoryOf(groups: readonly DirectoryTrustInventoryGroup[]): DirectoryTrustInventory {
  return {
    directory: "/work/ws",
    groups,
    total: groups.reduce((sum, entry) => sum + entry.items.length, 0),
  };
}

const mcp = (items: readonly string[]): DirectoryTrustInventoryGroup => ({
  kind: "mcpServers",
  label: "MCP servers",
  items,
  ...(items.length > 0 ? { note: TRUST_INVENTORY_MCP_NOTE } : {}),
  notLoaded: true,
});

describe("trust inventory: MCP servers a folder declares", () => {
  it("a folder with only a project MCP server loads nothing, and lists the server as not loaded", () => {
    const inventory = inventoryOf([
      { kind: "instructions", label: "instruction files", items: [] },
      mcp(["demo"]),
    ]);
    for (const compact of [false, true]) {
      const lines = directoryTrustInventoryLines(inventory, { width: 100, compact });
      expect(lines[0]).toBe("Loads from this folder: nothing");
      const heading = lines.indexOf(TRUST_INVENTORY_NOT_LOADED_HEADING);
      expect(heading).toBeGreaterThan(0);
      expect(lines[heading + 1]).toBe(`  MCP servers (1): demo · ${TRUST_INVENTORY_MCP_NOTE}`);
      expect(lines.slice(0, heading).join("\n")).not.toContain("MCP servers");
    }
  });

  it("the count under 'Loads from this folder' leaves out the servers that never start", () => {
    const inventory = inventoryOf([
      { kind: "instructions", label: "instruction files", items: ["AGENTS.md"] },
      mcp(["repo-db", "docs-search"]),
    ]);
    const lines = directoryTrustInventoryLines(inventory);
    expect(lines).toEqual([
      "Loads from this folder (1 item):",
      "  instruction files (1): AGENTS.md",
      TRUST_INVENTORY_NOT_LOADED_HEADING,
      `  MCP servers (2): repo-db, docs-search · ${TRUST_INVENTORY_MCP_NOTE}`,
    ]);
  });

  it("no MCP servers: no not-loaded heading and no empty MCP line", () => {
    const inventory = inventoryOf([
      { kind: "instructions", label: "instruction files", items: ["AGENTS.md"] },
      { kind: "hooks", label: "hooks", items: [] },
      mcp([]),
    ]);
    expect(directoryTrustInventoryLines(inventory)).toEqual([
      "Loads from this folder (1 item):",
      "  instruction files (1): AGENTS.md",
      "  hooks (0): none",
    ]);
  });
});
