import { spawnSync } from 'node:child_process';

function isInstalled(command) {
  return spawnSync(command, ['version'], { stdio: 'ignore' }).status === 0;
}

export function resolveGitleaks(env, installed = isInstalled) {
  if (env.GITLEAKS_BIN) return { binary: env.GITLEAKS_BIN };
  if (env.CI && env.CI !== 'false') {
    throw new Error('GITLEAKS_BIN debe apuntar al binario verificado de Gitleaks.');
  }
  if (installed('gitleaks')) return { binary: 'gitleaks' };
  return {
    warning: [
      'AVISO: Gitleaks no está instalado; no se revisó el historial de Git en busca de secretos.',
      'La CI sí lo exige. Para revisarlo aquí, instala Gitleaks 8.30.1:',
      '  Mac:     brew install gitleaks',
      '  Windows: winget install Gitleaks.Gitleaks',
      '  Linux:   https://github.com/gitleaks/gitleaks/releases/tag/v8.30.1',
      'Si no queda en el PATH, define GITLEAKS_BIN con la ruta del binario.',
    ].join('\n'),
  };
}
