# Iconos en Dory

Todos los iconos de `@phosphor-icons/react` en `web/src/` deben renderizarse a través del componente `<Icon>` definido en `web/src/components/icon.tsx`.

## Uso

```tsx
import { Plus, Star } from "@phosphor-icons/react";
import { Icon } from "../components/icon";

<Icon icon={Plus} className="size-4" />
<Icon icon={Plus} size="sm" />
<Icon icon={Star} weight={starred ? "fill" : "regular"} className="size-4" />
```

### Prioridad de estilo (`weight`)

1. **Prop explícita `weight`**: manda siempre (pensada para estados como `weight="fill"` en favoritos, fijados, `Stop` o badges).
2. **Catálogo de excepciones (`REGULAR_ICONS`)**: iconos de trazo abierto y controles de barra/navegación que se muestran en `"regular"` para evitar fondos en formas sin superficie interior.
3. **Valor por defecto**: `"duotone"`.

### Tamaños

- Tokens opcionales: `xs` (12px), `sm` (14px), `md` (16px), `lg` (20px), `xl` (24px).
- Si no se indica `size`, usa `"1em"` (compatible con clases Tailwind como `size-4`).
- El color hereda `currentColor` y `aria-hidden="true"` se aplica automáticamente salvo que el icono reciba `aria-label` o `alt`.

### Cómo añadir una excepción

Añade el nombre corto del icono de Phosphor (sin sufijo `Icon`) al conjunto `REGULAR_ICONS` en `web/src/components/icon.tsx`. Al resolverse por `displayName`, la excepción aplica tanto a imports estáticos como a iconos dinámicos (`ProjectIcon`, `EnvIcon`).

## Comprobación con ESLint

```bash
npm --prefix web run lint:icons
```

La regla `dory/no-direct-phosphor-icon` (`web/eslint.config.mjs`) impide:
- Renderizar directamente iconos importados de `@phosphor-icons/react` (incluyendo alias y namespaces `* as ...`).
- Renderizar variables locales derivadas de iconos de Phosphor o de `usePhosphor(...)`.
- Usar `React.createElement` con un icono de Phosphor.
- Importar `IconContext` de `@phosphor-icons/react`.
- Saltarse la regla con comentarios `eslint-disable` (`noInlineConfig: true`).

### Límites reales de la comprobación

ESLint analiza cada archivo de forma estática sin inferencia inter-archivo: si un componente recibe un icono por prop desde otro archivo y lo renderiza directamente como `<PropIcon />` en lugar de `<Icon icon={PropIcon} />`, la regla no puede saber en ese archivo que `PropIcon` procede de `@phosphor-icons/react`. En esos casos debe pasarse siempre a `<Icon icon={...} />`.
