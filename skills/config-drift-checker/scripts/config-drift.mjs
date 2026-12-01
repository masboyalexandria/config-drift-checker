#!/usr/bin/env node
// config-drift.mjs — compare 2+ environment config sets (dev/staging/prod)
// and classify every difference: MISSING, VALUE-DRIFT, TYPE-DRIFT,
// EQUIVALENT, SECRET-PRESENCE. Deterministic, zero dependencies, no network.
//
// Formats: JSON, a simple YAML subset (nested maps, scalars, lists of
// scalars), and .env files. Everything is flattened to dotted paths, then
// normalized so "30s" vs 30000ms, "true" vs true, "8080" vs 8080 and
// trailing-slash URLs compare by meaning, not by text.
//
// Secret-looking keys are reported by presence per env only — their values
// are never printed, in the report or in the JSON evidence.
//
// Usage:
//   node config-drift.mjs dev.json staging.yaml prod.env
//   node config-drift.mjs dev.json staging.json prod.json \
//     [--env-names dev,staging,prod] [--json evidence.json] [--fail-on high]
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, extname } from 'node:path';

const VERSION = '1.0.0';

// ---------------------------------------------------------------- args
const argv = process.argv.slice(2);
function optVal(flag) {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : null;
}
const jsonPath = optVal('--json');
const failOn = optVal('--fail-on');
const envNamesOpt = optVal('--env-names');
const consumed = new Set();
for (const f of ['--json', '--fail-on', '--env-names']) {
  const i = argv.indexOf(f);
  if (i >= 0) { consumed.add(i); consumed.add(i + 1); }
}
const files = argv.filter((a, i) => !consumed.has(i) && !a.startsWith('--'));
if (files.length < 2) {
  console.error('Usage: node config-drift.mjs <env1> <env2> [env3...] [--env-names a,b,c] [--json out.json] [--fail-on high|medium|low|any]');
  process.exit(2);
}
const SEV_RANK = { info: 0, low: 1, medium: 2, high: 3 };
if (failOn !== null && !(failOn in SEV_RANK) && failOn !== 'any') {
  console.error(`--fail-on must be one of: high, medium, low, any (got "${failOn}")`);
  process.exit(2);
}
const envNames = envNamesOpt
  ? envNamesOpt.split(',').map(s => s.trim())
  : files.map(f => basename(f).replace(/\.[^.]*$/, '').replace(/^\./, '') || basename(f));
if (envNames.length !== files.length) {
  console.error(`--env-names has ${envNames.length} names for ${files.length} files`);
  process.exit(2);
}

// ---------------------------------------------------------------- parsers
function parseEnvFile(text) {
  const out = {};
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    } else {
      const hash = v.indexOf(' #');
      if (hash >= 0) v = v.slice(0, hash).trim();
    }
    out[m[1]] = v;
  }
  return out;
}

// YAML subset: nested maps by indentation, scalars, lists of scalars
// (block "- item" and flow "[a, b]"), comments, quoted strings.
// Anchors, tags and block scalars (| >) are rejected with a clear error.
function parseYaml(text, file) {
  const lines = [];
  text.split('\n').forEach((raw, i) => {
    if (/^\s*\t/.test(raw)) throw new Error(`${file}:${i + 1}: tabs are not supported in YAML indentation`);
    const stripped = stripYamlComment(raw);
    if (!stripped.trim() || stripped.trim() === '---' || stripped.trim() === '...') return;
    if (/:\s*[|>][+-]?\s*$/.test(stripped) || /^\s*-\s*[|>]\s*$/.test(stripped))
      throw new Error(`${file}:${i + 1}: block scalars (| >) are outside the supported YAML subset`);
    if (/(^|\s)[&*][A-Za-z0-9_-]+(\s|$)/.test(stripped) || /:\s*![A-Za-z]/.test(stripped))
      throw new Error(`${file}:${i + 1}: anchors/aliases/tags are outside the supported YAML subset`);
    lines.push({ indent: stripped.length - stripped.trimStart().length, text: stripped.trim(), line: i + 1 });
  });
  let pos = 0;
  function parseBlock(indent) {
    if (pos >= lines.length || lines[pos].indent < indent) return null;
    if (lines[pos].text.startsWith('- ') || lines[pos].text === '-') {
      const list = [];
      while (pos < lines.length && lines[pos].indent === indent && (lines[pos].text.startsWith('- ') || lines[pos].text === '-')) {
        const item = lines[pos].text.replace(/^-\s*/, '');
        if (/^[^:\s][^:]*:\s/.test(item) || item.endsWith(':'))
          throw new Error(`${file}:${lines[pos].line}: lists of maps are outside the supported YAML subset (lists of scalars only)`);
        list.push(parseScalar(item));
        pos++;
      }
      return list;
    }
    const map = {};
    while (pos < lines.length && lines[pos].indent === indent && !lines[pos].text.startsWith('- ')) {
      const { text: t, line } = lines[pos];
      const ci = findKeyColon(t);
      if (ci < 0) throw new Error(`${file}:${line}: expected "key: value" in YAML subset`);
      const key = unquote(t.slice(0, ci).trim());
      const rest = t.slice(ci + 1).trim();
      pos++;
      if (rest === '') {
        map[key] = (pos < lines.length && lines[pos].indent > indent) ? parseBlock(lines[pos].indent) : null;
      } else {
        map[key] = parseScalar(rest);
      }
    }
    return map;
  }
  if (!lines.length) return {};
  const doc = parseBlock(lines[0].indent);
  if (pos < lines.length) throw new Error(`${file}:${lines[pos].line}: inconsistent indentation`);
  return doc ?? {};
}
function stripYamlComment(s) {
  let inS = false, inD = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'" && !inD) inS = !inS;
    else if (c === '"' && !inS) inD = !inD;
    else if (c === '#' && !inS && !inD && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i);
  }
  return s;
}
function findKeyColon(t) {
  let inS = false, inD = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === "'" && !inD) inS = !inS;
    else if (c === '"' && !inS) inD = !inD;
    else if (c === ':' && !inS && !inD && (i === t.length - 1 || /\s/.test(t[i + 1]))) return i;
  }
  return -1;
}
function unquote(s) {
  if (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))) {
    const inner = s.slice(1, -1);
    return s.startsWith('"') ? inner.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\') : inner.replace(/''/g, "'");
  }
  return s;
}
function parseScalar(s) {
  s = s.trim();
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1).trim();
    return inner === '' ? [] : splitFlow(inner).map(x => parseScalar(x));
  }
  if (s.startsWith('"') || s.startsWith("'")) return unquote(s);
  if (/^(true|false)$/i.test(s)) return /^true$/i.test(s);
  if (/^(null|~)$/i.test(s)) return null;
  if (/^-?\d+$/.test(s)) return parseInt(s, 10);
  if (/^-?\d*\.\d+$/.test(s)) return parseFloat(s);
  return s;
}
function splitFlow(s) {
  const parts = []; let cur = '', inS = false, inD = false;
  for (const c of s) {
    if (c === "'" && !inD) inS = !inS;
    else if (c === '"' && !inS) inD = !inD;
    if (c === ',' && !inS && !inD) { parts.push(cur); cur = ''; } else cur += c;
  }
  if (cur.trim() !== '') parts.push(cur);
  return parts;
}

function parseFile(file) {
  const text = readFileSync(file, 'utf8');
  const ext = extname(file).toLowerCase();
  const base = basename(file).toLowerCase();
  if (ext === '.json') return JSON.parse(text);
  if (ext === '.yaml' || ext === '.yml') return parseYaml(text, file);
  if (ext === '.env' || base.startsWith('.env') || ext === '') return parseEnvFile(text);
  throw new Error(`Unsupported format for ${file} (use .json, .yaml/.yml, or .env)`);
}

// ---------------------------------------------------------------- flatten
function flatten(obj, prefix = '', out = new Map()) {
  if (obj === null || typeof obj !== 'object') { out.set(prefix, obj); return out; }
  if (Array.isArray(obj)) {
    if (obj.every(v => v === null || typeof v !== 'object')) { out.set(prefix, obj); return out; }
    obj.forEach((v, i) => flatten(v, prefix ? `${prefix}.${i}` : `${i}`, out));
    return out;
  }
  const keys = Object.keys(obj);
  if (keys.length === 0 && prefix) { out.set(prefix, null); return out; }
  for (const k of keys) flatten(obj[k], prefix ? `${prefix}.${k}` : k, out);
  return out;
}

// ---------------------------------------------------------------- rules
const SECRET_RE = /(secret|token|password|passwd|private[_-]?key|api[_-]?key|access[_-]?key|credential|signing)/i;
const HIGH_RE = /(timeout|ttl|expir|retry|retries|endpoint|url|host|port|pool|feature|flag|enable|limit|cap|max|min|quota|threshold|rate|batch|concurren|worker|replica|secret|token|password|credential|auth)/i;
const LOW_RE = /(log|level|name|title|description|theme|color|locale|label|display|format|timezone)/i;

function baseSeverity(key) {
  if (HIGH_RE.test(key)) return 'high';
  if (LOW_RE.test(key)) return 'low';
  return 'medium';
}

const DURATION_RE = /^(-?\d+(?:\.\d+)?)\s*(ms|s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours)$/i;
const UNIT_MS = { ms: 1, s: 1000, sec: 1000, secs: 1000, second: 1000, seconds: 1000, m: 60000, min: 60000, mins: 60000, minute: 60000, minutes: 60000, h: 3600000, hr: 3600000, hrs: 3600000, hour: 3600000, hours: 3600000 };
const DURATION_KEY_RE = /(timeout|ttl|expir|delay|cooldown|interval|duration|wait)/i;

function typeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'list';
  return typeof v; // string | number | boolean
}
function isEmpty(v) { return v === '' || v === null; }

// Normalize one value. Returns { norm, type, transforms:Set, raw }
// transforms records which semantic normalizations fired (duration, url,
// list-split) vs pure type coercions (bool, number) — the distinction
// decides EQUIVALENT vs TYPE-DRIFT.
function normalize(key, value, keyHasExplicitDuration) {
  const transforms = new Set();
  let v = value;
  if (typeof v === 'string') v = v.trim();
  // list: comma-separated string vs real list
  if (typeof v === 'string' && v.includes(',')) {
    const parts = v.split(',').map(x => x.trim());
    if (parts.length > 1 && parts.every(p => p !== '')) { v = parts; transforms.add('list-split'); }
  }
  if (Array.isArray(v)) {
    const items = v.map(el => normalizeScalar(key, el, transforms, keyHasExplicitDuration));
    return { norm: items, type: 'list', transforms, raw: value };
  }
  return { norm: normalizeScalar(key, v, transforms, keyHasExplicitDuration), type: typeOf(value), transforms, raw: value };
}
function normalizeScalar(key, v, transforms, keyHasExplicitDuration) {
  if (typeof v === 'string') {
    const s = v.trim();
    const dm = s.match(DURATION_RE);
    if (dm) { transforms.add('duration'); return { kind: 'duration', ms: parseFloat(dm[1]) * UNIT_MS[dm[2].toLowerCase()] }; }
    if (/^(true|false)$/i.test(s)) { transforms.add('bool-coerce'); return { kind: 'bool', value: /^true$/i.test(s) }; }
    if (/^(yes|no)$/i.test(s) && !DURATION_KEY_RE.test(key)) { transforms.add('bool-coerce'); return { kind: 'bool', value: /^yes$/i.test(s) }; }
    if (/^-?\d+$/.test(s) || /^-?\d*\.\d+$/.test(s)) {
      const n = parseFloat(s);
      if (keyHasExplicitDuration || /(_ms|Ms)$/.test(key) || /(_s|Sec|Seconds)$/.test(key)) {
        transforms.add('duration');
        return { kind: 'duration', ms: /(_s|Sec|Seconds)$/.test(key) ? n * 1000 : (keyHasExplicitDuration && n < 1000 && !/(_ms|Ms)$/.test(key) ? n * 1000 : n) };
      }
      transforms.add('number-coerce');
      return { kind: 'number', value: n };
    }
    const u = normalizeUrl(s);
    if (u !== null) { if (u !== s) transforms.add('url'); return { kind: 'url', value: u }; }
    return { kind: 'string', value: s };
  }
  if (typeof v === 'boolean') return { kind: 'bool', value: v };
  if (typeof v === 'number') {
    if (keyHasExplicitDuration || /(_ms|Ms)$/.test(key) || /(_s|Sec|Seconds)$/.test(key)) {
      transforms.add('duration');
      return { kind: 'duration', ms: /(_s|Sec|Seconds)$/.test(key) ? v * 1000 : (keyHasExplicitDuration && v < 1000 && !/(_ms|Ms)$/.test(key) ? v * 1000 : v) };
    }
    return { kind: 'number', value: v };
  }
  return { kind: 'null', value: null };
}
function normalizeUrl(s) {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return null;
  try {
    const u = new URL(s);
    let path = u.pathname;
    if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
    if (path === '/') path = '';
    return `${u.protocol.toLowerCase()}//${u.host.toLowerCase()}${path}${u.search}${u.hash}`;
  } catch { return null; }
}
function normEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}
function normDisplay(n) {
  if (Array.isArray(n)) return `[${n.map(normDisplay).join(', ')}]`;
  switch (n.kind) {
    case 'duration': return `${n.ms}ms`;
    case 'bool': return String(n.value);
    case 'number': return String(n.value);
    case 'url': return n.value;
    case 'string': return n.value;
    case 'null': return 'null';
    default: return JSON.stringify(n);
  }
}
function rawDisplay(v) {
  if (typeof v === 'string') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(rawDisplay).join(', ')}]`;
  return String(v);
}

// ---------------------------------------------------------------- compare
let envs;
try {
  envs = files.map((f, i) => ({ name: envNames[i], file: f, flat: flatten(parseFile(f)) }));
} catch (e) {
  console.error(`Error: ${e.message}`);
  process.exit(2);
}
const allKeys = [...new Set(envs.flatMap(e => [...e.flat.keys()]))].sort();

const findings = [];
let okCount = 0;
for (const key of allKeys) {
  const present = envs.map(e => e.flat.has(key));
  const isSecret = SECRET_RE.test(key);
  const base = baseSeverity(key);

  if (isSecret) {
    const presence = envs.map((e, i) => ({ env: e.name, present: present[i], empty: present[i] ? isEmpty(e.flat.get(key)) : null }));
    const absentSomewhere = presence.some(p => !p.present);
    const emptySomewhere = presence.some(p => p.present && p.empty);
    if (absentSomewhere || emptySomewhere) {
      findings.push({
        key, class: 'SECRET-PRESENCE', severity: absentSomewhere ? 'high' : 'medium',
        detail: absentSomewhere
          ? `secret present in ${presence.filter(p => p.present).map(p => p.env).join(', ') || 'no env'}, absent in ${presence.filter(p => !p.present).map(p => p.env).join(', ')} (values never shown)`
          : `secret present in all envs but empty in ${presence.filter(p => p.empty).map(p => p.env).join(', ')} (values never shown)`,
        presence,
      });
    } else okCount++;
    continue;
  }

  if (!present.every(Boolean)) {
    findings.push({
      key, class: 'MISSING', severity: base,
      detail: `present in ${envs.filter((_, i) => present[i]).map(e => e.name).join(', ')}, absent in ${envs.filter((_, i) => !present[i]).map(e => e.name).join(', ')}`,
      values: envs.map((e, i) => present[i]
        ? { env: e.name, present: true, type: typeOf(e.flat.get(key)), raw: e.flat.get(key) }
        : { env: e.name, present: false }),
    });
    continue;
  }

  const rawVals = envs.map(e => e.flat.get(key));
  const keyHasExplicitDuration = rawVals.some(v => typeof v === 'string' && DURATION_RE.test(v.trim()));
  const normed = rawVals.map(v => normalize(key, v, keyHasExplicitDuration));
  const allNormEqual = normed.every(n => normEqual(n.norm, normed[0].norm));

  if (!allNormEqual) {
    findings.push({
      key, class: 'VALUE-DRIFT', severity: base,
      detail: `normalized values differ: ${envs.map((e, i) => `${e.name}=${normDisplay(normed[i].norm)}`).join(', ')}`,
      values: envs.map((e, i) => ({ env: e.name, present: true, type: normed[i].type, raw: rawVals[i], normalized: normDisplay(normed[i].norm) })),
    });
    continue;
  }

  const rawsIdentical = rawVals.every(v => JSON.stringify(v) === JSON.stringify(rawVals[0]));
  if (rawsIdentical) { okCount++; continue; }

  const semantic = normed.some(n => [...n.transforms].some(t => t === 'duration' || t === 'url' || t === 'list-split'));
  const typesDiffer = new Set(normed.map(n => n.type)).size > 1;
  if (!semantic && typesDiffer) {
    findings.push({
      key, class: 'TYPE-DRIFT', severity: SEV_RANK[base] > SEV_RANK.medium ? 'medium' : base,
      detail: `same meaning, different types: ${envs.map((e, i) => `${e.name}=${rawDisplay(rawVals[i])} (${normed[i].type})`).join(', ')} — strict type checks in code will treat these differently`,
      values: envs.map((e, i) => ({ env: e.name, present: true, type: normed[i].type, raw: rawVals[i], normalized: normDisplay(normed[i].norm) })),
    });
  } else {
    findings.push({
      key, class: 'EQUIVALENT', severity: 'info',
      detail: `differs textually, identical after normalization (${normDisplay(normed[0].norm)}): ${envs.map((e, i) => `${e.name}=${rawDisplay(rawVals[i])}`).join(', ')}`,
      values: envs.map((e, i) => ({ env: e.name, present: true, type: normed[i].type, raw: rawVals[i], normalized: normDisplay(normed[i].norm) })),
    });
  }
}

const byClass = { MISSING: 0, 'VALUE-DRIFT': 0, 'TYPE-DRIFT': 0, EQUIVALENT: 0, 'SECRET-PRESENCE': 0 };
const bySeverity = { high: 0, medium: 0, low: 0, info: 0 };
for (const f of findings) { byClass[f.class]++; bySeverity[f.severity]++; }
const secretsChecked = allKeys.filter(k => SECRET_RE.test(k)).length;

const evidence = {
  tool: 'config-drift-checker',
  version: VERSION,
  envs: envs.map(e => ({ name: e.name, file: e.file, keys: e.flat.size })),
  summary: {
    keysCompared: allKeys.length,
    ok: okCount,
    findings: findings.length,
    byClass, bySeverity,
    secretKeysChecked: secretsChecked,
    secretValuesPrinted: 0,
  },
  severityRules: {
    high: 'key path matches timeout|ttl|expir|retry|retries|endpoint|url|host|port|pool|feature|flag|enable|limit|cap|max|min|quota|threshold|rate|batch|concurren|worker|replica|secret|token|password|credential|auth (behavior-changing)',
    low: 'key path matches log|level|name|title|description|theme|color|locale|label|display|format|timezone (cosmetic)',
    medium: 'everything else; TYPE-DRIFT is capped at medium (warning); EQUIVALENT is always info; SECRET-PRESENCE is high when absent somewhere, medium when present-but-empty',
  },
  normalizationRules: [
    'strings trimmed; "true"/"false"/"yes"/"no" coerce to boolean; numeric strings coerce to number (type change recorded)',
    'durations: "30s", "30000ms", "5m", "2h" normalize to milliseconds; bare numbers under keys ending _ms/Ms are ms, under _s/Sec/Seconds are seconds; if another env states an explicit duration, a bare number >= 1000 reads as ms, below 1000 as seconds',
    'URLs: scheme/host lowercased, trailing slash dropped, default ports dropped',
    'lists: comma-separated strings split to lists; compared element-wise in order',
    'EQUIVALENT = equal only after duration/URL/list normalization; TYPE-DRIFT = equal after bool/number coercion but raw types differ',
  ],
  findings,
};

// ---------------------------------------------------------------- report
const CLASS_ORDER = ['SECRET-PRESENCE', 'MISSING', 'VALUE-DRIFT', 'TYPE-DRIFT', 'EQUIVALENT'];
const sorted = [...findings].sort((a, b) =>
  SEV_RANK[b.severity] - SEV_RANK[a.severity] ||
  CLASS_ORDER.indexOf(a.class) - CLASS_ORDER.indexOf(b.class) ||
  a.key.localeCompare(b.key));

const md = [];
md.push(`# Config drift — ${envs.map(e => e.name).join(' vs ')}`);
md.push('');
md.push(`Compared **${allKeys.length} keys** across ${envs.length} envs (${envs.map(e => `${e.name}: ${e.flat.size} keys`).join(', ')}). **${okCount} identical**, **${findings.length} findings**: ${bySeverity.high} high, ${bySeverity.medium} medium, ${bySeverity.low} low, ${bySeverity.info} info. Secret-looking keys checked by presence only: ${secretsChecked} (values never printed).`);
md.push('');
if (sorted.length === 0) {
  md.push('No drift. Every key is present everywhere with the same normalized value.');
} else {
  md.push('| Severity | Class | Key | Detail |');
  md.push('|---|---|---|---|');
  for (const f of sorted) md.push(`| ${f.severity} | ${f.class} | \`${f.key}\` | ${f.detail} |`);
}
md.push('');
md.push('## Severity rules');
md.push('');
md.push('- **high** — behavior-changing keys (timeouts, retries, endpoints, ports, pool sizes, feature flags, limits, secrets/auth): MISSING or VALUE-DRIFT here changes how the app runs.');
md.push('- **medium** — everything else; TYPE-DRIFT (same meaning, different type) is capped at medium as a warning.');
md.push('- **low** — cosmetic keys (log level, names, theme, locale…).');
md.push('- **info** — EQUIVALENT: differs textually, identical after normalization (30s = 30000ms, trailing-slash URLs).');
md.push('');
md.push('Normalization: durations to ms ("30s" = "30000ms" = 30000 under a *Ms key), "true"/true/1 booleans, "8080"/8080 numbers, URL trailing slashes, comma-strings vs lists. Secret-looking keys report presence per env only — values are never printed.');
md.push('');
console.log(md.join('\n'));

if (jsonPath) writeFileSync(jsonPath, JSON.stringify(evidence, null, 2) + '\n');

if (failOn) {
  const threshold = failOn === 'any' ? 0 : SEV_RANK[failOn];
  const failing = findings.filter(f => SEV_RANK[f.severity] >= threshold);
  if (failing.length) {
    console.error(`FAIL: ${failing.length} finding(s) at or above "${failOn}" severity.`);
    process.exit(1);
  }
}
