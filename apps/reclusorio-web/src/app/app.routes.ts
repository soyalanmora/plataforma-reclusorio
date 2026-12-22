import { Route } from '@angular/router';
import { authGuard, cambioPasswordGuard, permisoGuard } from './core/guards';

/**
 * RF-UI: /login público; el resto vive en el layout privado protegido por
 * authGuard, y cada módulo declara su permiso (RF-SEG-001/002).
 */
export const appRoutes: Route[] = [
  {
    path: 'login',
    loadComponent: () => import('./pages/login.component').then((m) => m.LoginComponent),
  },
  {
    // Fuera del layout privado: con contraseña temporal no hay menú ni módulos.
    path: 'cambiar-password',
    canActivate: [cambioPasswordGuard],
    loadComponent: () =>
      import('./pages/cambiar-password.component').then((m) => m.CambiarPasswordComponent),
  },
  {
    path: '',
    canActivate: [authGuard],
    loadComponent: () => import('./layout/shell.component').then((m) => m.ShellComponent),
    children: [
      {
        path: '',
        pathMatch: 'full',
        loadComponent: () =>
          import('./pages/dashboard.component').then((m) => m.DashboardComponent),
      },
      {
        path: 'personas',
        canActivate: [permisoGuard],
        data: { permiso: 'personas:consultar' },
        loadComponent: () =>
          import('./pages/personas/personas-list.component').then((m) => m.PersonasListComponent),
      },
      {
        path: 'personas/nueva',
        canActivate: [permisoGuard],
        data: { permiso: 'personas:crear' },
        loadComponent: () =>
          import('./pages/personas/persona-nueva.component').then((m) => m.PersonaNuevaComponent),
      },
      {
        path: 'personas/:idPersona',
        canActivate: [permisoGuard],
        data: { permiso: 'personas:consultar' },
        loadComponent: () =>
          import('./pages/personas/persona-detail.component').then((m) => m.PersonaDetailComponent),
      },
      {
        path: 'elementos',
        canActivate: [permisoGuard],
        data: { permiso: 'elementos:consultar' },
        loadComponent: () =>
          import('./pages/elementos/elementos.component').then((m) => m.ElementosComponent),
      },
      {
        // Administración de usuarios de acceso (auth-service vía gateway).
        path: 'usuarios',
        canActivate: [permisoGuard],
        data: { permiso: 'users:read' },
        loadComponent: () =>
          import('./pages/usuarios/usuarios.component').then((m) => m.UsuariosComponent),
      },
      {
        path: 'incidencias',
        canActivate: [permisoGuard],
        data: { permiso: 'incidencias:consultar' },
        loadComponent: () =>
          import('./pages/incidencias/incidencias-list.component').then(
            (m) => m.IncidenciasListComponent,
          ),
      },
      {
        path: 'incidencias/nueva',
        canActivate: [permisoGuard],
        data: { permiso: 'incidencias:crear' },
        loadComponent: () =>
          import('./pages/incidencias/incidencia-nueva.component').then(
            (m) => m.IncidenciaNuevaComponent,
          ),
      },
      {
        path: 'incidencias/:idIncidencia',
        canActivate: [permisoGuard],
        data: { permiso: 'incidencias:consultar' },
        loadComponent: () =>
          import('./pages/incidencias/incidencia-detail.component').then(
            (m) => m.IncidenciaDetailComponent,
          ),
      },
      {
        // Entrada directa: cae al primer catálogo administrable.
        path: 'catalogos',
        pathMatch: 'full',
        redirectTo: 'catalogos/administrables/delitos',
      },
      {
        // tipo = 'administrables' | 'fijos'; el sidebar despliega el árbol.
        path: 'catalogos/:tipo/:slug',
        canActivate: [permisoGuard],
        data: { permiso: 'catalogos:administrar' },
        loadComponent: () =>
          import('./pages/catalogos/catalogos.component').then((m) => m.CatalogosComponent),
      },
      {
        // P16: recordatorio de audiencias, ajuste global del administrador.
        path: 'alertas',
        canActivate: [permisoGuard],
        data: { permiso: 'catalogos:administrar' },
        loadComponent: () =>
          import('./pages/alertas-audiencia.component').then((m) => m.AlertasAudienciaComponent),
      },
      {
        path: 'reportes',
        canActivate: [permisoGuard],
        data: { permiso: 'personas:consultar' },
        loadComponent: () =>
          import('./pages/reportes/reportes.component').then((m) => m.ReportesComponent),
      },
      {
        path: 'penitenciarios',
        loadComponent: () =>
          import('./pages/penitenciarios/penitenciarios.component').then(
            (m) => m.PenitenciariosComponent,
          ),
      },
      {
        path: 'notificaciones',
        loadComponent: () =>
          import('./pages/notificaciones.component').then((m) => m.NotificacionesComponent),
      },
      {
        path: 'cuenta',
        loadComponent: () => import('./pages/cuenta.component').then((m) => m.CuentaComponent),
      },
    ],
  },
  { path: '**', redirectTo: '' },
];
