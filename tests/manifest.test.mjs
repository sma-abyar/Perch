import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseManifest, validateManifest } from "../scripts/validate.mjs";

const schema = JSON.parse(readFileSync(new URL("../schemas/plugin.schema.json", import.meta.url), "utf8"));
const manifestSource = readFileSync(new URL("../plugin/plugin.toml", import.meta.url), "utf8");

test("plugin.toml parses and satisfies the pinned contract 1.21 schema", () => {
    const manifest = parseManifest(manifestSource);
    assert.deepEqual(validateManifest(manifest, schema), []);
    assert.equal(manifest.id, "perch");
    assert.equal(manifest.contract, "1.21");
    assert.equal(manifest.entry, "init.js");
    assert.ok(manifest.capabilities.includes("windows"));
    assert.ok(manifest.capabilities.includes("server-write"));
    assert.ok(!manifest.capabilities.includes("network"));
    assert.ok(!manifest.capabilities.includes("process"));
    assert.ok(!manifest.capabilities.includes("terminal"));
    assert.ok(!manifest.capabilities.includes("workspace-write"));
    assert.deepEqual(manifest.stores.map((s) => s.name).sort(), ["pinned", "placement", "preferences"]);
});

test("schema validation rejects unknown keys, bad ids and duplicate capabilities", () => {
    const bad = parseManifest(`
        id = "Bad Id"
        name = "Perch"
        version = "1.0"
        contract = "1.21"
        extra = "nope"
        capabilities = ["windows", "windows", "network"]
    `);
    const errors = validateManifest(bad, schema);
    assert.ok(errors.some((e) => e.includes("id")));
    assert.ok(errors.some((e) => e.includes("version")));
    assert.ok(errors.some((e) => e.includes("extra")));
    assert.ok(errors.some((e) => e.includes("capabilities")));
});

test("manifest parser handles stores arrays and escaped strings", () => {
    const manifest = parseManifest(`
        id = "perch"
        name = "Perch"
        version = "0.1.0"
        contract = "1.21"
        capabilities = ["windows", "server-write"]
        description = "A \\"quoted\\" line"
        [[stores]]
        name = "preferences"
        [[stores]]
        name = "pinned"
    `);
    assert.deepEqual(manifest.stores, [{ name: "preferences" }, { name: "pinned" }]);
    assert.equal(manifest.description, 'A "quoted" line');
});
