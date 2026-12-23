import { readFileSync } from 'node:fs';
import path from 'node:path';

function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  visit(node);
  for (const [key, value] of Object.entries(node)) {
    if (['parent', 'loc', 'range', 'tokens', 'comments'].includes(key)) continue;
    if (Array.isArray(value)) value.forEach((child) => walk(child, visit));
    else walk(value, visit);
  }
}

function callName(node) {
  if (node?.type === 'Identifier') return node.name;
  if (node?.type !== 'MemberExpression') return null;
  return node.computed
    ? node.property.type === 'Literal' ? String(node.property.value) : null
    : node.property.type === 'Identifier' ? node.property.name : null;
}

function memberPath(node) {
  if (node?.type === 'Identifier') return node.name;
  if (node?.type !== 'MemberExpression') return '';
  const property = node.computed
    ? node.property.type === 'Literal' ? String(node.property.value) : ''
    : node.property.type === 'Identifier' ? node.property.name : '';
  return [memberPath(node.object), property].filter(Boolean).join('.');
}

function decoratorsFor(parameter) {
  return parameter.decorators ?? [];
}

function decoratorTarget(decorator) {
  const expression = decorator.expression;
  return expression.type === 'CallExpression' ? expression.callee : expression;
}

function decoratorMatches(decorator, names, namespaces, target) {
  const callee = decoratorTarget(decorator);
  if (callee.type === 'Identifier') return names.has(callee.name);
  return callee.type === 'MemberExpression'
    && callee.object.type === 'Identifier'
    && namespaces.has(callee.object.name)
    && callName(callee) === target;
}

function importBindings(program, moduleName, importedName) {
  const names = new Set();
  const namespaces = new Set();
  for (const statement of program.body) {
    if (statement.type !== 'ImportDeclaration' || statement.source.value !== moduleName) continue;
    for (const specifier of statement.specifiers) {
      if (specifier.type === 'ImportNamespaceSpecifier') {
        namespaces.add(specifier.local.name);
      } else if (
        specifier.type === 'ImportSpecifier'
        && specifier.imported.name === importedName
      ) {
        names.add(specifier.local.name);
      }
    }
  }
  return { names, namespaces };
}

function importsZodDto(source, dtoName) {
  for (const statement of source.body) {
    if (statement.type !== 'ImportDeclaration' || !statement.source.value.startsWith('.')) continue;
    const dtoSpecifier = statement.specifiers.find((specifier) => (
      specifier.type === 'ImportSpecifier' && specifier.local.name === dtoName
    ));
    if (!dtoSpecifier) continue;

    const importedDto = dtoSpecifier.imported.name;
    const dtoPath = path.resolve(
      path.dirname(source.__filename),
      statement.source.value.replace(/\.js$/, '.ts'),
    );
    let dtoSource;
    try {
      dtoSource = readFileSync(dtoPath, 'utf8');
    } catch {
      return false;
    }

    const dtoClass = new RegExp(
      `export\\s+class\\s+${importedDto.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+extends\\s+createZodDto\\s*\\(`,
    );
    return /import\s*\{[^}]*\bcreateZodDto\b[^}]*}\s*from\s*['"]nestjs-zod['"]/.test(dtoSource)
      && dtoClass.test(dtoSource);
  }
  return false;
}

function hasZodDto(parameter, program, filename) {
  const type = parameter.typeAnnotation?.typeAnnotation;
  if (type?.type !== 'TSTypeReference' || type.typeName.type !== 'Identifier') return false;
  const dtoName = type.typeName.name;
  const localDto = program.body.some((statement) => {
    const declaration = statement.type === 'ExportNamedDeclaration'
      ? statement.declaration
      : statement;
    return declaration?.type === 'ClassDeclaration'
      && declaration.id?.name === dtoName
      && declaration.superClass?.type === 'CallExpression'
      && callName(declaration.superClass.callee) === 'createZodDto';
  });
  if (localDto) return true;

  const source = { ...program, __filename: filename };
  return importsZodDto(source, dtoName);
}

function objectDataProperty(argument, name = 'data') {
  if (argument?.type !== 'ObjectExpression') return null;
  return argument.properties.find((property) => (
    property.type === 'Property'
    && !property.computed
    && callName(property.key) === name
  ))?.value ?? null;
}

function setupPrismaAliases(program) {
  const prismaClients = new Set(['prisma']);
  const models = new Set();
  let changed = true;
  while (changed) {
    changed = false;
    walk(program, (node) => {
      if (node.type === 'CallExpression' && callName(node.callee) === '$transaction') {
        const receiver = node.callee.object;
        const receiverRoot = memberPath(receiver).split('.')[0];
        if (prismaClients.has(receiverRoot)) {
          for (const argument of node.arguments) {
            if (
              ['ArrowFunctionExpression', 'FunctionExpression'].includes(argument.type)
              && argument.params[0]?.type === 'Identifier'
              && !prismaClients.has(argument.params[0].name)
            ) {
              prismaClients.add(argument.params[0].name);
              changed = true;
            }
          }
        }
      }
      if (node.type !== 'VariableDeclarator' || node.id.type !== 'Identifier') return;
      const name = node.id.name;
      const init = node.init;
      if (init?.type === 'Identifier' && prismaClients.has(init.name) && !prismaClients.has(name)) {
        prismaClients.add(name);
        changed = true;
      }
      if (init?.type === 'Identifier' && models.has(init.name) && !models.has(name)) {
        models.add(name);
        changed = true;
      }
      if (init?.type === 'MemberExpression') {
        const receiverPath = memberPath(init.object);
        const root = receiverPath.split('.')[0];
        if (
          prismaClients.has(root)
          && callName(init) !== '$transaction'
          && !models.has(name)
        ) {
          models.add(name);
          changed = true;
        }
      }
    });
  }
  return { prismaClients, models };
}

function containsUnsafeData(node, aliases, requestNames, seen = new Set()) {
  if (!node || typeof node !== 'object') return false;
  if (node.type === 'Identifier') return false;
  if (node.type === 'MemberExpression') {
    const pathName = memberPath(node);
    if ([...requestNames].some((name) => pathName === `${name}.body` || pathName.startsWith(`${name}.body.`))) {
      return true;
    }
  }
  if (node.type === 'CallExpression' && callName(node.callee) === 'assign'
    && memberPath(node.callee.object) === 'Object') {
    return node.arguments.slice(1).some((argument) => containsUnsafeData(argument, aliases, requestNames, seen)
      || argument.type !== 'ObjectExpression');
  }
  if (node.type === 'SpreadElement') {
    const argument = node.argument;
    if (
      argument.type === 'ConditionalExpression'
      && argument.consequent.type === 'ObjectExpression'
      && argument.alternate.type === 'ObjectExpression'
    ) {
      return containsUnsafeData(argument.consequent, aliases, requestNames, seen)
        || containsUnsafeData(argument.alternate, aliases, requestNames, seen);
    }
    if (argument.type === 'ObjectExpression') {
      return containsUnsafeData(argument, aliases, requestNames, seen);
    }
    if (argument.type === 'Identifier') {
      if (seen.has(argument.name)) return true;
      const declaration = aliases.get(argument.name);
      if (!declaration || !['ObjectExpression', 'ArrayExpression'].includes(declaration.type)) {
        return true;
      }
      return containsUnsafeData(declaration, aliases, requestNames, new Set([...seen, argument.name]));
    }
    return containsUnsafeData(argument, aliases, requestNames, seen);
  }
  if (node.type === 'ObjectExpression') {
    return node.properties.some((property) => (
      property.type === 'SpreadElement'
        ? containsUnsafeData(property, aliases, requestNames, seen)
        : containsUnsafeData(property.value, aliases, requestNames, seen)
    ));
  }
  if (node.type === 'ArrayExpression') {
    return node.elements.some((element) => containsUnsafeData(element, aliases, requestNames, seen));
  }
  if (node.type === 'Property') {
    return containsUnsafeData(node.value, aliases, requestNames, seen);
  }
  if (node.type === 'ConditionalExpression') {
    return containsUnsafeData(node.consequent, aliases, requestNames, seen)
      || containsUnsafeData(node.alternate, aliases, requestNames, seen);
  }
  return false;
}

export const securityRules = {
  'body-requires-zod-dto': {
    meta: {
      type: 'problem',
      docs: { description: 'Exige un DTO de nestjs-zod para cada @Body() de NestJS.' },
      messages: {
        requiresDto: '@Body() debe usar un DTO validado con createZodDto de nestjs-zod.',
      },
      schema: [],
    },
    create(context) {
      const program = context.sourceCode.ast;
      const bodies = importBindings(program, '@nestjs/common', 'Body');
      return {
        MethodDefinition(node) {
          for (const parameter of node.value.params) {
            if (
              decoratorsFor(parameter).some((decorator) => decoratorMatches(
                decorator,
                bodies.names,
                bodies.namespaces,
                'Body',
              ))
              && !hasZodDto(parameter, program, context.filename)
            ) {
              context.report({ node: parameter, messageId: 'requiresDto' });
            }
          }
        },
      };
    },
  },
  'no-prisma-data-spread': {
    meta: {
      type: 'problem',
      docs: { description: 'Impide propagar cuerpos no validados o spreads a escrituras Prisma.' },
      messages: {
        noSpread: 'No propagues datos del cliente en Prisma; construye cada campo permitido explícitamente.',
      },
      schema: [],
    },
    create(context) {
      const program = context.sourceCode.ast;
      const { prismaClients, models } = setupPrismaAliases(program);
      const aliases = new Map();
      const requestNames = new Set();
      walk(program, (node) => {
        if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && node.init) {
          aliases.set(node.id.name, node.init);
        }
        if (node.type === 'MethodDefinition') {
          for (const parameter of node.value.params) {
            if (
              parameter.type === 'Identifier'
              && decoratorsFor(parameter).some((decorator) => decoratorMatches(
                decorator,
                importBindings(program, '@nestjs/common', 'Req').names,
                importBindings(program, '@nestjs/common', 'Req').namespaces,
                'Req',
              ))
            ) {
              requestNames.add(parameter.name);
            }
          }
        }
      });

      function isPrismaModel(node) {
        if (node.type === 'Identifier') return models.has(node.name);
        if (node.type !== 'MemberExpression') return false;
        const root = memberPath(node.object).split('.')[0];
        return prismaClients.has(root);
      }

      function isUnsafeData(data) {
        if (!data) return true;
        if (data.type === 'Identifier') {
          const declaration = aliases.get(data.name);
          return !declaration
            || (declaration.type !== 'ObjectExpression' && declaration.type !== 'ArrayExpression')
            || containsUnsafeData(declaration, aliases, requestNames, new Set([data.name]));
        }
        if (!['ObjectExpression', 'ArrayExpression'].includes(data.type)) return true;
        return containsUnsafeData(data, aliases, requestNames);
      }

      return {
        CallExpression(node) {
          if (node.callee.type !== 'MemberExpression' || !isPrismaModel(node.callee.object)) return;
          const method = callName(node.callee);
          if (!['create', 'update', 'upsert', 'updateMany', 'createMany', 'createManyAndReturn'].includes(method)) {
            return;
          }
          const argument = node.arguments[0];
          const data = method === 'upsert'
            ? [objectDataProperty(argument, 'create'), objectDataProperty(argument, 'update')]
            : [objectDataProperty(argument)];
          if (data.some(isUnsafeData)) {
            context.report({ node: argument ?? node, messageId: 'noSpread' });
          }
        },
      };
    },
  },
};
