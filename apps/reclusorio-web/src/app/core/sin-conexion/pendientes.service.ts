import { HttpErrorResponse } from '@angular/common/http';
import { effect, inject, Injectable, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { ApiService } from '../api.service';
import { AuthService } from '../auth.service';
import { mensajeDe } from '../problem';
import { ToastService } from '../toast.service';
import * as almacen from './almacen-local';
import { BorradoresService } from './borradores.service';
import { ConexionService, esEnvioEnCurso, esErrorDeRed } from './conexion.service';

/** Una petición de un envío. Varias forman un registro con sus asociaciones. */
export interface PasoEnvio {
  metodo: 'POST' | 'PATCH';
  /** Puede llevar `{{n.campo}}`: el `campo` de la respuesta del paso `n`. */
  url: string;
  cuerpo: object;
  /** Asociación secundaria: si el servidor la rechaza se avisa y se sigue (igual que en línea). */
  opcional?: boolean;
  /** Para los avisos, en minúscula: «el elemento «JUAN PÉREZ»». */
  etiqueta?: string;
  /** Idempotency-Key de los POST, fija desde que se crea el envío. */
  clave?: string;
}

/** Registro capturado que espera conexión para subirse (P17). */
export interface EnvioPendiente {
  id: string;
  usuario: string;
  creado: number;
  formulario: string;
  contexto: string;
  descripcion: string;
  ruta: string;
  /** Lo capturado, para reabrir el formulario si el servidor lo rechaza. */
  datos: unknown;
  pasos: PasoEnvio[];
  /** Pasos ya enviados: si se corta a la mitad, se retoma aquí. */
  pasoActual: number;
  resultados: Record<string, unknown>[];
  estado: 'pendiente' | 'corregir';
  error?: string;
  avisos: string[];
}

export interface NuevoEnvio {
  formulario: string;
  contexto: string;
  descripcion: string;
  ruta: string;
  datos: unknown;
  pasos: Omit<PasoEnvio, 'clave'>[];
}

export type ResultadoEnvio =
  { enviado: true; resultados: Record<string, unknown>[]; avisos: string[] } | { enviado: false };

const REINTENTO_MS = 30_000;

/** Sustituye `{{n.campo}}` por el dato que devolvió el paso `n`. */
export function resolverUrl(url: string, resultados: Record<string, unknown>[]): string {
  return url.replace(/\{\{(\d+)\.(\w+)\}\}/g, (_, n: string, campo: string) =>
    encodeURIComponent(String(resultados[Number(n)]?.[campo] ?? '')),
  );
}

/** Una sola pestaña procesa la cola a la vez (si el navegador lo permite). */
async function conCandado(trabajo: () => Promise<void>): Promise<void> {
  const candados = (navigator as Navigator & { locks?: LockManager }).locks;
  if (!candados) return trabajo();
  await candados.request('sicop-envios-pendientes', { ifAvailable: true }, async (candado) => {
    if (candado) await trabajo();
  });
}

/**
 * Cola de envíos pendientes (P17). Un formulario guardado sin internet queda
 * en el equipo y se sube solo cuando vuelve la conexión (evento `online`,
 * sondeo de ConexionService y reintento cada 30 s), únicamente con el mismo
 * usuario que lo capturó. Cada POST lleva su Idempotency-Key: si un envío
 * llegó al servidor pero la respuesta se perdió, el reintento no duplica.
 */
@Injectable({ providedIn: 'root' })
export class PendientesService {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly conexion = inject(ConexionService);
  private readonly toast = inject(ToastService);
  private readonly borradores = inject(BorradoresService);
  private readonly router = inject(Router);

  /** Envíos del usuario en sesión, del más antiguo al más reciente. */
  readonly lista = signal<EnvioPendiente[]>([]);
  readonly enviando = signal(false);
  /** Último envío que salió de la cola: los listados lo vigilan para recargarse. */
  readonly ultimoEnvio = signal<{ formulario: string; contexto: string; en: number } | null>(null);
  private procesando = false;

  constructor() {
    effect(() => {
      const usuario = this.auth.username();
      const enLinea = this.conexion.enLinea();
      untracked(() => {
        void this.refrescar().then(() => {
          if (usuario && enLinea) void this.procesar();
        });
      });
    });
    setInterval(() => {
      if (this.lista().some((e) => e.estado === 'pendiente')) void this.procesar();
    }, REINTENTO_MS);
    window.addEventListener('focus', () => void this.refrescar());
  }

  /**
   * Envía ya; si no hay conexión (o se cae a la mitad) lo deja en la cola y
   * devuelve `{ enviado: false }`. Si el servidor RECHAZA el registro
   * principal, lanza el error para que el formulario lo muestre como siempre.
   */
  async enviar(nuevo: NuevoEnvio): Promise<ResultadoEnvio> {
    const envio: EnvioPendiente = {
      ...nuevo,
      id: crypto.randomUUID(),
      usuario: this.auth.username(),
      creado: Date.now(),
      pasos: nuevo.pasos.map((p) => ({
        ...p,
        clave: p.metodo === 'POST' ? crypto.randomUUID() : undefined,
      })),
      pasoActual: 0,
      resultados: [],
      estado: 'pendiente',
      avisos: [],
    };
    if (!this.conexion.enLinea()) {
      await this.encolar(envio);
      return { enviado: false };
    }
    try {
      await this.ejecutar(envio, false);
      return { enviado: true, resultados: envio.resultados, avisos: envio.avisos };
    } catch (err) {
      if (!esErrorDeRed(err) && !esEnvioEnCurso(err)) throw err;
      if (esErrorDeRed(err)) this.conexion.marcarSinConexion();
      await this.encolar(envio);
      return { enviado: false };
    }
  }

  /** Envíos pendientes de un formulario y registro (para el aviso en su pestaña). */
  de(formulario: string, contexto: string): EnvioPendiente[] {
    return this.lista().filter((e) => e.formulario === formulario && e.contexto === contexto);
  }

  /** Sube la cola del usuario en orden. Se detiene al primer fallo de red. */
  async procesar(): Promise<void> {
    if (this.procesando || !this.auth.autenticado() || !this.conexion.enLinea()) return;
    this.procesando = true;
    this.enviando.set(true);
    try {
      await conCandado(async () => {
        await this.refrescar();
        for (const envio of this.lista().filter((e) => e.estado === 'pendiente')) {
          try {
            await this.ejecutar(envio, true);
          } catch (err) {
            if (esErrorDeRed(err)) {
              this.conexion.marcarSinConexion();
              return;
            }
            // Otra pestaña lo está enviando, o la sesión expiró: se reintenta luego.
            if (esEnvioEnCurso(err) || (err instanceof HttpErrorResponse && err.status === 401)) {
              return;
            }
            envio.estado = 'corregir';
            envio.error = mensajeDe(err);
            await almacen.guardar('pendientes', envio);
            this.toast.error(
              `No se pudo enviar «${envio.descripcion}»: ${envio.error} Ábrelo desde «Pendientes» para corregirlo.`,
            );
            continue;
          }
          await almacen.borrar('pendientes', envio.id);
          this.toast.ok(`Se envió: ${envio.descripcion}.`);
          for (const aviso of envio.avisos) this.toast.error(`${envio.descripcion}: ${aviso}`);
          this.ultimoEnvio.set({
            formulario: envio.formulario,
            contexto: envio.contexto,
            en: Date.now(),
          });
        }
      });
    } finally {
      this.procesando = false;
      this.enviando.set(false);
      await this.refrescar();
    }
  }

  /** Lo rechazó el servidor: vuelve a ser borrador y se abre su formulario. */
  async corregir(envio: EnvioPendiente): Promise<void> {
    await this.borradores.guardar(
      {
        formulario: envio.formulario,
        contexto: envio.contexto,
        descripcion: envio.descripcion,
        ruta: envio.ruta,
        datos: envio.datos,
      },
      envio.usuario,
    );
    await almacen.borrar('pendientes', envio.id).catch(() => undefined);
    await this.refrescar();
    this.borradores.continuar(envio);
    await this.router.navigateByUrl(envio.ruta);
  }

  async descartar(envio: EnvioPendiente): Promise<void> {
    await almacen.borrar('pendientes', envio.id).catch(() => undefined);
    await this.refrescar();
  }

  async refrescar(): Promise<void> {
    const usuario = this.auth.username();
    try {
      const todos = await almacen.todos<EnvioPendiente>('pendientes');
      this.lista.set(
        todos.filter((e) => usuario && e.usuario === usuario).sort((a, b) => a.creado - b.creado),
      );
    } catch {
      this.lista.set([]);
    }
  }

  private async encolar(envio: EnvioPendiente): Promise<void> {
    await almacen.guardar('pendientes', envio);
    await this.refrescar();
  }

  /** Corre los pasos que falten; en la cola guarda el avance tras cada uno. */
  private async ejecutar(envio: EnvioPendiente, enCola: boolean): Promise<void> {
    while (envio.pasoActual < envio.pasos.length) {
      const paso = envio.pasos[envio.pasoActual];
      const url = resolverUrl(paso.url, envio.resultados);
      try {
        const respuesta =
          paso.metodo === 'POST'
            ? await this.api.post<Record<string, unknown>>(url, paso.cuerpo, { clave: paso.clave })
            : await this.api.patch<Record<string, unknown>>(url, paso.cuerpo);
        envio.resultados.push(respuesta ?? {});
      } catch (err) {
        if (!paso.opcional || esErrorDeRed(err) || esEnvioEnCurso(err)) throw err;
        envio.avisos.push(
          `${paso.etiqueta ?? 'un dato asociado'} no se pudo asociar: ${mensajeDe(err)}`,
        );
        envio.resultados.push({});
      }
      envio.pasoActual++;
      if (enCola) await almacen.guardar('pendientes', envio);
    }
  }
}
