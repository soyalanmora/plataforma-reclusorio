import { registerLocaleData } from '@angular/common';
import localeEsMx from '@angular/common/locales/es-MX';
import {
  ApplicationConfig,
  inject,
  LOCALE_ID,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
  provideZonelessChangeDetection,
} from '@angular/core';
import { provideHttpClient, withFetch, withInterceptors } from '@angular/common/http';
import {
  PreloadAllModules,
  provideRouter,
  withComponentInputBinding,
  withNavigationErrorHandler,
  withPreloading,
} from '@angular/router';
import { appRoutes } from './app.routes';
import { authInterceptor } from './core/auth.interceptor';
import { cargarUbicaciones } from './core/ubicaciones';
import { recargarSiHayVersionNueva } from './core/version-nueva';
import { ToastService } from './core/toast.service';
import { ConexionService } from './core/sin-conexion/conexion.service';

registerLocaleData(localeEsMx);

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideZonelessChangeDetection(),
    provideRouter(
      appRoutes,
      withComponentInputBinding(),
      // Pestaña abierta desde antes de un despliegue: trae la versión nueva.
      // Sin conexión no recarga: avisa y se queda en la pantalla actual.
      withNavigationErrorHandler((error) => {
        const toast = inject(ToastService);
        const conexion = inject(ConexionService);
        void recargarSiHayVersionNueva(
          error,
          sessionStorage,
          location,
          Date.now(),
          undefined,
          () => {
            conexion.marcarSinConexion();
            toast.error(
              'Sin conexión: esa pantalla aún no se había descargado. Ábrela cuando vuelva el internet; lo capturado no se pierde.',
            );
          },
        );
      }),
      // Todas las pantallas se descargan en segundo plano tras entrar: si
      // después se va el internet, se pueden abrir igual (P17).
      withPreloading(PreloadAllModules),
    ),
    provideHttpClient(withFetch(), withInterceptors([authInterceptor])),
    { provide: LOCALE_ID, useValue: 'es-MX' },
    // El catálogo de país/estado/municipio se lee una sola vez, antes de que
    // se renderice cualquier formulario que lo consulte de forma síncrona.
    provideAppInitializer(() => cargarUbicaciones()),
  ],
};
