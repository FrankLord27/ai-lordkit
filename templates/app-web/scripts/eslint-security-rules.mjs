import { readFileSync } from 'node:fs';
import path from 'node:path';

function decoratorName(decorator) {
  const expression = decorator.expression;
  const callee = expression.type === 'CallExpression' ? expression.callee : expression;
  return callee.type === 'Identifier' ? callee.name : null;
}

function isZodDto(parameter, context) {
  const type = parameter.typeAnnotation?.typeAnnotation;
  if (
    type?.type !== 'TSTypeReference'
    || type.typeName.type !== 'Identifier'
    || !type.typeName.name.endsWith('Dto')
  ) {
    return false;
  }

  const dtoName = type.typeName.name;
  const source = context.sourceCode.ast.body.find((statement) => (
    statement.type === 'ImportDeclaration'
    && statement.specifiers.some((specifier) => specifier.local.name === dtoName)
  ));
  if (!source || typeof source.source.value !== 'string' || !source.source.value.startsWith('.')) {
    return false;
  }

  const dtoPath = path.resolve(
    path.dirname(context.filename),
    source.source.value.replace(/\.js$/, '.ts'),
  );
  let dtoSource;
  try {
    dtoSource = readFileSync(dtoPath, 'utf8');
  } catch {
    return false;
  }
  const escapedName = dtoName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return /import\s*\{[^}]*\bcreateZodDto\b[^}]*}\s*from\s*['"]nestjs-zod['"]/.test(dtoSource)
    && new RegExp(`export\\s+class\\s+${escapedName}\\s+extends\\s+createZodDto\\s*\\(`)
      .test(dtoSource);
}

function containsSpread(node) {
  if (!node || typeof node !== 'object') return false;
  if (node.type === 'SpreadElement') return true;
  return Object.entries(node).some(([key, value]) => {
    if (['parent', 'loc', 'range', 'tokens', 'comments'].includes(key)) return false;
    return Array.isArray(value)
      ? value.some(containsSpread)
      : containsSpread(value);
  });
}

function memberPath(node) {
  if (node.type === 'Identifier') return node.name;
  if (node.type !== 'MemberExpression') return '';
  const property = node.computed
    ? node.property.type === 'Literal' ? String(node.property.value) : ''
    : node.property.type === 'Identifier' ? node.property.name : '';
  return [memberPath(node.object), property].filter(Boolean).join('.');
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
      const bodyNames = new Set(['Body']);
      for (const statement of context.sourceCode.ast.body) {
        if (statement.type !== 'ImportDeclaration' || statement.source.value !== '@nestjs/common') continue;
        for (const specifier of statement.specifiers) {
          if (specifier.type === 'ImportSpecifier' && specifier.imported.name === 'Body') {
            bodyNames.add(specifier.local.name);
          }
        }
      }

      return {
        MethodDefinition(node) {
          for (const parameter of node.value.params) {
            const decorators = parameter.decorators ?? [];
            if (
              decorators.some((decorator) => bodyNames.has(decoratorName(decorator)))
              && !isZodDto(parameter, context)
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
      docs: { description: 'Impide propagar objetos del cliente en create/update de Prisma.' },
      messages: {
        noSpread: 'No propagues datos del cliente en Prisma; construye cada campo permitido explícitamente.',
      },
      schema: [],
    },
    create(context) {
      return {
        CallExpression(node) {
          const path = memberPath(node.callee);
          if (!/(^|\.)prisma\./.test(path) || !/\.(create|update)$/.test(path)) return;
          const [dataArgument] = node.arguments;
          if (dataArgument?.type !== 'ObjectExpression') {
            context.report({ node: dataArgument ?? node, messageId: 'noSpread' });
            return;
          }

          const dataProperty = dataArgument.properties.find((property) => (
            property.type === 'Property'
            && !property.computed
            && property.key.type === 'Identifier'
            && property.key.name === 'data'
          ));
          if (dataProperty?.type !== 'Property') {
            context.report({ node: dataArgument, messageId: 'noSpread' });
            return;
          }
          if (dataProperty.value.type !== 'ObjectExpression' || containsSpread(dataProperty.value)) {
            context.report({ node: dataProperty.value, messageId: 'noSpread' });
          }
        },
      };
    },
  },
};
