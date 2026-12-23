import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import ts from 'typescript';
import { projectRoot } from '../project-env.mjs';

test('el editor encuentra los usos de AuthService en todos los archivos de la API', () => {
  const source = path.join(projectRoot, 'apps', 'api', 'src', 'auth', 'auth.service.ts');
  // Igual que el editor: busca el tsconfig.json más cercano al archivo abierto.
  const configPath = ts.findConfigFile(path.dirname(source), ts.sys.fileExists);
  assert.ok(configPath, 'apps/api necesita un tsconfig.json para el editor.');
  const { config } = ts.readConfigFile(configPath, ts.sys.readFile);
  const { fileNames, options } = ts.parseJsonConfigFileContent(config, ts.sys, path.dirname(configPath));
  const service = ts.createLanguageService({
    getScriptFileNames: () => fileNames,
    getScriptVersion: () => '1',
    getScriptSnapshot: (file) => {
      const text = ts.sys.readFile(file);
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    getCurrentDirectory: () => path.dirname(configPath),
    getCompilationSettings: () => options,
    getDefaultLibFileName: ts.getDefaultLibFilePath,
    fileExists: ts.sys.fileExists,
    readFile: ts.sys.readFile,
    readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories,
  });
  const position = ts.sys.readFile(source).indexOf('class AuthService') + 'class '.length;
  const references = service.getReferencesAtPosition(ts.sys.resolvePath(source).replaceAll('\\', '/'), position);
  const files = new Set(references?.map(({ fileName }) => path.basename(fileName)));
  for (const expected of ['auth.service.ts', 'auth.controller.ts', 'auth.module.ts']) {
    assert.ok(files.has(expected), `Falta ${expected} entre los usos: ${[...files].join(', ')}`);
  }
});
