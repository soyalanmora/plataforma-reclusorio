import type { NavigationError } from '@angular/router';

/** Cómo reporta cada navegador un `import()` dinámico cuyo archivo ya no existe. */
const MODULO_NO_ENCONTRADO =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed/i;

export const CLAVE_RECARGA = 'sicop.recarga-por-version';
const ESPERA_ENTRE_RECARGAS_MS = 60_000;

/** ¿El error dice que falta un pedazo del front (chunk-*.js)? */
export function esModuloNoEncontrado(error: unknown): boolean {
  const mensaje = error instanceof Error ? error.message : String(error ?? '');
  return MODULO_NO_ENCONTRADO.test(mensaje);
}

/**
 * Tras un despliegue, una pestaña abierta desde antes sigue con el `main`
 * viejo y, al navegar, pide pedazos (chunk-*.js) que ya no existen: la
 * navegación falla y la app parece congelada. Aquí se recarga la página en la
 * ruta destino para traer la versión nueva (nginx sirve index.html con
 * no-store). Si el archivo falta de verdad, no entra en ciclo: a lo más una
 * recarga por minuto. Devuelve si recargó.
 */
export function recargarSiHayVersionNueva(
  evento: NavigationError,
  almacen: Pick<Storage, 'getItem' | 'setItem'> = sessionStorage,
  ubicacion: Pick<Location, 'assign'> = location,
  ahora: number = Date.now(),
): boolean {
  if (!esModuloNoEncontrado(evento.error)) return false;
  try {
    const ultima = Number(almacen.getItem(CLAVE_RECARGA) ?? 0);
    if (ahora - ultima < ESPERA_ENTRE_RECARGAS_MS) return false;
    almacen.setItem(CLAVE_RECARGA, String(ahora));
  } catch {
    return false; // sin sessionStorage no hay forma de evitar un ciclo
  }
  ubicacion.assign(evento.url);
  return true;
}
