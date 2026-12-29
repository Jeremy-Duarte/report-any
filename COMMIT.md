# Convenciones de Commits, Ramas y Pull Requests

Este documento establece las reglas obligatorias de mensajes de commit, ramas y Pull Requests para `report-any`, adaptadas de `project-pos`.

## 1. Formato obligatorio del mensaje de commit

```text
<tipo>(<modulo>): <descripcion corta en imperativo, max 72 caracteres>

- que cambio y por que
- decisiones tecnicas relevantes
- evidencia o pruebas ejecutadas

Refs: #<issue> | Spec: <FR/NFR/ADR>
```

### Reglas del encabezado

- Formato exacto: `<tipo>(<modulo>): <descripcion corta en imperativo, max 72 caracteres>`.
- Idioma: **español**.
- En **minúsculas**, salvo siglas técnicas permitidas (`HMAC`, `SHA`, `SHA256`, `MCP`, `CLI`, `CDP`, `JSON`, `PII`, `SARIF`, `CI`, `UI`, `TS`, `LTS`, `RFC`, `DOM`, `API`, `SDK`, `URL`, `URI`, `UUID`, `HTTP`, `HTTPS`, `ISO`, `UTC`, `ESM`, `UTF`, `AI`, `IA`, `PR`, `PRs`, `POS`, `OS`, `RAM`, `PAN`, `CSS`, `HTML`, `JSX`, `TSX`, `ID`, `IDs`, `CSPRNG`, `WCAG`, `ARIA`, `IPC`, `NDJSON`, `FR`, `NFR`, `ADR`), etiquetas de hito (`M1`–`M99`) y nombres de archivo canónicos en mayúsculas (`AGENTS.md`, `COMMIT.md`, `README.md`, `CHANGELOG.md`, `LICENSE`).
- Longitud máxima: **72 caracteres** totales (incluyendo `<tipo>(<modulo>): `).
- **Sin punto final**.
- En modo imperativo y sin espacios al inicio o final de la descripción.

### Separación y cuerpo obligatorios

- **Línea en blanco obligatoria** entre el encabezado y el cuerpo (la línea 2 debe estar vacía).
- **Cuerpo obligatorio listado con viñetas (`- ...`)** explicando:
  - qué cambió,
  - decisiones técnicas relevantes,
  - pruebas o evidencia ejecutada.
- **Prohibidos commits de una sola línea** (salvo merges generados automáticamente por la plataforma).

### Pie de trazabilidad y atribución

- Pie opcional recomendado: `Refs: #<issue> | Spec: <FR/NFR/ADR>`.
- **Sin `Co-authored-by`**: queda prohibido incluir líneas `Co-authored-by:` en los mensajes de commit.

## 2. Tipos permitidos (lista cerrada)

- `feat`: nueva funcionalidad o contrato público.
- `fix`: corrección de error.
- `perf`: mejora de rendimiento.
- `docs`: documentación (`README.md`, `AGENTS.md`, `llms.txt`, `COMMIT.md`, `docs/`).
- `refactor`: reestructuración sin cambio de comportamiento.
- `test`: adición o ajuste de pruebas.
- `chore`: mantenimiento de repositorio o configuración.
- `build`: cambios en compilación o empaquetado.
- `ci`: cambios en workflows de integración continua.

## 3. Módulos permitidos en `report-any` (lista cerrada)

- `schema`: contrato JSON Schema y fixtures.
- `core`: `@report-any/core`.
- `frame`: `@report-any/frame`.
- `cli`: `@report-any/cli`.
- `mcp`: servidor MCP stdio read-only.
- `privacy`: invariantes Key-Only, scrubber, seudonimización y salt.
- `replay`: exportación de tests y auto-replay.
- `audit`: auditoría de privacidad y cobertura UI.
- `docs`: documentación para humanos y agentes IA.
- `skills`: skills o playbooks de agentes.
- `ci`: pipelines de GitHub Actions y validadores de CI.
- `repo`: configuración raíz del monorepo, `pnpm` y hooks.

## 4. Estrategia de ramas y Pull Requests (Regla #8)

- **Nunca desarrollar directo en `main`** (salvo inicialización y documentación fundacional de Fase 0).
- Crear una rama por tarea desde `main` con el patrón: `<tipo>/<issue>-<task>-<slug-corto>` (ejemplo: `feat/1-m1-fundacion-schema-core`).
- Realizar **commits atómicos** y enfocados.
- Título del Pull Request igual al formato de encabezado de commit (`<tipo>(<modulo>): <descripcion>`).
- Cuerpo del Pull Request estrictamente en **texto plano (sin Markdown)**: sin `#`, sin `**`, sin backticks, sin tablas Markdown; incluir las pruebas ejecutadas con sus resultados reales y la referencia `Closes #<issue>`.
- **Merge exclusivamente con `--merge --delete-branch`**, únicamente cuando todos los checks estén en verde, existan **0 hallazgos CRITICAL/HIGH** y exista aprobación explícita del dueño.

## 5. Activación de hooks locales

Ejecuta en tu clon o worktree antes de commitear:

```sh
sh scripts/setup-git-hooks.sh
```

Este script configura `commit.template .gitmessage` y habilita `.githooks/commit-msg` vía `git config core.hooksPath .githooks`, validando localmente cada commit contra `scripts/validate-commit-msg.mjs`.

## 6. Ejemplo válido

```text
feat(privacy): agregar seudonimizacion deterministica con salt local

- implementa derivacion HMAC-SHA256 con prefijos usr_, tnt_, ent_ y dev_
- incorpora SaltStorageAdapter con rotacion por defecto cada 90 dias
- agrega regla local_salt_leak en DefaultScrubberPlugin como segunda barrera
- evidencia: pnpm run verify en verde (tests anti-fuga y RFC 4231)

Refs: #12 | Spec: FR-PRIV-02
```
