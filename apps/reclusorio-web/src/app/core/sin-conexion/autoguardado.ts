import { ChangeDetectorRef, DestroyRef, effect, inject, signal, untracked } from '@angular/core';
import { AuthService } from '../auth.service';
import { BorradoresService } from './borradores.service';

export interface ConfigAutoguardado<T> {
  /** Tipo de formulario: 'audiencia', 'persona-alta', ... (función si depende de un input). */
  formulario: string | (() => string);
  /** Qué registro: idPersona, 'nueva', ... */
  contexto: () => string;
  /** El formulario está a la vista; cerrado no se vigila. */
  activo: () => boolean;
  /** Lo capturado, serializable (sin archivos ni referencias vivas). */
  capturar: () => T;
  /** Vuelca un borrador en el formulario. */
  aplicar: (datos: T) => void;
  descripcion: () => string;
  ruta: () => string;
  /**
   * Abre el formulario (y este llama a `iniciar`). Con él, `abrirSiHay()`
   * reabre la captura a medias al entrar o desde «Continuar».
   */
  abrir?: () => void;
}

const INTERVALO_MS = 1500;

/**
 * Guarda solo, cada 1.5 s, lo que se va capturando en un formulario (P17):
 * si se va el internet, se cierra la pestaña o la sesión expira, al volver
 * se recupera. Compara contra la foto del formulario al abrirse para no
 * guardar formularios en blanco ni registros sin cambios.
 *
 * Se crea en un inicializador de campo del componente (contexto de
 * inyección): `readonly borrador = autoguardado({...})`.
 */
export class Autoguardado<T> {
  /** Fecha del borrador recuperado, para el aviso «Recuperamos…»; null si no hubo. */
  readonly recuperado = signal<number | null>(null);

  /** null = no se vigila (aún no se abre, o ya se guardó). */
  private base: string | null = null;
  private ultimo = '';
  private usuario = '';
  private contexto = '';
  /** Serializa guardados y borrados para que uno tardío no resucite lo borrado. */
  private cola: Promise<void> = Promise.resolve();

  constructor(
    private readonly config: ConfigAutoguardado<T>,
    private readonly borradores: BorradoresService,
    private readonly auth: AuthService,
    private readonly cdr: ChangeDetectorRef,
    destroyRef: DestroyRef,
  ) {
    const intervalo = setInterval(() => this.revisar(), INTERVALO_MS);
    const alSalir = () => this.revisar();
    window.addEventListener('pagehide', alSalir);
    destroyRef.onDestroy(() => {
      clearInterval(intervalo);
      window.removeEventListener('pagehide', alSalir);
      this.revisar();
    });
  }

  private get formulario(): string {
    const f = this.config.formulario;
    return typeof f === 'function' ? f() : f;
  }

  /** Copia plana de lo capturado (para guardarla junto con un envío pendiente). */
  capturar(): T {
    return JSON.parse(JSON.stringify(this.config.capturar())) as T;
  }

  /**
   * Llamar con el formulario recién abierto (en blanco o con los datos del
   * registro a editar): esa foto es la base y, si hay borrador, se aplica.
   */
  async iniciar(): Promise<boolean> {
    this.usuario = this.auth.username();
    this.contexto = this.config.contexto();
    this.base = JSON.stringify(this.config.capturar());
    this.ultimo = this.base;
    const borrador = await this.borradores.leer(this.formulario, this.contexto);
    if (!borrador) {
      this.recuperado.set(null);
      return false;
    }
    this.config.aplicar(borrador.datos as T);
    this.ultimo = JSON.stringify(this.config.capturar());
    this.recuperado.set(borrador.actualizado);
    this.cdr.markForCheck();
    return true;
  }

  /** ¿Hay un borrador de este formulario? (para abrirlo solo al entrar). */
  async hay(): Promise<boolean> {
    return !!(await this.borradores.leer(this.formulario, this.config.contexto()));
  }

  /** Con un borrador guardado y el formulario cerrado, lo abre tal como se dejó. */
  async abrirSiHay(): Promise<void> {
    if (!this.config.abrir || this.config.activo()) return;
    if (!(await this.hay()) || this.config.activo()) return;
    this.config.abrir();
    this.cdr.markForCheck();
  }

  /** Ya se guardó o pasó a la cola de envíos: el borrador sobra. */
  terminar(): Promise<void> {
    this.recuperado.set(null);
    this.base = null;
    const contexto = this.contexto || this.config.contexto();
    const usuario = this.usuario || undefined;
    return this.encadenar(() => this.borradores.borrar(this.formulario, contexto, usuario));
  }

  /** «Empezar de cero»: borra el borrador y deja el formulario en blanco. */
  async descartar(limpiar: () => void): Promise<void> {
    await this.terminar();
    limpiar();
    await this.iniciar();
    this.cdr.markForCheck();
  }

  /**
   * Guarda ya lo capturado si cambió (además del ciclo de 1.5 s). Llamarlo
   * ANTES de cerrar o limpiar el formulario: la foto se toma en el acto.
   */
  revisar(): void {
    if (this.base === null || !this.config.activo()) return;
    const actual = JSON.stringify(this.config.capturar());
    if (actual === this.ultimo) return;
    this.ultimo = actual;
    const { formulario, contexto, usuario } = this;
    if (actual === this.base) {
      void this.encadenar(() => this.borradores.borrar(formulario, contexto, usuario));
      return;
    }
    const datos = {
      formulario,
      contexto,
      descripcion: this.config.descripcion(),
      ruta: this.config.ruta(),
      datos: JSON.parse(actual) as unknown,
    };
    void this.encadenar(() => this.borradores.guardar(datos, usuario));
  }

  private encadenar(trabajo: () => Promise<void>): Promise<void> {
    this.cola = this.cola.then(trabajo, trabajo).catch(() => undefined);
    return this.cola;
  }
}

/** Crea el autoguardado de un formulario (llamar en un inicializador de campo). */
export function autoguardado<T>(config: ConfigAutoguardado<T>): Autoguardado<T> {
  const borradores = inject(BorradoresService);
  const vigilado = new Autoguardado(
    config,
    borradores,
    inject(AuthService),
    inject(ChangeDetectorRef),
    inject(DestroyRef),
  );
  if (config.abrir) {
    effect(() => {
      const pedido = borradores.solicitud();
      if (!pedido) return;
      untracked(() => {
        const formulario =
          typeof config.formulario === 'function' ? config.formulario() : config.formulario;
        if (pedido.formulario === formulario && pedido.contexto === config.contexto()) {
          void vigilado.abrirSiHay();
        }
      });
    });
  }
  return vigilado;
}
