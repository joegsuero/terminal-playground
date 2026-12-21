---
tipo: estado
ultima_sincronizacion: 2025-04-27
---

# Estado del Proyecto — Terminal Playground

**Versión semántica:** v0.0.0 — MVP funcional con Linux y Docker

---

## ✅ Última Tarea Completada
Implementación de sistema de comandos Docker (12 comandos) y tutoriales Docker (10 lecciones) — 2025-04-27

---

## 🚧 En Progreso
Nada actualmente. Wiki LLM recién inicializada.

---

## 📋 Próximos Pasos (ordenados por prioridad)

1. **Expandir comandos Linux** — Añadir `awk`, `sed` avanzado, `rsync` básico
2. **Tutorial interactivo mejorado** — Validación de output esperado, no solo comando
3. **Persistencia de filesystem** — Opción de guardar/cargar estado del FS
4. **Temas visuales** — Alternar entre temas de terminal (green phosphor, amber, etc.)
5. **Exportar comandos ejecutados** — Generar script `.sh` con historial
6. **Pruebas unitarias** — Cobertura para comandos críticos (`ls`, `cd`, `grep`)

---

## 🐛 Bugs Abiertos
- [ ] Docker sin salida en streaming: `docker run` en primer plano, `docker logs -f` y `docker stats` imprimen una vez y avisan con una nota. El motor ya lo permite (`CommandStream`, ver logic/command-engine.md); falta que `DockerSession` lo use — Prioridad: Baja — Archivo: [[DockerSession.ts]]
- [x] ~~`ping` y `tail -f` no seguían imprimiendo~~ — resuelto 2026-12-21 con `Command.follow`
- [x] ~~`ping` ignoraba sus opciones y prometía salida continua~~ — issue #5, resuelto 2026-12-21
- [ ] `vim` no implementa modos ni comandos internos — Prioridad: Baja — Archivo: [[vim.ts]]

---

## 💸 Deuda Técnica
- [ ] Comandos de red (`curl`, `wget`) tienen URLs mockeadas hardcodeadas — Prioridad: Media
- [ ] No hay sistema de autenticación para `ssh` (acepta cualquier input) — Prioridad: Baja
- [ ] Colores en `ls` no respetan variable `LS_COLORS` — Prioridad: Baja

---

## ⚡ Discrepancias Detectadas
- Ninguna detectada en esta sincronización inicial.

---

## Estados de Tareas

| Tarea | Estado | Icono |
|:---|:---|:---:|
| Wiki LLM inicializada | ✅ COMPLETADO | ✅ |
| Comandos Linux (50+) | ✅ COMPLETADO | ✅ |
| Comandos Docker (12+) | ✅ COMPLETADO | ✅ |
| Tutoriales Linux (15+) | ✅ COMPLETADO | ✅ |
| Tutoriales Docker (10+) | ✅ COMPLETADO | ✅ |
| Sistema de logros | ✅ COMPLETADO | ✅ |
| Filesystem virtual | ✅ COMPLETADO | ✅ |
| Streak diario | ✅ COMPLETADO | ✅ |
