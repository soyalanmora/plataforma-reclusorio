import { Elemento, ValorCatalogo } from '../core/models';
import { OpcionSelect, aOpciones } from './select-buscable.component';

/**
 * Opciones del catálogo `adscripciones` (P15) para los selects: los valores
 * ACTIVOS y, si el elemento ya tiene una adscripción que se desactivó, también
 * esa (marcada), para que editarlo no la borre sin querer.
 */
export function opcionesAdscripcion(
  activas: ValorCatalogo[],
  actual?: Elemento['adscripcion'],
): OpcionSelect[] {
  const opciones = aOpciones(activas);
  if (actual && !activas.some((a) => a.id === actual.idAdscripcion)) {
    opciones.unshift({ valor: actual.idAdscripcion, etiqueta: `${actual.nombre} (inactiva)` });
  }
  return opciones;
}
