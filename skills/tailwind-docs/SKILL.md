---
name: tailwind-docs
description: "Tailwind CSS v4: @theme, utilidades, responsive y modo oscuro. Úsala al estilar la web."
---

# Tailwind CSS v4 — Referencia Completa

## Documentación oficial (Context7)

Para la doc oficial y actualizada de Tailwind CSS v4, consulta el MCP **Context7** (`resolve-library-id` → `query-docs`) antes de generar código con APIs que no domines al 100%. Si contradice esta skill en una regla del estándar, gana la skill; si es un detalle de API, gana Context7.

## Tailwind v4 — Diferencias clave vs v3

```css
/* v4: configuración en CSS, no en JS */
@import "tailwindcss";

@theme {
  --color-brand: #6366f1;
  --font-sans: "Inter", sans-serif;
  --spacing-18: 4.5rem;
}
```

## Reglas no negociables

- **Proyectos legados con Sass/BEM** siguen su convención (ver `fullstack/references/legacy-sass-bem.md`)
- **No inline styles** — si no existe la utilidad, extender el theme
- **`cn()` helper** para clases condicionales: `import { cn } from '@/lib/utils'`
- **Responsive mobile-first**: `sm:`, `md:`, `lg:`, `xl:`, `2xl:`
- **Dark mode**: solo si DESIGN.md lo pide; en v4 la variante por clase se declara con `@custom-variant dark (&:where(.dark, .dark *));`
- **Extraer componente** cuando se repitan más de 3 clases en 3+ lugares
