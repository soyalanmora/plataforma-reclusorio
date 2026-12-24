/**
 * IndexedDB mínimo para lo que se guarda en el equipo cuando falla el
 * internet (P17): borradores de formularios y envíos pendientes. Sin
 * dependencias; cada registro lleva su propio `id`.
 */
const BASE = 'sicop-sin-conexion';
const VERSION = 1;

export type Almacen = 'borradores' | 'pendientes';
const ALMACENES: Almacen[] = ['borradores', 'pendientes'];

let conexion: Promise<IDBDatabase> | null = null;

function abrir(): Promise<IDBDatabase> {
  conexion ??= new Promise<IDBDatabase>((resolve, reject) => {
    const solicitud = indexedDB.open(BASE, VERSION);
    solicitud.onupgradeneeded = () => {
      const db = solicitud.result;
      for (const nombre of ALMACENES) {
        if (!db.objectStoreNames.contains(nombre)) db.createObjectStore(nombre, { keyPath: 'id' });
      }
    };
    solicitud.onsuccess = () => {
      const db = solicitud.result;
      // Otra pestaña con una versión nueva de la base: se cede y se reabre después.
      db.onversionchange = () => {
        db.close();
        conexion = null;
      };
      resolve(db);
    };
    solicitud.onerror = () => {
      conexion = null;
      reject(solicitud.error);
    };
  });
  return conexion;
}

async function operar<T>(
  almacen: Almacen,
  modo: IDBTransactionMode,
  accion: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await abrir();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(almacen, modo);
    const solicitud = accion(tx.objectStore(almacen));
    tx.oncomplete = () => resolve(solicitud.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export function leer<T>(almacen: Almacen, id: string): Promise<T | undefined> {
  return operar<T | undefined>(almacen, 'readonly', (s) => s.get(id));
}

export async function guardar(almacen: Almacen, valor: { id: string }): Promise<void> {
  await operar(almacen, 'readwrite', (s) => s.put(valor));
}

export async function borrar(almacen: Almacen, id: string): Promise<void> {
  await operar(almacen, 'readwrite', (s) => s.delete(id));
}

export function todos<T>(almacen: Almacen): Promise<T[]> {
  return operar<T[]>(almacen, 'readonly', (s) => s.getAll());
}
