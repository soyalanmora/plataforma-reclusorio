import { setWorkerUrl } from 'mapbox-gl/esm';

interface ReclusorioRuntimeConfig {
  mapboxAccessToken?: string;
}

type ConfiguredWindow = Window & {
  __RECLUSORIO_CONFIG__?: ReclusorioRuntimeConfig;
};

/** Token publico de Mapbox inyectado desde public/mapbox-config.js. */
export function obtenerTokenMapbox(): string {
  if (typeof window === 'undefined') return '';
  return ((window as ConfiguredWindow).__RECLUSORIO_CONFIG__?.mapboxAccessToken ?? '').trim();
}

/** True si el navegador puede dibujar con WebGL 2 (lo que exige Mapbox GL v3). */
function soportaWebGl(): boolean {
  try {
    const lienzo = document.createElement('canvas');
    return Boolean(lienzo.getContext('webgl2'));
  } catch {
    return false;
  }
}

/**
 * Traduce un fallo de Mapbox GL a un mensaje accionable. Sin esto el panel
 * queda en negro y no hay forma de saber si faltó el token, si el navegador
 * no tiene WebGL o si la red bloquea api.mapbox.com.
 */
export function describirFalloMapa(error: unknown): string {
  if (!soportaWebGl()) {
    return 'El navegador no tiene WebGL 2 disponible (aceleración por hardware desactivada o sesión de escritorio remoto): Mapbox no puede dibujar el mapa.';
  }
  const detalle = error instanceof Error ? error.message : String(error ?? '').trim();
  if (/401|unauthorized|access token/i.test(detalle)) {
    return 'Mapbox rechazó el token público (401). Revisa que siga activo y sin restricciones de URL para este dominio.';
  }
  return detalle ? `No se pudo iniciar el mapa: ${detalle}` : 'No se pudo iniciar el mapa.';
}

/**
 * Apunta el worker de Mapbox a los archivos ESM copiados en /mapbox-gl/.
 *
 * La entrada ESM crea el worker con
 * `new Worker(new URL('worker.js', import.meta.url), {type:'module'})`, patrón
 * que esbuild NO resuelve: no emite worker.js y la URL acabaría en 404. Con
 * setWorkerUrl se usa la copia servida como asset (ver angular.json), cuyos
 * imports relativos (./shared.js, ./standard.worker.js...) resuelven al lado.
 *
 * Idempotente: la llaman todos los componentes con mapa antes de crearlo.
 */
export function prepararWorkerMapbox(): void {
  if (workerListo) return;
  setWorkerUrl(new URL('mapbox-gl/worker.js', document.baseURI).toString());
  workerListo = true;
}

let workerListo = false;
