#!/usr/bin/env node
/**
 * Extracts the domain model of the BoardSync Boards & Cards module from the
 * TypeScript sources using the TypeScript compiler API (program + type checker).
 *
 * Usage: node extract.js <backend-repo-root> [out.json]
 *
 * Output JSON:
 *   classes[]   – name, file, abstract, extends, decorators, entity table, members
 *                 (properties / methods / accessors, modifiers, declared and inferred types)
 *   enums[]     – name, members with values
 *   unions[]    – type aliases that are unions of string literals
 *   modules[]   – free functions / consts of domain modules (as «utility»)
 *   relations[] – associations derived from TypeORM decorators
 *   idRefs[]    – uuid FK-like columns without a TypeORM relation (logical references)
 *   typeDeps[]  – entity property typed by an enum / union
 *   callDeps[]  – class -> utility module function calls
 */
'use strict';
const path = require('path');
const fs = require('fs');
const ts = require('typescript');

const repo = path.resolve(process.argv[2] || path.join(__dirname, '../../../..'));
const out = process.argv[3];

const FILES = [
  'src/common/entities/base.entity.ts',
  'src/modules/auth/infrastructure/persistence/user.entity.ts',
  'src/modules/boards/domain/board-role.ts',
  ...fs
    .readdirSync(path.join(repo, 'src/modules/boards/infrastructure/persistence'))
    .filter((f) => f.endsWith('.entity.ts'))
    .sort()
    .map((f) => 'src/modules/boards/infrastructure/persistence/' + f),
];

const PACKAGE_OF = (rel) =>
  rel.startsWith('src/common/') ? 'common' : rel.startsWith('src/modules/auth/') ? 'auth' : 'boards';

// ---- compiler program with the repo's own tsconfig ---------------------------------------
const cfgPath = path.join(repo, 'tsconfig.json');
const cfg = ts.readConfigFile(cfgPath, ts.sys.readFile);
const parsed = ts.parseJsonConfigFileContent(cfg.config, ts.sys, repo);
const program = ts.createProgram(
  FILES.map((f) => path.join(repo, f)),
  { ...parsed.options, noEmit: true, incremental: false },
);
const checker = program.getTypeChecker();
const TF = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseFullyQualifiedType * 0;

const norm = (s) => (s == null ? s : s.replace(/\s+/g, ' ').replace(/;\s*}/g, ' }').trim());
const typeText = (node) => (node ? norm(node.getText()) : null);
const typeStr = (t) => norm(checker.typeToString(t, undefined, TF));

// Evaluate a decorator argument into JSON (literals, object literals, arrow fns as text).
function evalExpr(e) {
  if (!e) return undefined;
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
  if (ts.isNumericLiteral(e)) return Number(e.text);
  if (e.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (e.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (e.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isArrayLiteralExpression(e)) return e.elements.map(evalExpr);
  if (ts.isObjectLiteralExpression(e)) {
    const o = {};
    for (const p of e.properties) {
      if (ts.isPropertyAssignment(p)) o[p.name.getText()] = evalExpr(p.initializer);
    }
    return o;
  }
  if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) {
    // `(board: BoardEntity) => board.memberships` -> remember the accessed property
    const body = e.body;
    const r = { $fn: norm(e.getText()) };
    if (ts.isPropertyAccessExpression(body)) r.$prop = body.name.text;
    if (ts.isIdentifier(body)) r.$ident = body.text;
    return r;
  }
  if (ts.isPropertyAccessExpression(e)) return { $expr: e.getText() };
  if (ts.isIdentifier(e)) return { $ident: e.text };
  return { $expr: norm(e.getText()) };
}

function decoratorsOf(node) {
  const ds = ts.canHaveDecorators(node) ? ts.getDecorators(node) || [] : [];
  return ds.map((d) => {
    const ex = d.expression;
    if (ts.isCallExpression(ex))
      return { name: ex.expression.getText(), args: ex.arguments.map(evalExpr) };
    return { name: ex.getText(), args: [] };
  });
}

function modifiers(node) {
  const flags = ts.getCombinedModifierFlags(node);
  const vis =
    flags & ts.ModifierFlags.Private ? 'private' : flags & ts.ModifierFlags.Protected ? 'protected' : 'public';
  return {
    visibility: vis,
    explicitVisibility: !!(flags & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected | ts.ModifierFlags.Public)),
    static: !!(flags & ts.ModifierFlags.Static),
    readonly: !!(flags & ts.ModifierFlags.Readonly),
    abstract: !!(flags & ts.ModifierFlags.Abstract),
  };
}

function params(sig, decl) {
  return decl.parameters.map((p) => ({
    name: p.name.getText(),
    declaredType: typeText(p.type),
    inferredType: typeStr(checker.getTypeAtLocation(p)),
    optional: !!p.questionToken || !!p.initializer,
  }));
}

const classes = [];
const enums = [];
const unions = [];
const modules = [];

for (const rel of FILES) {
  const sf = program.getSourceFile(path.join(repo, rel));
  if (!sf) throw new Error('not in program: ' + rel);
  const moduleMembers = [];
  sf.forEachChild((node) => {
    if (ts.isClassDeclaration(node) && node.name) {
      const m = modifiers(node);
      const heritage = (node.heritageClauses || []).find((h) => h.token === ts.SyntaxKind.ExtendsKeyword);
      const decorators = decoratorsOf(node);
      const ent = decorators.find((d) => d.name === 'Entity');
      const cls = {
        name: node.name.text,
        file: rel,
        package: PACKAGE_OF(rel),
        abstract: m.abstract,
        exported: !!(ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export),
        extends: heritage ? heritage.types[0].expression.getText() : null,
        decorators,
        entityTable: ent ? ent.args[0] : null,
        members: [],
      };
      for (const mem of node.members) {
        const mm = modifiers(mem);
        const name = mem.name ? mem.name.getText() : 'constructor';
        if (ts.isPropertyDeclaration(mem)) {
          cls.members.push({
            kind: 'property',
            name,
            ...mm,
            optional: !!mem.questionToken,
            declaredType: typeText(mem.type),
            inferredType: typeStr(checker.getTypeAtLocation(mem)),
            decorators: decoratorsOf(mem),
          });
        } else if (ts.isMethodDeclaration(mem)) {
          const sig = checker.getSignatureFromDeclaration(mem);
          cls.members.push({
            kind: 'method',
            name,
            ...mm,
            params: params(sig, mem),
            declaredReturnType: typeText(mem.type),
            inferredReturnType: typeStr(checker.getReturnTypeOfSignature(sig)),
            decorators: decoratorsOf(mem),
          });
        } else if (ts.isGetAccessorDeclaration(mem) || ts.isSetAccessorDeclaration(mem)) {
          const sig = checker.getSignatureFromDeclaration(mem);
          const isGet = ts.isGetAccessorDeclaration(mem);
          cls.members.push({
            kind: isGet ? 'getter' : 'setter',
            name,
            ...mm,
            params: isGet ? [] : params(sig, mem),
            declaredReturnType: typeText(mem.type),
            inferredReturnType: isGet
              ? typeStr(checker.getReturnTypeOfSignature(sig))
              : typeStr(checker.getTypeAtLocation(mem.parameters[0])),
            decorators: decoratorsOf(mem),
          });
        } else if (ts.isConstructorDeclaration(mem)) {
          const sig = checker.getSignatureFromDeclaration(mem);
          cls.members.push({ kind: 'constructor', name: 'constructor', ...mm, params: params(sig, mem) });
        } else {
          cls.members.push({ kind: 'unknown', name, text: norm(mem.getText()) });
        }
      }
      // getters without a setter are read-only
      for (const g of cls.members.filter((x) => x.kind === 'getter'))
        g.hasSetter = cls.members.some((x) => x.kind === 'setter' && x.name === g.name);
      classes.push(cls);
    } else if (ts.isEnumDeclaration(node)) {
      enums.push({
        name: node.name.text,
        file: rel,
        package: PACKAGE_OF(rel),
        const: !!(ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Const),
        members: node.members.map((em) => {
          const v = checker.getConstantValue(em);
          return { name: em.name.getText(), value: v, valueKind: typeof v };
        }),
      });
    } else if (ts.isTypeAliasDeclaration(node)) {
      const t = checker.getTypeAtLocation(node.name);
      const lits =
        t.isUnion() && t.types.every((x) => x.isStringLiteral())
          ? t.types.map((x) => x.value)
          : null;
      // keep source order of literals
      const src = ts.isUnionTypeNode(node.type)
        ? node.type.types.map((x) => (ts.isLiteralTypeNode(x) && ts.isStringLiteral(x.literal) ? x.literal.text : null))
        : null;
      unions.push({
        name: node.name.text,
        file: rel,
        package: PACKAGE_OF(rel),
        declaredType: typeText(node.type),
        literals: src && src.every((x) => x !== null) ? src : lits,
      });
    } else if (ts.isFunctionDeclaration(node) && node.name) {
      const sig = checker.getSignatureFromDeclaration(node);
      moduleMembers.push({
        kind: 'function',
        name: node.name.text,
        exported: !!(ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export),
        params: params(sig, node),
        declaredReturnType: typeText(node.type),
        inferredReturnType: typeStr(checker.getReturnTypeOfSignature(sig)),
      });
    } else if (ts.isVariableStatement(node)) {
      const isConst = !!(node.declarationList.flags & ts.NodeFlags.Const);
      for (const d of node.declarationList.declarations) {
        moduleMembers.push({
          kind: 'variable',
          name: d.name.getText(),
          exported: !!(ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export),
          const: isConst,
          declaredType: typeText(d.type),
          inferredType: typeStr(checker.getTypeAtLocation(d.name)),
          initializer: d.initializer ? norm(d.initializer.getText()) : null,
        });
      }
    }
  });
  if (moduleMembers.length)
    modules.push({ name: path.basename(rel, '.ts'), file: rel, package: PACKAGE_OF(rel), members: moduleMembers });
}

// ---- relationships ------------------------------------------------------------------------
const byName = Object.fromEntries(classes.map((c) => [c.name, c]));
const RELS = ['ManyToOne', 'OneToMany', 'OneToOne', 'ManyToMany'];
const relTarget = (a) => (typeof a === 'string' ? a : a && a.$ident ? a.$ident : a && a.$fn ? a.$fn.replace(/^\(\)\s*=>\s*/, '') : null);
const colDbName = (p) => {
  const c = p.decorators.find((d) => d.name === 'Column' || d.name === 'PrimaryGeneratedColumn');
  if (!c) return null;
  const o = c.args.find((a) => a && typeof a === 'object' && !a.$fn) || {};
  return o.name || p.name;
};
const colOpts = (p) => {
  const c = p.decorators.find((d) => d.name === 'Column');
  return c ? c.args.find((a) => a && typeof a === 'object' && !a.$fn) || {} : null;
};

const relProps = [];
for (const c of classes)
  for (const p of c.members.filter((m) => m.kind === 'property')) {
    const d = p.decorators.find((x) => RELS.includes(x.name));
    if (!d) continue;
    const opts = d.args.find((a, i) => i >= 1 && a && typeof a === 'object' && !a.$fn && !a.$prop) || {};
    const inverse = d.args.find((a, i) => i >= 1 && a && a.$prop);
    const jc = p.decorators.find((x) => x.name === 'JoinColumn');
    const jt = p.decorators.find((x) => x.name === 'JoinTable');
    relProps.push({
      cls: c.name,
      prop: p.name,
      kind: d.name,
      target: relTarget(d.args[0]),
      inverse: inverse ? inverse.$prop : null,
      options: opts,
      joinColumn: jc ? jc.args[0] || {} : null,
      joinTable: jt ? jt.args[0] || {} : null,
    });
  }

const relations = [];
const used = new Set();
const key = (r) => r.cls + '.' + r.prop;
const warnings = [];
for (const r of relProps) {
  if (used.has(key(r))) continue;
  if (r.kind === 'ManyToOne' || (r.kind === 'OneToOne' && r.joinColumn)) {
    const inv = relProps.find((x) => x.cls === r.target && x.prop === r.inverse);
    if (inv) used.add(key(inv));
    else warnings.push(`${r.cls}.${r.prop}: ${r.kind} without inverse side`);
    used.add(key(r));
    // nullability of the FK: an explicit @Column mapped to the same db column wins,
    // otherwise the relation's own `nullable` (TypeORM default: true).
    const fkName = (r.joinColumn && r.joinColumn.name) || r.prop + 'Id';
    const fkProp = byName[r.cls].members.find((m) => m.kind === 'property' && colDbName(m) === fkName);
    const fkNullable = fkProp ? !!colOpts(fkProp).nullable : r.options.nullable !== false;
    const one = fkNullable ? '0..1' : '1';
    const cascade = r.options.onDelete === 'CASCADE';
    relations.push({
      kind: cascade && one === '1' ? 'composition' : 'association',
      decorator: r.kind,
      whole: r.target,
      // end at the target ("one") side: role = property of the owning class
      ends: [
        { cls: r.target, role: r.prop, mult: r.kind === 'OneToOne' ? one : one },
        {
          cls: r.cls,
          role: inv ? inv.prop : null,
          mult: r.kind === 'OneToOne' ? '0..1' : '0..*',
        },
      ],
      onDelete: r.options.onDelete || null,
      fkColumn: fkName,
      fkProperty: fkProp ? fkProp.name : null,
      fkNullable,
      bidirectional: !!inv,
    });
  } else if (r.kind === 'ManyToMany') {
    const inv = relProps.find((x) => x.cls === r.target && x.prop === r.inverse);
    const owner = r.joinTable ? r : inv && inv.joinTable ? inv : r;
    const other = owner === r ? inv : r;
    used.add(key(r));
    if (inv) used.add(key(inv));
    else warnings.push(`${r.cls}.${r.prop}: ManyToMany without inverse side`);
    relations.push({
      kind: 'association',
      decorator: 'ManyToMany',
      ends: [
        { cls: owner.cls, role: other ? other.prop : null, mult: '0..*' },
        { cls: owner.target, role: owner.prop, mult: '0..*' },
      ],
      joinTable: owner.joinTable ? owner.joinTable.name : null,
      joinColumns: owner.joinTable
        ? [owner.joinTable.joinColumn && owner.joinTable.joinColumn.name, owner.joinTable.inverseJoinColumn && owner.joinTable.inverseJoinColumn.name]
        : null,
      onDelete: r.options.onDelete || null,
      bidirectional: !!inv,
    });
  }
}
for (const r of relProps)
  if (!used.has(key(r))) warnings.push(`${r.cls}.${r.prop}: ${r.kind} without owning ManyToOne/JoinTable side`);

// uuid columns that look like references but have no TypeORM relation (no FK in the model)
const ID_TARGET = { userId: 'UserEntity', assigneeId: 'UserEntity', authorId: 'UserEntity', recipientId: 'UserEntity', boardId: 'BoardEntity', cardId: 'CardEntity', columnId: 'BoardColumnEntity' };
const idRefs = [];
for (const c of classes)
  for (const p of c.members.filter((m) => m.kind === 'property')) {
    const o = colOpts(p);
    if (!o || o.type !== 'uuid' || !/Id$/.test(p.name)) continue;
    const covered = relations.some((r) => r.fkProperty === p.name && r.ends[1].cls === c.name);
    if (covered) continue;
    idRefs.push({ cls: c.name, prop: p.name, column: colDbName(p), target: ID_TARGET[p.name] || null, mult: o.nullable ? '0..1' : '1' });
  }

// entity property typed by an enum / string-literal union
const typeNames = new Set([...enums.map((e) => e.name), ...unions.map((u) => u.name)]);
const typeDeps = [];
for (const c of classes)
  for (const p of c.members.filter((m) => m.kind === 'property'))
    for (const tn of typeNames)
      if (new RegExp(`\\b${tn}\\b`).test(p.declaredType || '')) typeDeps.push({ cls: c.name, prop: p.name, type: tn });

// class -> module function calls (e.g. canEdit() -> roleCanEdit)
const callDeps = [];
for (const rel of FILES) {
  const sf = program.getSourceFile(path.join(repo, rel));
  sf.forEachChild((node) => {
    if (!ts.isClassDeclaration(node) || !node.name) return;
    const calls = new Set();
    const visit = (n) => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
        const sym = checker.getSymbolAtLocation(n.expression);
        const target = sym && (sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym);
        const decl = target && target.declarations && target.declarations[0];
        if (decl) {
          const f = path.relative(repo, decl.getSourceFile().fileName);
          const mod = modules.find((m) => m.file === f);
          if (mod) calls.add(mod.name + '#' + n.expression.text);
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(node);
    for (const c of calls) {
      const [module, fn] = c.split('#');
      callDeps.push({ cls: node.name.text, module, fn });
    }
  });
}

const diagnostics = ts
  .getPreEmitDiagnostics(program)
  .filter((d) => d.file && FILES.includes(path.relative(repo, d.file.fileName)))
  .map((d) => ts.flattenDiagnosticMessageText(d.messageText, ' '));

const result = {
  generatedFrom: repo,
  typescript: ts.version,
  compilerOptions: { strictNullChecks: !!parsed.options.strictNullChecks },
  files: FILES,
  classes,
  enums,
  unions,
  modules,
  relations,
  idRefs,
  typeDeps,
  callDeps,
  warnings,
  diagnostics,
};
const json = JSON.stringify(result, null, 2);
if (out) fs.writeFileSync(out, json + '\n');
else process.stdout.write(json + '\n');
