import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

function parseString(text, start) {
    let out = "";
    let i = start + 1;
    while (i < text.length) {
        const ch = text[i];
        if (ch === '"') return { value: out, end: i + 1 };
        if (ch === "\\") {
            const next = text[i + 1];
            if (next === "n") out += "\n";
            else if (next === "t") out += "\t";
            else if (next === "r") out += "\r";
            else if (next === '"') out += '"';
            else if (next === "\\") out += "\\";
            else if (next === "u" && /^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) {
                out += String.fromCharCode(parseInt(text.slice(i + 2, i + 6), 16));
                i += 4;
            } else out += next;
            i += 2;
            continue;
        }
        out += ch;
        i += 1;
    }
    throw new Error("Unterminated string");
}

function parseValue(raw) {
    const text = raw.trim();
    if (text.startsWith('"')) {
        const { value, end } = parseString(text, 0);
        if (text.slice(end).trim() !== "") throw new Error("Unexpected text after string");
        return value;
    }
    if (text.startsWith("[")) {
        let i = 1;
        const items = [];
        while (i < text.length) {
            while (i < text.length && /[\s,]/.test(text[i])) i += 1;
            if (text[i] === "]") return items;
            if (text[i] === '"') {
                const { value, end } = parseString(text, i);
                items.push(value);
                i = end;
                while (i < text.length && /\s/.test(text[i])) i += 1;
                if (text[i] === ",") i += 1;
                else if (text[i] !== "]") throw new Error("Expected comma or ] in array");
            } else {
                const start = i;
                while (i < text.length && text[i] !== "," && text[i] !== "]") i += 1;
                const token = text.slice(start, i).trim();
                if (token === "true") items.push(true);
                else if (token === "false") items.push(false);
                else if (/^-?\d+$/.test(token)) items.push(Number(token));
                else if (token !== "") throw new Error(`Unsupported array value: ${token}`);
                if (text[i] === ",") i += 1;
            }
        }
        throw new Error("Unterminated array");
    }
    if (text === "true") return true;
    if (text === "false") return false;
    if (/^-?\d+$/.test(text)) return Number(text);
    if (/^-?\d+\.\d+$/.test(text)) return Number(text);
    if (text.startsWith("{") && text.endsWith("}")) {
        const out = {};
        for (const part of text.slice(1, -1).split(",")) {
            if (!part.trim()) continue;
            const eq = part.indexOf("=");
            if (eq < 0) throw new Error("Invalid inline table");
            out[part.slice(0, eq).trim().replace(/^"|"$/g, "")] = parseValue(part.slice(eq + 1));
        }
        return out;
    }
    throw new Error(`Unsupported value: ${text}`);
}

function bracketBalance(text) {
    let depth = 0;
    let quote = false;
    for (let i = 0; i < text.length; i += 1) {
        const ch = text[i];
        if (ch === '"' && text[i - 1] !== "\\") quote = !quote;
        else if (!quote) {
            if (ch === "[" || ch === "{") depth += 1;
            else if (ch === "]" || ch === "}") depth -= 1;
        }
    }
    return depth;
}

export function parseManifest(source) {
    const lines = source.replace(/^\uFEFF/, "").split(/\r?\n/);
    const root = {};
    let current = root;
    let lineNo = 0;
    while (lineNo < lines.length) {
        const rawLine = lines[lineNo].trim();
        lineNo += 1;
        if (!rawLine || rawLine.startsWith("#")) continue;
        if (rawLine.startsWith("[[") && rawLine.endsWith("]]")) {
            const name = rawLine.slice(2, -2).trim();
            if (!/^[A-Za-z0-9_-]+$/.test(name)) throw new Error(`Bad table name on line ${lineNo}`);
            if (!Array.isArray(root[name])) root[name] = [];
            current = {};
            root[name].push(current);
            continue;
        }
        if (rawLine.startsWith("[") && rawLine.endsWith("]")) {
            const name = rawLine.slice(1, -1).trim();
            if (!/^[A-Za-z0-9_-]+$/.test(name)) throw new Error(`Bad table name on line ${lineNo}`);
            if (!root[name] || typeof root[name] !== "object" || Array.isArray(root[name])) root[name] = {};
            current = root[name];
            continue;
        }
        const eq = rawLine.indexOf("=");
        if (eq < 1) throw new Error(`Expected key = value on line ${lineNo}`);
        const key = rawLine.slice(0, eq).trim().replace(/^"|"$/g, "");
        if (!/^[A-Za-z0-9_-]+$/.test(key)) throw new Error(`Bad key on line ${lineNo}`);
        let valueText = rawLine.slice(eq + 1).trim();
        while (bracketBalance(valueText) > 0 && lineNo < lines.length) {
            valueText += "\n" + lines[lineNo];
            lineNo += 1;
        }
        current[key] = parseValue(valueText);
    }
    return root;
}

function typeOk(value, type) {
    if (type === "object") return value !== null && typeof value === "object" && !Array.isArray(value);
    if (type === "array") return Array.isArray(value);
    if (type === "integer") return Number.isInteger(value);
    if (type === "number") return typeof value === "number" && Number.isFinite(value);
    return typeof value === type;
}

export function validateManifest(value, schema, path = "") {
    const errors = [];
    const at = path || "$";
    if (schema.type && !typeOk(value, schema.type)) {
        errors.push(`${at}: expected ${schema.type}`);
        return errors;
    }
    if (schema.enum && !schema.enum.some((item) => Object.is(item, value))) {
        errors.push(`${at}: must be one of ${schema.enum.join(", ")}`);
    }
    if (schema.pattern && typeof value === "string" && !new RegExp(schema.pattern).test(value)) {
        errors.push(`${at}: must match ${schema.pattern}`);
    }
    if (Array.isArray(value) && schema.items && schema.items.type === "string") {
        for (const item of value) {
            if (typeof item !== "string") errors.push(`${at}: array items must be strings`);
        }
    }
    if (Array.isArray(value) && schema.uniqueItems) {
        const seen = new Set();
        for (const item of value) {
            const key = JSON.stringify(item);
            if (seen.has(key)) errors.push(`${at}: duplicate item ${key}`);
            seen.add(key);
        }
    }
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
        for (const key of schema.required ?? []) {
            if (!(key in value)) errors.push(`${at}.${key}: required`);
        }
        const props = schema.properties ?? {};
        for (const [key, item] of Object.entries(value)) {
            if (!(key in props)) {
                if (schema.additionalProperties === false) errors.push(`${at}.${key}: unknown property`);
                continue;
            }
            errors.push(...validateManifest(item, props[key], path ? `${path}.${key}` : key));
        }
    }
    return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const manifestPath = process.argv[2] ?? new URL("../plugin/plugin.toml", import.meta.url);
    const schemaPath = process.argv[3] ?? new URL("../schemas/plugin.schema.json", import.meta.url);
    const manifest = parseManifest(readFileSync(manifestPath, "utf8"));
    const schema = JSON.parse(readFileSync(schemaPath, "utf8"));
    const errors = validateManifest(manifest, schema);
    if (errors.length) {
        console.error(errors.join("\n"));
        process.exitCode = 1;
    } else {
        console.log(`manifest OK: ${manifest.id} ${manifest.version} (contract ${manifest.contract})`);
    }
}
