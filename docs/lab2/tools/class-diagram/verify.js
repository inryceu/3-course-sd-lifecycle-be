#!/usr/bin/env node
/**
 * Verifies that a PlantUML class diagram matches the TypeScript code EXACTLY.
 *
 *  1. re-extracts the code model with the TypeScript compiler API (extract.js)
 *  2. parses the .puml independently (classes, members, enum literals, packages, links)
 *  3. builds canonical statements for both sides and diffs them item by item
 *
 * Usage: node verify.js <backend-repo> <diagram.puml> [--alias Old=New,...]
 * Exit code 0 only when there are zero differences.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const args = process.argv.slice(2);
const repo = path.resolve(args[0] || path.join(__dirname, '../../../..'));
const pumlFile = path.resolve(args[1] || path.join(repo, 'docs/declarative/02-class.puml'));
const aliasArg = args.includes('--alias') ? args[args.indexOf('--alias') + 1] : '';
const ALIAS = Object.fromEntries(aliasArg.split(',').filter(Boolean).map((p) => p.split('=')));
const ren = (n) => ALIAS[n] || n;

// ---------------------------------------------------------------- 1. code model
const tmp = path.join(os.tmpdir(), `classdiag-code-${process.pid}.json`);
const scratchTmp = tmp;
execFileSync(process.execPath, [path.join(__dirname, 'extract.js'), repo, scratchTmp]);
const code = JSON.parse(fs.readFileSync(scratchTmp, 'utf8'));
fs.rmSync(tmp, { force: true });

const ws = (s) => (s == null ? '' : String(s).replace(/\s+/g, ' ').trim());
const VIS = { public: '+', private: '-', protected: '#' };
const fmtParams = (ps) => ps.map((p) => `${p.name}${p.optional ? '?' : ''} : ${ws(p.declaredType || p.inferredType)}`).join(', ');

const expected = new Map(); // key -> canonical text
const add = (m, key, val) => m.set(key, val === undefined ? key : val);

const pkgOfFile = (f) =>
  f.startsWith('src/common/')
    ? 'common'
    : f.startsWith('src/modules/auth/')
      ? 'auth'
      : f.includes('/domain/')
        ? 'boards/domain'
        : 'boards/infrastructure/persistence';

for (const c of code.classes) {
  add(expected, `classifier ${c.name}`, `${c.abstract ? 'abstract class' : 'class'} ${c.name}${c.entityTable ? ` <<Entity("${c.entityTable}")>>` : ''}`);
  add(expected, `package ${c.name}`, pkgOfFile(c.file));
  for (const m of c.members) {
    const mods = (m.static ? '{static} ' : '') + (m.abstract ? '{abstract} ' : '') + VIS[m.visibility];
    if (m.kind === 'property')
      add(expected, `attr ${c.name}.${m.name}`, `${mods} ${m.name}${m.optional ? '?' : ''} : ${ws(m.declaredType || m.inferredType)}${m.readonly ? ' {readOnly}' : ''}`);
    else if (m.kind === 'getter')
      add(expected, `attr ${c.name}.${m.name}`, `${mods} <<get>> ${m.name} : ${ws(m.declaredReturnType || m.inferredReturnType)}${m.hasSetter ? '' : ' {readOnly}'}`);
    else if (m.kind === 'setter')
      add(expected, `attr ${c.name}.${m.name}#set`, `${mods} <<set>> ${m.name} : ${ws(m.params[0].declaredType || m.params[0].inferredType)}`);
    else if (m.kind === 'method')
      add(expected, `op ${c.name}.${m.name}`, `${mods} ${m.name}(${fmtParams(m.params)}) : ${ws(m.declaredReturnType || m.inferredReturnType)}`);
    else if (m.kind === 'constructor')
      add(expected, `op ${c.name}.constructor`, `${mods} <<create>> constructor(${fmtParams(m.params)})`);
  }
  if (c.extends) add(expected, `inherit ${c.extends} <|-- ${c.name}`);
}
for (const e of code.enums) {
  add(expected, `classifier ${e.name}`, `enum ${e.name} <<enumeration>>`);
  add(expected, `package ${e.name}`, pkgOfFile(e.file));
  for (const m of e.members)
    add(expected, `literal ${e.name}.${m.name}`, m.valueKind === 'string' ? `${m.name} = "${m.value}"` : m.valueKind === 'number' ? `${m.name} = ${m.value}` : m.name);
}
for (const u of code.unions) {
  add(expected, `classifier ${u.name}`, `enum ${u.name} <<enumeration>> [TS union type]`);
  add(expected, `package ${u.name}`, pkgOfFile(u.file));
  for (const l of u.literals) add(expected, `literal ${u.name}."${l}"`, `"${l}"`);
}
for (const mod of code.modules) {
  add(expected, `classifier ${mod.name}`, `class "${mod.name}" <<utility>>`);
  add(expected, `package ${mod.name}`, pkgOfFile(mod.file));
  for (const m of mod.members) {
    const v = m.exported ? '+' : '-';
    if (m.kind === 'variable')
      add(expected, `attr ${mod.name}.${m.name}`, `{static} ${v} ${m.name} : ${ws(m.declaredType || m.inferredType)}${m.declaredType ? '' : ` = ${ws(m.initializer)}`}${m.const ? ' {readOnly}' : ''}`);
    else add(expected, `op ${mod.name}.${m.name}`, `{static} ${v} ${m.name}(${fmtParams(m.params)}) : ${ws(m.declaredReturnType || m.inferredReturnType)}`);
  }
}
const relKey = (kind, ends) => {
  const s = ends.map((e) => `${e.cls}[${e.role ? '+' + e.role + ' ' : ''}${e.mult}]`);
  return `${kind} ${kind === 'association' ? s.slice().sort().join(' -- ') : s.join(' -- ')}`;
};
for (const r of code.relations) {
  const k = relKey(r.kind, r.ends);
  add(expected, `link ${k}`, k + (r.joinTable ? ` : <<@JoinTable>> ${r.joinTable}` : ''));
}
for (const r of code.idRefs) add(expected, `link ${r.cls} ..> ${r.target} : <<id-ref>> +${r.prop} ${r.mult}`);
for (const t of code.typeDeps) add(expected, `link ${t.cls} ..> ${t.type} : <<use>> ${t.prop}`);
{
  const g = {};
  for (const c of code.callDeps) (g[c.cls + ' ..> ' + c.module] ||= []).push(c.fn);
  for (const [k, fns] of Object.entries(g)) add(expected, `link ${k} : <<call>> ${fns.sort().join(', ')}`);
}

// ---------------------------------------------------------------- 2. parse the .puml
const src = fs.readFileSync(pumlFile, 'utf8').split(/\r?\n/);
const actual = new Map();
const problems = [];
const aliasToName = {};
const pkgStack = [];
let i = 0;
let skipBlock = null; // 'note' | 'legend'
const splitTop = (s, sep) => {
  // split on `sep` at nesting depth 0 for (), {}, <>, []
  const out = [];
  let d = 0;
  let cur = '';
  for (let k = 0; k < s.length; k++) {
    const ch = s[k];
    if ('({<['.includes(ch)) d++;
    if (')}>]'.includes(ch)) d--;
    if (d === 0 && s.startsWith(sep, k)) {
      out.push(cur);
      cur = '';
      k += sep.length - 1;
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out;
};
const normType = (t) => ws(t);

function parseMember(clsName, line, isUtility) {
  let s = line.trim();
  const mods = [];
  let m;
  while ((m = s.match(/^\{(static|abstract|classifier)\}\s*/))) {
    mods.push(m[1] === 'classifier' ? 'static' : m[1]);
    s = s.slice(m[0].length);
  }
  let vis = '';
  if (/^[+\-#~]/.test(s)) {
    vis = s[0];
    s = s.slice(1).trim();
  }
  while ((m = s.match(/^\{(static|abstract|classifier)\}\s*/))) {
    mods.push(m[1] === 'classifier' ? 'static' : m[1]);
    s = s.slice(m[0].length);
  }
  const modTxt = (mods.includes('static') ? '{static} ' : '') + (mods.includes('abstract') ? '{abstract} ' : '') + (vis || '?');
  let ro = '';
  if (/\s*\{readOnly\}$/.test(s)) {
    ro = ' {readOnly}';
    s = s.replace(/\s*\{readOnly\}$/, '');
  }
  let stereo = '';
  if ((m = s.match(/^<<(get|set|create)>>\s*/))) {
    stereo = `<<${m[1]}>> `;
    s = s.slice(m[0].length);
  }
  const paren = s.match(/^([A-Za-z_$][\w$]*)\s*\(/);
  if (paren) {
    // operation: name(params) : Return
    const name = paren[1];
    let depth = 0;
    let k = paren[0].length - 1;
    for (; k < s.length; k++) {
      if (s[k] === '(') depth++;
      if (s[k] === ')' && --depth === 0) break;
    }
    const inner = s.slice(paren[0].length, k);
    const rest = s.slice(k + 1).trim();
    const ret = rest.startsWith(':') ? normType(rest.slice(1)) : '';
    const ps = inner.trim()
      ? splitTop(inner, ',').map((p) => {
          const [pn, ...pt] = splitTop(p, ':');
          return `${pn.trim()} : ${normType(pt.join(':'))}`;
        })
      : [];
    const key = stereo === '<<create>> ' ? `op ${clsName}.constructor` : `op ${clsName}.${name}`;
    const txt = `${modTxt} ${stereo}${name}(${ps.join(', ')})${ret || stereo === '<<create>> ' ? (ret ? ' : ' + ret : '') : ' : <missing return type>'}`;
    put(key, txt);
    return;
  }
  // attribute: name[?] : Type [= init]
  const parts = splitTop(s, ':');
  const nameRaw = parts[0].trim();
  if (parts.length < 2) {
    put(`attr ${clsName}.${nameRaw.replace(/\?$/, '')}`, `${modTxt} ${stereo}${nameRaw} : <missing type>${ro}`);
    return;
  }
  let typeAndInit = parts.slice(1).join(':');
  const ti = splitTop(typeAndInit, ' = ');
  const type = normType(ti[0]);
  const init = ti.length > 1 ? ` = ${ws(ti.slice(1).join(' = '))}` : '';
  const key = `attr ${clsName}.${nameRaw.replace(/\?$/, '')}${stereo === '<<set>> ' ? '#set' : ''}`;
  put(key, `${modTxt} ${stereo}${nameRaw} : ${type}${init}${ro}`);
  void isUtility;
}
function put(key, val) {
  if (actual.has(key)) problems.push(`duplicate on diagram: ${key}`);
  actual.set(key, val === undefined ? key : val);
}

for (; i < src.length; i++) {
  let line = src[i].trim();
  if (!line || line.startsWith("'")) continue;
  if (skipBlock) {
    if ((skipBlock === 'note' && /^end ?note$/.test(line)) || (skipBlock === 'legend' && /^end ?legend$/.test(line))) skipBlock = null;
    continue;
  }
  if (/^note\b/.test(line) && !/:/.test(line.replace(/^note\s+\w+\s+of\s+\w+/, ''))) {
    skipBlock = 'note';
    continue;
  }
  if (/^note\b/.test(line)) continue; // one-line note
  if (/^legend\b/.test(line)) {
    skipBlock = 'legend';
    continue;
  }
  if (/^(@startuml|@enduml|!theme|title|skinparam|hide|show|left to right|top to bottom)/.test(line)) {
    if (/^skinparam\s+\w+\s*\{$/.test(line)) while (!/^\}/.test(src[++i].trim()));
    continue;
  }
  let m;
  if ((m = line.match(/^package\s+"([^"]+)"(?:\s+as\s+\w+)?\s*\{$/))) {
    pkgStack.push(m[1]);
    continue;
  }
  if ((m = line.match(/^(abstract class|abstract|class|enum|interface)\s+(?:"([^"]+)"\s+as\s+(\w+)|(\w+))(?:\s+<<(.+?)>>)?\s*\{$/))) {
    const kw = m[1] === 'abstract' ? 'abstract class' : m[1];
    const display = m[2] || m[4];
    const name = ren(display);
    if (m[3]) aliasToName[m[3]] = name;
    aliasToName[display] = name;
    const stereo = m[5] || '';
    const body = [];
    while (!/^\}$/.test(src[++i].trim())) body.push(src[i]);
    put(`package ${name}`, pkgStack.join('/'));
    if (kw === 'enum') {
      const isUnion = body.some((b) => /^\s*\.\.\s*TS union type\s*\.\.\s*$/.test(b));
      put(`classifier ${name}`, `enum ${name} <<${stereo}>>${isUnion ? ' [TS union type]' : ''}`);
      for (const b of body) {
        const t = b.trim();
        if (!t || /^(\.\.|--|==|__)/.test(t)) continue;
        const lm = t.match(/^"([^"]*)"$/);
        if (lm) put(`literal ${name}."${lm[1]}"`, `"${lm[1]}"`);
        else {
          const [n, ...v] = t.split('=');
          put(`literal ${name}.${n.trim()}`, v.length ? `${n.trim()} = ${v.join('=').trim()}` : n.trim());
        }
      }
    } else {
      const isUtil = stereo === 'utility';
      put(
        `classifier ${name}`,
        isUtil ? `class "${name}" <<utility>>` : `${kw} ${name}${stereo ? ` <<${stereo}>>` : ''}`,
      );
      for (const b of body) {
        const t = b.trim();
        if (!t || /^(\.\..*\.\.|--|==.*==|__.*__|\.\.|==|__)$/.test(t)) continue;
        parseMember(name, t, isUtil);
      }
    }
    continue;
  }
  if (line === '}') {
    pkgStack.pop();
    continue;
  }
  // links:  A ["x"] ARROW ["y"] B [: label]
  m = line.match(/^(\w+)\s+(?:"([^"]*)"\s+)?(<\|-+|<\|\.+|[*o]?-(?:\[[^\]]*\])?(?:up|down|left|right)?-[*o>]?|\.(?:\[[^\]]*\])?(?:up|down|left|right)?\.>|-+>|<-+|\.+)\s+(?:"([^"]*)"\s+)?(\w+)\s*(?::\s*(.*))?$/);
  if (m) {
    const [, aRaw, aEnd, arrow, bEnd, bRaw, labelRaw] = m;
    if (/\[hidden\]/.test(arrow)) continue;
    const A = aliasToName[aRaw] || ren(aRaw);
    const B = aliasToName[bRaw] || ren(bRaw);
    const label = ws((labelRaw || '').replace(/\\n/g, ' ').replace(/,\s*/g, ', '));
    const endOf = (txt, cls) => {
      if (txt == null) return { cls, role: null, mult: '' };
      const em = txt.trim().match(/^(?:\+?([A-Za-z_$][\w$]*)\s+)?([0-9*.]+)$/);
      return em ? { cls, role: em[1] || null, mult: em[2] } : { cls, role: null, mult: `<unparsed:${txt}>` };
    };
    if (/^<\|/.test(arrow)) {
      put(`inherit ${A} <|-- ${B}`);
    } else if (/\.>$/.test(arrow)) {
      const sm = label.match(/^<<([\w-]+)>>\s*(.*)$/);
      const st = sm ? sm[1] : '';
      const rest = sm ? sm[2] : label;
      if (st === 'call') put(`link ${A} ..> ${B} : <<call>> ${rest.split(/,\s*/).sort().join(', ')}`);
      else put(`link ${A} ..> ${B} : <<${st}>> ${rest}`);
      if (aEnd != null || bEnd != null) put(`link-ends ${A} ..> ${B}`, `unexpected end labels "${aEnd || ''}" / "${bEnd || ''}"`);
    } else {
      const kind = arrow.startsWith('*') ? 'composition' : arrow.startsWith('o') ? 'aggregation' : arrow.endsWith('*') ? 'composition-rev' : 'association';
      const ea = endOf(aEnd, A);
      const eb = endOf(bEnd, B);
      let k;
      if (kind === 'composition-rev') k = relKey('composition', [eb, ea]);
      else if (kind === 'association') {
        k = relKey('association', [ea, eb]);
      } else k = relKey(kind, [ea, eb]);
      const jt = label.match(/<<@JoinTable>>\s*(\S+)/);
      put(`link ${k}`, k + (jt ? ` : <<@JoinTable>> ${jt[1]}` : ''));
    }
    continue;
  }
  if (/^(together|hide|show|remove)\b/.test(line)) continue;
  problems.push(`unparsed line ${i + 1}: ${line}`);
}

// ---------------------------------------------------------------- 3. diff
const diffs = [];
const keys = [...new Set([...expected.keys(), ...actual.keys()])].sort();
for (const k of keys) {
  const e = expected.get(k);
  const a = actual.get(k);
  if (e === undefined) diffs.push({ k, type: 'EXTRA (on diagram, not in code)', a });
  else if (a === undefined) diffs.push({ k, type: 'MISSING (in code, not on diagram)', e });
  else if (e !== a) diffs.push({ k, type: 'MISMATCH', e, a });
}

const counts = {};
for (const k of expected.keys()) {
  const cat = k.split(' ')[0];
  counts[cat] = (counts[cat] || 0) + 1;
}
console.log(`BoardSync class-diagram verification`);
console.log(`  code    : ${repo} (TypeScript ${code.typescript}, strictNullChecks=${code.compilerOptions.strictNullChecks})`);
console.log(`  diagram : ${pumlFile}`);
console.log(`  sources : ${code.files.length} files`);
console.log(`  compiler diagnostics in sources: ${code.diagnostics.length}`);
console.log(`  extractor warnings: ${code.warnings.length ? code.warnings.join('; ') : 'none'}`);
console.log(`  compared statements (code side): ${expected.size} = ` + Object.entries(counts).map(([k, v]) => `${k}:${v}`).join(', '));
console.log(`  parsed statements (diagram side): ${actual.size}`);
console.log('');
console.log('Per-classifier check:');
const classifiers = [...expected.keys()].filter((k) => k.startsWith('classifier ')).map((k) => k.slice(11));
for (const c of classifiers) {
  const mine = keys.filter((k) => new RegExp(`^(attr|op|literal) ${c.replace(/[-]/g, '\\-')}\\.`).test(k));
  const bad = diffs.filter((d) => mine.includes(d.k) || d.k === `classifier ${c}` || d.k === `package ${c}`);
  const nA = mine.filter((k) => k.startsWith('attr') && expected.has(k)).length;
  const nO = mine.filter((k) => k.startsWith('op') && expected.has(k)).length;
  const nL = mine.filter((k) => k.startsWith('literal') && expected.has(k)).length;
  console.log(`  ${bad.length ? 'FAIL' : 'OK  '} ${c.padEnd(24)} attrs=${nA} ops=${nO} literals=${nL}${bad.length ? `  (${bad.length} diff)` : ''}`);
}
const linkKeys = [...expected.keys()].filter((k) => k.startsWith('link ') || k.startsWith('inherit '));
console.log('');
console.log('Relationships:');
for (const k of linkKeys) console.log(`  ${diffs.some((d) => d.k === k) ? 'FAIL' : 'OK  '} ${expected.get(k)}`);
console.log('');
if (problems.length) {
  console.log('Parser problems:');
  for (const p of problems) console.log('  ' + p);
  console.log('');
}
if (diffs.length) {
  console.log('Differences:');
  for (const d of diffs) {
    console.log(`  [${d.type}] ${d.k}`);
    if (d.e !== undefined) console.log(`      code   : ${d.e}`);
    if (d.a !== undefined) console.log(`      diagram: ${d.a}`);
  }
  console.log('');
}
const total = diffs.length + problems.length;
console.log(`TOTAL DIFFERENCES: ${total}`);
console.log(total === 0 ? 'RESULT: PASS — diagram matches the code exactly (zero differences).' : 'RESULT: FAIL');
process.exit(total === 0 ? 0 : 1);
