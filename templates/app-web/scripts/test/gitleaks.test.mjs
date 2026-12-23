import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveGitleaks } from '../gitleaks.mjs';

const missing = () => false;

test('en CI, Gitleaks es obligatorio aunque haya otro en el PATH', () => {
  assert.throws(() => resolveGitleaks({ CI: 'true' }, () => true), /GITLEAKS_BIN/);
  assert.throws(() => resolveGitleaks({ CI: '1' }, missing), /GITLEAKS_BIN/);
});

test('en local, sin Gitleaks sigue y explica cómo instalarlo', () => {
  const { binary, warning } = resolveGitleaks({}, missing);
  assert.equal(binary, undefined);
  assert.match(warning, /no está instalado/);
  assert.match(warning, /brew install gitleaks/);
  assert.match(warning, /winget install Gitleaks.Gitleaks/);
});

test('usa el binario indicado o el del PATH en local', () => {
  assert.deepEqual(resolveGitleaks({ CI: 'true', GITLEAKS_BIN: '/x' }, missing), { binary: '/x' });
  assert.deepEqual(resolveGitleaks({}, () => true), { binary: 'gitleaks' });
});
