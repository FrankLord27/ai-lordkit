# Impeccable: qué binario ejecuta el plugin

Información para decidir si el plugin se queda activado. Sale de leer el lanzador
(`skills/impeccable/scripts/impeccable`) y `hooks/hooks.json` de `pbakaus/impeccable` 4.8.0
(Apache-2.0); revísalo otra vez al subir el SHA del marketplace.

- **Cuándo se ejecuta:** el plugin registra hooks en `SessionStart`, `PostToolUse` (`Edit|Write`) y
  `Stop`. El primero corre **al abrir sesión**: si no hay binario local, ese arranque intenta
  descargarlo sin preguntar (timeout del hook: 5 s).
- **Qué descarga:** el motor `0.1.18` de tu plataforma (`impeccable-linux-x64`, `-linux-arm64`,
  `-darwin-arm64`, `-darwin-x64` o `-windows-x64.exe`).
- **De dónde:** `https://github.com/pbakaus/impeccable/releases/download/engine-v0.1.18/` (la
  variable `IMPECCABLE_DOWNLOAD_BASE` lo cambia).
- **Dónde queda:** `~/.impeccable/bin/0.1.18/` (o `$IMPECCABLE_HOME`).
- **Cómo se comprueba:** SHA-256 contra `engine-checksums.txt`, que viene junto al lanzador y queda
  fijado por el SHA del plugin. Sin hash en la lista, sin herramienta SHA-256 o si no coincide,
  no se ejecuta.
- **Lo que no comprueba:** tras la primera vez guarda `<binario>.verified` y no vuelve a calcular el
  hash; y antes que la caché acepta sin hash `$IMPECCABLE_BIN`, un binario junto al lanzador,
  `~/.impeccable/bin/impeccable` y un `impeccable` del `PATH` (estos dos, tras un saludo).

**Para apagarlo:** `"impeccable@ai-lordkit": false` en `enabledPlugins`; el paso 4 se hace entonces
con `critica.md`.
