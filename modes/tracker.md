# Modo: tracker — Tracker de Aplicaciones

Lee y muestra `data/applications.md`.

**Formato del tracker:**
```markdown
| # | Date | Company | Role | Score | Status | PDF | Deadline | Report | Notes |
```

Estados posibles (fuente: `templates/states.yml`): `Evaluated` → `Applied` → `Responded` → `Interview` → `Offer` / `Rejected` / `Discarded` / `SKIP`

- `Applied` = el candidato envió su candidatura
- `Responded` = la empresa respondió
- El contacto proactivo con alguien de la empresa (outbound) no es un estado: se registra en `data/outreach.md` (`/career-ops contacto`)

Si el usuario pide actualizar un estado, no editar la fila a mano: `node scripts/set-status.mjs <num> <Status> --date YYYY-MM-DD` (`--stage "…"` si se sabe en qué fase; la fecha es cuándo ocurrió). Para corregir solo la fecha o la fase de un estado que ya está bien: `node scripts/set-status.mjs amend <num> <Status> --date YYYY-MM-DD --stage "…"`. Las notas de una fila existente sí se pueden editar.

Mostrar también estadísticas:
- Total de aplicaciones
- Por estado
- Match y Ease promedio (celdas Score `M8.3 E5.6`; las celdas legacy `X.X/10` se muestran tal cual y no entran en el promedio)
- % con PDF generado
- % con report generado
