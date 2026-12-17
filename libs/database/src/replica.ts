import type { DataSource, EntityManager } from 'typeorm';

/**
 * Corre `trabajo` en la RÉPLICA de lectura. Es la ÚNICA forma de llegar a
 * ella: `DatabaseModule` manda todo lo demás (altas, cambios, listados,
 * detalles, búsquedas) al primario con `defaultMode: 'master'`.
 *
 * Úsala solo para reportes y consultas pesadas (agregados sobre tablas
 * completas, exportaciones), para no cargar al primario. La réplica va unos
 * milisegundos detrás: nunca la uses para leer lo que la misma petición acaba
 * de escribir ni dentro de una transacción.
 *
 * Todas las consultas de `trabajo` comparten una sola conexión de la réplica.
 */
export async function consultarEnReplica<T>(
  dataSource: DataSource,
  trabajo: (db: EntityManager) => Promise<T>,
): Promise<T> {
  const runner = dataSource.createQueryRunner('slave');
  try {
    return await trabajo(runner.manager);
  } finally {
    await runner.release();
  }
}
