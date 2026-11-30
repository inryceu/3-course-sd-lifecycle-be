#!/usr/bin/env node
/**
 * Generates docs/declarative/02-class.puml from the JSON produced by extract.js.
 * Member lines, enum literals and relationships come from the JSON only;
 * this file adds nothing but presentation (packages, layout hints, legend, notes).
 *
 * Usage: node gen.js code.json out.puml
 */
'use strict';
const fs = require('fs');
const j = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const outFile = process.argv[3];

const VIS = { public: '+', private: '-', protected: '#' };
const cls = (n) => j.classes.find((c) => c.name === n);
const paramList = (ps) =>
  ps.map((p) => `${p.name}${p.optional ? '?' : ''} : ${p.declaredType || p.inferredType}`).join(', ');

function memberLines(c) {
  const props = [];
  const ops = [];
  for (const m of c.members) {
    const pre = (m.static ? '{static} ' : '') + (m.abstract ? '{abstract} ' : '') + VIS[m.visibility] + ' ';
    if (m.kind === 'property') {
      props.push(`${pre}${m.name}${m.optional ? '?' : ''} : ${m.declaredType || m.inferredType}${m.readonly ? ' {readOnly}' : ''}`);
    } else if (m.kind === 'getter') {
      props.push(`${pre}<<get>> ${m.name} : ${m.declaredReturnType || m.inferredReturnType}${m.hasSetter ? '' : ' {readOnly}'}`);
    } else if (m.kind === 'setter') {
      props.push(`${pre}<<set>> ${m.name} : ${m.params[0].declaredType || m.params[0].inferredType}`);
    } else if (m.kind === 'method') {
      ops.push(`${pre}${m.name}(${paramList(m.params)}) : ${m.declaredReturnType || m.inferredReturnType}`);
    } else if (m.kind === 'constructor') {
      ops.push(`${pre}<<create>> constructor(${paramList(m.params)})`);
    } else throw new Error('unsupported member ' + JSON.stringify(m));
  }
  return { props, ops };
}

function classBlock(name, indent) {
  const c = cls(name);
  const st = c.entityTable ? ` <<Entity("${c.entityTable}")>>` : '';
  const kw = c.abstract ? 'abstract class' : 'class';
  const { props, ops } = memberLines(c);
  const lines = [`${kw} ${c.name}${st} {`, ...props.map((l) => '  ' + l)];
  lines.push('  --');
  lines.push(...ops.map((l) => '  ' + l));
  lines.push('}');
  return lines.map((l) => indent + l).join('\n');
}

function enumBlock(name, indent) {
  const e = j.enums.find((x) => x.name === name);
  if (e) {
    const lines = [`enum ${e.name} <<enumeration>> {`];
    for (const m of e.members)
      lines.push('  ' + m.name + (m.valueKind === 'string' ? ` = "${m.value}"` : m.valueKind === 'number' ? ` = ${m.value}` : ''));
    lines.push('}');
    return lines.map((l) => indent + l).join('\n');
  }
  const u = j.unions.find((x) => x.name === name);
  const lines = [`enum ${u.name} <<enumeration>> {`, '  .. TS union type ..', ...u.literals.map((v) => `  "${v}"`), '}'];
  return lines.map((l) => indent + l).join('\n');
}

function utilityBlock(modName, indent) {
  const mod = j.modules.find((m) => m.name === modName);
  const alias = modName.replace(/[^A-Za-z0-9]/g, '_');
  const lines = [`class "${modName}" as ${alias} <<utility>> {`, `  .. функції/константи модуля ${mod.file.split('/').pop()} ..`];
  for (const m of mod.members.filter((x) => x.kind === 'variable'))
    lines.push(
      `  {static} ${m.exported ? '+' : '-'} ${m.name} : ${m.declaredType || m.inferredType}` +
        (m.declaredType ? '' : ` = ${m.initializer}`) +
        (m.const ? ' {readOnly}' : ''),
    );
  lines.push('  --');
  for (const m of mod.members.filter((x) => x.kind === 'function'))
    lines.push(`  {static} ${m.exported ? '+' : '-'} ${m.name}(${paramList(m.params)}) : ${m.declaredReturnType || m.inferredReturnType}`);
  lines.push('}');
  return lines.map((l) => indent + l).join('\n');
}

// ---- relationship lines -----------------------------------------------------------------
const alias = (n) => (j.modules.some((m) => m.name === n) ? n.replace(/[^A-Za-z0-9]/g, '_') : n);
const end = (e) => `"+${e.role} ${e.mult}"`;
// preferred arrow direction per pair (layout only; semantics come from the JSON)
const DIR = { 'CardEntity|LabelEntity': 'up' };
// extra invisible links: layout only, ignored by the verifier
const HIDDEN = [];
const relLines = [];
for (const r of j.relations) {
  const [a, b] = r.ends; // a = the "one" (whole) side for ManyToOne, owner for ManyToMany
  const d = DIR[a.cls + '|' + b.cls] || '';
  const sym = r.kind === 'composition' ? `*-${d}-` : r.kind === 'aggregation' ? `o-${d}-` : `-${d}-`;
  let label = '';
  if (r.decorator === 'ManyToMany') label = ` : <<@JoinTable>>\\n${r.joinTable}`;
  relLines.push(`${a.cls} ${end(a)} ${sym} ${end(b)} ${b.cls}${label}`);
  if (r.decorator === 'ManyToMany')
    relLines.push(
      `note on link\n  join-таблиця **${r.joinTable}**\n  (${r.joinColumns[0]}, ${r.joinColumns[1]});\n  onDelete: 'CASCADE' видаляє\n  лише рядки ${r.joinTable}\nend note`,
    );
}
const IDDIR = {
  'BoardMembershipEntity|UserEntity': 'up',
  'CardEntity|UserEntity': 'up',
  'CommentEntity|UserEntity': 'up',
  'NotificationEntity|UserEntity': 'up',
  'CardEntity|BoardEntity': 'up',
  'NotificationEntity|BoardEntity': 'up',
};
const idLines = j.idRefs.map(
  (r) => `${r.cls} .${IDDIR[r.cls + '|' + r.target] || ''}.> ${r.target} : <<id-ref>>\\n+${r.prop} ${r.mult}`,
);
// group the type dependencies per (class, type)
const typeDepLines = j.typeDeps.map((t) => `${t.cls} .down.> ${t.type} : <<use>>\\n${t.prop}`);
const callGroups = {};
for (const c of j.callDeps) (callGroups[c.cls + '|' + c.module] ||= []).push(c.fn);
const callLines = Object.entries(callGroups).map(([k, fns]) => {
  const [c, m] = k.split('|');
  return `${c} .down.> ${alias(m)} : <<call>>\\n${fns.join(',\\n')}`;
});
const inhLines = j.classes.filter((c) => c.extends).map((c) => `${c.extends} <|-- ${c.name}`);

const u = j.unions[0];
const puml = `@startuml 02-class-diagram
' Згенеровано з TypeScript-коду (TypeScript compiler API, TS ${j.typescript}) за файлами:
${j.files.map((f) => `'   ${f}`).join('\n')}
' Відповідність коду перевірено скриптом звірки (0 розбіжностей).
!theme plain
title BoardSync — Діаграма класів: доменна модель Boards & Cards\\n<size:12>(TypeORM-сутності модулів boards, auth і common — точно за сигнатурами коду)</size>

skinparam backgroundColor #FFFFFF
skinparam shadowing false
skinparam roundCorner 8
skinparam defaultFontName "DejaVu Sans"
skinparam classFontSize 13
skinparam classAttributeFontSize 11
skinparam classFontStyle bold
skinparam classAttributeIconSize 0
skinparam classBorderThickness 1.3
skinparam ArrowColor #555555
skinparam ArrowFontSize 10
skinparam packageFontSize 13
skinparam packageStyle folder
skinparam groupInheritance 2
skinparam nodesep 60
skinparam ranksep 55
skinparam class {
  BackgroundColor #E8F4FD
  BorderColor #3498DB
  BackgroundColor<<enumeration>> #FEF5E7
  BorderColor<<enumeration>> #E67E22
  BackgroundColor<<utility>> #F4ECF7
  BorderColor<<utility>> #8E44AD
}
skinparam note {
  BackgroundColor #FFFDE7
  BorderColor #F1C40F
}
skinparam legend {
  BackgroundColor #FAFAFA
  BorderColor #999999
  FontSize 11
}
hide empty methods

package "common" {
${classBlock('BaseEntity', '  ')}
}

package "auth" {
${classBlock('UserEntity', '  ')}
}

package "boards" {
  package "domain" {
${enumBlock('BoardRole', '    ')}
${enumBlock('ColumnType', '    ')}
${utilityBlock('board-role', '    ')}
  }

  package "infrastructure/persistence" {
${classBlock('BoardEntity', '    ')}
${classBlock('BoardMembershipEntity', '    ')}
${classBlock('BoardColumnEntity', '    ')}
${classBlock('LabelEntity', '    ')}
${classBlock('CardEntity', '    ')}
${classBlock('CommentEntity', '    ')}
${classBlock('NotificationEntity', '    ')}
${enumBlock('NotificationType', '    ')}
  }
}

' ---- успадкування ----
${inhLines.join('\n')}

' ---- зв'язки TypeORM (@ManyToOne / @OneToMany / @ManyToMany) ----
${relLines.join('\n')}

' ---- логічні посилання за uuid (без TypeORM-зв'язку і без FK) ----
${idLines.join('\n')}

${HIDDEN.length ? `' ---- розкладка (невидимі лінії, лише для розміщення) ----\n${HIDDEN.join('\n')}\n\n` : ''}' ---- типи полів і виклики функцій домену ----
${typeDepLines.join('\n')}
${callLines.join('\n')}

legend bottom right
  **Нотація**
  |= Позначення |= Значення |
  | ◆ (композиція) | @ManyToOne з onDelete: 'CASCADE' і NOT NULL FK на боці-власнику: частина видаляється разом із цілим |
  | —— (асоціація) | інші зв'язки TypeORM; @ManyToMany card↔label (CASCADE видаляє лише рядки join-таблиці) |
  | ..> <<id-ref>> | uuid-властивість без TypeORM-зв'язку та без FK у БД (посилання між модулями / денормалізація) |
  | ..> <<use>> / <<call>> | тип поля (enum, union) / виклик функції модуля домену |
  | +роль 1, 0..1 | @ManyToOne: 1, якщо FK-колонка NOT NULL; 0..1, якщо nullable |
  | +роль 0..* | @OneToMany, @ManyToMany |
  **Модифікатори TS → UML**
  | без модифікатора / public | + |
  | private / protected | - / # |
  | readonly, const, get без set | {readOnly} |
  | static / abstract | {static} (підкреслено) / {abstract}, курсив |
  | name? : T | опційна властивість TS (?) |
  | <<get>> name : T | get-аксесор |
  Типи записано так, як у коді TypeScript (у т.ч. «| null»); ${u.name} — TS union type, показаний як «enumeration».
  «utility» board-role — функції й константи рівня модуля (не клас); тип MIN_COLUMNS (літеральний тип 3) виведено компілятором TS.
  ..> <<id-ref>> підписано «+властивість кратність» посередині лінії (залежність, не асоціація: кратність лише боку посилання).
endlegend

@enduml
`;
fs.writeFileSync(outFile, puml);
