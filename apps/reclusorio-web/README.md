# SICOP · frontend (reclusorio-web)

This project was generated using [Angular CLI](https://github.com/angular/angular-cli) version 22.1.3.

## Marca SICOP

Logos oficiales en `public/branding/` (SVG con el lienzo recortado al contenido):

| Archivo | Uso |
|---|---|
| `sicop-horizontal-blanco.svg` | Fondos oscuros: sidebar, login en móvil, cambio de contraseña |
| `sicop-vertical-blanco.svg` | Fondos oscuros: panel de identidad del login |
| `sicop-horizontal-color.svg` / `sicop-vertical-color.svg` | Fondos claros (documentos, impresos) |

Colores de marca: marino `#193874` y turquesa `#06D6CF`. La interfaz es oscura, así que en
pantalla va siempre la versión blanca. `favicon.svg` y `favicon.ico` usan el isotipo blanco sobre
marino; si se reemplazan, cambia el `?v=` de su `<link>` en `src/index.html` (nginx los guarda
en caché 30 días como inmutables).

## Development server

### Mapbox local

El mapa lee su token publico desde `public/mapbox-config.js`, archivo que no se versiona. Puede
generarlo desde un `.env.local` o desde otro archivo que contenga `MAPBOX_ACCESS_TOKEN` o
`mapboxAccessToken`:

```bash
pnpm mapbox:configure /ruta/al/archivo-con-token
```

Use un token publico (`pk.*`) restringido a los dominios autorizados desde la consola de Mapbox.

To start a local development server, run:

```bash
ng serve
```

Once the server is running, open your browser and navigate to `http://localhost:4200/`. The application will automatically reload whenever you modify any of the source files.

## Code scaffolding

Angular CLI includes powerful code scaffolding tools. To generate a new component, run:

```bash
ng generate component component-name
```

For a complete list of available schematics (such as `components`, `directives`, or `pipes`), run:

```bash
ng generate --help
```

## Building

To build the project run:

```bash
ng build
```

This will compile your project and store the build artifacts in the `dist/` directory. By default, the production build optimizes your application for performance and speed.

## Running unit tests

To execute unit tests with the [Vitest](https://vitest.dev/) test runner, use the following command:

```bash
ng test
```

## Running end-to-end tests

For end-to-end (e2e) testing, run:

```bash
ng e2e
```

Angular CLI does not come with an end-to-end testing framework by default. You can choose one that suits your needs.

## Additional Resources

For more information on using the Angular CLI, including detailed command references, visit the [Angular CLI Overview and Command Reference](https://angular.dev/tools/cli) page.
